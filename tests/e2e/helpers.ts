import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';

export const fixture = (name: string) => fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url));

/** Fails the test on any console error or uncaught exception. */
export function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  return errors;
}

export async function openPhoto(page: Page, name = 'coffee.jpg'): Promise<void> {
  await page.goto('/');
  await page.setInputFiles('input[type=file]', fixture(name));
  await expect(page.getByRole('tab', { name: 'Filters' })).toBeEnabled();
  await expect(page.locator('.notice.busy')).toHaveCount(0);
}

export const tab = (page: Page, name: string) => page.getByRole('tab', { name }).click();
export const section = (page: Page, name: string) => page.locator('summary', { hasText: name }).click();

/** Types a value into a slider's number field. */
export async function setValue(page: Page | Locator, label: string, value: number): Promise<void> {
  const field = page.getByRole('textbox', { name: `${label} value`, exact: true });
  await field.fill(String(value));
  await field.press('Enter');
}

/** Exports and returns the file. */
export async function save(page: Page, format: 'JPG' | 'PNG' | 'WebP' | 'SVG'): Promise<{ name: string; bytes: Buffer }> {
  await tab(page, 'Export');
  await page.getByRole('radio', { name: format }).click();
  const [d] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save photo' }).click()]);
  const bytes = await readFile(await d.path());
  await expect(page.locator('.notice.busy')).toHaveCount(0);
  return { name: d.suggestedFilename(), bytes };
}

export interface Pixels { w: number; h: number; at(x: number, y: number): [number, number, number, number]; clear: number; mean: number }

/** Decodes an exported file in the browser. Coordinates are 0..1. */
export async function decode(page: Page, bytes: Buffer): Promise<Pixels> {
  const r = await page.evaluate(async (b64) => {
    const b = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))]));
    const c = document.createElement('canvas');
    c.width = b.width;
    c.height = b.height;
    const x = c.getContext('2d')!;
    x.drawImage(b, 0, 0);
    return { w: c.width, h: c.height, data: [...x.getImageData(0, 0, c.width, c.height).data] };
  }, bytes.toString('base64'));
  let clear = 0, sum = 0;
  for (let i = 0; i < r.data.length; i += 4) { if (r.data[i + 3] === 0) clear++; sum += r.data[i]! + r.data[i + 1]! + r.data[i + 2]!; }
  return {
    w: r.w, h: r.h, clear: (clear * 4) / r.data.length, mean: (sum * 4) / r.data.length / 3,
    at: (x, y) => { const i = (Math.min(r.h - 1, Math.floor(y * r.h)) * r.w + Math.min(r.w - 1, Math.floor(x * r.w))) * 4; return r.data.slice(i, i + 4) as [number, number, number, number]; },
  };
}

/** Client position of a point on the photo (0..1), when zoomed to fit. */
export async function onPhoto(page: Page, x: number, y: number, aspect: number): Promise<{ x: number; y: number }> {
  const b = (await page.locator('.stage').boundingBox())!;
  const pad = b.width < 700 ? 14 : 32;
  const h = Math.min(b.height - pad * 2, (b.width - pad * 2) / aspect), w = h * aspect;
  return { x: b.x + (b.width - w) / 2 + x * w, y: b.y + (b.height - h) / 2 + y * h };
}

export async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await page.mouse.up();
}
