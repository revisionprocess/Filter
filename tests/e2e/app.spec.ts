import { expect, test } from '@playwright/test';
import { decode, drag, fixture, onPhoto, openPhoto, save, section, setValue, tab, watchErrors } from './helpers';

let errors: string[];
test.beforeEach(({ page }) => { errors = watchErrors(page); });
test.afterEach(() => { expect(errors).toEqual([]); });

const COFFEE = 600 / 400, near = (a: number[], b: number[], by = 14) => a.slice(0, 3).forEach((v, i) => expect(Math.abs(v - b[i]!)).toBeLessThan(by));

test('open, filter, adjust, undo, redo and save', async ({ page }) => {
  await openPhoto(page);
  await page.getByRole('radio', { name: 'NOIR' }).click();
  await setValue(page, 'Intensity', 60);
  await tab(page, 'Adjust');
  await setValue(page, 'Exposure', 35);
  const undo = page.getByRole('button', { name: 'Undo' }), redo = page.getByRole('button', { name: 'Redo' });
  await undo.click();
  await expect(page.getByRole('textbox', { name: 'Exposure value' })).toHaveValue('0');
  await redo.click();
  await expect(page.getByRole('textbox', { name: 'Exposure value' })).toHaveValue('35');
  await expect(redo).toBeDisabled();
  await page.getByRole('button', { name: 'Edit history' }).click();
  await expect(page.locator('.steps button')).toHaveText(['Exposure', 'Intensity', 'Filter NOIR', 'Original']);
  await page.locator('.steps button', { hasText: 'Filter NOIR' }).click();
  await tab(page, 'Filters');
  await expect(page.getByRole('textbox', { name: 'Intensity value' })).toHaveValue('100');
  const { name, bytes } = await save(page, 'JPG');
  expect(name).toBe('coffee-filter.jpg');
  const px = await decode(page, bytes);
  expect([px.w, px.h]).toEqual([600, 400]);
  const [r, g, b] = px.at(0.3, 0.6);
  expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThan(4);
});

test('honours EXIF orientation', async ({ page }) => {
  await openPhoto(page, 'rotated-exif6.jpg');
  const px = await decode(page, (await save(page, 'PNG')).bytes);
  expect([px.w, px.h]).toEqual([200, 300]);
  near(px.at(0.25, 0.25), [220, 20, 20]);
  near(px.at(0.75, 0.25), [20, 200, 20]);
  near(px.at(0.25, 0.75), [20, 20, 220]);
  near(px.at(0.75, 0.75), [240, 240, 240]);
});

test('crops, turns, flips and resizes exactly', async ({ page }) => {
  await openPhoto(page, 'quadrants.png');
  await tab(page, 'Transform');
  await page.getByRole('radio', { name: '1:1' }).click();
  await page.getByRole('button', { name: 'Right', exact: true }).click();
  await page.getByRole('button', { name: 'Mirror' }).click();
  let px = await decode(page, (await save(page, 'PNG')).bytes);
  expect([px.w, px.h]).toEqual([200, 200]);
  // Turned right: blue, red / white, green. Mirrored: red, blue / green, white.
  near(px.at(0.25, 0.25), [220, 20, 20], 3);
  near(px.at(0.75, 0.25), [20, 20, 220], 3);
  near(px.at(0.25, 0.75), [20, 200, 20], 3);
  await tab(page, 'Transform');
  await page.getByRole('spinbutton', { name: 'Width in pixels' }).fill('100');
  await page.getByRole('spinbutton', { name: 'Width in pixels' }).press('Enter');
  await expect(page.getByRole('spinbutton', { name: 'Height in pixels' })).toHaveValue('100');
  px = await decode(page, (await save(page, 'WebP')).bytes);
  expect([px.w, px.h]).toEqual([100, 100]);
});

test('drags the crop frame and straightens without empty corners', async ({ page }) => {
  await openPhoto(page);
  await tab(page, 'Transform');
  const corner = (await page.getByRole('button', { name: /Crop bottom right corner/ }).boundingBox())!;
  const crop = page.locator('.crop'), before = (await crop.boundingBox())!;
  const c = { x: corner.x + 22, y: corner.y + 22 };
  await drag(page, c, { x: c.x - before.width / 2, y: c.y - before.height / 2 });
  const after = (await crop.boundingBox())!;
  expect(after.width / before.width).toBeCloseTo(0.5, 1);
  await setValue(page, 'Straighten', 12.5);
  const px = await decode(page, (await save(page, 'PNG')).bytes);
  expect(px.clear).toBe(0);
  for (const [x, y] of [[0, 0], [0.999, 0], [0, 0.999], [0.999, 0.999]]) expect(px.at(x!, y!)[3]).toBe(255);
  expect(px.w).toBeLessThan(301);
});

test('selects the subject on the device, removes the background, keeps transparency', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  await openPhoto(page);
  expect(requests.some((u) => /onnx|wasm/.test(u))).toBe(false);
  await tab(page, 'Select');
  await page.getByRole('button', { name: 'Select subject' }).click();
  await expect(page.getByRole('button', { name: 'Invert' })).toBeVisible({ timeout: 60_000 });
  await page.getByRole('radio', { name: 'Remove' }).click();
  let px = await decode(page, (await save(page, 'PNG')).bytes);
  expect(px.at(0.35, 0.45)[3]).toBeGreaterThan(240); // the cup
  expect(px.at(0.97, 0.05)[3]).toBeLessThan(12); // the table
  await tab(page, 'Select');
  await page.getByRole('button', { name: 'Invert' }).click();
  await page.getByRole('radio', { name: 'Colour' }).click();
  px = await decode(page, (await save(page, 'PNG')).bytes);
  near(px.at(0.35, 0.45), [255, 255, 255], 6);
  expect(px.at(0.97, 0.05)[2]).toBeLessThan(200);
  // Nothing ever goes to another server.
  for (const u of requests) expect(u).toMatch(/^(http:\/\/localhost:4173|blob:|data:)/);
});

test('paints independent adjustment masks, erases, and undoes them', async ({ page }) => {
  await openPhoto(page);
  const original = await decode(page, (await save(page, 'PNG')).bytes);
  await tab(page, 'Select');
  await page.getByRole('radio', { name: 'Adjustment masks' }).click();
  for (const [x, exposure] of [[0.2, 70], [0.8, -70]] as const) {
    await page.getByRole('button', { name: 'Brush mask' }).click();
    const p = await onPhoto(page, x, 0.8, COFFEE);
    await drag(page, p, { x: p.x + 6, y: p.y });
    await setValue(page, 'Exposure', exposure);
  }
  let px = await decode(page, (await save(page, 'PNG')).bytes);
  expect(px.at(0.2, 0.8)[0]).toBeGreaterThan(original.at(0.2, 0.8)[0] + 25);
  expect(px.at(0.8, 0.8)[0]).toBeLessThan(original.at(0.8, 0.8)[0] - 25);
  expect(px.at(0.5, 0.2)).toEqual(original.at(0.5, 0.2));
  await tab(page, 'Select');
  await page.getByRole('button', { name: 'Delete Mask 1' }).click();
  await page.getByRole('button', { name: 'Hide Mask 2' }).click();
  px = await decode(page, (await save(page, 'PNG')).bytes);
  expect(px.at(0.2, 0.8)).toEqual(original.at(0.2, 0.8));
  expect(px.at(0.8, 0.8)).toEqual(original.at(0.8, 0.8));
});

test('clones from the chosen source and removes spots', async ({ page }) => {
  await openPhoto(page, 'quadrants.png');
  await tab(page, 'Retouch');
  await page.getByRole('radio', { name: 'Clone' }).click();
  const red = await onPhoto(page, 0.25, 0.25, 2 / 3), white = await onPhoto(page, 0.75, 0.75, 2 / 3);
  await page.mouse.click(red.x, red.y);
  await drag(page, white, { x: white.x + 2, y: white.y });
  let px = await decode(page, (await save(page, 'PNG')).bytes);
  near(px.at(0.75, 0.75), [220, 20, 20], 3);
  near(px.at(0.9, 0.9), [240, 240, 240], 3);
  // The copied dot now counts as a blemish on white.
  await tab(page, 'Retouch');
  await page.getByRole('radio', { name: 'Spot' }).click();
  await setValue(page, 'Size', 20);
  await page.mouse.click(white.x, white.y);
  px = await decode(page, (await save(page, 'PNG')).bytes);
  near(px.at(0.75, 0.75), [240, 240, 240], 8);
});

test('keeps presets and copied settings between photos, and can delete them', async ({ page }) => {
  await openPhoto(page);
  await page.getByRole('radio', { name: 'WARM' }).click();
  await section(page, 'Presets');
  await page.getByRole('textbox', { name: 'Preset name' }).fill('Evening');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('button', { name: 'Copy settings' }).click();
  page.on('dialog', (d) => void d.accept());
  await openPhoto(page, 'cat.jpg');
  await section(page, 'Presets');
  await page.getByRole('button', { name: 'Paste settings' }).click();
  await expect(page.getByRole('radio', { name: 'WARM' })).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('radio', { name: 'Original' }).click();
  await page.getByRole('button', { name: /^Evening/ }).click();
  await expect(page.getByRole('radio', { name: 'WARM' })).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('button', { name: 'Privacy and stored data' }).click();
  await page.getByRole('button', { name: 'Delete stored data' }).click();
  await expect(page.getByRole('button', { name: /^Evening/ })).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.length)).toBe(0);
});

test('writes true vector posters', async ({ page }) => {
  await openPhoto(page);
  await tab(page, 'Export');
  await expect(page.getByRole('radio', { name: 'SVG' })).toBeDisabled();
  await tab(page, 'Filters');
  await page.getByRole('radio', { name: 'POSTER' }).click();
  await setValue(page, 'Colours', 4);
  const svg = (await save(page, 'SVG')).bytes.toString();
  expect(svg.match(/<path /g)).toHaveLength(4);
  expect(svg).not.toMatch(/<image|base64/);
  // Rendered, the outlines must agree with the pixel version.
  const png = await decode(page, (await save(page, 'PNG')).bytes);
  const drawn = await page.evaluate(async (text) => {
    const i = new Image();
    i.src = URL.createObjectURL(new Blob([text], { type: 'image/svg+xml' }));
    await i.decode();
    const c = document.createElement('canvas');
    c.width = 600; c.height = 400;
    const x = c.getContext('2d')!;
    x.drawImage(i, 0, 0, 600, 400);
    return [...x.getImageData(0, 0, 600, 400).data];
  }, svg);
  let same = 0, n = 0;
  for (let y = 0; y < 400; y += 5) for (let x = 0; x < 600; x += 5) {
    const a = png.at((x + 0.5) / 600, (y + 0.5) / 400), k = (y * 600 + x) * 4;
    n++;
    if ([0, 1, 2].every((c) => Math.abs(a[c]! - drawn[k + c]!) < 12)) same++;
  }
  expect(same / n).toBeGreaterThan(0.95);
});

test('compares with the original and works from the keyboard', async ({ page }) => {
  await openPhoto(page);
  await page.keyboard.press('2');
  await expect(page.getByRole('tab', { name: 'Adjust' })).toHaveAttribute('aria-selected', 'true');
  const slider = page.getByRole('slider', { name: 'Exposure' });
  await slider.focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('textbox', { name: 'Exposure value' })).toHaveValue('1');
  await page.keyboard.press('Control+z');
  await expect(page.getByRole('textbox', { name: 'Exposure value' })).toHaveValue('0');
  await page.keyboard.press('c');
  const divider = page.getByRole('slider', { name: 'Before and after divider' });
  await expect(divider).toHaveAttribute('aria-valuenow', '50');
  await divider.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(divider).toHaveAttribute('aria-valuenow', '48');
  await page.keyboard.down('\\');
  await expect(page.locator('.badge')).toBeVisible();
  await page.keyboard.up('\\');
  await expect(page.locator('.badge')).toBeHidden();
  const p = await onPhoto(page, 0.2, 0.5, COFFEE);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await expect(page.locator('.badge')).toBeVisible();
  await page.mouse.up();
  await expect(page.locator('.badge')).toBeHidden();
  await page.keyboard.press('?');
  await expect(page.getByRole('dialog')).toContainText('Keyboard shortcuts');
});

test('explains unreadable files and keeps working', async ({ page }) => {
  await page.goto('/');
  await page.setInputFiles('input[type=file]', { name: 'broken.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('not a photo') });
  await expect(page.getByText('This file could not be opened as a photo')).toBeVisible();
  errors.length = 0; // Some browsers log the failed decode themselves.
  await page.setInputFiles('input[type=file]', fixture('cat.jpg'));
  await expect(page.getByRole('radio', { name: 'LUX' })).toBeVisible();
});

test('every control has a name and every panel opens', async ({ page }) => {
  await openPhoto(page);
  await page.getByRole('radio', { name: 'POSTER' }).click();
  for (const t of ['Filters', 'Adjust', 'Transform', 'Select', 'Retouch', 'Export']) {
    await tab(page, t);
    if (t === 'Retouch') await page.getByRole('radio', { name: 'Heal' }).click();
    const closed = page.locator('.panel details:not([open]) summary');
    while (await closed.count()) await closed.first().click();
    const unnamed = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('button, input, select')]
      .filter((e) => e.checkVisibility() && !(e.textContent?.trim() || e.getAttribute('aria-label') || (e as HTMLInputElement).labels?.length)).map((e) => e.outerHTML));
    expect(unnamed, t).toEqual([]);
  }
});

test('recovers when the browser takes the graphics context away', async ({ page }) => {
  // Reached through the canvas, as the browser itself would do it.
  await page.addInitScript(() => {
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...a: Parameters<typeof get>) {
      const c = get.apply(this, a);
      if (a[0] === 'webgl2') Object.assign(window, { lose: (c as WebGL2RenderingContext).getExtension('WEBGL_lose_context') });
      return c;
    } as typeof get;
  });
  await openPhoto(page);
  await page.getByRole('radio', { name: 'MONO' }).click();
  await page.evaluate(async () => {
    const { lose } = window as unknown as { lose: WEBGL_lose_context };
    lose.loseContext();
    await new Promise((r) => setTimeout(r, 300));
    lose.restoreContext();
    await new Promise((r) => setTimeout(r, 500));
  });
  const px = await decode(page, (await save(page, 'PNG')).bytes);
  const [r, g, b] = px.at(0.3, 0.6);
  expect(px.mean).toBeGreaterThan(30);
  expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThan(3);
});
