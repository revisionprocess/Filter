import { HUE_BANDS } from './types';
import type { Adjust, Curves, EditState, Effects, FilterState, HslTriple, HueBand, Mask, Settings, Transform } from './types';

export const NEUTRAL_ADJUST: Readonly<Adjust> = {
  exposure: 0, brightness: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0, gamma: 1,
  saturation: 0, vibrance: 0, temperature: 0, tint: 0, hue: 0,
  sharpness: 0, clarity: 0, texture: 0, denoise: 0, blur: 0,
};

export const NEUTRAL_EFFECTS: Readonly<Effects> = {
  grain: 0, vignette: 0, bloom: 0, glow: 0, fade: 0, aberration: 0, distortion: 0, leaks: 0,
};

export const NEUTRAL_CURVES: Curves = {
  rgb: [[0, 0], [1, 1]], r: [[0, 0], [1, 1]], g: [[0, 0], [1, 1]], b: [[0, 0], [1, 1]],
};

const ZERO: HslTriple = [0, 0, 0];
export const NEUTRAL_HSL = Object.fromEntries(HUE_BANDS.map((b) => [b, ZERO])) as Record<HueBand, HslTriple>;

export const NO_FILTER: FilterState = { id: 'none', intensity: 100, params: {} };

export const NEUTRAL_TRANSFORM: Transform = {
  quarter: 0, flipH: false, flipV: false, angle: 0, crop: { x: 0, y: 0, w: 1, h: 1 }, resize: null,
};

export const EMPTY_MASK: Mask = { base: null, invert: false, strokes: [], feather: 0 };

export function createEditState(seed: number): EditState {
  return {
    filter: NO_FILTER,
    filterScope: 'all',
    adjust: { ...NEUTRAL_ADJUST },
    hsl: NEUTRAL_HSL,
    curves: NEUTRAL_CURVES,
    effects: { ...NEUTRAL_EFFECTS },
    transform: NEUTRAL_TRANSFORM,
    selection: null,
    background: { mode: 'keep', color: '#ffffff' },
    masks: [],
    retouch: [],
    seed,
  };
}

export function randomSeed(): number {
  return 1 + Math.floor(Math.random() * 0x7ffffffe);
}

export function pickSettings(s: EditState): Settings {
  const { filter, adjust, hsl, curves, effects, seed } = s;
  return { filter, adjust, hsl, curves, effects, seed };
}

export function maskIsEmpty(m: Mask | null): boolean {
  return !m || (m.base === null && !m.invert && m.strokes.length === 0);
}
