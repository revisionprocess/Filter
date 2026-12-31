import type { Mask, MaskStroke } from '../state/types';
import { StrokeCoverage, fillPolygon, unionRect } from '../retouch/stroke';
import type { Rect } from '../retouch/stroke';
import type { Size } from './geometry';

export interface MaskAsset { w: number; h: number; data: Uint8Array }

/** Long side of mask rasters. Edges are interpolated when exporting larger. */
export const MASK_SIZE = 1536;

export function maskSize(src: Size): Size {
  const k = Math.min(1, MASK_SIZE / Math.max(src.w, src.h));
  return { w: Math.max(1, Math.round(src.w * k)), h: Math.max(1, Math.round(src.h * k)) };
}

/**
 * Turns mask instructions into pixels, incrementally: extending the newest
 * stroke or adding one only touches the pixels it covers.
 */
export class MaskRaster {
  readonly data: Uint8Array;
  private settled: Uint8Array;
  private base: string | null | undefined = undefined;
  private invert = false;
  private strokes: readonly MaskStroke[] = [];
  private live: StrokeCoverage | null = null;

  constructor(readonly w: number, readonly h: number) {
    this.data = new Uint8Array(w * h);
    this.settled = new Uint8Array(w * h);
  }

  /** Brings the raster up to date and returns the changed area, if any. */
  update(mask: Mask, assets: ReadonlyMap<string, MaskAsset>): Rect | null {
    const all: Rect = { x: 0, y: 0, w: this.w, h: this.h };
    const old = this.strokes;
    const next = mask.strokes;
    let dirty: Rect | null = null;
    let from = old.length;

    const keep = old.length > 0 && next.length >= old.length
      && old.every((s, i) => (i === old.length - 1 ? continues(s, next[i]!) : s === next[i]));
    if (mask.base !== this.base || mask.invert !== this.invert || !(keep || old.length === 0)) {
      this.fillBase(mask, assets);
      this.settled.set(this.data);
      this.live = null;
      from = 0;
      dirty = all;
    } else if (old.length > 0 && next[old.length - 1] !== old[old.length - 1]) {
      from = old.length - 1;
    }
    for (let i = from; i < next.length; i++) {
      dirty = unionRect(dirty, this.applyStroke(next[i]!, i === old.length - 1 && from === old.length - 1));
    }
    this.base = mask.base;
    this.invert = mask.invert;
    this.strokes = next;
    return dirty;
  }

  private fillBase(mask: Mask, assets: ReadonlyMap<string, MaskAsset>): void {
    const { data, w, h } = this;
    const asset = mask.base && mask.base !== 'full' ? assets.get(mask.base) : undefined;
    if (asset) resample(asset, data, w, h);
    else data.fill(mask.base === 'full' ? 255 : 0);
    if (mask.invert) for (let i = 0; i < data.length; i++) data[i] = 255 - data[i]!;
  }

  private applyStroke(stroke: MaskStroke, resume: boolean): Rect | null {
    if (stroke.kind === 'lasso') {
      this.settled.set(this.data);
      this.live = null;
      const shape = fillPolygon(stroke.points, this.w, this.h);
      if (!shape) return null;
      this.composite(shape.data, shape.region, shape.region, stroke);
      return shape.region;
    }
    const region: Rect = { x: 0, y: 0, w: this.w, h: this.h };
    if (!resume || !this.live) {
      this.settled.set(this.data);
      this.live = new StrokeCoverage(this.w, this.h, region, stroke);
    }
    const dirty = this.live.extend(stroke.points);
    if (dirty) this.composite(this.live.data, region, dirty, stroke);
    return dirty;
  }

  private composite(cover: Float32Array, region: Rect, area: Rect, stroke: MaskStroke): void {
    const target = stroke.mode === 'add' ? 255 : 0;
    for (let y = area.y; y < area.y + area.h; y++) {
      let i = y * this.w + area.x;
      let j = (y - region.y) * region.w + (area.x - region.x);
      for (let x = 0; x < area.w; x++, i++, j++) {
        const a = Math.min(1, cover[j]!) * stroke.opacity;
        const s = this.settled[i]!;
        this.data[i] = Math.round(s + (target - s) * a);
      }
    }
  }
}

/** Whether `b` is the same stroke as `a`, possibly with more points. */
function continues(a: MaskStroke, b: MaskStroke): boolean {
  if (a === b) return true;
  const n = a.points.length;
  return a.kind === 'brush' && b.kind === 'brush' && a.mode === b.mode && a.size === b.size
    && a.hardness === b.hardness && a.opacity === b.opacity && a.flow === b.flow
    && b.points.length >= n && a.points[0] === b.points[0] && a.points[1] === b.points[1]
    && a.points[n - 1] === b.points[n - 1] && a.points[n - 2] === b.points[n - 2];
}

function resample(src: MaskAsset, out: Uint8Array, w: number, h: number): void {
  for (let y = 0; y < h; y++) {
    const fy = Math.min(src.h - 1, Math.max(0, ((y + 0.5) * src.h) / h - 0.5));
    const y0 = Math.floor(fy), y1 = Math.min(src.h - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(src.w - 1, Math.max(0, ((x + 0.5) * src.w) / w - 0.5));
      const x0 = Math.floor(fx), x1 = Math.min(src.w - 1, x0 + 1), tx = fx - x0;
      const a = src.data[y0 * src.w + x0]! * (1 - tx) + src.data[y0 * src.w + x1]! * tx;
      const b = src.data[y1 * src.w + x0]! * (1 - tx) + src.data[y1 * src.w + x1]! * tx;
      out[y * w + x] = Math.round(a * (1 - ty) + b * ty);
    }
  }
}
