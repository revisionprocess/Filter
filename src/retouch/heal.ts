import type { RetouchOp } from '../state/types';
import type { Surface } from './ops';
import type { Rect } from './stroke';

/** Coverage above which a pixel is replaced rather than trusted. */
const INSIDE = 0.02;
const GRID = 144;

/**
 * Healing, as opposed to cloning: texture comes from a source patch, while
 * colour and shading come from the pixels around the painted area.
 *
 * The difference between destination and source is known just outside the
 * stroke. It is interpolated across the stroke by solving Laplace's equation
 * (membrane interpolation) and added to the source patch, so the result meets
 * its surroundings without a seam. Without an offset there is no texture source
 * and the surrounding colour itself is interpolated.
 */
export function heal(surface: Surface, region: Rect, cover: Float32Array, touched: Rect, op: Omit<RetouchOp, 'points'>): void {
  const long = Math.max(surface.w, surface.h);
  const pad = Math.max(4, Math.round(op.size * long * 0.2));
  const area = grow(touched, pad, surface);
  const dst = surface.read(area);
  const shift = op.offset
    ? [Math.round(op.offset[0] * surface.w), Math.round(op.offset[1] * surface.h)] as const
    : null;
  const src = shift ? readClamped(surface, { ...area, x: area.x + shift[0], y: area.y + shift[1] }) : null;
  const coverAt = (x: number, y: number) => {
    const cx = x + area.x - region.x, cy = y + area.y - region.y;
    return cx >= 0 && cy >= 0 && cx < region.w && cy < region.h ? cover[cy * region.w + cx]! : 0;
  };

  // Average the known difference onto a coarse grid; it is smooth by design.
  const scale = Math.max(1, Math.max(area.w, area.h) / GRID);
  const gw = Math.max(2, Math.ceil(area.w / scale)), gh = Math.max(2, Math.ceil(area.h / scale));
  const sum = new Float64Array(gw * gh * 3), weight = new Float64Array(gw * gh);
  for (let y = 0; y < area.h; y++) for (let x = 0; x < area.w; x++) {
    if (coverAt(x, y) > INSIDE) continue;
    const g = Math.min(gh - 1, Math.floor(y / scale)) * gw + Math.min(gw - 1, Math.floor(x / scale));
    const i = (y * area.w + x) * 4;
    weight[g]!++;
    for (let c = 0; c < 3; c++) sum[g * 3 + c]! += dst[i + c]! - (src ? src[i + c]! : 0);
  }
  const field = solveMembrane(sum, weight, gw, gh);
  if (!field) return;

  for (let y = 0; y < area.h; y++) for (let x = 0; x < area.w; x++) {
    const a = coverAt(x, y);
    if (a <= INSIDE) continue;
    const i = (y * area.w + x) * 4;
    // The healed patch already matches at the rim, so ramp in quickly.
    const t = Math.min(1, (a - INSIDE) / 0.3) * op.opacity;
    const gx = Math.min(gw - 1, Math.max(0, (x + 0.5) / scale - 0.5)), gy = Math.min(gh - 1, Math.max(0, (y + 0.5) / scale - 0.5));
    const x0 = Math.floor(gx), y0 = Math.floor(gy), x1 = Math.min(gw - 1, x0 + 1), y1 = Math.min(gh - 1, y0 + 1);
    const fx = gx - x0, fy = gy - y0;
    for (let c = 0; c < 3; c++) {
      const top = field[(y0 * gw + x0) * 3 + c]! * (1 - fx) + field[(y0 * gw + x1) * 3 + c]! * fx;
      const bottom = field[(y1 * gw + x0) * 3 + c]! * (1 - fx) + field[(y1 * gw + x1) * 3 + c]! * fx;
      const v = (src ? src[i + c]! : 0) + top * (1 - fy) + bottom * fy;
      dst[i + c] = dst[i + c]! + (v - dst[i + c]!) * t;
    }
  }
  surface.write(area, dst);
}

/** Fills cells of zero weight so the field is harmonic. Null if nothing is known. */
export function solveMembrane(sum: Float64Array, weight: Float64Array, w: number, h: number): Float64Array | null {
  const f = new Float64Array(w * h * 3);
  const mean = [0, 0, 0];
  let total = 0;
  for (let i = 0; i < weight.length; i++) if (weight[i]! > 0) {
    total++;
    for (let c = 0; c < 3; c++) { f[i * 3 + c] = sum[i * 3 + c]! / weight[i]!; mean[c]! += f[i * 3 + c]!; }
  }
  if (!total) return null;
  const unknown: number[] = [];
  for (let i = 0; i < weight.length; i++) if (!(weight[i]! > 0)) {
    unknown.push(i);
    for (let c = 0; c < 3; c++) f[i * 3 + c] = mean[c]! / total;
  }
  // Successive over-relaxation, with the usual optimum for the grid size.
  const omega = 2 / (1 + Math.sin(Math.PI / Math.max(w, h)));
  for (let it = 0; it < 400; it++) {
    let change = 0;
    for (const i of unknown) {
      const x = i % w, y = (i - x) / w;
      const l = x > 0 ? i - 1 : i + 1, r = x < w - 1 ? i + 1 : i - 1;
      const u = y > 0 ? i - w : i + w, d = y < h - 1 ? i + w : i - w;
      for (let c = 0; c < 3; c++) {
        const old = f[i * 3 + c]!;
        const next = (f[l * 3 + c]! + f[r * 3 + c]! + f[u * 3 + c]! + f[d * 3 + c]!) / 4;
        f[i * 3 + c] = old + omega * (next - old);
        change = Math.max(change, Math.abs(next - old));
      }
    }
    if (change < 0.02) break;
  }
  return f;
}

/**
 * Finds nearby texture that suits a painted area: it should differ from the
 * surroundings only by a constant, be similarly busy, and avoid the blemish.
 * Returns an offset in source space, or null if nothing fits inside the photo.
 */
export function findHealSource(surface: Surface, op: Omit<RetouchOp, 'offset'>, region: Rect, cover: Float32Array): readonly [number, number] | null {
  const long = Math.max(surface.w, surface.h);
  const diameter = Math.max(3, op.size * long);
  const area = grow(region, Math.max(4, Math.round(diameter * 0.25)), surface);
  const step = Math.max(1, Math.floor(Math.max(area.w, area.h) / 56));
  const dst = surface.read(area);
  const samples: { x: number; y: number; inside: boolean }[] = [];
  for (let y = 0; y < area.h; y += step) for (let x = 0; x < area.w; x += step) {
    const cx = x + area.x - region.x, cy = y + area.y - region.y;
    const a = cx >= 0 && cy >= 0 && cx < region.w && cy < region.h ? cover[cy * region.w + cx]! : 0;
    samples.push({ x, y, inside: a > INSIDE });
  }
  const isPainted = (x: number, y: number) => {
    const cx = x - region.x, cy = y - region.y;
    return cx >= 0 && cy >= 0 && cx < region.w && cy < region.h && cover[cy * region.w + cx]! > INSIDE;
  };
  const luma = (d: Uint8ClampedArray, i: number) => 0.3 * d[i]! + 0.59 * d[i + 1]! + 0.11 * d[i + 2]!;
  const variance = (values: number[]) => {
    if (!values.length) return 0;
    const m = values.reduce((a, b) => a + b, 0) / values.length;
    return values.reduce((a, b) => a + (b - m) ** 2, 0) / values.length;
  };
  const ringVar = variance(samples.filter((s) => !s.inside).map((s) => luma(dst, (s.y * area.w + s.x) * 4)));

  const reach = Math.max(region.w, region.h);
  const distances = [...new Set([1.15, 1.6, 2.4, 3.6].flatMap((k) => [k * diameter, k * reach]).map(Math.round))];
  let best: readonly [number, number] | null = null, bestScore = Infinity;
  for (const d of distances) for (let k = 0; k < 16; k++) {
    const dx = Math.round(d * Math.cos((k * Math.PI) / 8)), dy = Math.round(d * Math.sin((k * Math.PI) / 8));
    if (area.x + dx < 0 || area.y + dy < 0 || area.x + dx + area.w > surface.w || area.y + dy + area.h > surface.h) continue;
    const src = surface.read({ ...area, x: area.x + dx, y: area.y + dy });
    const diff = [0, 0, 0], sq = [0, 0, 0];
    let n = 0, overlap = 0, inside = 0;
    const patch: number[] = [];
    for (const s of samples) {
      const i = (s.y * area.w + s.x) * 4;
      if (s.inside) {
        inside++;
        if (isPainted(area.x + s.x + dx, area.y + s.y + dy)) overlap++;
        patch.push(luma(src, i));
      } else {
        n++;
        for (let c = 0; c < 3; c++) { const e = dst[i + c]! - src[i + c]!; diff[c]! += e; sq[c]! += e * e; }
      }
    }
    if (!n) continue;
    let mismatch = 0, shade = 0;
    for (let c = 0; c < 3; c++) { mismatch += sq[c]! / n - (diff[c]! / n) ** 2; shade += (diff[c]! / n) ** 2; }
    const busy = Math.max(0, variance(patch) - ringVar);
    const score = mismatch + shade * 0.15 + busy * 2 + (inside ? overlap / inside : 0) * 20000 + d * 0.02;
    if (score < bestScore) { bestScore = score; best = [dx / surface.w, dy / surface.h]; }
  }
  return best;
}

function grow(r: Rect, by: number, bounds: { w: number; h: number }): Rect {
  const x = Math.max(0, r.x - by), y = Math.max(0, r.y - by);
  return { x, y, w: Math.min(bounds.w, r.x + r.w + by) - x, h: Math.min(bounds.h, r.y + r.h + by) - y };
}

/** Reads a rectangle that may leave the image, repeating edge pixels. */
function readClamped(surface: Surface, r: Rect): Uint8ClampedArray {
  const inner = grow({ x: Math.min(surface.w - 1, Math.max(0, r.x)), y: Math.min(surface.h - 1, Math.max(0, r.y)), w: 1, h: 1 }, 0, surface);
  inner.w = Math.max(1, Math.min(surface.w, r.x + r.w) - inner.x);
  inner.h = Math.max(1, Math.min(surface.h, r.y + r.h) - inner.y);
  const data = surface.read(inner);
  if (inner.x === r.x && inner.y === r.y && inner.w === r.w && inner.h === r.h) return data;
  const out = new Uint8ClampedArray(r.w * r.h * 4);
  for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) {
    const sx = Math.min(inner.w - 1, Math.max(0, x + r.x - inner.x)), sy = Math.min(inner.h - 1, Math.max(0, y + r.y - inner.y));
    const i = (sy * inner.w + sx) * 4, o = (y * r.w + x) * 4;
    for (let c = 0; c < 4; c++) out[o + c] = data[i + c]!;
  }
  return out;
}
