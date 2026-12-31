import { EMPTY_MASK, NO_FILTER, createEditState, maskIsEmpty, pickSettings, randomSeed } from '../state/defaults';
import { History } from '../state/history';
import { loadClipboard, saveClipboard } from '../state/storage';
import type { AdjustmentMask, Brush, CropRect, EditState, FilterId, Mask, Params, RetouchTool, Settings, Transform } from '../state/types';
import { filterDef } from '../engine/filters';
import { fitCrop } from '../engine/geometry';
import { Photo } from '../engine/photo';
import { Renderer } from '../engine/renderer';
import { NoSubjectError, segment } from '../segment/client';
import type { Notices } from './notices';

export type Tab = 'filters' | 'adjust' | 'transform' | 'select' | 'retouch' | 'export';
export type PaintMode = 'none' | 'add' | 'erase' | 'lasso-add' | 'lasso-erase';
type Point = readonly [number, number];

/** Interface state: which tool is active. Not part of the edit or its history. */
export interface UiState {
  tab: Tab;
  panelOpen: boolean;
  selectMode: 'subject' | 'masks';
  maskId: string | null;
  paint: PaintMode;
  brush: Brush;
  overlay: boolean;
  retouch: RetouchTool | null;
  retouchBrush: Brush;
  aligned: boolean;
  /** Where the clone stamp samples from, in source space. */
  cloneSource: Point | null;
  cloneOffset: Point | null;
  picking: boolean;
  aspect: string;
  /** Position of the before/after divider, or null. */
  split: number | null;
  holdOriginal: boolean;
  busy: boolean;
}

export class App {
  photo: Photo | null = null;
  renderer: Renderer;
  readonly history = new History(createEditState(1));
  ui: UiState = {
    tab: 'filters', panelOpen: true, selectMode: 'subject', maskId: null, paint: 'none',
    brush: { size: 0.08, hardness: 0.5, opacity: 1, flow: 0.6 }, overlay: true,
    retouch: null, retouchBrush: { size: 0.04, hardness: 0.5, opacity: 1, flow: 1 }, aligned: true,
    cloneSource: null, cloneOffset: null, picking: false, aspect: 'free', split: null, holdOriginal: false, busy: false,
  };
  /** State at the last export, to know whether leaving would lose work. */
  exported: EditState | null = null;
  private listeners = new Set<(kind: 'state' | 'ui' | 'photo') => void>();
  private cropIntent: { wanted: CropRect; got: CropRect } | null = null;
  private selecting: Promise<boolean> | null = null;

  constructor(private readonly gl: WebGL2RenderingContext, readonly notices: Notices) {
    this.renderer = new Renderer(gl);
    this.history.subscribe(() => this.emit('state'));
    const canvas = gl.canvas as HTMLCanvasElement;
    canvas.addEventListener('webglcontextlost', (e) => e.preventDefault());
    canvas.addEventListener('webglcontextrestored', () => {
      this.renderer = new Renderer(this.gl);
      this.photo?.attach(this.renderer);
      this.emit('photo');
    });
  }

  get state(): EditState { return this.history.state; }
  on(fn: (kind: 'state' | 'ui' | 'photo') => void): void { this.listeners.add(fn); }
  private emit(kind: 'state' | 'ui' | 'photo'): void { for (const fn of this.listeners) fn(kind); }

  setUi(patch: Partial<UiState>): void {
    this.ui = { ...this.ui, ...patch };
    this.emit('ui');
  }

  /** Records an edit as one history step. */
  commit(label: string, patch: Partial<EditState>): void { this.history.commit(label, { ...this.state, ...patch }); }
  /** Shows an edit while a gesture is in progress. */
  preview(patch: Partial<EditState>): void { this.history.preview({ ...this.state, ...patch }); }

  // ---- photo ----

  async open(file: Blob, name: string): Promise<void> {
    if (this.ui.busy) return;
    const done = this.notices.progress('Opening photo', null);
    this.setUi({ busy: true });
    try {
      const photo = await Photo.open(file, name);
      photo.attach(this.renderer);
      this.photo?.dispose();
      this.renderer.gpu.trim();
      this.photo = photo;
      this.cropIntent = null;
      this.exported = null;
      this.ui = { ...this.ui, tab: 'filters', maskId: null, paint: 'none', retouch: null, cloneSource: null, cloneOffset: null, picking: false, split: null, aspect: 'free' };
      this.history.reset(createEditState(randomSeed()));
      this.emit('photo');
    } catch (e) {
      this.notices.error(e);
    } finally {
      done();
      this.setUi({ busy: false });
    }
  }

  get hasUnsavedWork(): boolean {
    return !!this.photo && this.history.position > 0 && this.history.committed !== this.exported;
  }

  // ---- filters and settings ----

  chooseFilter(id: FilterId): void {
    if (id === this.state.filter.id) return;
    const def = filterDef(id);
    const params: Params = def.controls.some((c) => c.type === 'date') ? { date: today() } : {};
    this.commit(id === 'none' ? 'Filter removed' : `Filter ${def.name}`, {
      filter: { ...NO_FILTER, id, params }, ...(id === 'portrait' ? { filterScope: 'all' as const } : {}),
    });
    if (id === 'portrait' && maskIsEmpty(this.state.selection)) void this.selectSubject();
  }

  applySettings(s: Settings, label: string): void {
    this.commit(label, s);
    if (s.filter.id === 'portrait' && maskIsEmpty(this.state.selection)) void this.selectSubject();
  }

  copySettings(): void {
    this.notices.info(saveClipboard(pickSettings(this.state)) ? 'Settings copied. Open another photo and paste them there.' : 'This browser blocks local storage, so settings cannot be copied.');
  }

  pasteSettings(): void {
    const s = loadClipboard();
    if (s) this.applySettings(s, 'Settings pasted');
    else this.notices.info('No copied settings yet.');
  }

  // ---- transform ----

  /** Applies a transform. A changed crop drops the fixed output size. */
  transform(patch: Partial<Transform>, label: string | null): void {
    const old = this.state.transform;
    let next: Transform = { ...old, ...patch };
    if (patch.crop && !('resize' in patch)) next = { ...next, resize: null };
    if (label) this.commit(label, { transform: next }); else this.preview({ transform: next });
  }

  /** Straightens while keeping the largest crop that has no empty corners. */
  straighten(angle: number, label: string | null): void {
    const t = this.state.transform;
    if (!this.cropIntent || this.cropIntent.got !== t.crop) this.cropIntent = { wanted: t.crop, got: t.crop };
    const next = { ...t, angle };
    const crop = fitCrop(this.photo!.size, next, this.cropIntent.wanted);
    this.cropIntent = { wanted: this.cropIntent.wanted, got: crop };
    this.transform({ angle, crop }, label);
  }

  // ---- selection and masks ----

  /** Mask that painting currently edits, if any. */
  get activeMask(): { key: string; mask: Mask } | null {
    if (this.ui.tab !== 'select') return null;
    if (this.ui.selectMode === 'subject') return { key: 'selection', mask: this.state.selection ?? EMPTY_MASK };
    const m = this.currentMask;
    return m ? { key: m.id, mask: m.mask } : null;
  }

  get currentMask(): AdjustmentMask | null {
    return this.state.masks.find((m) => m.id === this.ui.maskId) ?? null;
  }

  setActiveMask(mask: Mask, label: string | null): void {
    const patch: Partial<EditState> = this.ui.selectMode === 'subject' ? { selection: mask } : this.maskPatch({ mask });
    if (label) this.commit(label, patch); else this.preview(patch);
  }

  maskPatch(change: Partial<AdjustmentMask>): Partial<EditState> {
    return { masks: this.state.masks.map((m) => (m.id === this.ui.maskId ? { ...m, ...change } : m)) };
  }

  addMask(mask: Mask, name: string): void {
    const id = `m${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
    this.ui = { ...this.ui, selectMode: 'masks', maskId: id, paint: mask.base ? 'none' : 'add' };
    this.commit('Mask added', { masks: [...this.state.masks, { id, name, enabled: true, mask, adjust: {}, filter: NO_FILTER }] });
  }

  /**
   * Finds the subject on this device and stores it as the selection.
   * Resolves to false when nothing was selected.
   */
  selectSubject(background = false): Promise<boolean> {
    this.selecting ??= this.runSelection(background).finally(() => { this.selecting = null; });
    return this.selecting;
  }

  private async runSelection(background: boolean): Promise<boolean> {
    const photo = this.photo;
    if (!photo) return false;
    const update = this.notices.progress('Preparing selection', null);
    try {
      const id = 'subject';
      if (!photo.assets.has(id)) {
        const inputs = photo.segmentInputs();
        const { w, h } = inputs;
        const data = await segment(inputs, (label, value) => update.set(label, value));
        if (this.photo !== photo) return false;
        photo.assets.set(id, { w, h, data });
      }
      this.commit(background ? 'Background selected' : 'Subject selected', {
        selection: { ...EMPTY_MASK, base: id, invert: background, feather: this.state.selection?.feather ?? 0 },
      });
      return true;
    } catch (e) {
      if (this.photo !== photo) return false;
      const reason = e instanceof NoSubjectError ? e.message : 'Automatic selection did not work here.';
      this.notices.info(`${reason} You can paint the selection by hand.`, {
        label: 'Paint it', run: () => this.setUi({ tab: 'select', panelOpen: true, selectMode: 'subject', paint: 'add' }),
      });
      return false;
    } finally {
      update();
    }
  }

  /** Selects the subject first when an option depends on it. */
  needSelection(): void {
    if (maskIsEmpty(this.state.selection)) void this.selectSubject();
  }
}

/** Local calendar date as YYYY-MM-DD. */
export function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
