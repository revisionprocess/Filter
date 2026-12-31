import { pickSettings } from '../../state/defaults';
import { loadPresets, savePresets } from '../../state/storage';
import type { Preset } from '../../state/storage';
import type { EditState, FilterId } from '../../state/types';
import { FILTERS, filterDef } from '../../engine/filters';
import type { App } from '../app';
import { button, group, row, section, slider, still, when } from '../controls';
import type { View } from '../controls';
import { h } from '../dom';
import { icon } from '../icons';
import { filterControls, scopeControl } from './shared';

export function filtersPanel(app: App): View {
  const name = h('h2'), about = h('p', { class: 'dim' });
  const head: View = {
    el: h('header', { class: 'head' }, name, about),
    sync: (s) => { const d = filterDef(s.filter.id); name.textContent = d.name; about.textContent = d.id === 'none' ? 'Pick a filter to begin. Every edit stays reversible.' : d.about; },
  };
  const active = (s: EditState) => s.filter.id !== 'none';
  const intensity = slider({
    label: 'Intensity', min: 0, max: 100, neutral: 100, unit: '%', get: (s) => s.filter.intensity,
    input: (v) => app.preview({ filter: { ...app.state.filter, intensity: v } }),
    commit: (v) => app.commit('Intensity', { filter: { ...app.state.filter, intensity: v } }),
  });
  intensity.el.classList.add('lead');
  return group([
    head,
    when(active, intensity),
    when(active, filterControls(app, (s) => s.filter, (filter) => ({ filter }))),
    when((s) => active(s) && s.filter.id !== 'portrait', scopeControl(app)),
    presets(app),
  ], 'panel-body');
}

function presets(app: App): View {
  let list = loadPresets();
  const items = h('ul', { class: 'presets' });
  const input = h('input', { type: 'text', class: 'text', placeholder: 'Preset name', maxlength: 40, 'aria-label': 'Preset name' });
  const store = (next: Preset[]) => {
    if (!savePresets(next)) { app.notices.info('This browser blocks local storage, so presets cannot be saved.'); return; }
    list = next;
    draw();
  };
  const draw = () => {
    items.replaceChildren(...list.map((p) => h('li', null,
      h('button', { type: 'button', class: 'preset', onclick: () => app.applySettings(p.settings, `Preset ${p.name}`) }, h('span', null, p.name), h('small', null, filterDef(p.settings.filter.id).name)),
      h('button', { type: 'button', class: 'btn quiet only', 'aria-label': `Delete preset ${p.name}`, onclick: () => store(list.filter((x) => x !== p)) }, icon('trash')))));
    items.hidden = !list.length;
  };
  draw();
  const form = h('form', { class: 'row', onsubmit: (e: Event) => {
    e.preventDefault();
    const name = input.value.trim() || `${filterDef(app.state.filter.id).name} ${list.length + 1}`;
    store([...list, { id: `p${Date.now().toString(36)}`, name, settings: pickSettings(app.state) }]);
    input.value = '';
  } }, input, h('button', { type: 'submit', class: 'btn line' }, 'Save'));
  return section('Presets', [
    still(items), still(form),
    still(row(button({ label: 'Copy settings', icon: 'copy', onClick: () => app.copySettings() }), button({ label: 'Paste settings', icon: 'paste', onClick: () => app.pasteSettings() }))),
  ]);
}

/** Live thumbnails of every filter, rendered from the open photo. */
export class Filmstrip {
  readonly el: HTMLElement;
  private readonly items = new Map<FilterId, { button: HTMLButtonElement; canvas: HTMLCanvasElement }>();
  private queue: FilterId[] = [];
  private key: unknown[] = [];
  private running = false;

  constructor(private readonly app: App) {
    this.el = h('div', { class: 'strip', role: 'radiogroup', 'aria-label': 'Filters' }, FILTERS.map((f) => {
      const canvas = h('canvas', { 'aria-hidden': 'true' });
      const btn = h('button', { type: 'button', role: 'radio', title: f.about, onclick: () => app.chooseFilter(f.id) }, canvas, h('span', null, f.name));
      this.items.set(f.id, { button: btn, canvas });
      return btn;
    }));
    this.el.addEventListener('keydown', (e) => {
      const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (!d) return;
      e.preventDefault();
      e.stopPropagation();
      const i = FILTERS.findIndex((f) => f.id === app.state.filter.id);
      const next = FILTERS[(i + d + FILTERS.length) % FILTERS.length]!;
      app.chooseFilter(next.id);
      this.items.get(next.id)!.button.focus();
    });
    // A mouse wheel only turns one way; let it move the strip sideways.
    this.el.addEventListener('wheel', (e) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { e.preventDefault(); this.el.scrollLeft += e.deltaY; }
    }, { passive: false });
  }

  sync(s: EditState): void {
    for (const [id, { button: b }] of this.items) {
      const on = id === s.filter.id;
      if (on && b.getAttribute('aria-checked') !== 'true') {
        const left = b.offsetLeft - (this.el.clientWidth - b.offsetWidth) / 2;
        const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
        this.el.scrollTo({ left, behavior: calm ? 'auto' : 'smooth' });
      }
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    }
    // Everything a thumbnail depends on, except the chosen filter itself.
    const key = [this.app.photo, this.app.renderer, s.adjust, s.hsl, s.curves, s.masks, s.transform, s.selection, s.retouch];
    if (key.every((v, i) => v === this.key[i])) return;
    this.key = key;
    this.queue = FILTERS.map((f) => f.id);
    if (!this.running) { this.running = true; this.next(); }
  }

  /** Draws one thumbnail per idle moment, so editing stays responsive. */
  private next(): void {
    const id = this.queue.shift();
    if (!id || !this.app.photo) { this.running = false; return; }
    const idle = window.requestIdleCallback ?? ((fn: () => void) => setTimeout(fn, 16));
    idle(() => {
      const { app } = this;
      if (app.photo && !app.ui.busy && !app.renderer.gpu.gl.isContextLost()) {
        const { canvas } = this.items.get(id)!;
        const committed = app.history.committed;
        const state: EditState = {
          ...committed, filter: { id, intensity: 100, params: id === committed.filter.id ? committed.filter.params : {} },
          filterScope: 'all', effects: { ...committed.effects, grain: 0, leaks: 0 }, background: { mode: 'keep', color: '#ffffff' },
        };
        const out = app.renderer.render(app.photo.job(state, 240), 'byte');
        canvas.width = out.w;
        canvas.height = out.h;
        canvas.getContext('2d')!.putImageData(new ImageData(app.renderer.gpu.read(out), out.w, out.h), 0, 0);
        app.renderer.gpu.release(out);
      }
      this.next();
    }, { timeout: 400 });
  }
}
