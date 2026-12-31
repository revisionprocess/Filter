/** Palette extraction for the poster filter. */

export type Lab = readonly [number, number, number];
export type Rgb = readonly [number, number, number];

const toLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const toSrgb = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

export function rgbToOklab([r, g, b]: Rgb): Lab {
  const R = toLinear(r), G = toLinear(g), B = toLinear(b);
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}

export function oklabToRgb([L, a, b]: Lab): Rgb {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s]
    .map((v) => Math.min(1, Math.max(0, toSrgb(Math.max(0, v))))) as unknown as Rgb;
}

export const hexToRgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as unknown as Rgb;
export const rgbToHex = (c: Rgb): string => `#${c.map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('')}`;

export interface Palette {
  /** Cluster centres, dark to light. */
  centres: Lab[];
  colors: Rgb[];
  /** Index of the colour that dominates the photo's border. */
  border: number;
}

const distance = (a: Lab, b: Lab) => (a[0] - b[0]) ** 2 + 1.6 * ((a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2);

/** Deterministic k-means in OKLab, so the same photo always gives the same inks. */
export function extractPalette(data: Uint8ClampedArray, w: number, h: number, count: number): Palette {
  // One ink still needs paper to print on.
  const k = Math.max(2, count);
  const px: Lab[] = [];
  const edge: Lab[] = [];
  const step = Math.max(1, Math.floor(Math.sqrt((w * h) / 9000)));
  for (let y = 0; y < h; y += step) for (let x = 0; x < w; x += step) {
    const i = (y * w + x) * 4;
    if (data[i + 3]! < 128) continue;
    const c = rgbToOklab([data[i]! / 255, data[i + 1]! / 255, data[i + 2]! / 255]);
    px.push(c);
    if (x < step * 2 || y < step * 2 || x >= w - step * 2 || y >= h - step * 2) edge.push(c);
  }
  if (!px.length) px.push([0, 0, 0], [1, 0, 0]);

  // Farthest-point seeding, softened by population through the k-means steps.
  const mean = [0, 1, 2].map((c) => px.reduce((a, p) => a + p[c]!, 0) / px.length) as unknown as Lab;
  const dist = px.map((p) => distance(p, mean));
  let centres: Lab[] = [];
  while (centres.length < k) {
    let best = 0;
    for (let i = 1; i < px.length; i++) if (dist[i]! > dist[best]!) best = i;
    const c = px[best]!;
    if (centres.length === 0) px.forEach((p, i) => { dist[i] = distance(p, c); });
    else px.forEach((p, i) => { dist[i] = Math.min(dist[i]!, distance(p, c)); });
    centres.push(c);
  }
  const nearest = (p: Lab) => {
    let n = 0, d = Infinity;
    centres.forEach((c, i) => { const q = distance(p, c); if (q < d) { d = q; n = i; } });
    return n;
  };
  for (let it = 0; it < 14; it++) {
    const sum = centres.map(() => [0, 0, 0, 0]);
    for (const p of px) { const s = sum[nearest(p)]!; s[0]! += p[0]; s[1]! += p[1]; s[2]! += p[2]; s[3]!++; }
    centres = sum.map((s, i) => (s[3] ? [s[0]! / s[3]!, s[1]! / s[3]!, s[2]! / s[3]!] : centres[i]!) as Lab);
  }
  centres.sort((a, b) => a[0] - b[0]);
  const votes = centres.map(() => 0);
  for (const p of edge) votes[nearest(p)]!++;
  // Averages look muddy as flat inks; give them back some chroma.
  const colors = centres.map((c) => oklabToRgb([c[0], c[1] * 1.18, c[2] * 1.18]));
  if (count === 1) colors[1] = [1, 1, 1];
  return { centres, colors, border: count === 1 ? 1 : votes.indexOf(Math.max(...votes)) };
}
