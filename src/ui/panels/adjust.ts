import { NEUTRAL_ADJUST, NEUTRAL_CURVES, NEUTRAL_EFFECTS, NEUTRAL_HSL, randomSeed } from '../../state/defaults';
import { HUE_BANDS } from '../../state/types';
import type { Adjust, CurveChannel, CurvePoint, EditState, Effects, HueBand } from '../../state/types';
import { autoAdjust } from '../../engine/analysis';
import type { Histogram } from '../../engine/analysis';
import { curvesAreNeutral, evaluateCurve } from '../../engine/curves';
import type { App } from '../app';
import { button, group, row, section, segmented, slider, still } from '../controls';
import type { View } from '../controls';
import { clamp, h } from '../dom';

type AdjustKey = keyof Adjust;
export const ADJUST_LABELS: Record<AdjustKey, string> = {
  exposure: 'Exposure', brightness: 'Brightness', contrast: 'Contrast', highlights: 'Highlights', shadows: 'Shadows', whites: 'Whites', blacks: 'Blacks', gamma: 'Gamma',
  saturation: 'Saturation', vibrance: 'Vibrance', temperature: 'Temperature', tint: 'Tint', hue: 'Hue',
  sharpness: 'Sharpness', clarity: 'Clarity', texture: 'Texture', denoise: 'Noise reduction', blur: 'Blur',
};
const LIGHT = ['exposure', 'brightness', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'gamma'] as const;
const COLOR = ['saturation', 'vibrance', 'temperature', 'tint', 'hue'] as const;
const DETAIL = ['sharpness', 'clarity', 'texture', 'denoise', 'blur'] as const;

/** Slider for one adjustment, on the whole photo or on a mask. */
export function adjustSlider(key: AdjustKey, get: (s: EditState) => number, set: (v: number, done: boolean) => void): View {
  const [min, max, step] = key === 'gamma' ? [0.2, 3, 0.01] : key === 'hue' ? [-180, 180, 1] : ['sharpness', 'denoise', 'blur'].includes(key) ? [0, 100, 1] : [-100, 100, 1];
  const view = slider({
    label: ADJUST_LABELS[key], min, max, step, neutral: NEUTRAL_ADJUST[key], get,
    input: (v) => set(v, false), commit: (v) => set(v, true), ...(key === 'hue' ? { unit: '°' } : {}),
  });
  if (key === 'temperature' || key === 'tint' || key === 'hue') view.el.classList.add(`scale-${key}`);
  return view;
}

export function adjustPanel(app: App, sampleHistogram: (fn: (h: Histogram) => void) => void): View {
  const main = (key: AdjustKey) => adjustSlider(key, (s) => s.adjust[key], (v, done) => {
    const patch = { adjust: { ...app.state.adjust, [key]: v } };
    if (done) app.commit(ADJUST_LABELS[key], patch); else app.preview(patch);
  });
  const changed = (keys: readonly AdjustKey[]) => (s: EditState) => keys.some((k) => s.adjust[k] !== NEUTRAL_ADJUST[k]);
  const effect = (key: keyof Effects, label: string, min = 0) => slider({
    label, min, max: 100, neutral: 0, get: (s) => s.effects[key],
    input: (v) => app.preview({ effects: { ...app.state.effects, [key]: v } }),
    commit: (v) => app.commit(label, { effects: { ...app.state.effects, [key]: v } }),
  });
  const graph = histogramView();
  sampleHistogram(graph.draw);
  const auto = button({ label: 'Auto', icon: 'wand', kind: 'solid', onClick: () => app.commit('Auto enhance', { adjust: { ...app.state.adjust, ...autoAdjust(app.photo!.stats) } }) });
  const reset = button({ label: 'Reset all', icon: 'reset', kind: 'quiet', onClick: () => app.commit('Adjustments reset', { adjust: { ...NEUTRAL_ADJUST }, hsl: NEUTRAL_HSL, curves: NEUTRAL_CURVES, effects: { ...NEUTRAL_EFFECTS } }) });

  return group([
    still(graph.el),
    still(row(auto, reset)),
    section('Light', LIGHT.map(main), { open: true, note: changed(LIGHT) }),
    section('Colour', COLOR.map(main), { note: changed(COLOR) }),
    section('Colour mixer', [mixer(app)], { note: (s) => HUE_BANDS.some((b) => s.hsl[b].some(Boolean)) }),
    section('Curves', [curveEditor(app)], { note: (s) => !curvesAreNeutral(s.curves) }),
    section('Detail', DETAIL.map(main), { note: changed(DETAIL) }),
    section('Effects', [
      effect('grain', 'Grain'), effect('vignette', 'Vignette', -100), effect('bloom', 'Bloom'), effect('glow', 'Glow'), effect('fade', 'Fade'),
      effect('aberration', 'Chromatic aberration'), effect('distortion', 'Lens distortion', -100), effect('leaks', 'Light leaks'),
      still(button({ label: 'New grain and leak pattern', icon: 'dice', onClick: () => app.commit('New pattern', { seed: randomSeed() }) })),
    ], { note: (s) => Object.values(s.effects).some(Boolean) }),
  ], 'panel-body');
}

function histogramView(): { el: HTMLElement; draw(h: Histogram): void } {
  const canvas = h('canvas', { width: 512, height: 144, role: 'img', 'aria-label': 'Histogram' });
  const clip = h('p', { class: 'dim clip' });
  return {
    el: h('div', { class: 'histogram' }, canvas, clip),
    draw: (hist) => {
      const ctx = canvas.getContext('2d')!;
      const { width: w, height: hh } = canvas;
      ctx.clearRect(0, 0, w, hh);
      // Ignore the extreme bins when scaling, or clipping flattens the rest.
      let peak = 1;
      for (const c of [hist.r, hist.g, hist.b]) for (let i = 2; i < 254; i++) peak = Math.max(peak, c[i]!);
      const shape = (bins: Uint32Array) => {
        const p = new Path2D(`M0 ${hh}`);
        for (let i = 0; i < 256; i++) p.lineTo((i / 255) * w, hh - Math.min(1, Math.sqrt(bins[i]! / peak)) * (hh - 4));
        p.lineTo(w, hh);
        return p;
      };
      ctx.globalCompositeOperation = 'lighter';
      for (const [bins, color] of [[hist.r, '#6b2c28'], [hist.g, '#245a30'], [hist.b, '#2a417a']] as const) { ctx.fillStyle = color; ctx.fill(shape(bins)); }
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = '#f4f4f4';
      ctx.lineWidth = 2;
      ctx.stroke(shape(hist.y));
      const total = hist.y.reduce((a, b) => a + b, 0) || 1;
      const share = (i: number) => `${((hist.y[i]! / total) * 100).toFixed(1)}%`;
      clip.textContent = `Pure black ${share(0)}, pure white ${share(255)}`;
    },
  };
}

const BAND_COLORS: Record<HueBand, string> = { red: '#e2453c', orange: '#ec8b33', yellow: '#e6cf3d', green: '#55b04f', aqua: '#3fb8b4', blue: '#3f78d8', purple: '#8453cf', magenta: '#cf4aa5' };

function mixer(app: App): View {
  let band: HueBand = 'red';
  const bands = segmented<HueBand>({
    label: 'Colour range', options: HUE_BANDS.map((b) => ({ value: b, label: b[0]!.toUpperCase() + b.slice(1) })),
    get: () => band, set: (b) => { band = b; view.sync(app.state); },
  });
  bands.el.className = 'bands';
  [...bands.el.children].forEach((el, i) => (el as HTMLElement).style.setProperty('--band', BAND_COLORS[HUE_BANDS[i]!]));
  const part = (i: 0 | 1 | 2, label: string) => {
    const next = (v: number) => {
      const t = [...app.state.hsl[band]] as [number, number, number];
      t[i] = v;
      return { hsl: { ...app.state.hsl, [band]: t } };
    };
    return slider({ label, min: -100, max: 100, get: (s) => s.hsl[band][i], input: (v) => app.preview(next(v)), commit: (v) => app.commit(`${band[0]!.toUpperCase()}${band.slice(1)} ${label.toLowerCase()}`, next(v)) });
  };
  const view = group([bands, part(0, 'Hue'), part(1, 'Saturation'), part(2, 'Luminance')]);
  return view;
}

function curveEditor(app: App): View {
  const SIZE = 256;
  let channel: CurveChannel = 'rgb';
  let dragging: { index: number; points: CurvePoint[] } | null = null;
  let selected = 0;
  const canvas = h('canvas', { width: SIZE * 2, height: SIZE * 2, tabindex: 0, role: 'application', 'aria-label': 'Tone curve. Tab through points with P, move with arrow keys, Delete removes a point.' });
  const hint = h('p', { class: 'dim' }, 'Click to add a point. Drag it off the graph to remove it.');
  const tabs = segmented<CurveChannel>({
    label: 'Curve channel', options: [{ value: 'rgb', label: 'RGB' }, { value: 'r', label: 'Red' }, { value: 'g', label: 'Green' }, { value: 'b', label: 'Blue' }],
    get: () => channel, set: (c) => { channel = c; selected = 0; sync(app.state); },
  });
  const change = (points: CurvePoint[], done: boolean) => {
    const patch = { curves: { ...app.state.curves, [channel]: points } };
    if (done) app.commit('Curves', patch); else app.preview(patch);
  };
  const locate = (e: PointerEvent): [number, number] => {
    const r = canvas.getBoundingClientRect();
    return [(e.clientX - r.left) / r.width, 1 - (e.clientY - r.top) / r.height];
  };
  canvas.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    canvas.focus();
    canvas.setPointerCapture(e.pointerId);
    const [x, y] = locate(e);
    const points = [...app.state.curves[channel]];
    const reach = e.pointerType === 'touch' ? 0.09 : 0.05;
    let i = points.findIndex((p) => Math.hypot(p[0] - x, p[1] - y) < reach);
    if (i < 0) {
      points.push([clamp(x, 0, 1), clamp(y, 0, 1)]);
      points.sort((a, b) => a[0] - b[0]);
      i = points.findIndex((p) => p[0] === clamp(x, 0, 1));
    }
    selected = i;
    dragging = { index: i, points };
    change(points, false);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const { index: i, points } = dragging;
    const [x, y] = locate(e);
    const end = i === 0 || i === points.length - 1;
    const away = x < -0.12 || x > 1.12 || y < -0.12 || y > 1.12;
    if (away && !end) { change(points.filter((_, k) => k !== i), false); return; }
    const next = [...points];
    next[i] = [clamp(x, i ? points[i - 1]![0] + 0.01 : 0, i < points.length - 1 ? points[i + 1]![0] - 0.01 : 1), clamp(y, 0, 1)];
    change(next, false);
  });
  const stop = () => { if (dragging) { dragging = null; app.commit('Curves', {}); } };
  canvas.addEventListener('pointerup', stop);
  canvas.addEventListener('pointercancel', stop);
  canvas.addEventListener('keydown', (e) => {
    const points = [...app.state.curves[channel]];
    selected = clamp(selected, 0, points.length - 1);
    const p = points[selected]!;
    const d = e.shiftKey ? 0.05 : 0.01;
    const move = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, d], ArrowDown: [0, -d] }[e.key];
    if (move) {
      points[selected] = [clamp(p[0] + move[0]!, selected ? points[selected - 1]![0] + 0.01 : 0, selected < points.length - 1 ? points[selected + 1]![0] - 0.01 : 1), clamp(p[1] + move[1]!, 0, 1)];
      change(points, true);
    } else if (e.key === 'p' || e.key === 'P') { selected = (selected + 1) % points.length; sync(app.state); }
    else if ((e.key === 'Delete' || e.key === 'Backspace') && selected > 0 && selected < points.length - 1) { points.splice(selected, 1); change(points, true); }
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  const reset = button({ label: 'Reset curve', icon: 'reset', kind: 'quiet', onClick: () => app.commit('Curve reset', { curves: { ...app.state.curves, [channel]: NEUTRAL_CURVES[channel] } }) });

  const sync = (s: EditState) => {
    tabs.sync(s);
    const ctx = canvas.getContext('2d')!;
    const n = SIZE * 2;
    ctx.clearRect(0, 0, n, n);
    ctx.strokeStyle = '#3a3a3a';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 1; i < 4; i++) { ctx.moveTo((i * n) / 4, 0); ctx.lineTo((i * n) / 4, n); ctx.moveTo(0, (i * n) / 4); ctx.lineTo(n, (i * n) / 4); }
    ctx.moveTo(0, n);
    ctx.lineTo(n, 0);
    ctx.stroke();
    const color = { rgb: '#f4f4f4', r: '#ec7a72', g: '#7fcf87', b: '#7ea4ee' }[channel];
    const points = s.curves[channel], f = evaluateCurve(points);
    ctx.strokeStyle = color;
    ctx.lineWidth = 3;
    ctx.beginPath();
    for (let i = 0; i <= n; i += 2) ctx.lineTo(i, n - f(i / n) * n);
    ctx.stroke();
    points.forEach(([x, y], i) => {
      ctx.beginPath();
      ctx.arc(x * n, n - y * n, i === selected ? 9 : 7, 0, 7);
      ctx.fillStyle = i === selected ? color : '#1d1d1d';
      ctx.fill();
      ctx.stroke();
    });
  };
  return { el: h('div', { class: 'group curves' }, tabs.el, canvas, hint, reset), sync };
}

