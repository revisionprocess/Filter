import { maskIsEmpty } from '../../state/defaults';
import type { Brush, EditState, FilterScope, FilterState, ParamValue } from '../../state/types';
import { filterDef, readParams } from '../../engine/filters';
import type { Control } from '../../engine/filters';
import { rgbToHex } from '../../engine/palette';
import type { App } from '../app';
import { button, dynamic, group, segmented, slider, still, toggle, when } from '../controls';
import type { View } from '../controls';
import { h } from '../dom';

/** The controls a filter declares, bound to wherever its state lives. */
export function filterControls(app: App, get: (s: EditState) => FilterState, patch: (f: FilterState) => Partial<EditState>): View {
  const set = (key: string, value: ParamValue, label: string | null) => {
    const f = get(app.state);
    const next = patch({ ...f, params: { ...f.params, [key]: value } });
    if (label) app.commit(label, next); else app.preview(next);
  };
  const build = (c: Control): View => {
    const read = (s: EditState) => readParams(get(s)).get<never>(c.key);
    switch (c.type) {
      case 'range':
        return slider({
          label: c.label, min: c.min, max: c.max, neutral: c.value, get: (s) => read(s), ...(c.unit ? { unit: c.unit } : {}),
          input: (v) => set(c.key, v, null), commit: (v) => set(c.key, v, c.label),
        });
      case 'toggle':
        return toggle(c.label, (s) => read(s), (v) => {
          set(c.key, v, c.label);
          if (v && c.key === 'keep') app.needSelection();
        });
      case 'choice':
        return segmented({ label: c.label, options: c.options.map(([value, label]) => ({ value, label })), get: (s) => read(s), set: (v) => set(c.key, v, c.label) });
      case 'date': {
        const input = h('input', { type: 'date', class: 'text', 'aria-label': c.label });
        input.addEventListener('change', () => { if (input.value) set(c.key, input.value, 'Date stamp'); });
        return when((s) => readParams(get(s)).on(c.needs), {
          el: h('label', { class: 'field' }, h('span', null, c.label), input), sync: (s) => { input.value = read(s); },
        });
      }
      case 'palette': return paletteControl(app, c, get, set);
    }
  };
  return dynamic((s) => get(s).id, (s) => {
    const def = filterDef(get(s).id);
    const views = def.controls.map(build);
    if (def.seeded) views.push(still(button({ label: 'New pattern', icon: 'dice', onClick: () => app.commit('New pattern', { seed: 1 + Math.floor(Math.random() * 0x7ffffffe) }) })));
    return group(views);
  });
}

function paletteControl(app: App, c: Extract<Control, { type: 'palette' }>, get: (s: EditState) => FilterState, set: (key: string, v: ParamValue, label: string | null) => void): View {
  const count = (s: EditState) => Math.round(readParams(get(s)).get<number>('colors'));
  const swatches = h('div', { class: 'swatches' });
  const auto = button({ label: 'Use photo colours', kind: 'quiet', onClick: () => set(c.key, [], 'Inks from photo') });
  let last = -1;
  const inputs: HTMLInputElement[] = [];
  return {
    el: h('div', { class: 'group' }, h('div', { class: 'caption' }, c.label, auto), swatches),
    sync: (s) => {
      if (!app.photo) return;
      const n = count(s);
      if (n !== last) {
        last = n;
        inputs.length = 0;
        for (let i = 0; i < n; i++) {
          const input = h('input', { type: 'color', 'aria-label': `Ink ${i + 1}, ${i === 0 ? 'darkest' : i === n - 1 ? 'lightest' : 'middle'} tones` });
          const value = () => {
            const list = [...readParams(get(app.state)).get<readonly (string | null)[]>(c.key)];
            while (list.length < i) list.push(null);
            list[i] = input.value;
            return list;
          };
          input.addEventListener('input', () => set(c.key, value(), null));
          input.addEventListener('change', () => set(c.key, value(), 'Ink colour'));
          inputs.push(input);
        }
        swatches.replaceChildren(...inputs);
      }
      const custom = readParams(get(s)).get<readonly (string | null)[]>(c.key);
      const colors = app.photo.palette(n).colors;
      inputs.forEach((input, i) => { input.value = custom[i] ?? rgbToHex(colors[i]!); });
      auto.hidden = !custom.some(Boolean);
    },
  };
}

export function scopeControl(app: App): View {
  return segmented<FilterScope>({
    label: 'Apply filter to',
    options: [{ value: 'all', label: 'Whole photo' }, { value: 'subject', label: 'Subject' }, { value: 'background', label: 'Background' }],
    get: (s) => s.filterScope,
    set: (v) => {
      app.commit('Filter area', { filterScope: v });
      if (v !== 'all' && maskIsEmpty(app.state.selection)) app.needSelection();
    },
  });
}

export function brushControls(get: () => Brush, set: (b: Brush) => void): View {
  const percent = (key: keyof Brush, label: string, min: number, max: number, scale = 100) => slider({
    label, min, max, neutral: min - 1, unit: '%', get: () => Math.round(get()[key] * scale),
    input: (v) => set({ ...get(), [key]: v / scale }), commit: (v) => set({ ...get(), [key]: v / scale }),
  });
  const views = [
    percent('size', 'Size', 1, 100, 250), percent('hardness', 'Hardness', 0, 100),
    percent('opacity', 'Opacity', 1, 100), percent('flow', 'Flow', 1, 100),
  ];
  return group(views, 'group brush');
}
