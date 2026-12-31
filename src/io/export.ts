import type { EditState } from '../state/types';
import { outputSize } from '../engine/geometry';
import type { Size } from '../engine/geometry';
import { GpuMemoryError } from '../engine/gl';
import type { Tex } from '../engine/gl';
import type { Photo } from '../engine/photo';
import { readParams } from '../engine/filters';
import { rgbToHex } from '../engine/palette';
import type { Renderer } from '../engine/renderer';
import { applyRetouch } from '../retouch/ops';
import type { Surface } from '../retouch/ops';
import { decode, dropCanvas, makeCanvas, release, scaled, sizeOf } from './image';

export type ExportFormat = 'jpeg' | 'png' | 'webp' | 'svg';
export interface ExportOptions { format: ExportFormat; quality: number; size: Size }
export interface ExportResult { blob: Blob; size: Size; reduced: boolean }
export type OnProgress = (label: string, value: number | null) => void;

/** Lets the browser paint progress between heavy steps. */
const breathe = () => new Promise<void>((r) => setTimeout(r));

/** Whether a canvas really has pixels; oversized ones silently stay empty. */
function works(ctx: CanvasRenderingContext2D): boolean {
  try {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, 1, 1);
    const ok = ctx.getImageData(0, 0, 1, 1).data[3] === 255;
    ctx.clearRect(0, 0, 1, 1);
    return ok;
  } catch { return false; }
}

function largeCanvas(w: number, h: number): ReturnType<typeof makeCanvas> {
  let c: ReturnType<typeof makeCanvas>;
  try { c = makeCanvas(w, h); } catch { throw new GpuMemoryError(); }
  if (!works(c.ctx)) { dropCanvas(c.canvas); throw new GpuMemoryError(); }
  return c;
}

class CanvasSurface implements Surface {
  constructor(private readonly ctx: CanvasRenderingContext2D, readonly w: number, readonly h: number) {}
  read(r: { x: number; y: number; w: number; h: number }) { return this.ctx.getImageData(r.x, r.y, r.w, r.h).data; }
  write(r: { x: number; y: number; w: number; h: number }, data: Uint8ClampedArray) {
    this.ctx.putImageData(new ImageData(new Uint8ClampedArray(data), r.w, r.h), r.x, r.y);
  }
}

/** Loads the original at up to `limit` px and applies retouching at that size. */
async function fullSource(photo: Photo, state: EditState, renderer: Renderer, limit: number, wanted: number, onProgress: OnProgress): Promise<Tex> {
  onProgress('Reading original', null);
  const image = await decode(photo.file);
  let canvas: HTMLCanvasElement | null = null;
  try {
    const { w, h } = sizeOf(image);
    const k = Math.min(1, limit / Math.max(w, h));
    const minify = wanted < 0.67;
    if (k === 1 && !state.retouch.length) return renderer.gpu.upload(image, 'byte', minify);
    canvas = scaled(image, Math.round(w * k), Math.round(h * k));
    const ctx = canvas.getContext('2d')!;
    const surface = new CanvasSurface(ctx, canvas.width, canvas.height);
    for (const [i, op] of state.retouch.entries()) {
      onProgress('Retouching', i / state.retouch.length);
      await breathe();
      applyRetouch(surface, op);
    }
    return renderer.gpu.upload(canvas, 'byte', minify);
  } finally {
    release(image);
    if (canvas) dropCanvas(canvas);
  }
}

/** Renders the finished photo from the original file. */
export async function renderFull(photo: Photo, state: EditState, renderer: Renderer, size: Size, onProgress: OnProgress): Promise<{ canvas: HTMLCanvasElement; reduced: boolean }> {
  const { gpu } = renderer;
  let k = Math.min(1, gpu.maxSize / Math.max(size.w, size.h));
  for (let attempt = 0; ; attempt++) {
    const w = Math.max(1, Math.round(size.w * k)), h = Math.max(1, Math.round(size.h * k));
    let source: Tex | null = null, out: Tex | null = null;
    try {
      const { canvas, ctx } = largeCanvas(w, h);
      const natural = outputSize(photo.size, { ...state.transform, resize: null });
      source = await fullSource(photo, state, renderer, attempt ? Math.min(gpu.maxSize, Math.max(w, h) * 1.5) : gpu.maxSize, Math.max(w / natural.w, h / natural.h), onProgress);
      onProgress('Rendering', null);
      await breathe();
      out = renderer.render(photo.job(state, 0, { exact: { w, h }, source }), 'byte');
      gpu.destroy(source);
      source = null;
      gpu.trim();
      const STRIP = 512;
      for (let y = 0; y < h; y += STRIP) {
        const rows = Math.min(STRIP, h - y);
        ctx.putImageData(new ImageData(gpu.read(out, y, rows), w, rows), 0, y);
        onProgress('Rendering', (y + rows) / h);
        if (y % (STRIP * 4) === 0) await breathe();
      }
      if (gpu.gl.isContextLost()) throw new Error('The graphics processor ran out of memory. Try a smaller export size.');
      return { canvas, reduced: k < 1 };
    } catch (e) {
      if (!(e instanceof GpuMemoryError) || attempt >= 4) throw e;
      k *= 0.75;
    } finally {
      if (source) gpu.destroy(source);
      if (out) gpu.release(out);
      gpu.trim();
    }
  }
}

function encode(canvas: HTMLCanvasElement, format: Exclude<ExportFormat, 'svg'>, quality: number): Promise<Blob> {
  if (format === 'jpeg') {
    // JPG has no transparency; empty areas become white paper.
    const ctx = canvas.getContext('2d')!;
    ctx.globalCompositeOperation = 'destination-over';
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.globalCompositeOperation = 'source-over';
  }
  const type = `image/${format}`;
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => {
      if (b && b.type === type) resolve(b);
      else reject(new Error(b ? `This browser cannot write ${format.toUpperCase()} files.` : 'The photo is too large for this browser to encode. Try a smaller export size.'));
    }, type, format === 'png' ? undefined : quality / 100);
  });
}

export async function exportPhoto(photo: Photo, state: EditState, renderer: Renderer, o: ExportOptions, onProgress: OnProgress): Promise<ExportResult> {
  if (o.format === 'svg') return { blob: await exportSvg(photo, state, renderer, o.size, onProgress), size: o.size, reduced: false };
  const { canvas, reduced } = await renderFull(photo, state, renderer, o.size, onProgress);
  const size = { w: canvas.width, h: canvas.height };
  onProgress('Encoding', null);
  await breathe();
  try { return { blob: await encode(canvas, o.format, o.quality), size, reduced }; } finally { dropCanvas(canvas); }
}

/** Vector export exists only for the poster filter, whose regions are flat. */
export function svgAvailable(state: EditState): { ok: boolean; why: string } {
  const f = state.filter;
  if (f.id !== 'poster') return { ok: false, why: 'SVG is available with the POSTER filter' };
  if (readParams(f).get<number>('dither') > 0) return { ok: false, why: 'Turn off Dither to export SVG' };
  if (f.intensity < 100 || state.filterScope !== 'all') return { ok: false, why: 'SVG needs POSTER at 100% on the whole photo' };
  return { ok: true, why: '' };
}

function exportSvg(photo: Photo, state: EditState, renderer: Renderer, size: Size, onProgress: OnProgress): Promise<Blob> {
  onProgress('Tracing outlines', null);
  // Lens and film effects are continuous tone and cannot be flat shapes.
  const flat: EditState = { ...state, effects: Object.fromEntries(Object.keys(state.effects).map((k) => [k, 0])) as unknown as EditState['effects'] };
  const map = renderer.posterLabels(photo.job(flat, 1600));
  const worker = new Worker(new URL('../vector/worker.ts', import.meta.url), { type: 'module' });
  return new Promise<Blob>((resolve, reject) => {
    worker.onerror = () => reject(new Error('The outlines could not be traced.'));
    worker.onmessage = (e: MessageEvent<string>) => {
      let svg = e.data;
      if (state.background.mode === 'color' && state.selection) {
        svg = svg.replace('\n', `\n<rect width="100%" height="100%" fill="${state.background.color}"/>\n`);
      }
      resolve(new Blob([svg], { type: 'image/svg+xml' }));
    };
    worker.postMessage({ map: { ...map, colors: map.colors.map(rgbToHex) }, width: size.w, height: size.h });
  }).finally(() => worker.terminate());
}

/**
 * Predicts the file size by encoding a small render and scaling up. Detail per
 * pixel drops as photos get larger, hence the exponent.
 */
export async function estimateSize(photo: Photo, state: EditState, renderer: Renderer, o: ExportOptions): Promise<number> {
  if (o.format === 'svg') return (await exportSvg(photo, state, renderer, o.size, () => {})).size;
  const long = Math.min(Math.max(o.size.w, o.size.h), 1400);
  const k = long / Math.max(o.size.w, o.size.h);
  const exact = { w: Math.max(1, Math.round(o.size.w * k)), h: Math.max(1, Math.round(o.size.h * k)) };
  const out = renderer.render(photo.job(state, 0, { exact }), 'byte');
  const { canvas, ctx } = makeCanvas(exact.w, exact.h);
  ctx.putImageData(new ImageData(renderer.gpu.read(out), exact.w, exact.h), 0, 0);
  renderer.gpu.release(out);
  try {
    const blob = await encode(canvas, o.format, o.quality);
    return blob.size * (1 / k ** 2) ** (o.format === 'png' ? 0.9 : 0.82);
  } finally { dropCanvas(canvas); }
}

/** WebP encoding is missing in some browsers; they fall back to PNG silently. */
export function supportsWebp(): Promise<boolean> {
  const c = document.createElement('canvas');
  c.width = c.height = 1;
  return new Promise((r) => c.toBlob((b) => r(b?.type === 'image/webp'), 'image/webp'));
}

export function safeName(name: string): string {
  return name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/^\.+/, '').trim().slice(0, 120) || 'photo';
}

export function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
