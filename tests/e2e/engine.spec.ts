import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import type { EditState } from '../../src/state/types';

const fixture = (name: string) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url)).toString('base64');

/** Loads engine modules in the page and opens a photo with them. */
async function engine(page: Page, name: string, scaleTo?: number): Promise<void> {
  // An empty page on the dev server: modules load, the app does not start.
  await page.route('**/blank', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Engine</title>' }));
  await page.goto('http://localhost:4174/blank');
  await page.evaluate(async ([data, scale]) => {
    const load = (p: string) => import(/* @vite-ignore */ p);
    const [{ Photo }, { Renderer }, filters, defaults, exporter] = await Promise.all(
      ['engine/photo', 'engine/renderer', 'engine/filters', 'state/defaults', 'io/export'].map((m) => load(`/src/${m}.ts`)));
    let blob: Blob = new Blob([Uint8Array.from(atob(data as string), (c) => c.charCodeAt(0))]);
    if (scale) {
      const b = await createImageBitmap(blob), k = (scale as number) / Math.max(b.width, b.height);
      const c = new OffscreenCanvas(Math.round(b.width * k), Math.round(b.height * k));
      c.getContext('2d')!.drawImage(b, 0, 0, c.width, c.height);
      blob = await c.convertToBlob();
    }
    const gl = document.createElement('canvas').getContext('webgl2')!;
    const renderer = new Renderer(gl), photo = await Photo.open(blob, 'test');
    photo.attach(renderer);
    const base = defaults.createEditState(4242);
    const render = (state: unknown, long: number) => {
      const t = renderer.render(photo.job(state, long), 'byte'), data = renderer.gpu.read(t);
      renderer.gpu.release(t);
      return { w: t.w, h: t.h, data };
    };
    /** Mean absolute difference over RGBA, in 8-bit steps. */
    const diff = (a: Uint8ClampedArray, b: Uint8ClampedArray) => { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i]! - b[i]!); return s / a.length; };
    Object.assign(window, { E: { renderer, photo, base, render, diff, filters, exporter, gl } });
  }, [fixture(name), scaleTo ?? 0]);
}

declare const E: any;

test('a neutral edit reproduces the photo exactly', async ({ page }) => {
  await engine(page, 'coffee.jpg');
  expect(await page.evaluate(() => {
    const out = E.render(E.base, 4000);
    let max = 0;
    for (let i = 0; i < out.data.length; i++) max = Math.max(max, Math.abs(out.data[i] - E.photo.surface.data[i]));
    return max;
  })).toBe(0);
});

test('every filter has a distinct look, scales with intensity and is repeatable', async ({ page }) => {
  await engine(page, 'coffee.jpg');
  const r = await page.evaluate(() => {
    const original = E.render(E.base, 300).data;
    const looks: Record<string, Uint8ClampedArray> = {}, out: any[] = [];
    for (const f of E.filters.FILTERS.slice(1)) {
      const at = (intensity: number) => E.render({ ...E.base, filter: { id: f.id, intensity, params: {} } }, 300).data;
      const full = at(100);
      out.push({ id: f.id, zero: E.diff(at(0), original), half: E.diff(at(50), original), full: E.diff(full, original), again: E.diff(at(100), full), nearest: Math.min(999, ...Object.values(looks).map((l) => E.diff(l, full))) });
      looks[f.id] = full;
    }
    return { out, leaked: E.renderer.gpu.inUse, error: E.gl.getError() };
  });
  expect(r.out).toHaveLength(17);
  for (const f of r.out) {
    expect(f.zero, `${f.id} at 0%`).toBe(0);
    expect(f.full, `${f.id} at 100%`).toBeGreaterThan(2);
    expect(f.half, `${f.id} at 50%`).toBeGreaterThan(0.4);
    expect(f.half, `${f.id} at 50% against 100%`).toBeLessThan(f.full);
    expect(f.again, `${f.id} repeated`).toBe(0);
    expect(f.nearest, `${f.id} against other filters`).toBeGreaterThan(2);
  }
  expect(r.leaked).toBe(0);
  expect(r.error).toBe(0);
});

for (const half of [0, 1]) test(`every filter option changes the picture (${half + 1} of 2)`, async ({ page }) => {
  await engine(page, 'coffee.jpg');
  const dead = await page.evaluate((half) => {
    const dead: string[] = [];
    // The subject option needs something selected.
    const selection = { base: null, invert: false, feather: 0, strokes: [{ kind: 'brush', mode: 'add', size: 0.4, hardness: 1, opacity: 1, flow: 1, points: [0.4, 0.5] }] };
    for (const [i, f] of E.filters.FILTERS.entries()) for (const c of i % 2 === half ? f.controls : []) {
      const values = c.type === 'range' ? [c.min, c.max] : c.type === 'toggle' ? [true, false] : c.type === 'choice' ? c.options.map((o: string[]) => o[0]) : c.type === 'palette' ? [[], ['#00ff00']] : ['1999-01-01', '2008-08-08'];
      const [a, b] = values.map((v: unknown) => E.render({ ...E.base, selection, filter: { id: f.id, intensity: 100, params: { stamp: true, date: '2001-02-03', [c.key]: v } } }, 520).data);
      if (!(E.diff(a, b) > 0.004)) dead.push(`${f.id}.${c.key}`);
    }
    return dead;
  }, half);
  expect(dead).toEqual([]);
});

test('every adjustment and effect works in both directions', async ({ page }) => {
  await engine(page, 'coffee.jpg');
  const r = await page.evaluate(() => {
    const original = E.render(E.base, 600).data, dead: string[] = [];
    const mean = (d: Uint8ClampedArray) => { let s = 0; for (let i = 0; i < d.length; i += 4) s += d[i]! + d[i + 1]! + d[i + 2]!; return s / d.length; };
    const brighter: string[] = [];
    for (const [group, keys] of [['adjust', Object.keys(E.base.adjust)], ['effects', Object.keys(E.base.effects)]] as const) for (const k of keys) {
      const at = (v: number) => E.render({ ...E.base, [group]: { ...E.base[group], [k]: v } }, 600).data;
      const oneSided = ['sharpness', 'denoise', 'blur', 'grain', 'bloom', 'glow', 'fade', 'aberration', 'leaks'].includes(k);
      const [lo, hi] = k === 'gamma' ? [0.5, 2] : [oneSided ? 50 : -80, 80];
      const a = at(lo!), b = at(hi!);
      if (!(E.diff(a, original) > 0.05 && E.diff(b, original) > 0.05 && E.diff(a, b) > 0.03)) dead.push(k);
      if (['exposure', 'brightness', 'highlights', 'shadows', 'whites', 'blacks', 'gamma'].includes(k) && mean(b) > mean(original) && mean(a) < mean(original)) brighter.push(k);
    }
    const hsl = E.render({ ...E.base, hsl: { ...E.base.hsl, red: [0, -100, 0], orange: [0, -100, 0] } }, 600).data;
    const curve = E.render({ ...E.base, curves: { ...E.base.curves, rgb: [[0, 1], [1, 0]] } }, 600).data;
    let inverted = 0;
    for (let i = 0; i < curve.length; i++) if (i % 4 < 3) inverted = Math.max(inverted, Math.abs(255 - curve[i]! - original[i]!));
    return { dead, brighter: brighter.length, hsl: E.diff(hsl, original), inverted };
  });
  expect(r.dead).toEqual([]);
  expect(r.brighter).toBe(7);
  expect(r.hsl).toBeGreaterThan(5);
  expect(r.inverted).toBeLessThanOrEqual(1);
});

for (const [part, ids] of Object.entries({
  film: ['none', 'lux', '35mm', 'mono', 'noir', 'y2k'], motion: ['velocity', 'portrait', 'poster', 'dream', 'night'],
  tone: ['cool', 'warm', 'retro', 'sunny', 'vivid', 'cinema', 'matte'],
})) test(`exports look like the preview: ${part}`, async ({ page }) => {
  await engine(page, 'coffee.jpg', 1800);
  const worst = await page.evaluate(async (ids) => {
    const out: Record<string, number> = {};
    for (const id of ids) {
      const state = { ...E.base, filter: { id, intensity: 100, params: { stamp: true, date: '2003-05-17' } }, effects: { ...E.base.effects, vignette: 30, grain: 30, leaks: 40 }, adjust: { ...E.base.adjust, clarity: 40, shadows: 30, sharpness: 30 } };
      const preview = E.render(state, 600);
      const { canvas } = await E.exporter.renderFull(E.photo, state, E.renderer, { w: 1800, h: 1200 }, () => {});
      // Compare after averaging both to the same size, below grain scale.
      const small = (draw: (c: OffscreenCanvasRenderingContext2D) => void) => { const c = new OffscreenCanvas(150, 100), x = c.getContext('2d')!; x.imageSmoothingQuality = 'high'; draw(x); return x.getImageData(0, 0, 150, 100).data; };
      const half = (src: CanvasImageSource, w: number, h: number): CanvasImageSource => { let s = src; while (w > 300) { w /= 2; h /= 2; const c = new OffscreenCanvas(w, h); c.getContext('2d')!.drawImage(s, 0, 0, w, h); s = c; } return s; };
      const p = new OffscreenCanvas(preview.w, preview.h);
      p.getContext('2d')!.putImageData(new ImageData(preview.data, preview.w, preview.h), 0, 0);
      out[id] = E.diff(small((c) => c.drawImage(half(p, 600, 400), 0, 0, 150, 100)), small((c) => c.drawImage(half(canvas, 1800, 1200), 0, 0, 150, 100)));
    }
    return out;
  }, ids);
  for (const [id, d] of Object.entries(worst)) expect(d, id).toBeLessThan(2.5);
});

test('masks stay on their subject through crop, rotation, flips and straightening', async ({ page }) => {
  await engine(page, 'coffee.jpg');
  const errors = await page.evaluate(async () => {
    const g = await import(/* @vite-ignore */ '/src/engine/geometry.ts' as string);
    const at = [0.45, 0.55];
    const mask = { base: null, invert: false, feather: 0, strokes: [{ kind: 'brush', mode: 'add', size: 0.08, hardness: 1, opacity: 1, flow: 1, points: at }] };
    const size = E.photo.size, errors: number[] = [];
    for (const t of [
      {}, { quarter: 1 }, { quarter: 2, flipH: true }, { quarter: 3, flipV: true, angle: 9, crop: { x: 0.25, y: 0.2, w: 0.5, h: 0.6 } },
      { angle: -14, crop: { x: 0.2, y: 0.25, w: 0.5, h: 0.5 } }, { flipH: true, crop: { x: 0.3, y: 0.3, w: 0.5, h: 0.5 }, resize: { w: 500, h: 200 } },
    ]) {
      const transform = { ...E.base.transform, ...t };
      const plain = E.render({ ...E.base, transform }, 600);
      const lit = E.render({ ...E.base, transform, masks: [{ id: 'a', name: '', enabled: true, mask, adjust: { exposure: -100 }, filter: E.base.filter }] }, 600);
      let sx = 0, sy = 0, n = 0;
      for (let i = 0; i < plain.data.length; i += 4) if (Math.abs(plain.data[i] - lit.data[i]) + Math.abs(plain.data[i + 1] - lit.data[i + 1]) > 6) { const p = i / 4; sx += p % plain.w; sy += Math.floor(p / plain.w); n++; }
      const [x, y] = g.apply(g.invert(g.outputToSource(size, transform)), at[0], at[1]);
      errors.push(n ? Math.hypot((sx / n + 0.5) - x * plain.w, (sy / n + 0.5) - y * plain.h) : 999);
    }
    return errors;
  });
  for (const e of errors) expect(e).toBeLessThan(3);
});

test('poster draws only its inks, and hides the background ink', async ({ page }) => {
  await engine(page, 'coffee.jpg');
  const r = await page.evaluate(() => [1, 2, 3, 5, 8].map((colors) => {
    const palette = ['#101010', '#ff0000', '#00ff00', '#0000ff', '#ffff00', '#00ffff', '#ff00ff', '#ffffff'].slice(0, colors);
    const f = (extra: object) => E.render({ ...E.base, filter: { id: 'poster', intensity: 100, params: { colors, palette, ...extra } } }, 600).data;
    const d = f({}), allowed = new Set([...palette, ...(colors === 1 ? ['#ffffff'] : [])]);
    let flat = 0;
    for (let i = 0; i < d.length; i += 4) if (allowed.has(`#${[d[i], d[i + 1], d[i + 2]].map((v: number) => v.toString(16).padStart(2, '0')).join('')}`)) flat++;
    const cut = f({ transparent: true });
    let clear = 0;
    for (let i = 3; i < cut.length; i += 4) if (cut[i] === 0) clear++;
    return { flat: (flat * 4) / d.length, clear: (clear * 4) / d.length };
  }));
  // The remainder is the one-pixel antialiased outline.
  for (const p of r) { expect(p.flat).toBeGreaterThan(0.85); expect(p.clear).toBeGreaterThan(0.05); }
});

test('large photos export at full size and release their memory', async ({ page }) => {
  await engine(page, 'coffee.jpg', 6000);
  const r = await page.evaluate(async () => {
    const state: EditState = { ...E.base, filter: { id: 'lux', intensity: 100, params: {} }, retouch: [{ tool: 'dodge', size: 0.05, hardness: 0.5, opacity: 1, flow: 1, points: [0.5, 0.5, 0.6, 0.6] }] };
    const { blob, size, reduced } = await E.exporter.exportPhoto(E.photo, state, E.renderer, { format: 'jpeg', quality: 90, size: { w: 6000, h: 4000 } }, () => {});
    const b = await createImageBitmap(blob);
    return { size, reduced, w: b.width, h: b.height, pooled: E.renderer.gpu.pooled, used: E.renderer.gpu.inUse, proxy: Math.max(E.photo.proxySize.w, E.photo.proxySize.h) };
  });
  expect(r).toMatchObject({ size: { w: 6000, h: 4000 }, w: 6000, h: 4000, reduced: false, pooled: 0, used: 0 });
  expect(r.proxy).toBeLessThanOrEqual(2560);
});
