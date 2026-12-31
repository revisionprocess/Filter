import type { CropRect, Transform } from '../state/types';

export type Mat3 = readonly [number, number, number, number, number, number, number, number, number];
export interface Size { w: number; h: number }

/** Row-major 3x3 multiply: the result applies `b` first, then `a`. */
function mul(a: Mat3, b: Mat3): Mat3 {
  const r: number[] = [];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    r.push(a[i * 3]! * b[j]! + a[i * 3 + 1]! * b[3 + j]! + a[i * 3 + 2]! * b[6 + j]!);
  }
  return r as unknown as Mat3;
}

export function invert(m: Mat3): Mat3 {
  const [a, b, c, d, e, f] = m;
  const det = a * e - b * d;
  return [e / det, -b / det, (b * f - c * e) / det, -d / det, a / det, (c * d - a * f) / det, 0, 0, 1];
}

export function apply(m: Mat3, x: number, y: number): [number, number] {
  return [m[0] * x + m[1] * y + m[2], m[3] * x + m[4] * y + m[5]];
}

/** Size of the photo after quarter turns, before straightening and cropping. */
export function orientedSize(src: Size, t: Pick<Transform, 'quarter'>): Size {
  return t.quarter % 2 ? { w: src.h, h: src.w } : { w: src.w, h: src.h };
}

/** Pixel size of the finished image. */
export function outputSize(src: Size, t: Transform): Size {
  if (t.resize) return { ...t.resize };
  const o = orientedSize(src, t);
  return { w: Math.max(1, Math.round(o.w * t.crop.w)), h: Math.max(1, Math.round(o.h * t.crop.h)) };
}

/** Maps finished-image coordinates (0..1) to source coordinates (0..1). */
export function outputToSource(src: Size, t: Transform, crop: CropRect = t.crop): Mat3 {
  const o = orientedSize(src, t);
  const a = (-t.angle * Math.PI) / 180;
  const cos = Math.cos(a), sin = Math.sin(a);
  const toFrame: Mat3 = [crop.w * o.w, 0, (crop.x - 0.5) * o.w, 0, crop.h * o.h, (crop.y - 0.5) * o.h, 0, 0, 1];
  const straighten: Mat3 = [cos, -sin, 0, sin, cos, 0, 0, 0, 1];
  const flip: Mat3 = [t.flipH ? -1 : 1, 0, 0, 0, t.flipV ? -1 : 1, 0, 0, 0, 1];
  const turns: Mat3[] = [
    [1, 0, 0, 0, 1, 0, 0, 0, 1],
    [0, 1, 0, -1, 0, 0, 0, 0, 1],
    [-1, 0, 0, 0, -1, 0, 0, 0, 1],
    [0, -1, 0, 1, 0, 0, 0, 0, 1],
  ];
  const toUnit: Mat3 = [1 / src.w, 0, 0.5, 0, 1 / src.h, 0.5, 0, 0, 1];
  return mul(toUnit, mul(turns[((t.quarter % 4) + 4) % 4]!, mul(flip, mul(straighten, toFrame))));
}

/** Frame rectangle that contains the whole straightened photo, for the crop view. */
export function boundingFrame(src: Size, t: Transform): CropRect {
  const o = orientedSize(src, t);
  const a = Math.abs((t.angle * Math.PI) / 180);
  const w = (o.w * Math.cos(a) + o.h * Math.sin(a)) / o.w;
  const h = (o.w * Math.sin(a) + o.h * Math.cos(a)) / o.h;
  return { x: (1 - w) / 2, y: (1 - h) / 2, w, h };
}

/** True when every corner of the crop lies on the photo. */
export function cropIsInside(src: Size, t: Transform, crop: CropRect): boolean {
  const m = outputToSource(src, t, crop);
  const e = 1e-6;
  return [[0, 0], [1, 0], [0, 1], [1, 1]].every(([x, y]) => {
    const [u, v] = apply(m, x!, y!);
    return u >= -e && v >= -e && u <= 1 + e && v <= 1 + e;
  });
}

/**
 * Nearest usable crop to the requested one: keeps its shape, moves its centre
 * onto the photo if necessary, and shrinks it until no corner is empty.
 */
export function fitCrop(src: Size, t: Transform, crop: CropRect): CropRect {
  if (cropIsInside(src, t, crop)) return crop;
  let cx = crop.x + crop.w / 2, cy = crop.y + crop.h / 2;
  const at = (k: number, x = cx, y = cy): CropRect => ({ x: x - (crop.w * k) / 2, y: y - (crop.h * k) / 2, w: crop.w * k, h: crop.h * k });
  if (!cropIsInside(src, t, at(0.02))) {
    // Slide the centre towards the middle of the photo until a crop fits there.
    let lo = 0, hi = 1;
    for (let i = 0; i < 20; i++) {
      const k = (lo + hi) / 2;
      if (cropIsInside(src, t, at(0.02, cx + (0.5 - cx) * k, cy + (0.5 - cy) * k))) hi = k; else lo = k;
    }
    cx += (0.5 - cx) * hi;
    cy += (0.5 - cy) * hi;
  }
  let lo = 0.02, hi = 1;
  for (let i = 0; i < 24; i++) {
    const k = (lo + hi) / 2;
    if (cropIsInside(src, t, at(k))) lo = k; else hi = k;
  }
  return at(lo);
}

/** Largest centred crop with the given pixel aspect ratio. */
export function aspectCrop(src: Size, t: Transform, aspect: number): CropRect {
  const o = orientedSize(src, t);
  let w = 1, h = o.w / aspect / o.h;
  if (h > 1) { w /= h; h = 1; }
  return fitCrop(src, t, { x: (1 - w) / 2, y: (1 - h) / 2, w, h });
}

/** Quarter turn of the finished image, carrying the crop along. */
export function rotateQuarter(t: Transform, dir: 1 | -1): Transform {
  const { x, y, w, h } = t.crop;
  const crop = dir === 1 ? { x: 1 - y - h, y: x, w: h, h: w } : { x: y, y: 1 - x - w, w: h, h: w };
  return {
    ...t,
    // Flips act in the turned frame, so the axes swap along with it.
    quarter: (t.quarter + dir + 4) % 4,
    flipH: t.flipV,
    flipV: t.flipH,
    crop,
    resize: t.resize ? { w: t.resize.h, h: t.resize.w } : null,
  };
}

/** Mirrors the finished image, carrying the crop and straighten angle along. */
export function flip(t: Transform, axis: 'h' | 'v'): Transform {
  const c = t.crop;
  return axis === 'h'
    ? { ...t, flipH: !t.flipH, angle: -t.angle || 0, crop: { ...c, x: 1 - c.x - c.w } }
    : { ...t, flipV: !t.flipV, angle: -t.angle || 0, crop: { ...c, y: 1 - c.y - c.h } };
}
