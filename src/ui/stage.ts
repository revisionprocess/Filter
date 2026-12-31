import { maskIsEmpty } from '../state/defaults';
import type { MaskStroke, RetouchOp } from '../state/types';
import { apply, boundingFrame, invert, orientedSize, outputSize, outputToSource } from '../engine/geometry';
import type { Mat3, Size } from '../engine/geometry';
import type { Tex } from '../engine/gl';
import { cropViewSize } from '../engine/renderer';
import { RetouchPainter, chooseHealOffset } from '../retouch/ops';
import type { App } from './app';
import { CropOverlay } from './crop';
import { clamp, h } from './dom';

const HOLD_MS = 220;
const MAX_ZOOM = 16;

type Gesture =
  | { kind: 'pan'; x: number; y: number; panX: number; panY: number; moved: boolean }
  | { kind: 'pinch'; dist: number; cx: number; cy: number; zoom: number; panX: number; panY: number }
  | { kind: 'mask'; stroke: MaskStroke }
  | { kind: 'retouch'; op: RetouchOp; painter: RetouchPainter | null }
  | { kind: 'split' };

/** The photo workspace: drawing, zooming, and painting on the image. */
export class Stage {
  readonly el: HTMLElement;
  private readonly crop: CropOverlay;
  private readonly cursor = h('div', { class: 'cursor', hidden: true, 'aria-hidden': 'true' });
  private readonly source = h('div', { class: 'source', hidden: true, 'aria-hidden': 'true' });
  private readonly divider = h('div', { class: 'divider', hidden: true, role: 'slider', tabindex: 0, 'aria-label': 'Before and after divider', 'aria-valuemin': 0, 'aria-valuemax': 100 });
  private readonly badge = h('div', { class: 'badge', hidden: true }, 'Original');
  private readonly path: SVGPolylineElement;
  private readonly trail: SVGSVGElement;

  private zoom = 1;
  private panX = 0;
  private panY = 0;
  private box = { w: 1, h: 1 };
  private pointers = new Map<number, { x: number; y: number }>();
  private gesture: Gesture | null = null;
  private holdTimer: ReturnType<typeof setTimeout> | undefined;
  private hover: { x: number; y: number } | null = null;

  private final: Tex | null = null;
  private original: Tex | null = null;
  private needsRender = true;
  private scheduled = false;
  private quality = 1;
  private lastFrame = 0;
  /** Set when a paused gesture deserves one full-quality frame. */
  private sharpen = false;
  private settle: ReturnType<typeof setTimeout> | undefined;
  /** Called after a full-quality render. */
  onRendered: (final: Tex) => void = () => {};

  constructor(private readonly app: App, private readonly canvas: HTMLCanvasElement) {
    this.crop = new CropOverlay(app);
    const ns = 'http://www.w3.org/2000/svg';
    this.trail = document.createElementNS(ns, 'svg');
    this.trail.classList.add('trail');
    this.path = document.createElementNS(ns, 'polyline');
    this.trail.append(this.path);
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', 'Photo preview');
    this.el = h('div', { class: 'stage' }, canvas);
    this.el.append(this.trail, this.source, this.cursor, this.crop.el, this.divider, this.badge);

    new ResizeObserver(() => this.resize()).observe(this.el);
    this.el.addEventListener('pointerdown', (e) => this.down(e));
    this.el.addEventListener('pointermove', (e) => this.move(e));
    this.el.addEventListener('pointerup', (e) => this.up(e));
    this.el.addEventListener('pointercancel', (e) => this.up(e, true));
    this.el.addEventListener('pointerleave', () => { this.hover = null; this.layout(); });
    this.el.addEventListener('contextmenu', (e) => e.preventDefault());
    this.el.addEventListener('wheel', (e) => this.wheel(e), { passive: false });
    this.el.addEventListener('dblclick', (e) => { if (!this.painting && !this.cropping) this.zoomTo(this.zoom > 1 ? 1 : 3, e.clientX, e.clientY); });
    this.divider.addEventListener('keydown', (e) => {
      const d = e.key === 'ArrowLeft' ? -0.02 : e.key === 'ArrowRight' ? 0.02 : 0;
      if (!d) return;
      e.preventDefault();
      e.stopPropagation();
      app.setUi({ split: clamp((app.ui.split ?? 0.5) + d, 0, 1) });
    });

    app.on((kind) => {
      if (kind === 'photo') { this.forget(); this.fit(); }
      if (this.cropping && this.zoom !== 1) this.fit();
      if (kind === 'ui' && !this.viewChanged()) this.schedule(); else this.invalidate();
    });
  }

  // ---- drawing ----

  private lastView = '';
  /** Whether an interface change needs a new render, not just a repaint. */
  private viewChanged(): boolean {
    const { tab } = this.app.ui;
    const key = String(tab === 'transform');
    const changed = key !== this.lastView;
    this.lastView = key;
    return changed;
  }

  invalidate(): void {
    this.needsRender = true;
    this.schedule();
  }

  private schedule(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    requestAnimationFrame((t) => { this.scheduled = false; this.draw(t); });
  }

  private get live(): boolean { return this.app.history.state !== this.app.history.committed || this.gesture?.kind === 'mask' || this.gesture?.kind === 'retouch'; }
  private get cropping(): boolean { return this.app.ui.tab === 'transform' && !!this.app.photo; }
  private get painting(): boolean {
    const { ui, photo } = this.app;
    return !!photo && ((ui.tab === 'select' && ui.paint !== 'none' && !!this.app.activeMask) || (ui.tab === 'retouch' && ui.retouch !== null));
  }

  /** Drops frames that belong to another photo or a lost graphics context. */
  private forget(): void {
    const { gpu } = this.app.renderer;
    gpu.release(this.final);
    gpu.release(this.original);
    this.final = this.original = null;
  }

  private frameSize(): Size {
    const { photo, state } = this.app;
    return this.cropping ? cropViewSize(photo!.size, state, boundingFrame(photo!.size, state.transform)) : outputSize(photo!.size, state.transform);
  }

  /** On-screen box of the frame in CSS pixels. */
  private frame(): { x: number; y: number; w: number; h: number } {
    const size = this.frameSize();
    const pad = this.box.w < 700 ? 14 : 32;
    const k = Math.min(Math.max(10, this.box.w - pad * 2) / size.w, Math.max(10, this.box.h - pad * 2) / size.h) * this.zoom;
    const w = size.w * k, hh = size.h * k;
    return { x: (this.box.w - w) / 2 + this.panX, y: (this.box.h - hh) / 2 + this.panY, w, h: hh };
  }

  private draw(now: number): void {
    const { app } = this;
    const { photo, renderer, ui } = app;
    if (!photo || renderer.gpu.gl.isContextLost()) { this.layout(); return; }
    const dpr = this.canvas.width / this.box.w;
    const f = this.frame();

    if (this.needsRender || !this.final) {
      this.needsRender = false;
      const live = this.live && !this.sharpen;
      this.sharpen = false;
      const elapsed = now - this.lastFrame;
      if (live && elapsed < 1000) {
        // Trade resolution for smoothness while a slider or brush is moving.
        if (elapsed > 45) this.quality = Math.max(0.35, this.quality * 0.85);
        else if (elapsed < 22) this.quality = Math.min(1, this.quality * 1.05);
      }
      this.lastFrame = now;
      const { state } = app;
      if (this.gesture?.kind !== 'retouch') photo.syncRetouch(state.retouch);
      const size = this.frameSize();
      const limit = Math.max(size.w, size.h) * Math.max(photo.proxySize.w / photo.size.w, photo.proxySize.h / photo.size.h);
      const wanted = clamp(Math.max(f.w, f.h) * dpr, 400, Math.max(400, limit));
      const long = live ? Math.max(360, Math.min(wanted, 1600) * this.quality) : wanted;
      const options = this.cropping ? { cropView: boundingFrame(photo.size, state.transform) } : {};
      try {
        const final = renderer.render(photo.job(state, long, options), 'byte');
        const original = renderer.renderOriginal({ ...photo.job(state, long, options), source: photo.originalTexture });
        this.forget();
        this.final = final;
        this.original = original;
      } catch (e) {
        app.notices.error(e);
        return;
      }
      photo.pruneMasks(state.masks);
      clearTimeout(this.settle);
      if (live) this.settle = setTimeout(() => { this.sharpen = true; this.invalidate(); }, 250);
      else { renderer.gpu.trim(24); this.onRendered(this.final); }
    }

    const active = app.activeMask;
    const paintingMask = this.gesture?.kind === 'mask';
    // Get out of the way while an adjustment is being judged.
    const adjusting = this.live && !paintingMask;
    const overlay = active && !maskIsEmpty(active.mask) && !adjusting && !ui.holdOriginal && (ui.overlay || paintingMask);
    const mask = overlay ? renderer.frameMask(photo.job(app.state, Math.max(this.final.w, this.final.h)), active.key, active.mask) : null;
    renderer.view({
      final: this.final, original: this.original!, mask, rect: [f.x * dpr, f.y * dpr, f.w * dpr, f.h * dpr],
      split: ui.holdOriginal ? 1.01 : (this.cropping ? 0 : ui.split ?? 0), dpr,
      pixelated: (f.w * dpr) / this.final.w > 3, cropView: this.cropping,
    });
    renderer.gpu.release(mask);
    this.layout();
  }

  private resize(): void {
    const { width, height } = this.el.getBoundingClientRect();
    if (!width || !height) return;
    this.box = { w: width, h: height };
    const dpr = Math.min(3, devicePixelRatio || 1);
    this.canvas.width = Math.round(width * dpr);
    this.canvas.height = Math.round(height * dpr);
    this.clampPan();
    this.invalidate();
  }

  /** Positions everything drawn above the canvas. */
  private layout(): void {
    const { app } = this;
    const { photo, ui } = app;
    this.crop.el.hidden = !this.cropping || ui.holdOriginal;
    const showSplit = !!photo && ui.split !== null && !this.cropping;
    this.divider.hidden = !showSplit;
    this.badge.hidden = !(photo && ui.holdOriginal);
    this.el.dataset['mode'] = this.painting ? 'paint' : this.cropping ? 'crop' : 'view';
    this.cursor.hidden = this.source.hidden = true;
    if (!photo) return;
    const f = this.frame();
    if (this.cropping) this.crop.layout(f);
    if (showSplit) {
      this.divider.style.left = `${f.x + f.w * ui.split!}px`;
      this.divider.setAttribute('aria-valuenow', String(Math.round(ui.split! * 100)));
    }
    if (!this.painting) return;

    const size = this.brushPixels(f);
    if (this.hover && ui.paint.startsWith('lasso') && ui.tab === 'select') {
      // The lasso follows the pointer itself.
    } else if (this.hover) {
      this.cursor.hidden = false;
      this.cursor.classList.toggle('pick', ui.tab === 'retouch' && ui.picking);
      Object.assign(this.cursor.style, { left: `${this.hover.x}px`, top: `${this.hover.y}px`, width: `${size}px`, height: `${size}px` });
    }
    if (ui.tab === 'retouch' && (ui.retouch === 'clone' || ui.retouch === 'heal') && ui.cloneSource) {
      let at = ui.cloneSource;
      const g = this.gesture;
      const offset = g?.kind === 'retouch' ? g.op.offset : ui.aligned ? ui.cloneOffset : null;
      if (offset && this.hover) {
        const [x, y] = this.toSource(this.hover.x, this.hover.y);
        at = [x + offset[0], y + offset[1]];
      }
      const [x, y] = this.toStage(at[0], at[1]);
      this.source.hidden = false;
      Object.assign(this.source.style, { left: `${x}px`, top: `${y}px` });
    }
  }

  private brushPixels(f: { w: number; h: number }): number {
    const { photo, state, ui } = this.app;
    const o = orientedSize(photo!.size, state.transform);
    const brush = ui.tab === 'retouch' ? ui.retouchBrush : ui.brush;
    return Math.max(4, brush.size * Math.max(photo!.size.w, photo!.size.h) * (f.w / (o.w * state.transform.crop.w)));
  }

  // ---- coordinates ----

  private matrix(): Mat3 { return outputToSource(this.app.photo!.size, this.app.state.transform); }

  private toSource(x: number, y: number): [number, number] {
    const f = this.frame();
    return apply(this.matrix(), (x - f.x) / f.w, (y - f.y) / f.h);
  }

  private toStage(u: number, v: number): [number, number] {
    const f = this.frame();
    const [x, y] = apply(invert(this.matrix()), u, v);
    return [f.x + x * f.w, f.y + y * f.h];
  }

  private local(e: { clientX: number; clientY: number }): { x: number; y: number } {
    const r = this.el.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  // ---- zoom and pan ----

  fit(): void {
    this.zoom = 1;
    this.panX = this.panY = 0;
    this.invalidate();
  }

  zoomBy(k: number): void {
    const r = this.el.getBoundingClientRect();
    this.zoomTo(this.zoom * k, r.left + r.width / 2, r.top + r.height / 2);
  }

  private zoomTo(zoom: number, clientX: number, clientY: number): void {
    if (!this.app.photo || this.cropping) return;
    const p = this.local({ clientX, clientY });
    const before = this.frame();
    const u = (p.x - before.x) / before.w, v = (p.y - before.y) / before.h;
    this.zoom = clamp(zoom, 1, MAX_ZOOM);
    const after = this.frame();
    this.panX += p.x - (after.x + u * after.w);
    this.panY += p.y - (after.y + v * after.h);
    this.clampPan();
    this.schedule();
    clearTimeout(this.settle);
    this.settle = setTimeout(() => this.invalidate(), 160);
  }

  private clampPan(): void {
    if (!this.app.photo) return;
    const f = this.frame();
    const mx = Math.max(0, (f.w - this.box.w) / 2 + 40), my = Math.max(0, (f.h - this.box.h) / 2 + 40);
    this.panX = this.zoom === 1 ? 0 : clamp(this.panX, -mx, mx);
    this.panY = this.zoom === 1 ? 0 : clamp(this.panY, -my, my);
  }

  private wheel(e: WheelEvent): void {
    if (!this.app.photo || this.cropping) return;
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : 1;
    if (e.shiftKey && !e.ctrlKey) {
      this.panX -= (e.deltaX || e.deltaY) * unit;
      this.clampPan();
      this.schedule();
    } else this.zoomTo(this.zoom * Math.exp(-e.deltaY * unit * (e.ctrlKey ? 0.01 : 0.0016)), e.clientX, e.clientY);
  }

  // ---- pointers ----

  /** Set while the space bar is held: drag pans, whatever the tool. */
  handTool = false;

  private down(e: PointerEvent): void {
    const { app } = this;
    if (!app.photo || app.ui.busy || (e.pointerType === 'mouse' && e.button === 2)) return;
    // Leave any text field, so shortcuts reach the photo again.
    if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
    const p = this.local(e);
    this.pointers.set(e.pointerId, p);
    this.el.setPointerCapture(e.pointerId);
    this.hover = p;
    if (this.pointers.size === 2 && !this.cropping) { this.abandon(); this.beginPinch(); return; }
    if (this.pointers.size > 1 || this.cropping) return;
    e.preventDefault();
    if (e.target === this.divider) { this.gesture = { kind: 'split' }; return; }
    if (this.painting && !this.handTool && e.button !== 1) {
      if (app.ui.tab === 'retouch') this.beginRetouch(p, e.altKey); else this.beginMask(p, e.altKey);
      this.layout();
      return;
    }
    this.gesture = { kind: 'pan', x: p.x, y: p.y, panX: this.panX, panY: this.panY, moved: false };
    this.holdTimer = setTimeout(() => {
      if (this.gesture?.kind === 'pan' && !this.gesture.moved) app.setUi({ holdOriginal: true });
    }, HOLD_MS);
  }

  private move(e: PointerEvent): void {
    const p = this.local(e);
    if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, p);
    if (e.pointerType !== 'touch' || this.gesture) this.hover = p;
    const g = this.gesture;
    if (!g) { if (this.painting) this.layout(); return; }
    switch (g.kind) {
      case 'split': {
        const f = this.frame();
        this.app.setUi({ split: clamp((p.x - f.x) / f.w, 0, 1) });
        break;
      }
      case 'pan':
        if (Math.hypot(p.x - g.x, p.y - g.y) > 6 && !this.app.ui.holdOriginal) { g.moved = true; clearTimeout(this.holdTimer); }
        if (g.moved && this.zoom > 1) {
          this.panX = g.panX + p.x - g.x;
          this.panY = g.panY + p.y - g.y;
          this.clampPan();
          this.schedule();
        }
        break;
      case 'pinch': {
        const [a, b] = [...this.pointers.values()];
        if (!a || !b) break;
        const dist = Math.hypot(a.x - b.x, a.y - b.y), cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
        const zoom = clamp((g.zoom * dist) / g.dist, 1, MAX_ZOOM), k = zoom / g.zoom;
        this.zoom = zoom;
        // Keep the point that was between the fingers between the fingers.
        this.panX = cx - this.box.w / 2 - (g.cx - this.box.w / 2 - g.panX) * k;
        this.panY = cy - this.box.h / 2 - (g.cy - this.box.h / 2 - g.panY) * k;
        this.clampPan();
        this.schedule();
        break;
      }
      case 'mask':
      case 'retouch': {
        const events = e.getCoalescedEvents?.() ?? [];
        const points = (events.length ? events : [e]).map((c) => this.toSource(this.local(c).x, this.local(c).y)).flat();
        if (g.kind === 'mask') this.extendMask(g, points); else this.extendRetouch(g, points);
        break;
      }
    }
  }

  private up(e: PointerEvent, cancelled = false): void {
    if (!this.pointers.delete(e.pointerId)) return;
    clearTimeout(this.holdTimer);
    if (e.pointerType === 'touch') this.hover = null;
    const g = this.gesture;
    if (g?.kind === 'pinch') {
      if (this.pointers.size < 2) { this.gesture = null; this.pointers.clear(); this.invalidate(); }
      return;
    }
    if (cancelled) { this.abandon(); return; }
    this.gesture = null;
    if (this.app.ui.holdOriginal) this.app.setUi({ holdOriginal: false });
    if (g?.kind === 'mask') this.finishMask(g);
    else if (g?.kind === 'retouch') this.finishRetouch(g);
    this.layout();
  }

  private beginPinch(): void {
    const [a, b] = [...this.pointers.values()] as [{ x: number; y: number }, { x: number; y: number }];
    this.gesture = { kind: 'pinch', dist: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, zoom: this.zoom, panX: this.panX, panY: this.panY };
  }

  /** Cancels a stroke, for example when a second finger lands. */
  private abandon(): void {
    clearTimeout(this.holdTimer);
    const g = this.gesture;
    this.gesture = null;
    this.path.setAttribute('points', '');
    if (g?.kind === 'mask') this.app.history.cancel();
    if (g?.kind === 'retouch') { this.app.photo!.invalidateRetouch(); this.invalidate(); }
    if (this.app.ui.holdOriginal) this.app.setUi({ holdOriginal: false });
  }

  // ---- painting ----

  private drawTrail(points: readonly number[], width: number): void {
    const list: string[] = [];
    for (let i = 0; i < points.length; i += 2) list.push(this.toStage(points[i]!, points[i + 1]!).map((v) => v.toFixed(1)).join(','));
    if (list.length === 1) list.push(list[0]!);
    this.path.setAttribute('points', list.join(' '));
    this.path.style.strokeWidth = `${width}px`;
    this.trail.classList.toggle('lasso', width <= 2);
  }

  private beginMask(p: { x: number; y: number }, alt: boolean): void {
    const { ui } = this.app;
    const lasso = ui.paint.startsWith('lasso');
    const erase = ui.paint.endsWith('erase') !== alt;
    const stroke: MaskStroke = { kind: lasso ? 'lasso' : 'brush', mode: erase ? 'erase' : 'add', ...ui.brush, points: this.toSource(p.x, p.y) };
    const g: Gesture = { kind: 'mask', stroke };
    this.gesture = g;
    if (!lasso) this.extendMask(g, []);
  }

  private extendMask(g: Extract<Gesture, { kind: 'mask' }>, points: number[]): void {
    g.stroke = { ...g.stroke, points: [...g.stroke.points, ...points] };
    if (g.stroke.kind === 'lasso') { this.drawTrail(g.stroke.points, 1.5); return; }
    this.showStroke(g.stroke, null);
  }

  private showStroke(stroke: MaskStroke, label: string | null): void {
    const { app } = this;
    const base = app.history.committed;
    const before = app.ui.selectMode === 'subject' ? base.selection : base.masks.find((m) => m.id === app.ui.maskId)?.mask;
    const mask = before ?? { base: null, invert: false, strokes: [], feather: 0 };
    app.setActiveMask({ ...mask, strokes: [...mask.strokes, stroke] }, label);
  }

  private finishMask(g: Extract<Gesture, { kind: 'mask' }>): void {
    this.path.setAttribute('points', '');
    if (g.stroke.kind === 'lasso' && g.stroke.points.length < 6) return;
    this.showStroke(g.stroke, g.stroke.mode === 'add' ? 'Mask painted' : 'Mask erased');
  }

  private beginRetouch(p: { x: number; y: number }, alt: boolean): void {
    const { app } = this;
    const { ui } = app;
    const tool = ui.retouch!;
    const at = this.toSource(p.x, p.y);
    const sampled = tool === 'clone' || tool === 'heal';
    if (sampled && (alt || ui.picking)) {
      app.setUi({ cloneSource: at, cloneOffset: null, picking: false });
      return;
    }
    let offset: readonly [number, number] | undefined;
    if (sampled && ui.cloneSource) {
      offset = ui.aligned && ui.cloneOffset ? ui.cloneOffset : [ui.cloneSource[0] - at[0], ui.cloneSource[1] - at[1]];
      if (offset !== ui.cloneOffset) app.setUi({ cloneOffset: offset });
    }
    if (tool === 'clone' && !offset) {
      app.notices.info('Choose where to copy from first: press Set source, then tap the photo.');
      return;
    }
    const op: RetouchOp = { tool, ...ui.retouchBrush, points: at, ...(offset ? { offset } : {}) };
    const healing = tool === 'heal' || tool === 'spot';
    const g: Gesture = { kind: 'retouch', op, painter: healing ? null : new RetouchPainter(app.photo!.surface, op, true) };
    this.gesture = g;
    this.extendRetouch(g, []);
  }

  private extendRetouch(g: Extract<Gesture, { kind: 'retouch' }>, points: number[]): void {
    // Spot removal covers one round area; it does not follow the pointer.
    if (g.op.tool !== 'spot') g.op = { ...g.op, points: [...g.op.points, ...points] };
    if (g.painter) {
      const dirty = g.painter.extend(g.op.points);
      if (dirty) { this.app.photo!.touched(dirty); this.invalidate(); }
      this.layout();
    } else {
      this.drawTrail(g.op.points, this.brushPixels(this.frame()));
      this.layout();
    }
  }

  private finishRetouch(g: Extract<Gesture, { kind: 'retouch' }>): void {
    const { app } = this;
    const photo = app.photo!;
    this.path.setAttribute('points', '');
    let op = g.op;
    if (!g.painter && !op.offset) {
      const offset = chooseHealOffset(photo.surface, op);
      if (offset) op = { ...op, offset };
    }
    const retouch = [...app.state.retouch, op];
    if (g.painter) photo.markApplied(retouch);
    const names = { clone: 'Clone stamp', heal: 'Healing brush', spot: 'Spot removed', dodge: 'Dodge', burn: 'Burn', blur: 'Local blur', sharpen: 'Local sharpen' };
    app.commit(names[op.tool], { retouch });
  }
}
