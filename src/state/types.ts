/**
 * The edit document. Everything a user does is stored here as plain,
 * serialisable instructions. Pixels of the original photo are never modified.
 *
 * Coordinate conventions
 * - Source space: 0..1 across the upright original photo, y down.
 * - Brush sizes: diameter as a fraction of the photo's long side.
 * - Adjustments: -100..100 or 0..100, with 0 meaning "no change".
 */

export const HUE_BANDS = ['red', 'orange', 'yellow', 'green', 'aqua', 'blue', 'purple', 'magenta'] as const;
export type HueBand = (typeof HUE_BANDS)[number];
export type HslTriple = readonly [hue: number, saturation: number, luminance: number];

export interface Adjust {
  exposure: number;
  brightness: number;
  contrast: number;
  highlights: number;
  shadows: number;
  whites: number;
  blacks: number;
  /** 0.2..3, neutral at 1. */
  gamma: number;
  saturation: number;
  vibrance: number;
  temperature: number;
  tint: number;
  /** -180..180 degrees. */
  hue: number;
  sharpness: number;
  clarity: number;
  texture: number;
  denoise: number;
  blur: number;
}

export interface Effects {
  grain: number;
  vignette: number;
  bloom: number;
  glow: number;
  fade: number;
  aberration: number;
  distortion: number;
  leaks: number;
}

export type CurveChannel = 'rgb' | 'r' | 'g' | 'b';
export type CurvePoint = readonly [x: number, y: number];
export type Curves = Record<CurveChannel, readonly CurvePoint[]>;

export type FilterId =
  | 'none' | 'lux' | '35mm' | 'mono' | 'noir' | 'velocity' | 'y2k' | 'portrait' | 'poster'
  | 'cool' | 'warm' | 'retro' | 'sunny' | 'night' | 'vivid' | 'cinema' | 'matte' | 'dream';

export type ParamValue = number | boolean | string | readonly (string | null)[];
export type Params = Readonly<Record<string, ParamValue>>;

export interface FilterState {
  id: FilterId;
  /** 0..100 */
  intensity: number;
  params: Params;
}

export interface Brush {
  /** Diameter, fraction of the photo's long side. */
  size: number;
  /** 0..1, share of the radius that is fully opaque. */
  hardness: number;
  /** 0..1, ceiling for a single stroke. */
  opacity: number;
  /** 0..1, how much each dab adds towards the ceiling. */
  flow: number;
}

export interface MaskStroke extends Brush {
  kind: 'brush' | 'lasso';
  mode: 'add' | 'erase';
  /** Flat x,y pairs in source space. */
  points: readonly number[];
}

/** A greyscale mask: a base, optionally inverted, then strokes on top. */
export interface Mask {
  /** Raster asset id from automatic selection, 'full', or null for empty. */
  base: string | null;
  invert: boolean;
  strokes: readonly MaskStroke[];
  /** 0..100 */
  feather: number;
}

export interface AdjustmentMask {
  id: string;
  name: string;
  enabled: boolean;
  mask: Mask;
  adjust: Partial<Adjust>;
  filter: FilterState;
}

export interface CropRect { x: number; y: number; w: number; h: number }

export interface Transform {
  /** Clockwise quarter turns, 0..3. */
  quarter: number;
  flipH: boolean;
  flipV: boolean;
  /** Straighten angle in degrees, -45..45. */
  angle: number;
  /** Fraction of the upright, quarter-turned frame. */
  crop: CropRect;
  /** Output pixel size, or null to keep the crop's own pixels. */
  resize: { w: number; h: number } | null;
}

export type RetouchTool = 'clone' | 'heal' | 'spot' | 'dodge' | 'burn' | 'blur' | 'sharpen';

export interface RetouchOp extends Brush {
  tool: RetouchTool;
  points: readonly number[];
  /** Source offset in source space (clone, heal and spot). */
  offset?: readonly [number, number];
}

export type FilterScope = 'all' | 'subject' | 'background';

export interface Background {
  mode: 'keep' | 'transparent' | 'color';
  color: string;
}

export interface EditState {
  filter: FilterState;
  filterScope: FilterScope;
  adjust: Adjust;
  hsl: Record<HueBand, HslTriple>;
  curves: Curves;
  effects: Effects;
  transform: Transform;
  selection: Mask | null;
  background: Background;
  masks: readonly AdjustmentMask[];
  retouch: readonly RetouchOp[];
  /** Seeds every randomised effect so preview and export agree. */
  seed: number;
}

/** The portable part of an edit: what presets and copy/paste carry. */
export type Settings = Pick<EditState, 'filter' | 'adjust' | 'hsl' | 'curves' | 'effects' | 'seed'>;
