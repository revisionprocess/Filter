import { EMPTY_MASK, NEUTRAL_ADJUST, NO_FILTER, maskIsEmpty } from '../../state/defaults';
import type { Adjust, EditState, FilterId } from '../../state/types';
import { FILTERS } from '../../engine/filters';
import type { App, PaintMode } from '../app';
import { button, dynamic, group, row, section, segmented, slider, still, toggle, when } from '../controls';
import type { View } from '../controls';
import { h } from '../dom';
import { icon } from '../icons';
import { ADJUST_LABELS, adjustSlider } from './adjust';
import { brushControls, scopeControl } from './shared';

const LOCAL: readonly (keyof Adjust)[] = [
  'exposure', 'contrast', 'highlights', 'shadows', 'saturation', 'temperature', 'tint', 'hue', 'clarity', 'texture', 'sharpness', 'denoise', 'blur',
];

export function selectPanel(app: App): View {
  const mode = segmented({
    label: 'Select mode', options: [{ value: 'subject' as const, label: 'Selection' }, { value: 'masks' as const, label: 'Adjustment masks' }],
    get: () => app.ui.selectMode, set: (selectMode) => app.setUi({ selectMode, paint: 'none' }),
  });
  return group([mode, dynamic(() => app.ui.selectMode, () => (app.ui.selectMode === 'subject' ? subject(app) : masks(app)))], 'panel-body');
}

function paintTools(app: App): View {
  const tools = segmented<PaintMode>({
    label: 'Mask tool', tiles: true,
    options: [
      { value: 'add', label: 'Paint', icon: 'brush' }, { value: 'erase', label: 'Erase', icon: 'eraser' },
      { value: 'lasso-add', label: 'Lasso add', icon: 'lassoAdd' }, { value: 'lasso-erase', label: 'Lasso cut', icon: 'lassoErase' },
    ],
    get: () => app.ui.paint, set: (paint) => app.setUi({ paint: app.ui.paint === paint ? 'none' : paint }),
  });
  return group([tools, when(() => app.ui.paint === 'add' || app.ui.paint === 'erase', brushControls(() => app.ui.brush, (brush) => app.setUi({ brush })))]);
}

/** Feather, invert and overlay: shared by the selection and by masks. */
function maskTools(app: App): View {
  const mask = () => app.activeMask?.mask ?? EMPTY_MASK;
  return group([
    slider({
      label: 'Feather', min: 0, max: 100, get: () => mask().feather,
      input: (feather) => app.setActiveMask({ ...mask(), feather }, null), commit: (feather) => app.setActiveMask({ ...mask(), feather }, 'Feather'),
    }),
    toggle('Show overlay', () => app.ui.overlay, (overlay) => app.setUi({ overlay })),
  ]);
}

/** Inverts what is seen, including anything painted on top. */
function invertMask(app: App): void {
  const m = app.activeMask?.mask;
  if (!m) return;
  app.setActiveMask({
    ...m, invert: !m.invert, strokes: m.strokes.map((s) => ({ ...s, mode: s.mode === 'add' ? 'erase' as const : 'add' as const })),
  }, 'Selection inverted');
}

function subject(app: App): View {
  const has = (s: EditState) => !maskIsEmpty(s.selection);
  const color = h('input', { type: 'color', 'aria-label': 'Background colour' });
  color.addEventListener('input', () => app.preview({ background: { mode: 'color', color: color.value } }));
  color.addEventListener('change', () => app.commit('Background colour', { background: { mode: 'color', color: color.value } }));
  const background = segmented({
    label: 'Background', options: [{ value: 'keep' as const, label: 'Keep' }, { value: 'transparent' as const, label: 'Remove' }, { value: 'color' as const, label: 'Colour' }],
    get: (s) => s.background.mode,
    set: (v) => { app.commit('Background', { background: { ...app.state.background, mode: v } }); if (v !== 'keep') app.needSelection(); },
  });
  return group([
    still(row(
      button({ label: 'Select subject', icon: 'wand', kind: 'solid', onClick: () => void app.selectSubject() }),
      button({ label: 'Select background', onClick: () => void app.selectSubject(true) }))),
    paintTools(app),
    when(has, group([
      maskTools(app),
      still(row(
        button({ label: 'Invert', onClick: () => invertMask(app) }),
        button({ label: 'Clear', onClick: () => app.commit('Selection cleared', { selection: null, filterScope: 'all', background: { ...app.state.background, mode: 'keep' } }) }))),
      still(h('h3', { class: 'caption' }, 'Background')), background,
      when((s) => s.background.mode === 'color', { el: h('label', { class: 'field' }, h('span', null, 'Colour'), color), sync: (s) => { color.value = s.background.color; } }),
      still(h('h3', { class: 'caption' }, 'Apply filter to')), scopeControl(app),
      still(button({ label: 'Adjust this selection', icon: 'plus', onClick: () => app.addMask(app.state.selection!, 'Selection') })),
    ])),
    when((s) => !has(s), still(h('p', { class: 'dim' }, 'Select the subject automatically, or paint over what you want. Selection runs on this device.'))),
  ]);
}

function masks(app: App): View {
  const list = h('ul', { class: 'masks' });
  let shown: unknown[] = [];
  const listView: View = {
    el: list,
    sync: (s) => {
      if (shown[0] === s.masks && shown[1] === app.ui.maskId) return;
      shown = [s.masks, app.ui.maskId];
      list.hidden = !s.masks.length;
      list.replaceChildren(...s.masks.map((m) => {
        const patch = (change: object) => s.masks.map((x) => (x.id === m.id ? { ...x, ...change } : x));
        return h('li', { class: m.id === app.ui.maskId ? 'on' : '' },
          h('button', { type: 'button', class: 'pick', 'aria-pressed': String(m.id === app.ui.maskId), onclick: () => app.setUi({ maskId: m.id === app.ui.maskId ? null : m.id, paint: 'none' }) },
            h('span', null, m.name), h('small', null, describe(m.adjust, m.filter.id))),
          h('button', { type: 'button', class: 'btn quiet only', 'aria-label': `${m.enabled ? 'Hide' : 'Show'} ${m.name}`, onclick: () => app.commit(m.enabled ? 'Mask hidden' : 'Mask shown', { masks: patch({ enabled: !m.enabled }) }) }, icon(m.enabled ? 'eye' : 'eyeOff')),
          h('button', { type: 'button', class: 'btn quiet only', 'aria-label': `Delete ${m.name}`, onclick: () => { if (app.ui.maskId === m.id) app.ui = { ...app.ui, maskId: null, paint: 'none' }; app.commit('Mask deleted', { masks: s.masks.filter((x) => x.id !== m.id) }); } }, icon('trash')));
      }));
    },
  };
  const nextName = () => `Mask ${app.state.masks.length + 1}`;
  const fromSubject = async (background: boolean) => {
    if (!app.photo!.assets.has('subject')) {
      const before = app.state.selection;
      if (!(await app.selectSubject())) return;
      // The user asked for a mask, not for a selection.
      if (maskIsEmpty(before)) app.history.undo();
    }
    app.addMask({ ...EMPTY_MASK, base: 'subject', invert: background }, background ? 'Background' : 'Subject');
  };
  return group([
    listView,
    still(row(
      button({ label: 'Brush mask', icon: 'plus', kind: 'solid', onClick: () => app.addMask(EMPTY_MASK, nextName()) }),
      button({ label: 'Subject', icon: 'plus', onClick: () => void fromSubject(false) }),
      button({ label: 'Background', icon: 'plus', onClick: () => void fromSubject(true) }))),
    when(() => !app.currentMask, still(h('p', { class: 'dim' }, 'A mask limits adjustments to the area you paint. Add as many as you need; each one is independent.'))),
    dynamic(() => app.currentMask?.id ?? '', () => (app.currentMask ? maskEditor(app) : still(h('div')))),
  ]);
}

function describe(a: Partial<Adjust>, filter: FilterId): string {
  const parts = (Object.keys(a) as (keyof Adjust)[]).filter((k) => a[k] !== NEUTRAL_ADJUST[k]).map((k) => ADJUST_LABELS[k]);
  if (filter !== 'none') parts.unshift(FILTERS.find((f) => f.id === filter)!.name);
  return parts.length ? parts.slice(0, 3).join(', ') : 'No adjustments yet';
}

function maskEditor(app: App): View {
  const adjust = (key: keyof Adjust) => adjustSlider(key, () => app.currentMask?.adjust[key] ?? NEUTRAL_ADJUST[key], (v, done) => {
    const patch = app.maskPatch({ adjust: { ...app.currentMask!.adjust, [key]: v } });
    if (done) app.commit(`Mask ${ADJUST_LABELS[key].toLowerCase()}`, patch); else app.preview(patch);
  });
  const name = h('input', { type: 'text', class: 'text', maxlength: 40, 'aria-label': 'Mask name' });
  name.addEventListener('change', () => app.commit('Mask renamed', app.maskPatch({ name: name.value.trim() || 'Mask' })));
  // Whole-image looks that depend on the selection make no sense inside a mask.
  const choices = FILTERS.filter((f) => f.special !== 'portrait' && f.special !== 'poster');
  const filter = h('select', { class: 'text', 'aria-label': 'Filter inside mask' }, choices.map((f) => h('option', { value: f.id }, f.id === 'none' ? 'No filter' : f.name)));
  filter.addEventListener('change', () => app.commit('Mask filter', app.maskPatch({ filter: { ...NO_FILTER, id: filter.value as FilterId } })));
  return group([
    paintTools(app), maskTools(app),
    still(row(button({ label: 'Invert mask', onClick: () => invertMask(app) }))),
    section('Mask adjustments', LOCAL.map(adjust), { open: true, note: () => Object.entries(app.currentMask?.adjust ?? {}).some(([k, v]) => v !== NEUTRAL_ADJUST[k as keyof Adjust]) }),
    section('Mask filter', [
      { el: h('label', { class: 'field' }, h('span', null, 'Filter'), filter), sync: () => { filter.value = app.currentMask?.filter.id ?? 'none'; } },
      when(() => (app.currentMask?.filter.id ?? 'none') !== 'none', slider({
        label: 'Intensity', min: 0, max: 100, neutral: 100, unit: '%', get: () => app.currentMask?.filter.intensity ?? 100,
        input: (v) => app.preview(app.maskPatch({ filter: { ...app.currentMask!.filter, intensity: v } })),
        commit: (v) => app.commit('Mask filter intensity', app.maskPatch({ filter: { ...app.currentMask!.filter, intensity: v } })),
      })),
    ], { note: () => (app.currentMask?.filter.id ?? 'none') !== 'none' }),
    { el: h('label', { class: 'field' }, h('span', null, 'Name'), name), sync: () => { if (document.activeElement !== name) name.value = app.currentMask?.name ?? ''; } },
  ]);
}
