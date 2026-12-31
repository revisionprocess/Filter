import type { RetouchOp } from '../state/types';
import { findHealSource, heal } from './heal';
import { StrokeCoverage, strokeBounds, unionRect } from './stroke';
import type { Rect } from './stroke';

/** Random access to RGBA pixels; backed by an array or by a canvas. */
export interface Surface {
  readonly w: number;
  readonly h: number;
  read(r: Rect): Uint8ClampedArray;
  write(r: Rect, data: Uint8ClampedArray): void;
}

export class ArraySurface implements Surface {
  constructor(readonly w: number, readonly h: number, readonly data: Uint8ClampedArray) {}

  read(r: Rect): Uint8ClampedArray {
    const out = new Uint8ClampedArray(r.w * r.h * 4);
    for (let y = 0; y < r.h; y++) {
      const i = ((r.y + y) * this.w + r.x) * 4;
      out.set(this.data.subarray(i, i + r.w * 4), y * r.w * 4);
    }
    return out;
  }

  write(r: Rect, data: Uint8ClampedArray): void {
    for (let y = 0; y < r.h; y++) {
      this.data.set(data.subarray(y * r.w * 4, (y + 1) * r.w * 4), ((r.y + y) * this.w + r.x) * 4);
    }
  }
}

/** Radius of the local blur and sharpen kernels, fraction of the long side. */
const BLUR_RADIUS = 0.004;
const SHARPEN_RADIUS = 0.0012;

/**
 * Applies one retouch instruction. All sizes are relative to the image, so the
 * same instruction gives the same result on the preview and on the full photo.
 */
export function applyRetouch(surface: Surface, op: RetouchOp): Rect | null {
  const painter = new RetouchPainter(surface, op);
  painter.extend(op.points);
  return painter.finish();
}

/**
 * Paints a retouch stroke that may still be growing. Every tool samples the
 * pixels as they were when the stroke began, so a stroke never feeds on itself.
 */
export class RetouchPainter {
  private cover: StrokeCoverage | null = null;
  private region: Rect | null = null;
  private before: Uint8ClampedArray | null = null;
  private touched: Rect | null = null;

  constructor(private readonly surface: Surface, private readonly op: Omit<RetouchOp, 'points'>, wholeImage = false) {
    if (wholeImage) this.begin({ x: 0, y: 0, w: surface.w, h: surface.h });
  }

  /** Healing needs the finished shape, so it only shows once the stroke ends. */
  get isLive(): boolean { return this.op.tool !== 'heal' && this.op.tool !== 'spot'; }

  private begin(region: Rect): void {
    this.region = region;
    this.before = this.surface.read(region);
    this.cover = new StrokeCoverage(this.surface.w, this.surface.h, region, this.op);
  }

  extend(points: readonly number[]): Rect | null {
    const { w, h } = this.surface;
    if (!this.region) {
      const bounds = strokeBounds(points, this.op.size, w, h, this.margin());
      if (!bounds) return null;
      this.begin(bounds);
    }
    const dirty = this.cover!.extend(points);
    this.touched = unionRect(this.touched, dirty);
    if (dirty && this.isLive) this.render(dirty);
    return dirty;
  }

  finish(): Rect | null {
    if (!this.touched || !this.region) return null;
    if (!this.isLive) {
      heal(this.surface, this.region, this.cover!.data, this.touched, this.op);
    }
    return this.touched;
  }

  private margin(): number {
    const long = Math.max(this.surface.w, this.surface.h);
    if (this.op.tool === 'blur') return Math.ceil(long * BLUR_RADIUS * 3) + 1;
    if (this.op.tool === 'sharpen') return Math.ceil(long * SHARPEN_RADIUS * 3) + 1;
    return 0;
  }

  private render(area: Rect): void {
    const { surface, op } = this;
    const region = this.region!, before = this.before!, cover = this.cover!.data;
    const out = new Uint8ClampedArray(area.w * area.h * 4);
    const long = Math.max(surface.w, surface.h);
    const at = (x: number, y: number) => ((y - region.y) * region.w + (x - region.x)) * 4;

    let source: Uint8ClampedArray | Float32Array | null = null;
    let sourceRect: Rect | null = null;
    if (op.tool === 'clone') {
      const dx = Math.round((op.offset?.[0] ?? 0) * surface.w), dy = Math.round((op.offset?.[1] ?? 0) * surface.h);
      const x = Math.max(0, area.x + dx), y = Math.max(0, area.y + dy);
      const X = Math.min(surface.w, area.x + dx + area.w), Y = Math.min(surface.h, area.y + dy + area.h);
      if (X <= x || Y <= y) return;
      sourceRect = { x, y, w: X - x, h: Y - y };
      source = this.readBefore(sourceRect);
      // From here on the rectangle is expressed in destination coordinates.
      sourceRect = { ...sourceRect, x: x - dx, y: y - dy };
    } else if (op.tool === 'blur' || op.tool === 'sharpen') {
      const radius = Math.max(0.6, long * (op.tool === 'blur' ? BLUR_RADIUS : SHARPEN_RADIUS));
      const pad = Math.ceil(radius * 3);
      const x = Math.max(region.x, area.x - pad), y = Math.max(region.y, area.y - pad);
      const X = Math.min(region.x + region.w, area.x + area.w + pad), Y = Math.min(region.y + region.h, area.y + area.h + pad);
      sourceRect = { x, y, w: X - x, h: Y - y };
      source = gaussian(before, region, sourceRect, radius);
    }

    for (let y = 0; y < area.h; y++) for (let x = 0; x < area.w; x++) {
      const px = area.x + x, py = area.y + y;
      const i = at(px, py), o = (y * area.w + x) * 4;
      let a = cover[i / 4]! * op.opacity;
      let s = -1;
      if (sourceRect) {
        const sx = px - sourceRect.x, sy = py - sourceRect.y;
        if (sx < 0 || sy < 0 || sx >= sourceRect.w || sy >= sourceRect.h) a = 0;
        else s = (sy * sourceRect.w + sx) * 4;
      }
      for (let c = 0; c < 3; c++) {
        const d = before[i + c]!;
        let v = d;
        if (a > 0) {
          if (op.tool === 'dodge') v = 255 * Math.pow(d / 255, 1 / (1 + 0.7 * a));
          else if (op.tool === 'burn') v = 255 * Math.pow(d / 255, 1 + 0.7 * a);
          else if (op.tool === 'sharpen') v = d + (d - source![s + c]!) * 1.6 * a;
          else v = d + (source![s + c]! - d) * a;
        }
        out[o + c] = v;
      }
      const alpha = before[i + 3]!;
      out[o + 3] = op.tool === 'clone' && a > 0 ? alpha + (source![s + 3]! - alpha) * a : alpha;
    }
    surface.write(area, out);
  }

  /** Reads original pixels even where this stroke has already painted. */
  private readBefore(r: Rect): Uint8ClampedArray {
    const region = this.region!, before = this.before!;
    const out = this.surface.read(r);
    const x0 = Math.max(r.x, region.x), x1 = Math.min(r.x + r.w, region.x + region.w);
    const y0 = Math.max(r.y, region.y), y1 = Math.min(r.y + r.h, region.y + region.h);
    if (x1 <= x0) return out;
    for (let y = y0; y < y1; y++) {
      const i = ((y - region.y) * region.w + (x0 - region.x)) * 4;
      out.set(before.subarray(i, i + (x1 - x0) * 4), ((y - r.y) * r.w + (x0 - r.x)) * 4);
    }
    return out;
  }
}

/** Separable Gaussian of `rect` read from an RGBA block covering `region`. */
function gaussian(data: Uint8ClampedArray, region: Rect, rect: Rect, sigma: number): Float32Array {
  const radius = Math.ceil(sigma * 2.5);
  const kernel = Array.from({ length: radius * 2 + 1 }, (_, i) => Math.exp(-((i - radius) ** 2) / (2 * sigma * sigma)));
  const sum = kernel.reduce((a, b) => a + b);
  const tmp = new Float32Array(rect.w * rect.h * 4), out = new Float32Array(rect.w * rect.h * 4);
  for (let y = 0; y < rect.h; y++) for (let x = 0; x < rect.w; x++) for (let c = 0; c < 4; c++) {
    let v = 0;
    for (let k = -radius; k <= radius; k++) {
      const sx = Math.min(rect.w - 1, Math.max(0, x + k)) + rect.x - region.x;
      v += data[((y + rect.y - region.y) * region.w + sx) * 4 + c]! * kernel[k + radius]!;
    }
    tmp[(y * rect.w + x) * 4 + c] = v / sum;
  }
  for (let y = 0; y < rect.h; y++) for (let x = 0; x < rect.w; x++) for (let c = 0; c < 4; c++) {
    let v = 0;
    for (let k = -radius; k <= radius; k++) {
      v += tmp[(Math.min(rect.h - 1, Math.max(0, y + k)) * rect.w + x) * 4 + c]! * kernel[k + radius]!;
    }
    out[(y * rect.w + x) * 4 + c] = v / sum;
  }
  return out;
}

/** Picks a texture source for a healing stroke that has none. */
export function chooseHealOffset(surface: Surface, op: Omit<RetouchOp, 'offset'>): readonly [number, number] | undefined {
  const region = strokeBounds(op.points, op.size, surface.w, surface.h);
  if (!region) return undefined;
  const cover = new StrokeCoverage(surface.w, surface.h, region, op);
  cover.extend(op.points);
  return findHealSource(surface, op, region, cover.data) ?? undefined;
}
