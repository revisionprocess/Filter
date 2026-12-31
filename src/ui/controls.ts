import { clamp, h } from './dom';
import { icon } from './icons';
import type { IconName } from './icons';
import type { EditState } from '../state/types';

/** A piece of interface that follows the edit state. */
export interface View { el: HTMLElement; sync(s: EditState): void }

let ids = 0;
export const uid = (): string => `c${++ids}`;

export interface SliderOptions {
  label: string;
  min: number;
  max: number;
  step?: number;
  neutral?: number;
  unit?: string;
  get(s: EditState): number;
  /** Called while dragging. */
  input(v: number): void;
  /** Called once when the gesture ends. */
  commit(v: number): void;
}

/** Ruler slider with a typed value and a reset button. */
export function slider(o: SliderOptions): View {
  const id = uid();
  const step = o.step ?? 1, neutral = o.neutral ?? (o.min < 0 ? 0 : o.min);
  const digits = step < 1 ? String(step).split('.')[1]!.length : 0;
  const text = (v: number) => v.toFixed(digits);
  const range = h('input', { type: 'range', id, min: o.min, max: o.max, step, 'aria-describedby': o.unit ? `${id}u` : undefined });
  const field = h('input', { type: 'text', inputmode: o.min < 0 ? 'text' : 'decimal', class: 'num', 'aria-label': `${o.label} value`, autocomplete: 'off' });
  const reset = h('button', { type: 'button', class: 'reset', 'aria-label': `Reset ${o.label}`, title: 'Reset' }, icon('reset'));
  const ruler = h('div', { class: 'ruler' }, range);
  const el = h('div', { class: 'slider' },
    h('label', { for: id }, o.label), reset,
    h('span', { class: 'val' }, field, o.unit && h('span', { id: `${id}u` }, o.unit)), ruler);
  let current = NaN;

  const show = (v: number) => {
    current = v;
    range.value = String(v);
    if (document.activeElement !== field) field.value = text(v);
    const at = (x: number) => (x - o.min) / (o.max - o.min);
    ruler.style.setProperty('--from', String(Math.min(at(v), at(neutral))));
    ruler.style.setProperty('--to', String(Math.max(at(v), at(neutral))));
    ruler.style.setProperty('--zero', String(at(neutral)));
    reset.toggleAttribute('data-on', Math.abs(v - neutral) > step / 2);
    reset.disabled = Math.abs(v - neutral) <= step / 2;
  };
  range.addEventListener('input', () => { show(Number(range.value)); o.input(current); });
  range.addEventListener('change', () => { o.commit(Number(range.value)); });
  const type = () => {
    const v = parseFloat(field.value.replace(',', '.').replace('−', '-'));
    if (Number.isFinite(v)) {
      const snapped = clamp(Math.round(v / step) * step, o.min, o.max);
      if (Math.abs(snapped - current) > step / 1000) { show(snapped); o.commit(snapped); }
    }
    field.value = text(current);
  };
  field.addEventListener('change', type);
  field.addEventListener('focus', () => field.select());
  field.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { type(); field.select(); }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const v = clamp(current + step * (e.shiftKey ? 10 : 1) * (e.key === 'ArrowUp' ? 1 : -1), o.min, o.max);
      show(v);
      field.value = text(v);
      o.commit(v);
    }
  });
  const toNeutral = () => { if (!reset.disabled) { show(neutral); o.commit(neutral); } };
  reset.addEventListener('click', toNeutral);
  range.addEventListener('dblclick', toNeutral);
  return { el, sync: (s) => { const v = o.get(s); if (v !== current) show(v); } };
}

export interface ButtonOptions {
  label: string;
  icon?: IconName;
  kind?: 'solid' | 'line' | 'quiet';
  /** Hides the text, leaving it as the accessible name. */
  iconOnly?: boolean;
  onClick(): void;
}

export function button(o: ButtonOptions): HTMLButtonElement {
  return h('button', {
    type: 'button', class: `btn ${o.kind ?? 'line'}${o.iconOnly ? ' only' : ''}`, onclick: o.onClick,
    ...(o.iconOnly ? { 'aria-label': o.label, title: o.label } : {}),
  }, o.icon && icon(o.icon), !o.iconOnly && h('span', null, o.label));
}

export interface SegmentedOptions<T extends string> {
  label: string;
  options: readonly { value: T; label: string; icon?: IconName }[];
  /** Icons above labels, laid out as tiles. */
  tiles?: boolean;
  get(s: EditState): T | null;
  set(v: T): void;
}

/** Single-choice button group with roving focus. */
export function segmented<T extends string>(o: SegmentedOptions<T>): View {
  const buttons = o.options.map((opt) => h('button', {
    type: 'button', role: 'radio', onclick: () => o.set(opt.value),
  }, opt.icon && icon(opt.icon), h('span', null, opt.label)));
  const el = h('div', { class: o.tiles ? 'tiles' : 'segmented', role: 'radiogroup', 'aria-label': o.label }, buttons);
  el.addEventListener('keydown', (e) => {
    const dir = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!dir) return;
    e.preventDefault();
    e.stopPropagation();
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const n = (i + dir + buttons.length) % buttons.length;
    buttons[n]!.focus();
    o.set(o.options[n]!.value);
  });
  return {
    el,
    sync: (s) => {
      const v = o.get(s);
      const at = Math.max(0, o.options.findIndex((x) => x.value === v));
      buttons.forEach((b, i) => {
        b.setAttribute('aria-checked', String(o.options[i]!.value === v));
        b.tabIndex = i === at ? 0 : -1;
      });
    },
  };
}

export function toggle(label: string, get: (s: EditState) => boolean, set: (v: boolean) => void): View {
  const box = h('input', { type: 'checkbox', role: 'switch' });
  box.addEventListener('change', () => set(box.checked));
  return { el: h('label', { class: 'toggle' }, h('span', null, label), box), sync: (s) => { box.checked = get(s); } };
}

const openSections = new Map<string, boolean>();

/** Collapsible group; remembers whether it was open. */
export function section(title: string, views: readonly View[], options: { open?: boolean; note?: (s: EditState) => boolean } = {}): View {
  const dot = h('i', { class: 'dot', title: 'Changed' });
  const el = h('details', { class: 'section', open: openSections.get(title) ?? options.open ?? false },
    h('summary', null, h('h3', null, title), dot, icon('chevron')),
    h('div', { class: 'body' }, views.map((v) => v.el)));
  el.addEventListener('toggle', () => openSections.set(title, el.open));
  return { el, sync: (s) => { for (const v of views) v.sync(s); dot.hidden = !options.note?.(s); } };
}

export const still = (el: HTMLElement): View => ({ el, sync: () => {} });
export const row = (...children: HTMLElement[]): HTMLElement => h('div', { class: 'row' }, children);

/** Several views as one. */
export function group(views: readonly View[], className = 'group'): View {
  return { el: h('div', { class: className }, views.map((v) => v.el)), sync: (s) => views.forEach((v) => v.sync(s)) };
}

/** Shows a view only while a condition holds. */
export function when(test: (s: EditState) => boolean, view: View): View {
  return { el: view.el, sync: (s) => { const on = test(s); view.el.hidden = !on; if (on) view.sync(s); } };
}

/** Rebuilds its content whenever `key` changes. */
export function dynamic(key: (s: EditState) => string, build: (s: EditState) => View): View {
  const el = h('div', { class: 'group' });
  let last: string | null = null, view: View | null = null;
  return {
    el,
    sync: (s) => {
      const k = key(s);
      if (k !== last) { last = k; view = build(s); el.replaceChildren(view.el); }
      view!.sync(s);
    },
  };
}
