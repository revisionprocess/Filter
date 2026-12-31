import type { AdjustmentMask, CropRect, EditState, Mask, RetouchOp } from '../state/types';
import { ArraySurface, applyRetouch } from '../retouch/ops';
import { unionRect } from '../retouch/stroke';
import type { Rect } from '../retouch/stroke';
import { decode, dropCanvas, release, scaled, sizeOf } from '../io/image';
import { analyse } from './analysis';
import type { PhotoStats } from './analysis';
import { cropViewSize, previewSize } from './renderer';
import type { RenderJob, Renderer } from './renderer';
import { outputSize } from './geometry';
import type { Size } from './geometry';
import type { Tex } from './gl';
import { MaskRaster, maskSize } from './mask-raster';
import type { MaskAsset } from './mask-raster';
import { extractPalette } from './palette';
import type { Palette } from './palette';

/** Long side of the working copy that edits are previewed on. */
export function proxyLimit(): number {
  const memory = (navigator as { deviceMemory?: number }).deviceMemory ?? 8;
  return matchMedia('(pointer: coarse)').matches || memory <= 4 ? 1800 : 2560;
}

/**
 * An open photo. The file itself stays untouched and is decoded again for
 * export; in between only a reduced working copy is held in memory.
 */
export class Photo {
  readonly assets = new Map<string, MaskAsset>();
  readonly stats: PhotoStats;
  private readonly working: ArraySurface;
  private applied: readonly RetouchOp[] = [];
  private texture: Tex | null = null;
  private originalTex: Tex | null = null;
  private readonly masks = new Map<string, { raster: MaskRaster; tex: Tex }>();
  private readonly palettes = new Map<number, Palette>();
  private readonly analysisSample: { w: number; h: number; data: Uint8ClampedArray };
  private renderer!: Renderer;

  private constructor(
    readonly file: Blob,
    readonly name: string,
    readonly size: Size,
    private readonly original: { w: number; h: number; data: Uint8ClampedArray },
  ) {
    this.working = new ArraySurface(original.w, original.h, original.data.slice());
    this.analysisSample = shrink(original, 256);
    this.stats = analyse(this.analysisSample.data);
  }

  static async open(file: Blob, name: string): Promise<Photo> {
    const image = await decode(file);
    try {
      const size = sizeOf(image);
      const { w, h } = previewSize(size, proxyLimit());
      const canvas = scaled(image, w, h);
      const data = canvas.getContext('2d')!.getImageData(0, 0, w, h).data;
      dropCanvas(canvas);
      return new Photo(file, name, size, { w, h, data });
    } finally {
      release(image);
    }
  }

  /** Connects to a renderer, also after the graphics context was lost. */
  attach(renderer: Renderer): void {
    this.renderer = renderer;
    this.masks.clear();
    this.originalTex = null;
    this.texture = renderer.gpu.upload(this.working, 'byte', true);
  }

  dispose(): void {
    if (this.texture) this.renderer.gpu.destroy(this.texture);
    if (this.originalTex) this.renderer.gpu.destroy(this.originalTex);
    this.originalTex = null;
    for (const m of this.masks.values()) this.renderer.gpu.destroy(m.tex);
    this.masks.clear();
    this.texture = null;
  }

  /** The working copy before any retouching, for comparisons. */
  get originalTexture(): Tex {
    if (!this.applied.length) return this.texture!;
    return (this.originalTex ??= this.renderer.gpu.upload(this.original, 'byte', true));
  }

  get proxySize(): Size { return { w: this.working.w, h: this.working.h }; }
  /** Pixels with retouching applied; call `touched` after changing them. */
  get surface(): ArraySurface { return this.working; }

  touched(r: Rect | null): void {
    if (r && this.texture) this.renderer.gpu.updateRows(this.texture, r.y, r.h, this.working.data, true);
  }

  /** Records that a stroke painted live is already part of the working copy. */
  markApplied(ops: readonly RetouchOp[]): void { this.applied = ops; }

  /** Restores the working copy when a live stroke is abandoned. */
  invalidateRetouch(): void { this.applied = [{} as RetouchOp]; }

  syncRetouch(ops: readonly RetouchOp[]): void {
    if (ops === this.applied) return;
    let dirty: Rect | null = null;
    let from = this.applied.length;
    if (!this.applied.every((op, i) => op === ops[i])) {
      this.working.data.set(this.original.data);
      dirty = { x: 0, y: 0, w: this.working.w, h: this.working.h };
      from = 0;
    }
    for (const op of ops.slice(from)) dirty = unionRect(dirty, applyRetouch(this.working, op));
    this.applied = ops;
    this.touched(dirty);
  }

  palette(count: number): Palette {
    let p = this.palettes.get(count);
    if (!p) {
      const { data, w, h } = this.analysisSample;
      this.palettes.set(count, (p = extractPalette(data, w, h, count)));
    }
    return p;
  }

  maskTexture(key: string, mask: Mask): Tex {
    let entry = this.masks.get(key);
    if (!entry) {
      const { w, h } = maskSize(this.size);
      const raster = new MaskRaster(w, h);
      entry = { raster, tex: this.renderer.gpu.upload(raster, 'mask') };
      this.masks.set(key, entry);
    }
    const dirty = entry.raster.update(mask, this.assets);
    if (dirty) this.renderer.gpu.updateRows(entry.tex, dirty.y, dirty.h, entry.raster.data);
    return entry.tex;
  }

  /** Frees rasters of masks that no longer exist. */
  pruneMasks(masks: readonly AdjustmentMask[]): void {
    const live = new Set(['selection', ...masks.map((m) => m.id)]);
    for (const [key, m] of this.masks) if (!live.has(key)) { this.renderer.gpu.destroy(m.tex); this.masks.delete(key); }
  }

  /** A render job on the working copy, or on `source` when given. */
  job(state: EditState, long: number, options: { cropView?: CropRect; exact?: Size; source?: Tex } = {}): RenderJob {
    const frame = options.cropView ? cropViewSize(this.size, state, options.cropView) : outputSize(this.size, state.transform);
    return {
      state, source: options.source ?? this.texture!, sourceSize: this.size,
      ...(options.exact ?? previewSize(frame, long)),
      stats: this.stats,
      palette: (n) => this.palette(n),
      maskTexture: (key, mask) => this.maskTexture(key, mask),
      ...(options.cropView ? { cropView: options.cropView } : {}),
    };
  }

  /** Inputs for automatic selection, taken from the unedited photo. */
  segmentInputs(): { input: Uint8ClampedArray; guide: Uint8ClampedArray; w: number; h: number } {
    const { w, h } = previewSize(this.original, 1024);
    const guide = resizeRgba(this.original, w, h);
    return { input: resizeRgba({ w, h, data: guide }, 320, 320), guide, w, h };
  }
}

function resizeRgba(src: { w: number; h: number; data: Uint8ClampedArray }, w: number, h: number): Uint8ClampedArray {
  const c = document.createElement('canvas');
  c.width = src.w;
  c.height = src.h;
  c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(src.data), src.w, src.h), 0, 0);
  const out = scaled(c, w, h);
  const data = out.getContext('2d')!.getImageData(0, 0, w, h).data;
  dropCanvas(out);
  dropCanvas(c);
  return data;
}

function shrink(src: { w: number; h: number; data: Uint8ClampedArray }, long: number) {
  const { w, h } = previewSize(src, long);
  return { w, h, data: resizeRgba(src, w, h) };
}
