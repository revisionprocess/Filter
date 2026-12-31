import { NEUTRAL_ADJUST, maskIsEmpty } from '../state/defaults';
import { HUE_BANDS } from '../state/types';
import type { Adjust, CropRect, Curves, EditState, FilterState, HslTriple, HueBand, Mask } from '../state/types';
import type { PhotoStats } from './analysis';
import { curvesAreNeutral, curveTable } from './curves';
import { NO_EFFECTS, filterDef, readParams } from './filters';
import type { EffectSpec, Reader } from './filters';
import { orientedSize, outputToSource } from './geometry';
import type { Mat3, Size } from './geometry';
import { Gpu } from './gl';
import type { Format, Tex } from './gl';
import { hexToRgb } from './palette';
import type { Palette, Rgb } from './palette';
import { lightLeaks } from './random';
import * as S from './shaders';
import { STAMP_HEIGHT, drawStamp, stampAspect } from './stamp';

export interface RenderJob {
  state: EditState;
  /** Upright photo with retouching applied. */
  source: Tex;
  sourceSize: Size;
  w: number;
  h: number;
  stats: PhotoStats;
  palette(count: number): Palette;
  /** Source-space raster of a mask, uploaded to the GPU. */
  maskTexture(key: string, mask: Mask): Tex;
  /** Shows this rectangle instead of the crop, without frame-bound effects. */
  cropView?: CropRect;
}

export interface ViewOptions {
  final: Tex;
  original: Tex;
  mask: Tex | null;
  /** Frame position on the canvas in device pixels. */
  rect: readonly [x: number, y: number, w: number, h: number];
  /** Share of the frame, from the left, that shows the original. */
  split: number;
  dpr: number;
  pixelated: boolean;
  cropView: boolean;
}

/** Above this, exports use 8-bit intermediates to halve memory use. */
const HALF_FLOAT_PIXELS = 26e6;
const SOFT_SIGMA = 0.022;
const ARTIFACT_SIZE = 900;

const unit = (w: number, h: number) => [w / Math.max(w, h), h / Math.max(w, h)];

/** The non-destructive pipeline: photo + instructions in, finished frame out. */
export class Renderer {
  readonly gpu: Gpu;
  private readonly blank: Tex;
  private readonly identity: Tex;
  private curveCache: { curves: Curves; tex: Tex } | null = null;
  private stampCache: { key: string; tex: Tex } | null = null;

  constructor(gl: WebGL2RenderingContext) {
    this.gpu = new Gpu(gl);
    this.blank = this.gpu.upload({ w: 1, h: 1, data: new Uint8Array([255]) }, 'mask');
    this.identity = this.gpu.upload({ w: 256, h: 1, data: Uint8Array.from({ length: 1024 }, (_, i) => (i % 4 === 3 ? 255 : i >> 2)) });
  }

  /** Crop, straighten, rotate and flip only: the "before" picture. */
  renderOriginal(job: RenderJob): Tex {
    const out = this.gpu.target(job.w, job.h, this.format(job));
    this.gpu.draw(S.GEOMETRY, { uTex: job.source, uMatrix: this.matrix(job) }, out);
    return out;
  }

  /** The finished frame in straight-alpha RGBA. Release it when done. */
  render(job: RenderJob, output: Format = 'half'): Tex {
    const { state } = job;
    let cur = this.renderOriginal(job);
    cur = this.swap(cur, this.develop(cur, state.adjust, job.sourceSize, state.hsl, state.curves));

    for (const m of state.masks) {
      if (!m.enabled || maskIsEmpty(m.mask)) continue;
      let local = this.develop(cur, { ...NEUTRAL_ADJUST, ...m.adjust }, job.sourceSize);
      const filtered = this.filter(job, local, m.filter);
      if (filtered !== local && local !== cur) this.gpu.release(local);
      local = filtered;
      if (local === cur) continue;
      const mask = this.frameMask(job, m.id, m.mask);
      cur = this.swap(cur, this.mix(cur, local, mask));
      this.gpu.release(local);
      this.gpu.release(mask);
    }

    const filtered = this.filter(job, cur, state.filter);
    if (filtered !== cur) {
      if (state.filterScope !== 'all' && !maskIsEmpty(state.selection)) {
        const mask = this.frameMask(job, 'selection', state.selection!);
        cur = this.swap(cur, this.mix(cur, filtered, mask, 1, state.filterScope === 'background'));
        this.gpu.release(mask);
        this.gpu.release(filtered);
      } else cur = this.swap(cur, filtered);
    }

    cur = this.swap(cur, this.effects(job, cur, userEffects(state)));

    const cut = state.background.mode !== 'keep' && !maskIsEmpty(state.selection);
    const mask = cut ? this.frameMask(job, 'selection', state.selection!) : null;
    const out = this.gpu.target(job.w, job.h, output);
    this.gpu.draw(S.FINISH, {
      uTex: cur, uMask: mask ?? this.blank,
      uMode: !cut ? 0 : state.background.mode === 'color' ? 2 : 1, uColor: hexToRgb(state.background.color),
    }, out);
    this.gpu.release(cur);
    this.gpu.release(mask);
    return out;
  }

  /** A mask as it falls on the frame, feathered. */
  frameMask(job: RenderJob, key: string, mask: Mask, extraFeather = 0): Tex {
    const k = Math.min(1, 2048 / Math.max(job.w, job.h));
    const t = this.gpu.target(Math.max(1, Math.round(job.w * k)), Math.max(1, Math.round(job.h * k)), 'mask');
    this.gpu.draw(S.MASK_COPY, { uTex: job.maskTexture(key, mask), uMatrix: this.matrix(job) }, t);
    const feather = (mask.feather / 100) ** 1.5 * 0.05 + extraFeather;
    return feather > 0 ? this.swap(t, this.blur(t, feather)) : t;
  }

  /** Label map of the poster filter, for vector tracing. */
  posterLabels(job: RenderJob): { w: number; h: number; labels: Uint8Array; colors: Rgb[]; hidden: number } {
    const { state } = job;
    const base = this.render({ ...job, state: { ...state, filter: { ...state.filter, id: 'none' }, background: { ...state.background, mode: 'keep' } } });
    const p = readParams(state.filter);
    const inks = this.inks(job, p);
    const { labels } = this.labels(base, p, inks.palette);
    this.gpu.release(base);
    const bytes = this.gpu.target(labels.w, labels.h, 'byte');
    this.gpu.draw(S.COPY, { uTex: labels }, bytes);
    this.gpu.release(labels);
    const rgba = this.gpu.read(bytes);
    this.gpu.release(bytes);
    const out = new Uint8Array(labels.w * labels.h);
    for (let i = 0; i < out.length; i++) out[i] = rgba[i * 4]! >> 5;
    // Removed backgrounds stay removed in the vector file.
    if (state.background.mode !== 'keep' && !maskIsEmpty(state.selection)) {
      const mask = this.frameMask(job, 'selection', state.selection!);
      const m = this.gpu.target(labels.w, labels.h, 'byte');
      this.gpu.draw(S.COPY, { uTex: mask }, m);
      const alpha = this.gpu.read(m);
      this.gpu.release(mask);
      this.gpu.release(m);
      for (let i = 0; i < out.length; i++) if (alpha[i * 4]! < 128) out[i] = 255;
    }
    return { w: labels.w, h: labels.h, labels: out, colors: inks.colors, hidden: inks.hidden };
  }

  /** Small 8-bit copy of a texture, for histograms and thumbnails. */
  sample(t: Tex, long: number): { w: number; h: number; data: Uint8ClampedArray<ArrayBuffer> } {
    const { w, h } = previewSize(t, long);
    const small = this.reduce(t, w, h);
    const bytes = this.gpu.target(w, h, 'byte');
    this.gpu.draw(S.COPY, { uTex: small }, bytes);
    const data = this.gpu.read(bytes);
    this.gpu.release(small);
    this.gpu.release(bytes);
    return { w, h, data };
  }

  /** Paints the workspace canvas. */
  view(v: ViewOptions): void {
    const { gl } = this.gpu;
    this.gpu.draw(S.VIEW, {
      uTex: v.final, uOriginal: v.original, uMask: v.mask ?? this.blank, uRect: v.rect,
      uCanvas: [gl.drawingBufferWidth, gl.drawingBufferHeight], uSplit: v.split, uOverlay: v.mask ? 1 : 0,
      uDpr: v.dpr, uPixelated: v.pixelated, uCropView: v.cropView,
    }, null);
  }

  // ---- building blocks ----

  private format(job: { w: number; h: number }): Format { return job.w * job.h > HALF_FLOAT_PIXELS ? 'byte' : 'half'; }

  private matrix(job: RenderJob): Mat3 {
    return outputToSource(job.sourceSize, job.state.transform, job.cropView);
  }

  /** Releases `old` if a stage produced something new. */
  private swap(old: Tex, next: Tex): Tex {
    if (next !== old) this.gpu.release(old);
    return next;
  }

  private mix(a: Tex, b: Tex, mask: Tex | null, amount = 1, invert = false): Tex {
    const out = this.gpu.target(a.w, a.h, a.format);
    this.gpu.draw(S.MIX, { uA: a, uB: b, uMask: mask ?? this.blank, uAmount: amount, uUseMask: !!mask, uInvert: invert }, out);
    return out;
  }

  /** Clean downsample to an exact size by repeated halving. */
  private reduce(t: Tex, w: number, h: number): Tex {
    let cur = t;
    const step = (tw: number, th: number) => {
      const next = this.gpu.target(tw, th, t.format);
      this.gpu.draw(S.COPY, { uTex: cur }, next);
      if (cur !== t) this.gpu.release(cur);
      cur = next;
    };
    while (cur.w > w * 2 && cur.h > h * 2) step(Math.ceil(cur.w / 2), Math.ceil(cur.h / 2));
    step(w, h);
    return cur;
  }

  /** Gaussian blur; sigma is a fraction of the long side. */
  private blur(t: Tex, sigma: number): Tex {
    const { gpu } = this;
    let px = sigma * Math.max(t.w, t.h);
    let cur = t;
    while (px > 4.5 && Math.min(cur.w, cur.h) > 8) {
      const next = gpu.target(Math.ceil(cur.w / 2), Math.ceil(cur.h / 2), t.format);
      gpu.draw(S.COPY, { uTex: cur }, next);
      if (cur !== t) gpu.release(cur);
      cur = next;
      px /= 2;
    }
    px = Math.max(px, 0.15);
    const a = gpu.target(cur.w, cur.h, t.format), b = gpu.target(cur.w, cur.h, t.format);
    gpu.draw(S.GAUSS, { uTex: cur, uStep: [1 / cur.w, 0], uSigma: px }, a);
    gpu.draw(S.GAUSS, { uTex: a, uStep: [0, 1 / cur.h], uSigma: px }, b);
    gpu.release(a);
    if (cur !== t) gpu.release(cur);
    return b;
  }

  private develop(input: Tex, a: Adjust, source: Size, hsl?: Record<HueBand, HslTriple>, curves?: Curves): Tex {
    const { gpu } = this;
    let t = input;
    const next = (out: Tex) => { if (t !== input) gpu.release(t); t = out; };

    if (a.denoise > 0) {
      const out = gpu.target(t.w, t.h, t.format);
      // Follows sensor noise, which is a few pixels wide in a full-size photo.
      const px = Math.max(0.6, Math.max(t.w, t.h) / 2400);
      gpu.draw(S.DENOISE, { uTex: t, uStep: [px / t.w, px / t.h], uAmount: a.denoise / 100 }, out);
      next(out);
    }

    const useCurve = !!curves && !curvesAreNeutral(curves);
    const useHsl = !!hsl && HUE_BANDS.some((b) => hsl[b].some((v) => v !== 0));
    const { denoise: _d, blur: _b, ...rest } = a;
    const { denoise: _nd, blur: _nb, ...neutral } = NEUTRAL_ADJUST;
    if (useCurve || useHsl || (Object.keys(rest) as (keyof typeof rest)[]).some((k) => rest[k] !== neutral[k])) {
      // Never finer than the photo's own pixels, or small photos would not sharpen.
      const fine = a.sharpness ? this.blur(t, Math.max(0.00065, 0.8 / Math.max(source.w, source.h))) : null;
      const medium = a.texture ? this.blur(t, 0.0028) : null;
      const large = a.clarity || a.highlights || a.shadows ? this.blur(t, SOFT_SIGMA) : null;
      const out = gpu.target(t.w, t.h, t.format);
      gpu.draw(S.DEVELOP, {
        uTex: t, uFine: fine ?? t, uMedium: medium ?? t, uLarge: large ?? t,
        uCurve: useCurve ? this.curveTexture(curves!) : this.identity, uUseCurve: useCurve, uUseHsl: useHsl,
        uHsl: hsl ? HUE_BANDS.flatMap((b) => hsl[b].map((v) => v / 100)) : new Array<number>(24).fill(0),
        uExposure: a.exposure / 100, uBrightness: a.brightness / 100, uContrast: a.contrast / 100,
        uHighlights: a.highlights / 100, uShadows: a.shadows / 100, uWhites: a.whites / 100, uBlacks: a.blacks / 100, uGamma: a.gamma,
        uSaturation: a.saturation / 100, uVibrance: a.vibrance / 100, uTemperature: a.temperature / 100, uTint: a.tint / 100, uHue: a.hue / 180,
        uSharpness: a.sharpness / 100, uClarity: a.clarity / 100, uTexture: a.texture / 100,
      }, out);
      gpu.release(fine);
      gpu.release(medium);
      gpu.release(large);
      next(out);
    }

    if (a.blur > 0) {
      const small = this.blur(t, (a.blur / 100) ** 1.6 * 0.035);
      const out = gpu.target(t.w, t.h, t.format);
      gpu.draw(S.COPY, { uTex: small }, out);
      gpu.release(small);
      next(out);
    }
    return t;
  }

  private curveTexture(curves: Curves): Tex {
    if (this.curveCache?.curves !== curves) {
      if (this.curveCache) this.gpu.destroy(this.curveCache.tex);
      this.curveCache = { curves, tex: this.gpu.upload({ w: 256, h: 1, data: curveTable(curves) }) };
    }
    return this.curveCache.tex;
  }

  private filter(job: RenderJob, input: Tex, f: FilterState): Tex {
    const def = filterDef(f.id);
    const amount = f.intensity / 100;
    if (def.id === 'none' || amount === 0) return input;
    const p = readParams(f);
    let t = input;
    const next = (out: Tex) => { if (t !== input && t !== out) this.gpu.release(t); t = out; };

    if (def.special === 'velocity') next(this.velocity(job, t, p, amount));
    if (def.special === 'portrait') next(this.portrait(job, t, p, amount));
    if (def.special === 'poster') next(this.poster(job, t, p, amount));

    if (def.grade) {
      const soft = this.blur(t, SOFT_SIGMA);
      const out = this.gpu.target(t.w, t.h, t.format);
      const values = def.uniforms?.(p) ?? [];
      this.gpu.draw(gradeSource(def.id, def.grade), {
        uTex: t, uSoft: soft, uAmount: amount, uStats: [job.stats.black, job.stats.white, job.stats.mean],
        uP: [0, 1, 2, 3].map((i) => values[i] ?? 0), uUnit: unit(t.w, t.h),
      }, out);
      this.gpu.release(soft);
      next(out);
    }
    if (def.effects) next(this.effects(job, t, def.effects(p), amount));
    return t;
  }

  private effects(job: RenderJob, input: Tex, spec: Partial<EffectSpec>, amount = 1): Tex {
    const { gpu } = this;
    const e: EffectSpec = { ...NO_EFFECTS, ...spec };
    if (job.cropView) Object.assign(e, { vignette: 0, leaks: 0, specks: 0, distortion: 0, stamp: null });
    const strengths = ['distortion', 'aberration', 'softness', 'bloom', 'glow', 'fade', 'vignette', 'grain', 'leaks', 'halation', 'specks', 'jpeg'] as const;
    for (const k of strengths) e[k] *= amount;
    if (Math.max(input.w, input.h) < 500 || !gpu.hasFloatTargets) e.jpeg = 0;
    if (strengths.every((k) => e[k] === 0) && !e.stamp) return input;

    const [ux, uy] = unit(input.w, input.h) as [number, number];
    const soft = e.softness ? this.blur(input, 0.0032) : null;
    const glow = e.glow ? this.blur(input, 0.03) : null;
    let bloom: Tex | null = null;
    if (e.bloom || e.halation) {
      const k = Math.min(1, 700 / Math.max(input.w, input.h));
      const small = this.reduce(input, Math.max(1, Math.round(input.w * k)), Math.max(1, Math.round(input.h * k)));
      const light = gpu.target(small.w, small.h, 'half');
      gpu.draw(S.BRIGHT, { uTex: small, uThreshold: e.bloomThreshold }, light);
      gpu.release(small);
      bloom = this.swap(light, this.blur(light, 0.016));
    }
    const artifacts = e.jpeg ? this.compress(input) : null;
    const stamp = e.stamp ? this.stampTexture(e.stamp, Math.max(input.w, input.h)) : null;
    const stampW = e.stamp ? (STAMP_HEIGHT * stampAspect(e.stamp)) / ux : 1, stampH = (STAMP_HEIGHT * 1.8) / uy;
    const leaks = lightLeaks(job.state.seed);

    const out = gpu.target(input.w, input.h, input.format);
    gpu.draw(S.EFFECTS, {
      uTex: input, uSoft: soft ?? input, uGlow: glow ?? input, uBloom: bloom ?? input, uStamp: stamp ?? this.blank,
      uArtifacts: artifacts?.result ?? input, uArtifactsRef: artifacts?.reference ?? input,
      uUnit: [ux, uy], uSeed: job.state.seed % 100000,
      uDistortion: e.distortion, uAberration: e.aberration, uSoftness: e.softness, uBloomAmount: e.bloom, uGlowAmount: e.glow,
      uFade: e.fade, uVignette: e.vignette, uGrain: e.grain, uGrainSize: e.grainSize, uGrainColor: e.grainColor,
      uLeakAmount: e.leaks, uLeaks: leaks.shapes, uLeakColors: leaks.colors,
      uHalation: e.halation, uSpecks: e.specks, uJpeg: Math.min(1, e.jpeg),
      uStampAmount: e.stamp ? Math.min(1, amount * 1.4) : 0,
      uStampRect: [1 - 0.035 / ux - stampW, 1 - 0.03 / uy - stampH, stampW, stampH],
    }, out);
    for (const t of [soft, glow, bloom, artifacts?.result, artifacts?.reference]) gpu.release(t);
    return out;
  }

  /** Runs the frame through a virtual low-resolution JPEG encoder. */
  private compress(t: Tex): { result: Tex; reference: Tex } {
    const k = ARTIFACT_SIZE / Math.max(t.w, t.h);
    const w = Math.round(t.w * k), h = Math.round(t.h * k);
    const reference = this.reduce(t, w, h);
    let cur = reference;
    for (const [axis, inverse, quantise] of [[[1, 0], 0, 0], [[0, 1], 0, 1], [[0, 1], 1, 0], [[1, 0], 1, 0]] as const) {
      const out = this.gpu.target(w, h, 'half');
      this.gpu.draw(S.DCT, { uTex: cur, uAxis: axis, uInverse: inverse, uQuantise: quantise }, out);
      if (cur !== reference) this.gpu.release(cur);
      cur = out;
    }
    return { result: cur, reference };
  }

  private stampTexture(text: string, long: number): Tex {
    const height = Math.round(long * STAMP_HEIGHT * 1.8);
    const key = `${text}@${height}`;
    if (this.stampCache?.key !== key) {
      if (this.stampCache) this.gpu.destroy(this.stampCache.tex);
      this.stampCache = { key, tex: this.gpu.upload(drawStamp(text, height)) };
    }
    return this.stampCache.tex;
  }

  /** The selected subject, or a central focus area if nothing is selected. */
  private subject(job: RenderJob, feather: number): Tex {
    const { selection } = job.state;
    if (!maskIsEmpty(selection)) return this.frameMask(job, 'selection', selection!, feather);
    const [w, h] = unit(job.w, job.h).map((v) => Math.max(1, Math.round(v * 256))) as [number, number];
    const t = this.gpu.target(w, h, 'mask');
    this.gpu.draw(S.FOCUS, { uUnit: unit(w, h) }, t);
    return t;
  }

  private velocity(job: RenderJob, t: Tex, p: Reader, amount: number): Tex {
    const { gpu } = this;
    const keep = p.on('keep') && !maskIsEmpty(job.state.selection);
    const mask = keep ? this.frameMask(job, 'selection', job.state.selection!) : null;
    const angle = (p.get<number>('angle') * Math.PI) / 180;
    const length = p.unit('motion') ** 1.4 * 0.32 * amount;
    const common = {
      uMask: mask ?? this.blank, uUnit: unit(t.w, t.h), uDirection: [Math.cos(angle), Math.sin(angle)],
      uZoom: p.get<string>('mode') === 'zoom', uKeep: keep, uSplit: p.unit('split') * amount,
    };
    const a = gpu.target(t.w, t.h, t.format), b = gpu.target(t.w, t.h, t.format);
    gpu.draw(S.MOTION, { ...common, uTex: t, uLength: length, uStreaks: p.unit('streaks') * amount }, a);
    // The second pass is one sample gap long and closes the gaps of the first.
    gpu.draw(S.MOTION, { ...common, uTex: a, uLength: (length / 32) * 1.5, uStreaks: 0, uSplit: 0 }, b);
    gpu.release(a);
    if (!mask) return b;
    const out = this.mix(b, t, mask);
    gpu.release(b);
    gpu.release(mask);
    return out;
  }

  private portrait(job: RenderJob, t: Tex, p: Reader, amount: number): Tex {
    const { gpu } = this;
    const mask = this.subject(job, (p.unit('feather') ** 1.5) * 0.03);
    const radius = p.unit('blur') ** 1.3 * 0.05 * amount;
    // Out-of-focus areas hold no detail, so a fixed working size is enough.
    const k = Math.min(1, 1100 / Math.max(t.w, t.h));
    const small = this.reduce(t, Math.max(1, Math.round(t.w * k)), Math.max(1, Math.round(t.h * k)));
    const disc = gpu.target(small.w, small.h, 'half');
    gpu.draw(S.BOKEH, { uTex: small, uMask: mask, uUnit: unit(t.w, t.h), uRadius: radius }, disc);
    gpu.release(small);
    const smooth = this.swap(disc, this.blur(disc, Math.max(1e-5, radius * 0.09)));
    const soft = this.blur(t, 0.005);
    const out = gpu.target(t.w, t.h, t.format);
    gpu.draw(S.PORTRAIT, { uTex: t, uBlur: smooth, uSoft: soft, uMask: mask, uAmount: amount, uEnhance: p.unit('enhance') }, out);
    for (const x of [smooth, soft, mask]) gpu.release(x);
    if (radius > 0.0015) return out;
    // Nearly no blur: cross-fade so detail does not drop suddenly.
    const mixed = this.mix(t, out, null, radius / 0.0015);
    gpu.release(out);
    return mixed;
  }

  private inks(job: RenderJob, p: Reader): { palette: Palette; colors: Rgb[]; hidden: number } {
    const count = Math.round(p.get<number>('colors'));
    const palette = job.palette(count);
    const custom = p.get<readonly (string | null)[]>('palette');
    const colors = palette.colors.map((c, i) => (custom[i] ? hexToRgb(custom[i]!) : c));
    return { palette, colors, hidden: p.on('transparent') ? palette.border : -1 };
  }

  private labels(t: Tex, p: Reader, palette: Palette): { labels: Tex; flat: Tex } {
    const { gpu } = this;
    const long = 160 + p.unit('detail') * 840;
    const k = long / Math.max(t.w, t.h);
    let flat = this.reduce(t, Math.max(8, Math.round(t.w * k)), Math.max(8, Math.round(t.h * k)));
    const simplify = p.unit('simplify');
    for (let i = 0; i < 1 + Math.round(simplify * 3); i++) {
      const out = gpu.target(flat.w, flat.h, t.format);
      gpu.draw(S.FLATTEN, { uTex: flat, uStep: [1 / flat.w, 1 / flat.h] }, out);
      flat = this.swap(flat, out);
    }
    let labels = gpu.target(flat.w, flat.h, 'byte');
    gpu.draw(S.LABEL, { uTex: flat, ...this.classifier(p, palette) }, labels);
    for (let i = 0; i < Math.round(simplify * 6); i++) {
      const out = gpu.target(flat.w, flat.h, 'byte');
      gpu.draw(S.VOTE, { uTex: labels }, out);
      labels = this.swap(labels, out);
    }
    return { labels, flat };
  }

  private classifier(p: Reader, palette: Palette) {
    return {
      uCentres: pad(palette.centres), uCount: palette.centres.length,
      uThreshold: p.unit('threshold') * 0.35, uSpread: 2 ** (p.unit('spread') * 1.3),
    };
  }

  private poster(job: RenderJob, t: Tex, p: Reader, amount: number): Tex {
    const inks = this.inks(job, p);
    const { labels, flat } = this.labels(t, p, inks.palette);
    const out = this.gpu.target(t.w, t.h, t.format);
    this.gpu.draw(S.POSTER, {
      uTex: t, uLabels: labels, uSource: flat, ...this.classifier(p, inks.palette),
      uColors: pad(inks.colors), uHide: inks.hidden, uAmount: amount, uDither: p.unit('dither') * 0.5, uUnit: unit(t.w, t.h),
    }, out);
    this.gpu.release(labels);
    this.gpu.release(flat);
    return out;
  }
}

const pad = (v: readonly (readonly number[])[]): number[] => Array.from({ length: 8 }, (_, i) => v[i] ?? [0, 0, 0]).flat();

const grades = new Map<string, string>();
function gradeSource(id: string, body: string): string {
  let s = grades.get(id);
  if (!s) grades.set(id, (s = S.gradeShader(body)));
  return s;
}

function userEffects({ effects: e }: EditState): Partial<EffectSpec> {
  return {
    grain: e.grain / 100, vignette: e.vignette / 100, bloom: e.bloom / 100, glow: e.glow / 100, fade: e.fade / 100,
    aberration: e.aberration / 60, distortion: e.distortion / 100, leaks: e.leaks / 75,
  };
}

/** Size of a preview whose long side is at most `long`, for any frame. */
export function previewSize(frame: Size, long: number): Size {
  const k = Math.min(1, long / Math.max(frame.w, frame.h));
  return { w: Math.max(1, Math.round(frame.w * k)), h: Math.max(1, Math.round(frame.h * k)) };
}

export function cropViewSize(src: Size, state: EditState, rect: CropRect): Size {
  const o = orientedSize(src, state.transform);
  return { w: Math.max(1, Math.round(o.w * rect.w)), h: Math.max(1, Math.round(o.h * rect.h)) };
}
