import type { Size } from '../engine/geometry';

export type Drawable = ImageBitmap | HTMLImageElement;
export class ImportError extends Error {}

export const sizeOf = (d: Drawable): Size =>
  'naturalWidth' in d ? { w: d.naturalWidth, h: d.naturalHeight } : { w: d.width, h: d.height };

/** Decodes a photo upright, honouring its EXIF orientation. */
export async function decode(file: Blob): Promise<Drawable> {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    // Some browsers decode more formats (HEIC, SVG) through <img>.
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      if (!img.naturalWidth) throw new Error('empty');
      return img;
    } catch {
      throw new ImportError('This file could not be opened as a photo. Try a JPG, PNG or WebP.');
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}

export function release(d: Drawable): void {
  if ('close' in d) d.close();
}

export function makeCanvas(w: number, h: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('This device could not provide enough memory for the photo.');
  ctx.imageSmoothingQuality = 'high';
  return { canvas, ctx };
}

/** Frees a canvas at once; Safari otherwise holds on to its memory. */
export function dropCanvas(c: HTMLCanvasElement): void {
  c.width = c.height = 0;
}

/** Draws a photo at an exact size, halving in steps so detail does not alias. */
export function scaled(source: Drawable | HTMLCanvasElement, w: number, h: number): HTMLCanvasElement {
  const size = source instanceof HTMLCanvasElement ? { w: source.width, h: source.height } : sizeOf(source);
  let cur: Drawable | HTMLCanvasElement = source;
  let { w: cw, h: ch } = size;
  const step = (tw: number, th: number) => {
    const { canvas, ctx } = makeCanvas(tw, th);
    ctx.drawImage(cur, 0, 0, tw, th);
    if (cur !== source) dropCanvas(cur as HTMLCanvasElement);
    cur = canvas;
    cw = tw;
    ch = th;
  };
  while (cw > w * 2 && ch > h * 2) step(Math.ceil(cw / 2), Math.ceil(ch / 2));
  step(w, h);
  return cur as unknown as HTMLCanvasElement;
}
