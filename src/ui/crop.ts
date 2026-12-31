import { boundingFrame, cropIsInside, orientedSize } from '../engine/geometry';
import type { CropRect } from '../state/types';
import type { App } from './app';
import { clamp, h } from './dom';

const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const;
const NAMES: Record<(typeof HANDLES)[number], string> = {
  nw: 'top left corner', n: 'top edge', ne: 'top right corner', e: 'right edge', se: 'bottom right corner', s: 'bottom edge', sw: 'bottom left corner', w: 'left edge',
};
const MIN = 0.03;

export const ASPECTS: readonly { value: string; label: string; ratio?: number }[] = [
  { value: 'free', label: 'Free' }, { value: 'original', label: 'Original' }, { value: '1:1', label: '1:1', ratio: 1 },
  { value: '4:5', label: '4:5', ratio: 4 / 5 }, { value: '3:2', label: '3:2', ratio: 3 / 2 }, { value: '4:3', label: '4:3', ratio: 4 / 3 },
  { value: '16:9', label: '16:9', ratio: 16 / 9 }, { value: '9:16', label: '9:16', ratio: 9 / 16 }, { value: 'custom', label: 'Custom' },
];

/** Pixel aspect ratio the crop is locked to, or null when free. */
export function lockedAspect(app: App): number | null {
  const { aspect } = app.ui;
  if (aspect === 'free') return null;
  if (aspect === 'original') { const o = orientedSize(app.photo!.size, app.state.transform); return o.w / o.h; }
  const m = /^([\d.]+):([\d.]+)$/.exec(aspect);
  return m ? Number(m[1]) / Number(m[2]) : null;
}

/** Crop frame with handles, moved by pointer or arrow keys. */
export class CropOverlay {
  readonly el: HTMLElement;
  private rect = { x: 0, y: 0, w: 1, h: 1 };
  private drag: { id: number; handle: string; x: number; y: number; crop: CropRect; last: CropRect } | null = null;

  constructor(private readonly app: App) {
    this.el = h('div', { class: 'crop', hidden: true, tabindex: 0, role: 'group', 'aria-label': 'Crop area. Arrow keys move it.' },
      h('div', { class: 'thirds', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'), h('i')),
      HANDLES.map((k) => h('button', { type: 'button', class: `handle ${k}`, 'data-handle': k, 'aria-label': `Crop ${NAMES[k]}. Arrow keys move it.` })));
    this.el.addEventListener('pointerdown', (e) => {
      if (this.drag || (e.pointerType === 'mouse' && e.button !== 0)) return;
      e.preventDefault();
      e.stopPropagation();
      const target = e.target as HTMLElement;
      (target.closest<HTMLElement>('.handle') ?? this.el).focus({ preventScroll: true });
      const crop = app.state.transform.crop;
      this.drag = { id: e.pointerId, handle: target.dataset['handle'] ?? 'move', x: e.clientX, y: e.clientY, crop, last: crop };
      this.el.setPointerCapture(e.pointerId);
      this.el.classList.add('active');
    });
    this.el.addEventListener('pointermove', (e) => {
      const d = this.drag;
      if (!d || d.id !== e.pointerId) return;
      d.last = this.adjust(d.crop, d.last, d.handle, (e.clientX - d.x) / this.rect.w, (e.clientY - d.y) / this.rect.h);
      app.transform({ crop: d.last }, null);
    });
    const end = (e: PointerEvent) => {
      if (this.drag?.id !== e.pointerId) return;
      const changed = this.drag.last !== this.drag.crop;
      this.drag = null;
      this.el.classList.remove('active');
      if (changed) app.transform({}, 'Crop');
    };
    this.el.addEventListener('pointerup', end);
    this.el.addEventListener('pointercancel', end);
    this.el.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 0.02 : 0.004;
      const [dx, dy] = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key] ?? [0, 0];
      if (!dx && !dy) return;
      e.preventDefault();
      e.stopPropagation();
      const crop = app.state.transform.crop;
      const next = this.adjust(crop, crop, (e.target as HTMLElement).dataset['handle'] ?? 'move', dx, dy);
      if (next !== crop) app.transform({ crop: next }, 'Crop');
    });
  }

  /** `frame` is the on-screen box of the crop view, in CSS pixels. */
  layout(frame: { x: number; y: number; w: number; h: number }): void {
    const { transform: t } = this.app.state;
    const view = boundingFrame(this.app.photo!.size, t);
    // One unit of `rect` is the whole upright photo.
    this.rect = { w: frame.w / view.w, h: frame.h / view.h, x: 0, y: 0 };
    this.rect.x = frame.x - view.x * this.rect.w;
    this.rect.y = frame.y - view.y * this.rect.h;
    const s = this.el.style;
    s.left = `${this.rect.x + t.crop.x * this.rect.w}px`;
    s.top = `${this.rect.y + t.crop.y * this.rect.h}px`;
    s.width = `${t.crop.w * this.rect.w}px`;
    s.height = `${t.crop.h * this.rect.h}px`;
  }

  /** Moves or resizes `start`; stops at the edges of the (rotated) photo. */
  private adjust(start: CropRect, last: CropRect, handle: string, dx: number, dy: number): CropRect {
    const { photo, state } = this.app;
    const t = state.transform;
    const inside = (c: CropRect) => cropIsInside(photo!.size, t, c);
    if (handle === 'move') {
      const full = { ...start, x: start.x + dx, y: start.y + dy };
      if (inside(full)) return full;
      // Slide along whichever axis still has room.
      const alongX = reach(last, { ...last, x: full.x }, inside);
      return reach(alongX, { ...alongX, y: full.y }, inside);
    }
    let l = start.x, r = start.x + start.w, tp = start.y, b = start.y + start.h;
    if (handle.includes('w')) l = Math.min(l + dx, r - MIN);
    if (handle.includes('e')) r = Math.max(r + dx, l + MIN);
    if (handle.includes('n')) tp = Math.min(tp + dy, b - MIN);
    if (handle.includes('s')) b = Math.max(b + dy, tp + MIN);
    const aspect = lockedAspect(this.app);
    if (aspect) {
      const o = orientedSize(photo!.size, t);
      const k = (aspect * o.h) / o.w; // width per height in frame fractions
      let w = r - l, hh = b - tp;
      if (handle === 'n' || handle === 's') w = hh * k;
      else if (handle === 'e' || handle === 'w') hh = w / k;
      else if (w / k > hh) hh = w / k; else w = hh * k;
      w = Math.max(w, MIN, MIN * k);
      hh = w / k;
      const cx = (start.x + start.x + start.w) / 2, cy = (start.y + start.y + start.h) / 2;
      if (handle.includes('w')) l = r - w; else if (handle.includes('e')) r = l + w; else { l = cx - w / 2; r = cx + w / 2; }
      if (handle.includes('n')) tp = b - hh; else if (handle.includes('s')) b = tp + hh; else { tp = cy - hh / 2; b = cy + hh / 2; }
    }
    const next = { x: l, y: tp, w: r - l, h: b - tp };
    return inside(next) ? next : reach(start, next, inside);
  }
}

/** Furthest point from `a` towards `b` that is still allowed. */
function reach(a: CropRect, b: CropRect, ok: (c: CropRect) => boolean): CropRect {
  const at = (k: number): CropRect => ({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, w: a.w + (b.w - a.w) * k, h: a.h + (b.h - a.h) * k });
  let lo = 0, hi = 1;
  for (let i = 0; i < 18; i++) { const m = (lo + hi) / 2; if (ok(at(m))) lo = m; else hi = m; }
  return clamp(lo, 0, 1) === 0 ? a : at(lo);
}
