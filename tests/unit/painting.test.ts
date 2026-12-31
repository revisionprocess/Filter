import { describe, expect, it } from 'vitest';
import { MaskRaster } from '../../src/engine/mask-raster';
import { ArraySurface, applyRetouch, chooseHealOffset, RetouchPainter } from '../../src/retouch/ops';
import { dabProfile, fillPolygon } from '../../src/retouch/stroke';
import { EMPTY_MASK } from '../../src/state/defaults';
import { seededRandom } from '../../src/engine/random';
import type { MaskStroke, RetouchOp } from '../../src/state/types';

const W = 200, H = 120;
const stroke = (points: number[], extra: Partial<MaskStroke> = {}): MaskStroke => ({ kind: 'brush', mode: 'add', size: 0.1, hardness: 1, opacity: 1, flow: 1, points, ...extra });
const none = new Map();
const image = (f: (x: number, y: number) => number[], w = W, h = H) => {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d.set([...f(x, y), 255], (y * w + x) * 4);
  return new ArraySurface(w, h, d);
};
const px = (s: ArraySurface, x: number, y: number) => [...s.data.slice((y * s.w + x) * 4, (y * s.w + x) * 4 + 3)];

describe('masks', () => {
  it('paints where the brush is and nowhere else', () => {
    const r = new MaskRaster(W, H);
    r.update({ ...EMPTY_MASK, strokes: [stroke([0.5, 0.5])] }, none);
    expect(r.data[60 * W + 100]).toBe(255);
    expect(r.data[60 * W + 108]).toBe(255);
    expect(r.data[60 * W + 112]).toBe(0);
  });
  it('caps a stroke at its opacity however often it overlaps', () => {
    const r = new MaskRaster(W, H);
    r.update({ ...EMPTY_MASK, strokes: [stroke([0.3, 0.5, 0.7, 0.5, 0.3, 0.5, 0.7, 0.5], { opacity: 0.5 })] }, none);
    expect(Math.max(...r.data)).toBe(128);
  });
  it('gives the same result painted live, replayed, or after undo', () => {
    const a = new MaskRaster(W, H), b = new MaskRaster(W, H);
    const s1 = stroke([0.2, 0.2, 0.5, 0.6, 0.8, 0.3], { hardness: 0.3, flow: 0.4 }), s2 = stroke([0.4, 0.4, 0.6, 0.4], { mode: 'erase', opacity: 0.7, hardness: 0 });
    for (const n of [2, 4, 6]) a.update({ ...EMPTY_MASK, strokes: [{ ...s1, points: s1.points.slice(0, n) }] }, none);
    a.update({ ...EMPTY_MASK, strokes: [s1, s2] }, none);
    a.update({ ...EMPTY_MASK, strokes: [s1] }, none);
    a.update({ ...EMPTY_MASK, strokes: [s1, s2] }, none);
    b.update({ ...EMPTY_MASK, strokes: [s1, s2] }, none);
    expect(a.data).toEqual(b.data);
  });
  it('inverts exactly when strokes swap mode', () => {
    const a = new MaskRaster(W, H), b = new MaskRaster(W, H);
    const s = stroke([0.2, 0.2, 0.5, 0.6], { hardness: 0.2, opacity: 0.8 });
    a.update({ ...EMPTY_MASK, strokes: [s] }, none);
    b.update({ ...EMPTY_MASK, invert: true, strokes: [{ ...s, mode: 'erase' }] }, none);
    a.data.forEach((v, i) => { if (Math.abs(v + b.data[i]! - 255) > 1) throw new Error(`pixel ${i}`); });
  });
  it('fills lassos with antialiased edges', () => {
    const p = fillPolygon([0.1, 0.1, 0.6, 0.1, 0.6, 0.6, 0.1, 0.6], 100, 100)!;
    expect(p.data.reduce((a, b) => a + b, 0)).toBeCloseTo(2500, -1);
  });
  it('has a monotone brush falloff', () => {
    for (let d = 0, last = 1; d < 20; d++) { const v = dabProfile(d, 20, 0.3); expect(v).toBeLessThanOrEqual(last); last = v; }
  });
});

describe('retouching', () => {
  const op = (o: Partial<RetouchOp>): RetouchOp => ({ tool: 'clone', size: 0.1, hardness: 1, opacity: 1, flow: 1, points: [0.7, 0.5], ...o });
  it('clones the exact source pixels', () => {
    const s = image((x, y) => [x, y, (x * 7 + y * 3) % 256]);
    const want = px(s, 60, 60);
    applyRetouch(s, op({ offset: [-0.4, 0] }));
    expect(px(s, 140, 60)).toEqual(want);
    expect(px(s, 60, 60)).toEqual(want);
    expect(px(s, 155, 60)).toEqual([155, 60, (155 * 7 + 180) % 256]);
  });
  it('samples the picture as it was before the stroke', () => {
    const s = image((x) => [x, 0, 0]);
    // Source and destination overlap along the path; nothing may repeat.
    applyRetouch(s, op({ points: [0.4, 0.5, 0.7, 0.5], offset: [-0.1, 0] }));
    expect(px(s, 120, 60)[0]).toBe(100);
  });
  it('is identical painted live and replayed', () => {
    for (const tool of ['clone', 'dodge', 'burn', 'blur', 'sharpen'] as const) {
      const make = () => image((x, y) => [(x * 13) % 256, (y * 29) % 256, (x * y) % 256]);
      const a = make(), b = make();
      const o = op({ tool, offset: [-0.2, 0.1], points: [0.4, 0.4, 0.5, 0.5, 0.6, 0.4], hardness: 0.4, flow: 0.5 });
      const p = new RetouchPainter(a, o, true);
      for (const n of [2, 4, 6]) p.extend(o.points.slice(0, n));
      p.finish();
      applyRetouch(b, o);
      expect(a.data, tool).toEqual(b.data);
    }
  });
  it('dodges, burns, blurs and sharpens in the right direction', () => {
    const edge = () => image((x) => { const v = x < 140 ? 90 : 160; return [v, v, v]; });
    const run = (tool: RetouchOp['tool'], size = 0.2) => { const s = edge(); applyRetouch(s, op({ tool, size })); return s; };
    expect(px(run('dodge'), 135, 60)[0]).toBeGreaterThan(90);
    expect(px(run('burn'), 135, 60)[0]).toBeLessThan(90);
    expect(px(run('blur'), 139, 60)[0]).toBeGreaterThan(90);
    expect(px(run('sharpen'), 139, 60)[0]).toBeLessThan(90);
  });

  /** Textured surface under a strong light gradient, with a dark blemish. */
  const skin = (blemish: boolean, w = 400, h = 300) => {
    const r = seededRandom(5);
    const noise = Array.from({ length: w * h }, () => (r() - 0.5) * 16);
    return image((x, y) => {
      const spot = blemish && Math.hypot(x - 200, y - 150) < 9 ? -70 : 0;
      const v = 80 + (x / w) * 120 + noise[y * w + x]! + spot;
      return [v + 20, v, v - 15];
    }, w, h);
  };
  const mean = (s: ArraySurface, r = 7) => {
    let sum = 0, sq = 0, n = 0;
    for (let y = 150 - r; y <= 150 + r; y++) for (let x = 200 - r; x <= 200 + r; x++) { const v = px(s, x, y)[1]!; sum += v; sq += v * v; n++; }
    return { mean: sum / n, dev: Math.sqrt(sq / n - (sum / n) ** 2) };
  };
  it('heals: removes the blemish, matches the light, keeps the texture', () => {
    const s = skin(true), clean = mean(skin(false));
    const o = op({ tool: 'spot', size: 0.07, hardness: 0.6, points: [0.5, 0.5] });
    const offset = chooseHealOffset(s, o)!;
    expect(offset).toBeDefined();
    applyRetouch(s, { ...o, offset });
    const healed = mean(s);
    expect(Math.abs(healed.mean - clean.mean)).toBeLessThan(5);
    expect(healed.dev).toBeGreaterThan(clean.dev * 0.6);
  });
  it('differs from cloning, which copies the wrong light', () => {
    const offset: [number, number] = [0.25, 0];
    const cloned = skin(true), healed = skin(true), clean = mean(skin(false)).mean;
    const o = op({ size: 0.07, points: [0.5, 0.5], offset });
    applyRetouch(cloned, o);
    applyRetouch(healed, { ...o, tool: 'heal' });
    expect(mean(cloned).mean - clean).toBeGreaterThan(20);
    expect(Math.abs(mean(healed).mean - clean)).toBeLessThan(5);
  });
  it('falls back to smooth interpolation when no source fits', () => {
    const s = image((x) => [x, x, x], 40, 40);
    applyRetouch(s, op({ tool: 'heal', size: 0.5, points: [0.5, 0.5] }));
    expect(Math.abs(px(s, 20, 20)[0]! - 20)).toBeLessThan(6);
  });
});
