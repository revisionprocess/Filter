import { expect, test } from '@playwright/test';
import type { CDPSession } from '@playwright/test';
import { decode, onPhoto, openPhoto, save, section, setValue, tab, watchErrors } from './helpers';

type P = { x: number; y: number };
const touch = (cdp: CDPSession, type: 'touchStart' | 'touchMove' | 'touchEnd', points: P[]) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((p, id) => ({ ...p, id })) });

test('fits a phone: no sideways scrolling, usable targets', async ({ page }) => {
  const errors = watchErrors(page);
  await openPhoto(page);
  for (const t of ['Filters', 'Adjust', 'Transform', 'Select', 'Retouch', 'Export']) {
    await tab(page, t);
    const r = await page.evaluate(() => {
      const panel = document.querySelector('.panel')!;
      const small = [...document.querySelectorAll<HTMLElement>('.nav button, .top button, .panel .btn, .panel [role=radio]')].filter((b) => b.checkVisibility() && (b.offsetHeight < 34 || b.offsetWidth < 32)).map((b) => b.outerHTML);
      return { overflow: document.documentElement.scrollWidth - innerWidth, panel: panel.scrollWidth - panel.clientWidth, small, stage: document.querySelector('.stage')!.clientHeight };
    });
    expect(r, t).toMatchObject({ overflow: 0, panel: 0, small: [] });
    expect(r.stage).toBeGreaterThan(200);
  }
  await tab(page, 'Export'); // tapping the active tool folds the panel away
  await expect(page.locator('.panel')).toBeHidden();
  expect(errors).toEqual([]);
});

test('paints with one finger and zooms with two', async ({ page }) => {
  await openPhoto(page);
  const before = await decode(page, (await save(page, 'PNG')).bytes);
  const cdp = await page.context().newCDPSession(page);
  await tab(page, 'Retouch');
  await page.getByRole('radio', { name: 'Burn' }).tap();
  await setValue(page, 'Flow', 100);
  const at = await onPhoto(page, 0.7, 0.3, 1.5);

  // Two fingers must zoom without leaving paint behind.
  await touch(cdp, 'touchStart', [at]);
  await touch(cdp, 'touchStart', [at, { x: at.x - 60, y: at.y + 40 }]);
  await touch(cdp, 'touchMove', [{ x: at.x + 30, y: at.y }, { x: at.x - 120, y: at.y + 60 }]);
  await touch(cdp, 'touchEnd', []);
  await expect(page.getByRole('button', { name: 'Undo' })).toBeDisabled();

  await page.keyboard.press('0');
  await touch(cdp, 'touchStart', [at]);
  await touch(cdp, 'touchMove', [{ x: at.x + 8, y: at.y }]);
  await touch(cdp, 'touchEnd', []);
  await expect(page.getByRole('button', { name: 'Undo' })).toBeEnabled();
  const after = await decode(page, (await save(page, 'PNG')).bytes);
  expect(after.at(0.71, 0.3)[1]).toBeLessThan(before.at(0.71, 0.3)[1] - 15);
  expect(after.at(0.2, 0.8)).toEqual(before.at(0.2, 0.8));
});

test('edits a curve by touch', async ({ page }) => {
  await openPhoto(page);
  await tab(page, 'Adjust');
  await section(page, 'Curves');
  const canvas = page.locator('.curves canvas');
  await canvas.scrollIntoViewIfNeeded();
  const box = (await canvas.boundingBox())!;
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height * 0.25);
  const px = await decode(page, (await save(page, 'PNG')).bytes);
  expect(px.mean).toBeGreaterThan(110);
});
