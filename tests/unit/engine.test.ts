import { describe, expect, it } from 'vitest';
import { analyse, autoAdjust, histogram } from '../../src/engine/analysis';
import { curveTable, evaluateCurve } from '../../src/engine/curves';
import { formatStamp } from '../../src/engine/filters';
import { extractPalette, hexToRgb, oklabToRgb, rgbToHex, rgbToOklab } from '../../src/engine/palette';
import { lightLeaks } from '../../src/engine/random';
import { safeName } from '../../src/io/export';
import { boxMean, guidedFilter } from '../../src/segment/guided';
import { NEUTRAL_CURVES, createEditState } from '../../src/state/defaults';
import { History } from '../../src/state/history';
import { area, labelsToSvg, traceLoops } from '../../src/vector/trace';

describe('curves', () => {
  it('leaves the picture alone when neutral', () => {
    const t = curveTable(NEUTRAL_CURVES);
    for (let i = 0; i < 256; i++) expect(t[i * 4]).toBe(i);
  });
  it('passes through its points without overshoot', () => {
    const p = [[0, 0], [0.2, 0.7], [0.3, 0.72], [1, 1]] as const, f = evaluateCurve(p);
    for (const [x, y] of p) expect(f(x)).toBeCloseTo(y);
    for (let x = 0, last = 0; x <= 1; x += 0.01) { expect(f(x)).toBeGreaterThanOrEqual(last - 1e-9); last = f(x); }
  });
});

describe('analysis', () => {
  const flat = (r: number, g: number, b: number) => new Uint8ClampedArray(400).map((_, i) => [r, g, b, 255][i % 4]!);
  it('counts every opaque pixel', () => { expect(histogram(flat(10, 20, 30)).r[10]).toBe(100); expect(histogram(new Uint8ClampedArray(400)).r[0]).toBe(0); });
  it('brightens dark photos and darkens bright ones', () => {
    expect(autoAdjust({ ...analyse(flat(20, 20, 20)), black: 0, white: 1, median: 0.12 }).exposure).toBeGreaterThan(0);
    expect(autoAdjust({ ...analyse(flat(20, 20, 20)), black: 0, white: 1, median: 0.85 }).exposure).toBeLessThan(0);
  });
});

describe('palette', () => {
  it('round-trips colours', () => { for (const c of ['#000000', '#ffffff', '#c81e64', '#1290ff']) expect(rgbToHex(oklabToRgb(rgbToOklab(hexToRgb(c))))).toBe(c); });
  it('finds distinct colours, dark to light, and the border', () => {
    const d = new Uint8ClampedArray(60 * 60 * 4);
    for (let y = 0; y < 60; y++) for (let x = 0; x < 60; x++) d.set(x > 20 && x < 40 && y > 20 && y < 40 ? [200, 20, 20, 255] : [240, 240, 240, 255], (y * 60 + x) * 4);
    const p = extractPalette(d, 60, 60, 2);
    expect(p.centres[0]![0]).toBeLessThan(p.centres[1]![0]);
    expect(p.border).toBe(1);
    for (let n = 1; n <= 8; n++) expect(extractPalette(d, 60, 60, n).colors).toHaveLength(Math.max(2, n));
  });
});

describe('vector tracing', () => {
  const map = (rows: string[]) => ({ w: rows[0]!.length, h: rows.length, labels: Uint8Array.from(rows.join('').replaceAll('.', '0'), Number) });
  it('traces outlines and holes with exact area', () => {
    const m = map(['.....', '.111.', '.1.1.', '.111.', '.....']);
    const loops = traceLoops((x, y) => m.labels[y * 5 + x] === 1, 5, 5);
    expect(loops.map(area).sort((a, b) => a - b)).toEqual([-1, 9]);
  });
  it('keeps diagonal neighbours apart', () => {
    const m = map(['10', '01']);
    expect(traceLoops((x, y) => m.labels[y * 2 + x] === 1, 2, 2)).toHaveLength(2);
  });
  it('writes one path per visible ink and no raster image', () => {
    const rows = Array.from({ length: 20 }, (_, y) => Array.from({ length: 20 }, (_, x) => (Math.hypot(x - 10, y - 10) < 6 ? '1' : '0')).join(''));
    const svg = labelsToSvg({ ...map(rows), colors: ['#111111', '#eeeeee'], hidden: -1 }, 200, 200);
    expect(svg.match(/<path/g)).toHaveLength(2);
    expect(svg).toContain('viewBox="0 0 20 20"');
    expect(svg).not.toContain('<image');
    const cut = labelsToSvg({ ...map(rows), colors: ['#111111', '#eeeeee'], hidden: 0 }, 200, 200);
    expect(cut).not.toContain('#111111');
  });
});

describe('segmentation helpers', () => {
  it('averages windows correctly at the edges', () => { expect([...boxMean(Float32Array.from([3, 0, 0, 3]), 4, 1, 1)]).toEqual([1.5, 1, 1, 1.5]); });
  it('moves a blurry mask onto an image edge', () => {
    const w = 60, guide = new Float32Array(w * w), mask = new Float32Array(w * w);
    for (let i = 0; i < w * w; i++) { const x = i % w; guide[i] = x < 30 ? 0.2 : 0.8; mask[i] = Math.min(1, Math.max(0, (x - 20) / 20)); }
    const out = guidedFilter(guide, mask, w, w, 12, 1e-4);
    expect(out[30 * w + 31]! - out[30 * w + 28]!).toBeGreaterThan(0.4);
  });
});

describe('history', () => {
  const base = createEditState(1);
  const withExposure = (e: number) => ({ ...base, adjust: { ...base.adjust, exposure: e } });
  it('records a gesture as one step', () => {
    const h = new History(base);
    for (const v of [1, 2, 3]) h.preview(withExposure(v));
    h.commit('Exposure');
    expect(h.list.map((e) => e.label)).toEqual(['Original', 'Exposure']);
    h.undo();
    expect(h.state).toBe(base);
    h.redo();
    expect(h.state.adjust.exposure).toBe(3);
  });
  it('drops the redo branch after a new edit, and cancels previews on undo', () => {
    const h = new History(base);
    h.commit('A', withExposure(1));
    h.commit('B', withExposure(2));
    h.undo();
    h.commit('C', withExposure(5));
    expect(h.list.map((e) => e.label)).toEqual(['Original', 'A', 'C']);
    h.preview(withExposure(9));
    h.undo();
    expect(h.state.adjust.exposure).toBe(5);
  });
  it('stays bounded but keeps the original', () => {
    const h = new History(base);
    for (let i = 0; i < 300; i++) h.commit(`${i}`, withExposure(i));
    expect(h.list).toHaveLength(200);
    expect(h.list[0]!.state).toBe(base);
    expect(h.state.adjust.exposure).toBe(299);
  });
});

describe('misc', () => {
  it('formats date stamps', () => { expect(formatStamp('1998-07-04')).toBe("'98 7 4"); expect(formatStamp('')).toBe(''); });
  it('repeats light leaks for a seed', () => { expect(lightLeaks(9)).toEqual(lightLeaks(9)); expect(lightLeaks(9)).not.toEqual(lightLeaks(10)); });
  it('cleans file names', () => { expect(safeName('a/b:c?.x')).toBe('a-b-c-.x'); expect(safeName('  ')).toBe('photo'); });
});
