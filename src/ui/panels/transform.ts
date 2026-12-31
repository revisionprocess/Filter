import { NEUTRAL_TRANSFORM } from '../../state/defaults';
import { aspectCrop, flip, outputSize, rotateQuarter } from '../../engine/geometry';
import type { Size } from '../../engine/geometry';
import type { App } from '../app';
import { button, group, row, segmented, slider, still, when } from '../controls';
import type { View } from '../controls';
import { ASPECTS, lockedAspect } from '../crop';
import { clamp, h } from '../dom';

const MAX_SIDE = 16384;

/** Two linked number fields for a pixel size. */
export function sizeFields(options: { get(): Size; natural(): Size; set(size: Size): void }): View {
  let locked = true;
  const field = (label: string) => h('input', { type: 'number', class: 'text', min: 1, max: MAX_SIDE, step: 1, inputmode: 'numeric', 'aria-label': `${label} in pixels` });
  const w = field('Width'), hh = field('Height');
  const lock = button({ label: 'Keep proportions', icon: 'lock', kind: 'quiet', iconOnly: true, onClick: () => { locked = !locked; show(); if (locked) apply('w'); } });
  const show = () => { lock.setAttribute('aria-pressed', String(locked)); lock.classList.toggle('off', !locked); };
  const apply = (from: 'w' | 'h') => {
    const cur = options.get(), n = options.natural();
    let W = clamp(Math.round(Number(w.value)) || cur.w, 1, MAX_SIDE), H = clamp(Math.round(Number(hh.value)) || cur.h, 1, MAX_SIDE);
    if (locked) {
      if (from === 'w') H = Math.max(1, Math.round((W * n.h) / n.w)); else W = Math.max(1, Math.round((H * n.w) / n.h));
    }
    if (W > MAX_SIDE || H > MAX_SIDE) { const k = MAX_SIDE / Math.max(W, H); W = Math.round(W * k); H = Math.round(H * k); }
    w.value = String(W);
    hh.value = String(H);
    if (W !== cur.w || H !== cur.h) options.set({ w: W, h: H });
  };
  w.addEventListener('change', () => apply('w'));
  hh.addEventListener('change', () => apply('h'));
  show();
  return {
    el: h('div', { class: 'size' }, h('label', null, h('span', null, 'Width'), w), lock, h('label', null, h('span', null, 'Height'), hh)),
    sync: () => {
      const s = options.get();
      if (document.activeElement !== w) w.value = String(s.w);
      if (document.activeElement !== hh) hh.value = String(s.h);
    },
  };
}

export function transformPanel(app: App): View {
  let cw = 5, ch = 7;
  const applyAspect = (value: string) => {
    app.ui = { ...app.ui, aspect: value === 'custom' ? `${cw}:${ch}` : value };
    const ratio = lockedAspect(app);
    if (ratio) app.transform({ crop: aspectCrop(app.photo!.size, app.state.transform, ratio) }, `Crop ${value === 'custom' ? app.ui.aspect : value}`);
    app.setUi({});
  };
  const isPreset = () => ASPECTS.some((a) => a.value === app.ui.aspect);
  const aspects = segmented({
    label: 'Crop shape', options: ASPECTS.map(({ value, label }) => ({ value, label })),
    get: () => (isPreset() ? app.ui.aspect : 'custom'), set: applyAspect,
  });
  aspects.el.className = 'chips';
  const ratioField = (label: string, get: () => number, set: (v: number) => void) => {
    const input = h('input', { type: 'number', class: 'text', min: 0.1, max: 100, step: 'any', value: String(get()), 'aria-label': `Custom ratio ${label}` });
    input.addEventListener('change', () => { const v = Number(input.value); if (v > 0) set(clamp(v, 0.1, 100)); input.value = String(get()); applyAspect('custom'); });
    return input;
  };
  const custom = still(h('div', { class: 'ratio' }, ratioField('width', () => cw, (v) => { cw = v; }), h('span', null, ':'), ratioField('height', () => ch, (v) => { ch = v; })));
  const size = sizeFields({
    get: () => outputSize(app.photo!.size, app.state.transform),
    natural: () => outputSize(app.photo!.size, { ...app.state.transform, resize: null }),
    set: (resize) => app.transform({ resize }, 'Resize'),
  });
  const originalSize = button({ label: 'Crop size', kind: 'quiet', icon: 'reset', onClick: () => app.transform({ resize: null }, 'Resize reset') });
  const turn = (dir: 1 | -1) => {
    const { aspect } = app.ui;
    const m = /^([\d.]+):([\d.]+)$/.exec(aspect);
    if (m) {
      const swapped = `${m[2]}:${m[1]}`;
      if (!ASPECTS.some((a) => a.value === swapped)) { cw = Number(m[2]); ch = Number(m[1]); }
      app.ui = { ...app.ui, aspect: swapped };
    }
    app.commit(dir === 1 ? 'Rotate right' : 'Rotate left', { transform: rotateQuarter(app.state.transform, dir) });
  };
  return group([
    still(h('h2', null, 'Crop')), aspects, when(() => !isPreset(), custom),
    slider({
      label: 'Straighten', min: -45, max: 45, step: 0.1, unit: '°', get: (s) => s.transform.angle,
      input: (v) => app.straighten(v, null), commit: (v) => app.straighten(v, 'Straighten'),
    }),
    still(h('div', { class: 'tiles four' },
      button({ label: 'Left', icon: 'rotateLeft', onClick: () => turn(-1) }), button({ label: 'Right', icon: 'rotateRight', onClick: () => turn(1) }),
      button({ label: 'Mirror', icon: 'flipH', onClick: () => app.commit('Flip horizontal', { transform: flip(app.state.transform, 'h') }) }),
      button({ label: 'Flip', icon: 'flipV', onClick: () => app.commit('Flip vertical', { transform: flip(app.state.transform, 'v') }) }))),
    still(h('h3', { class: 'caption' }, 'Resize')), size,
    { el: originalSize, sync: (s) => { originalSize.hidden = !s.transform.resize; } },
    still(row(button({ label: 'Reset transform', icon: 'reset', kind: 'quiet', onClick: () => { app.ui = { ...app.ui, aspect: 'free' }; app.commit('Transform reset', { transform: NEUTRAL_TRANSFORM }); } }))),
  ], 'panel-body');
}
