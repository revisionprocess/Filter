import type { Adjust } from '../state/types';

export interface PhotoStats {
  /** Luminance that only 0.4% of pixels fall below / rise above, 0..1. */
  black: number;
  white: number;
  mean: number;
  median: number;
  /** Mean red and blue relative to green in midtones. */
  warmth: number;
  tint: number;
  /** Mean HSV-like saturation. */
  saturation: number;
}

export interface Histogram { r: Uint32Array; g: Uint32Array; b: Uint32Array; y: Uint32Array }

export function histogram(data: Uint8ClampedArray): Histogram {
  const h: Histogram = { r: new Uint32Array(256), g: new Uint32Array(256), b: new Uint32Array(256), y: new Uint32Array(256) };
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3]! < 8) continue;
    const r = data[i]!, g = data[i + 1]!, b = data[i + 2]!;
    h.r[r]!++; h.g[g]!++; h.b[b]!++;
    h.y[Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b)]!++;
  }
  return h;
}

function percentile(bins: Uint32Array, p: number): number {
  const total = bins.reduce((a, b) => a + b, 0);
  let n = 0;
  for (let i = 0; i < 256; i++) { n += bins[i]!; if (n > total * p) return i / 255; }
  return 1;
}

export function analyse(data: Uint8ClampedArray): PhotoStats {
  const { y } = histogram(data);
  let n = 0, sum = 0, sat = 0, mid = 0, rg = 0, bg = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3]! < 8) continue;
    const r = data[i]!, g = data[i + 1]!, b = data[i + 2]!;
    const l = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255, max = Math.max(r, g, b);
    n++;
    sum += l;
    const s = max ? (max - Math.min(r, g, b)) / max : 0;
    sat += s;
    // Near-neutral midtones say the most about the colour of the light.
    if (l > 0.2 && l < 0.85 && s < 0.35) { mid++; rg += Math.log((r + 1) / (g + 1)); bg += Math.log((b + 1) / (g + 1)); }
  }
  if (!n) return { black: 0, white: 1, mean: 0.5, median: 0.5, warmth: 0, tint: 0, saturation: 0 };
  const enough = mid > n * 0.05 ? 1 / mid : 0;
  return {
    black: percentile(y, 0.004), white: percentile(y, 0.996), mean: sum / n, median: percentile(y, 0.5),
    warmth: (rg - bg) * enough / 2, tint: (rg + bg) * enough / 2, saturation: sat / n,
  };
}

const clamp = (v: number, lo: number, hi: number) => Math.round(Math.min(hi, Math.max(lo, v)));

/** One-tap correction expressed as ordinary, editable slider values. */
export function autoAdjust(s: PhotoStats): Partial<Adjust> {
  const range = Math.max(0.2, s.white - s.black);
  const mid = (s.median - s.black) / range;
  return {
    exposure: clamp((0.46 - mid) * 55, -22, 32),
    blacks: clamp((-s.black / 0.18) * 80, -60, 0),
    whites: clamp(((1 - s.white) / 0.22) * 80, 0, 70),
    contrast: clamp((0.78 - range) * 40 + 10, 0, 28),
    shadows: clamp((0.42 - mid) * 90 + 8, 0, 45),
    highlights: clamp((mid - 0.5) * -90 - 8, -45, 0),
    vibrance: clamp((0.42 - s.saturation) * 70, 0, 30),
    temperature: clamp(-s.warmth * 45, -18, 18),
    tint: clamp(-s.tint * 45, -12, 12),
  };
}
