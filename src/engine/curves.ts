import type { CurvePoint, Curves } from '../state/types';

/** Monotone cubic interpolation: passes through every point, never overshoots. */
export function evaluateCurve(points: readonly CurvePoint[]): (x: number) => number {
  const p = [...points].sort((a, b) => a[0] - b[0]);
  const n = p.length;
  if (n === 0) return (x) => x;
  if (n === 1) return () => p[0]![1];
  const slope: number[] = [];
  for (let i = 0; i < n - 1; i++) slope.push((p[i + 1]![1] - p[i]![1]) / Math.max(1e-6, p[i + 1]![0] - p[i]![0]));
  const m = p.map((_, i) => {
    if (i === 0) return slope[0]!;
    if (i === n - 1) return slope[n - 2]!;
    const a = slope[i - 1]!, b = slope[i]!;
    return a * b <= 0 ? 0 : (2 * a * b) / (a + b);
  });
  return (x) => {
    if (x <= p[0]![0]) return p[0]![1];
    if (x >= p[n - 1]![0]) return p[n - 1]![1];
    let i = 0;
    while (x > p[i + 1]![0]) i++;
    const h = Math.max(1e-6, p[i + 1]![0] - p[i]![0]), t = (x - p[i]![0]) / h;
    const y = (1 + 2 * t) * (1 - t) ** 2 * p[i]![1] + t * (1 - t) ** 2 * h * m[i]!
      + t * t * (3 - 2 * t) * p[i + 1]![1] + t * t * (t - 1) * h * m[i + 1]!;
    return Math.min(1, Math.max(0, y));
  };
}

const isIdentity = (c: readonly CurvePoint[]) => c.length === 2 && c.every(([x, y], i) => x === i && y === i);
export const curvesAreNeutral = (c: Curves): boolean => [c.rgb, c.r, c.g, c.b].every(isIdentity);

/** 256x1 RGBA table: channel curves followed by the master curve. */
export function curveTable(c: Curves): Uint8ClampedArray {
  const master = evaluateCurve(c.rgb), ch = [evaluateCurve(c.r), evaluateCurve(c.g), evaluateCurve(c.b)];
  const out = new Uint8ClampedArray(256 * 4);
  for (let i = 0; i < 256; i++) {
    for (let k = 0; k < 3; k++) out[i * 4 + k] = master(ch[k]!(i / 255)) * 255;
    out[i * 4 + 3] = 255;
  }
  return out;
}
