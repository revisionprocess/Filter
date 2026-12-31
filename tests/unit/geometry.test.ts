import { describe, expect, it } from 'vitest';
import { apply, aspectCrop, boundingFrame, cropIsInside, fitCrop, flip, invert, outputSize, outputToSource, rotateQuarter } from '../../src/engine/geometry';
import { NEUTRAL_TRANSFORM as T } from '../../src/state/defaults';

const src = { w: 4000, h: 3000 };
const close = (a: readonly number[], b: readonly number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, 6));

describe('geometry', () => {
  it('maps the neutral frame onto the photo exactly', () => {
    for (const [x, y] of [[0, 0], [1, 1], [0.25, 0.8]] as const) close(apply(outputToSource(src, T), x, y), [x, y]);
  });
  it('turns clockwise: the top left of the result is the bottom left of the photo', () => {
    const t = rotateQuarter(T, 1);
    expect(outputSize(src, t)).toEqual({ w: 3000, h: 4000 });
    close(apply(outputToSource(src, t), 0, 0), [0, 1]);
    close(apply(outputToSource(src, t), 1, 0), [0, 0]);
  });
  it('returns to the start after four turns or two flips, keeping the crop', () => {
    const t = { ...T, angle: 7, flipH: true, crop: { x: 0.3, y: 0.35, w: 0.3, h: 0.2 } };
    const four = [1, 1, 1, 1].reduce((a) => rotateQuarter(a, 1), t);
    const two = flip(flip(t, 'v'), 'v');
    for (const r of [four, two, rotateQuarter(rotateQuarter(t, 1), -1)]) close(outputToSource(src, r), outputToSource(src, t));
  });
  it('mirrors and turns the finished image, whatever came before', () => {
    const t = { ...T, quarter: 1, flipV: true, angle: 12, crop: { x: 0.3, y: 0.3, w: 0.25, h: 0.35 } };
    close(apply(outputToSource(src, flip(t, 'h')), 0.2, 0.7), apply(outputToSource(src, t), 0.8, 0.7));
    close(apply(outputToSource(src, flip(t, 'v')), 0.2, 0.7), apply(outputToSource(src, t), 0.2, 0.3));
    close(apply(outputToSource(src, rotateQuarter(t, 1)), 0.2, 0.7), apply(outputToSource(src, t), 0.7, 0.8));
  });
  it('inverts matrices', () => {
    const m = outputToSource(src, { ...T, angle: 20, quarter: 3, crop: { x: 0.2, y: 0.1, w: 0.5, h: 0.4 } });
    close(apply(invert(m), ...apply(m, 0.3, 0.9)), [0.3, 0.9]);
  });
  it('never leaves empty corners when straightening', () => {
    for (const angle of [-45, -10, 0.1, 5, 30, 45]) for (const crop of [T.crop, { x: 0, y: 0, w: 0.4, h: 0.3 }, { x: 0.7, y: 0.75, w: 0.3, h: 0.25 }]) {
      const t = { ...T, angle };
      const c = fitCrop(src, t, crop);
      expect(cropIsInside(src, t, c)).toBe(true);
      expect(c.w / c.h).toBeCloseTo(crop.w / crop.h, 5);
      expect(c.w).toBeGreaterThan(0.005);
    }
  });
  it('makes crops with exact pixel ratios', () => {
    for (const r of [1, 4 / 5, 3 / 2, 16 / 9, 9 / 16]) {
      const s = outputSize(src, { ...T, crop: aspectCrop(src, T, r) });
      expect(Math.abs(s.w / s.h - r)).toBeLessThan(0.002);
      expect(Math.max(s.w / src.w, s.h / src.h)).toBe(1);
    }
  });
  it('frames the whole rotated photo in the crop view', () => {
    const f = boundingFrame({ w: 100, h: 100 }, { ...T, angle: 45 });
    expect(f.w).toBeCloseTo(Math.SQRT2);
  });
});
