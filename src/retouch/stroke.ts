import type { Brush } from '../state/types';

export interface Rect { x: number; y: number; w: number; h: number }

export function unionRect(a: Rect | null, b: Rect | null): Rect | null {
  if (!a || !b) return a ?? b;
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

/** Dab spacing as a fraction of the brush diameter. */
const SPACING = 0.1;

/** Brush falloff at distance `d` px from the centre of a dab of radius `r` px. */
export function dabProfile(d: number, r: number, hardness: number): number {
  // Always leave about one pixel of ramp, so hard brushes stay antialiased.
  const inner = Math.min(r * hardness, r - 1);
  if (d <= inner) return 1;
  if (d >= r) return 0;
  const t = (d - inner) / (r - inner);
  return 0.5 + 0.5 * Math.cos(Math.PI * t);
}

/** Pixel bounds of a stroke, clipped to the raster. Null when fully outside. */
export function strokeBounds(points: readonly number[], size: number, w: number, h: number, pad = 0): Rect | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < points.length; i += 2) {
    x0 = Math.min(x0, points[i]!); x1 = Math.max(x1, points[i]!);
    y0 = Math.min(y0, points[i + 1]!); y1 = Math.max(y1, points[i + 1]!);
  }
  const r = Math.max(0.75, (size * Math.max(w, h)) / 2) + 1 + pad;
  const x = Math.max(0, Math.floor(x0 * w - r)), y = Math.max(0, Math.floor(y0 * h - r));
  const X = Math.min(w, Math.ceil(x1 * w + r)), Y = Math.min(h, Math.ceil(y1 * h + r));
  return X > x && Y > y ? { x, y, w: X - x, h: Y - y } : null;
}

/**
 * Accumulates brush dabs into a coverage buffer (0..1). Flow builds up inside
 * the stroke; opacity is applied by the caller as a ceiling. Points can be
 * appended while the user is still painting.
 */
export class StrokeCoverage {
  readonly data: Float32Array;
  private consumed = 0;
  private px = 0;
  private py = 0;
  private residual = 0;
  private readonly radius: number;

  constructor(
    private readonly w: number,
    private readonly h: number,
    readonly region: Rect,
    private readonly brush: Brush,
  ) {
    this.data = new Float32Array(region.w * region.h);
    this.radius = Math.max(0.75, (brush.size * Math.max(w, h)) / 2);
  }

  get pointCount(): number { return this.consumed; }

  /** Consumes points added since the last call and returns the area touched. */
  extend(points: readonly number[]): Rect | null {
    let dirty: Rect | null = null;
    const step = Math.max(0.5, this.radius * 2 * SPACING);
    for (let i = this.consumed; i < points.length; i += 2) {
      const x = points[i]! * this.w, y = points[i + 1]! * this.h;
      if (i === 0) {
        dirty = unionRect(dirty, this.dab(x, y));
        this.residual = 0;
      } else {
        const dx = x - this.px, dy = y - this.py;
        const len = Math.hypot(dx, dy);
        let at = step - this.residual;
        while (at <= len) {
          dirty = unionRect(dirty, this.dab(this.px + (dx * at) / len, this.py + (dy * at) / len));
          at += step;
        }
        this.residual = len - (at - step);
      }
      this.px = x;
      this.py = y;
    }
    this.consumed = points.length;
    return dirty;
  }

  private dab(cx: number, cy: number): Rect | null {
    const { region, radius: r, data } = this;
    const x0 = Math.max(region.x, Math.floor(cx - r)), x1 = Math.min(region.x + region.w, Math.ceil(cx + r) + 1);
    const y0 = Math.max(region.y, Math.floor(cy - r)), y1 = Math.min(region.y + region.h, Math.ceil(cy + r) + 1);
    if (x1 <= x0 || y1 <= y0) return null;
    const { hardness, flow } = this.brush;
    for (let y = y0; y < y1; y++) {
      const dy = y + 0.5 - cy;
      let i = (y - region.y) * region.w + (x0 - region.x);
      for (let x = x0; x < x1; x++, i++) {
        const dx = x + 0.5 - cx;
        const d2 = dx * dx + dy * dy;
        if (d2 >= r * r) continue;
        const a = data[i]!;
        data[i] = a + (1 - a) * flow * dabProfile(Math.sqrt(d2), r, hardness);
      }
    }
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }
}

/** Antialiased even-odd polygon fill (4x vertical supersampling, exact in x). */
export function fillPolygon(points: readonly number[], w: number, h: number): { region: Rect; data: Float32Array } | null {
  const region = strokeBounds(points, 0, w, h);
  if (!region || points.length < 6) return null;
  const data = new Float32Array(region.w * region.h);
  const SUB = 4;
  const n = points.length / 2;
  for (let row = 0; row < region.h; row++) {
    for (let s = 0; s < SUB; s++) {
      const y = region.y + row + (s + 0.5) / SUB;
      const xs: number[] = [];
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const yi = points[i * 2 + 1]! * h, yj = points[j * 2 + 1]! * h;
        if (yi > y === yj > y) continue;
        const xi = points[i * 2]! * w, xj = points[j * 2]! * w;
        xs.push(((xj - xi) * (y - yi)) / (yj - yi) + xi - region.x);
      }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const a = Math.max(0, xs[k]!), b = Math.min(region.w, xs[k + 1]!);
        for (let x = Math.floor(a); x < b; x++) {
          data[row * region.w + x]! += Math.max(0, Math.min(b, x + 1) - Math.max(a, x)) / SUB;
        }
      }
    }
  }
  return { region, data };
}
