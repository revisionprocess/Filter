import { NEUTRAL_ADJUST, NEUTRAL_CURVES, NEUTRAL_EFFECTS, NEUTRAL_HSL, NO_FILTER } from './defaults';
import type { Settings } from './types';

export interface Preset { id: string; name: string; settings: Settings }

const PRESETS = 'filter.presets', CLIPBOARD = 'filter.clipboard';

/** Reads JSON, tolerating blocked storage and damaged entries. */
function read<T>(key: string): T | null {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null') as T | null; } catch { return null; }
}

function write(key: string, value: unknown): boolean {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
}

/** Fills gaps, so settings saved by an older version keep working. */
function complete(s: Partial<Settings>): Settings {
  return {
    filter: { ...NO_FILTER, ...s.filter }, adjust: { ...NEUTRAL_ADJUST, ...s.adjust }, hsl: { ...NEUTRAL_HSL, ...s.hsl },
    curves: { ...NEUTRAL_CURVES, ...s.curves }, effects: { ...NEUTRAL_EFFECTS, ...s.effects }, seed: s.seed ?? 1,
  };
}

export function loadPresets(): Preset[] {
  const list = read<Preset[]>(PRESETS);
  return Array.isArray(list) ? list.filter((p) => p?.id && p.settings).map((p) => ({ ...p, settings: complete(p.settings) })) : [];
}
export const savePresets = (list: Preset[]): boolean => write(PRESETS, list);

export function loadClipboard(): Settings | null {
  const s = read<Settings>(CLIPBOARD);
  return s ? complete(s) : null;
}
export const saveClipboard = (s: Settings): boolean => write(CLIPBOARD, s);

export function clearStorage(): void {
  try { localStorage.removeItem(PRESETS); localStorage.removeItem(CLIPBOARD); } catch { /* nothing was stored */ }
}
