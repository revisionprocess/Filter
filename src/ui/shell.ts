import { createEditState } from '../state/defaults';
import { clearStorage } from '../state/storage';
import { histogram } from '../engine/analysis';
import type { Histogram } from '../engine/analysis';
import type { App, Tab } from './app';
import { button } from './controls';
import type { View } from './controls';
import { clamp, h } from './dom';
import { icon } from './icons';
import type { IconName } from './icons';
import { adjustPanel } from './panels/adjust';
import { exportPanel } from './panels/export';
import { Filmstrip, filtersPanel } from './panels/filters';
import { retouchPanel } from './panels/retouch';
import { selectPanel } from './panels/select';
import { transformPanel } from './panels/transform';
import type { Stage } from './stage';

const TABS: readonly { id: Tab; label: string; icon: IconName }[] = [
  { id: 'filters', label: 'Filters', icon: 'filters' }, { id: 'adjust', label: 'Adjust', icon: 'adjust' }, { id: 'transform', label: 'Transform', icon: 'transform' },
  { id: 'select', label: 'Select', icon: 'select' }, { id: 'retouch', label: 'Retouch', icon: 'retouch' }, { id: 'export', label: 'Export', icon: 'export' },
];

const SHORTCUTS: readonly [keys: string, action: string][] = [
  ['Ctrl/⌘ O', 'Open a photo'], ['Ctrl/⌘ Z', 'Undo'], ['Ctrl/⌘ Shift Z', 'Redo'], ['Ctrl/⌘ E', 'Go to Export'], ['1 to 6', 'Switch between tools'],
  ['\\ (hold)', 'View the original'], ['C', 'Compare before and after'], ['+  −  0', 'Zoom in, zoom out, fit'], ['Space + drag', 'Move around while zoomed'],
  ['[  ]', 'Brush size'], ['Shift [  ]', 'Brush hardness'], ['X', 'Switch between paint and erase'], ['Alt-click', 'Set clone or heal source; paint the opposite way in masks'], ['Double-click slider', 'Reset it'], ['?', 'This list'],
];

/** Builds the application frame and keeps it in step with the edit. */
export function mountShell(app: App, stage: Stage, root: HTMLElement): void {
  const picker = h('input', { type: 'file', accept: 'image/*', hidden: true, 'aria-label': 'Choose a photo' });
  picker.addEventListener('change', () => { const f = picker.files?.[0]; picker.value = ''; if (f) void open(f); });
  const choose = () => picker.click();
  const open = async (file: File) => {
    if (app.hasUnsavedWork && !(await confirm('Open another photo?', 'Changes to the current photo have not been saved and will be lost.', 'Open anyway'))) return;
    await app.open(file, file.name || 'photo');
  };

  // ---- top bar ----
  const undo = button({ label: 'Undo', icon: 'undo', kind: 'quiet', iconOnly: true, onClick: () => app.history.undo() });
  const redo = button({ label: 'Redo', icon: 'redo', kind: 'quiet', iconOnly: true, onClick: () => app.history.redo() });
  const historyButton = button({ label: 'Edit history', icon: 'history', kind: 'quiet', iconOnly: true, onClick: () => showHistory() });
  const compare = button({ label: 'Compare before and after', icon: 'compare', kind: 'quiet', iconOnly: true, onClick: () => app.setUi({ split: app.ui.split === null ? 0.5 : null }) });
  const menuButton = button({ label: 'More', icon: 'menu', kind: 'quiet', iconOnly: true, onClick: () => showMenu() });
  const tools = h('div', { class: 'tools' }, undo, redo, historyButton, compare);
  const top = h('header', { class: 'top' }, h('h1', { class: 'brand' }, 'Filter'), tools, h('div', { class: 'end' }, button({ label: 'Open', icon: 'open', kind: 'quiet', onClick: choose }), menuButton));

  // ---- navigation ----
  const tabs = TABS.map((t) => h('button', {
    type: 'button', role: 'tab', id: `tab-${t.id}`, 'aria-controls': 'panel',
    onclick: () => app.setUi(app.ui.tab === t.id && narrow.matches ? { panelOpen: !app.ui.panelOpen } : { tab: t.id, panelOpen: true, holdOriginal: false }),
  }, icon(t.icon), h('span', null, t.label)));
  const nav = h('nav', { class: 'nav', 'aria-label': 'Tools' }, h('div', { role: 'tablist' }, tabs));
  nav.addEventListener('keydown', (e) => {
    const d = ['ArrowRight', 'ArrowDown'].includes(e.key) ? 1 : ['ArrowLeft', 'ArrowUp'].includes(e.key) ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    e.stopPropagation();
    const i = (TABS.findIndex((t) => t.id === app.ui.tab) + d + TABS.length) % TABS.length;
    app.setUi({ tab: TABS[i]!.id, panelOpen: true });
    tabs[i]!.focus();
  });
  const narrow = matchMedia('(max-width: 859px)');

  // ---- welcome ----
  const welcome = h('div', { class: 'welcome' },
    h('div', { class: 'finder' }, h('i'), h('i'), h('i'), h('i'),
      h('p', { class: 'title' }, 'Open a photo and give it a point of view.'),
      button({ label: 'Choose photo', kind: 'solid', onClick: choose }),
      h('p', { class: 'dim drop' }, 'or drop one here')),
    h('p', { class: 'dim' }, 'Your photo never leaves this device. No account, no upload, no watermark.'));

  const strip = new Filmstrip(app);
  const panel = h('aside', { class: 'panel', id: 'panel', role: 'tabpanel' });
  root.append(top, nav, h('main', { class: 'work' }, stage.el, welcome), strip.el, panel, picker, app.notices.el);

  // ---- panels ----
  let drawHistogram: ((d: Histogram) => void) | null = null;
  const build: Record<Tab, () => View> = {
    filters: () => filtersPanel(app), adjust: () => adjustPanel(app, (fn) => { drawHistogram = fn; }), transform: () => transformPanel(app),
    select: () => selectPanel(app), retouch: () => retouchPanel(app), export: () => exportPanel(app),
  };
  const panels = new Map<Tab, View>();
  let current: Tab | null = null;

  const measure = (final: Parameters<Stage['onRendered']>[0]) => {
    if (app.ui.tab !== 'adjust' || !drawHistogram) return;
    drawHistogram(histogram(app.renderer.sample(final, 320).data));
  };
  stage.onRendered = measure;

  const sync = () => {
    const { photo, ui, history, state } = app;
    root.classList.toggle('empty', !photo);
    root.classList.toggle('collapsed', !ui.panelOpen);
    root.dataset['tab'] = ui.tab;
    root.toggleAttribute('data-busy', ui.busy);
    welcome.hidden = !!photo;
    undo.disabled = !photo || ui.busy || !history.canUndo;
    redo.disabled = !photo || ui.busy || !history.canRedo;
    historyButton.disabled = compare.disabled = !photo;
    compare.setAttribute('aria-pressed', String(ui.split !== null));
    tabs.forEach((t, i) => {
      const on = TABS[i]!.id === ui.tab;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      t.disabled = !photo;
    });
    strip.el.hidden = !photo || ui.tab !== 'filters';
    panel.hidden = !photo || !ui.panelOpen;
    panel.inert = ui.busy;
    if (!photo) return;
    let view = panels.get(ui.tab);
    if (!view) panels.set(ui.tab, (view = build[ui.tab]()));
    if (current !== ui.tab) {
      current = ui.tab;
      panel.setAttribute('aria-labelledby', `tab-${ui.tab}`);
      panel.replaceChildren(view.el);
      panel.scrollTop = 0;
      if (ui.tab === 'adjust') stage.invalidate();
    }
    view.sync(state);
    if (ui.tab === 'filters' && state === history.committed) strip.sync(state);
  };
  app.on((kind) => {
    if (kind === 'photo') { panels.clear(); current = null; drawHistogram = null; }
    sync();
  });
  sync();

  // ---- dialogs ----
  const dialog = (title: string, ...content: (HTMLElement | string)[]): HTMLDialogElement => {
    const d = h('dialog', { 'aria-label': title },
      h('header', null, h('h2', null, title), h('button', { type: 'button', class: 'btn quiet only', 'aria-label': 'Close', onclick: () => d.close() }, icon('close'))), ...content);
    d.addEventListener('close', () => d.remove());
    d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
    root.append(d);
    d.showModal();
    return d;
  };

  const confirm = (title: string, text: string, action: string): Promise<boolean> => new Promise((resolve) => {
    let ok = false;
    const d = dialog(title, h('p', null, text), h('div', { class: 'row' },
      h('button', { type: 'button', class: 'btn solid', onclick: () => { ok = true; d.close(); } }, action),
      h('button', { type: 'button', class: 'btn line', onclick: () => d.close() }, 'Cancel')));
    d.addEventListener('close', () => resolve(ok));
  });

  const showHistory = () => {
    const { list, position } = app.history;
    const items = list.map((e, i) => h('li', null, h('button', { type: 'button', class: i > position ? 'future' : '', 'aria-current': i === position ? 'step' : undefined, onclick: () => { app.history.go(i); d.close(); } }, e.label)));
    const d = dialog('History', h('ol', { class: 'steps' }, items.reverse()));
    d.querySelector<HTMLElement>('[aria-current]')?.focus();
  };

  const showShortcuts = () => dialog('Keyboard shortcuts', h('dl', { class: 'keys' }, SHORTCUTS.flatMap(([k, a]) => [h('dt', null, k), h('dd', null, a)])));

  const showMenu = () => {
    const item = (label: string, run: () => void, disabled = false) => h('button', { type: 'button', class: 'item', disabled, onclick: () => { d.close(); run(); } }, label);
    const none = !app.photo;
    const d = dialog('Filter',
      item('Open photo', choose), item('Copy settings', () => app.copySettings(), none), item('Paste settings', () => app.pasteSettings(), none),
      item('Reset all changes', () => { app.ui = { ...app.ui, maskId: null, paint: 'none' }; app.history.commit('Reset all', createEditState(app.state.seed)); }, none || app.history.position === 0),
      item('Keyboard shortcuts', showShortcuts), item('Privacy and stored data', showPrivacy));
  };

  const showPrivacy = () => {
    const d = dialog('Privacy',
      h('p', null, 'Photos are opened, edited and saved entirely in this browser. Nothing is uploaded and nothing is tracked.'),
      h('p', null, 'The selection model is downloaded from this site the first time you use it, then runs on your device.'),
      h('p', null, 'Only your presets and copied settings are stored, in this browser.'),
      h('button', { type: 'button', class: 'btn line', onclick: () => {
        clearStorage();
        panels.delete('filters');
        if (current === 'filters') current = null;
        d.close();
        sync();
        app.notices.info('Stored presets and settings were deleted.');
      } }, 'Delete stored data'));
  };

  // ---- drag and drop, paste ----
  let depth = 0;
  const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
  addEventListener('dragenter', (e) => { if (hasFiles(e)) { depth++; root.classList.add('dropping'); } });
  addEventListener('dragleave', (e) => { if (hasFiles(e) && --depth <= 0) { depth = 0; root.classList.remove('dropping'); } });
  addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    root.classList.remove('dropping');
    const f = e.dataTransfer!.files[0];
    if (f) void open(f);
  });
  addEventListener('paste', (e) => {
    const f = [...(e.clipboardData?.files ?? [])].find((x) => x.type.startsWith('image/'));
    if (f) void open(f);
  });

  // ---- keyboard ----
  const brush = (key: 'size' | 'hardness', factor: number) => {
    const { ui } = app;
    const which = ui.tab === 'retouch' ? 'retouchBrush' : 'brush';
    const b = ui[which];
    app.setUi({ [which]: { ...b, [key]: key === 'size' ? clamp(b.size * factor, 0.004, 0.4) : clamp(b.hardness + (factor > 1 ? 0.1 : -0.1), 0, 1) } });
  };
  addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement;
    if (t instanceof HTMLInputElement && !['range', 'checkbox', 'color'].includes(t.type) || t instanceof HTMLSelectElement) return;
    if (document.querySelector('dialog[open]')) return;
    const key = e.key.toLowerCase();
    if (e.ctrlKey || e.metaKey) {
      if (key === 'o') choose();
      else if (!app.photo || app.ui.busy) return;
      else if (key === 'z') { if (e.shiftKey) app.history.redo(); else app.history.undo(); }
      else if (key === 'y') app.history.redo();
      else if (key === 'e') app.setUi({ tab: 'export', panelOpen: true });
      else return;
      e.preventDefault();
      return;
    }
    if (e.key === '?') { showShortcuts(); return; }
    if (!app.photo || app.ui.busy || e.altKey) return;
    if (/^[1-6]$/.test(e.key)) app.setUi({ tab: TABS[Number(e.key) - 1]!.id, panelOpen: true });
    else if (e.key === '\\') { if (!e.repeat) app.setUi({ holdOriginal: true }); }
    else if (key === 'c') app.setUi({ split: app.ui.split === null ? 0.5 : null });
    else if (e.key === '+' || e.key === '=') stage.zoomBy(1.5);
    else if (e.key === '-') stage.zoomBy(1 / 1.5);
    else if (e.key === '0') stage.fit();
    else if (e.code === 'BracketLeft') brush(e.shiftKey ? 'hardness' : 'size', 1 / 1.2);
    else if (e.code === 'BracketRight') brush(e.shiftKey ? 'hardness' : 'size', 1.2);
    else if (key === 'x' && app.ui.tab === 'select' && app.ui.paint !== 'none') {
      const swap = { add: 'erase', erase: 'add', 'lasso-add': 'lasso-erase', 'lasso-erase': 'lasso-add', none: 'none' } as const;
      app.setUi({ paint: swap[app.ui.paint] });
    } else if (e.key === ' ' && !(t instanceof HTMLButtonElement) && !(t instanceof HTMLInputElement) && t.tagName !== 'SUMMARY') stage.handTool = true;
    else return;
    e.preventDefault();
  });
  addEventListener('keyup', (e) => {
    if (e.key === '\\') app.setUi({ holdOriginal: false });
    if (e.key === ' ') stage.handTool = false;
  });
  addEventListener('blur', () => { stage.handTool = false; if (app.ui.holdOriginal) app.setUi({ holdOriginal: false }); });
  addEventListener('beforeunload', (e) => { if (app.hasUnsavedWork) e.preventDefault(); });
}
