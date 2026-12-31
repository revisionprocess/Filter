import type { EditState } from '../../state/types';
import { outputSize } from '../../engine/geometry';
import type { Size } from '../../engine/geometry';
import { readParams } from '../../engine/filters';
import { download, estimateSize, exportPhoto, safeName, supportsWebp, svgAvailable } from '../../io/export';
import type { ExportFormat, ExportOptions } from '../../io/export';
import type { App } from '../app';
import { button, group, segmented, slider, still, when } from '../controls';
import type { View } from '../controls';
import { formatBytes, h } from '../dom';
import { sizeFields } from './transform';

const EXTENSIONS: Record<ExportFormat, string> = { jpeg: 'jpg', png: 'png', webp: 'webp', svg: 'svg' };

/** Whether the finished frame can contain see-through pixels. */
function isTransparent(s: EditState): boolean {
  return (s.background.mode === 'transparent' && !!s.selection) || (s.filter.id === 'poster' && readParams(s.filter).on('transparent'));
}

export function exportPanel(app: App): View {
  let format: ExportFormat = isTransparent(app.state) ? 'png' : 'jpeg';
  let quality = 92;
  let custom: Size | null = null;
  let webp = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let run = 0;

  const natural = () => outputSize(app.photo!.size, app.state.transform);
  const options = (): ExportOptions => ({ format, quality, size: custom ?? natural() });
  const refresh = () => { view.sync(app.state); };

  const formats = segmented<ExportFormat>({
    label: 'Format', options: [{ value: 'jpeg', label: 'JPG' }, { value: 'png', label: 'PNG' }, { value: 'webp', label: 'WebP' }, { value: 'svg', label: 'SVG' }],
    get: () => format, set: (f) => { format = f; refresh(); },
  });
  const [, , webpButton, svgButton] = [...formats.el.children] as HTMLButtonElement[];
  webpButton!.hidden = true;
  void supportsWebp().then((ok) => { webp = ok; refresh(); });

  const name = h('input', { type: 'text', class: 'text', maxlength: 120, value: `${app.photo?.name.replace(/\.[^.]+$/, '') ?? 'photo'}-filter`, spellcheck: 'false', 'aria-label': 'File name' });
  const extension = h('span', { class: 'dim' });
  const sizeMode = segmented({
    label: 'Size', options: [{ value: 'original' as const, label: 'Full resolution' }, { value: 'custom' as const, label: 'Custom' }],
    get: () => (custom ? 'custom' as const : 'original' as const), set: (v) => { custom = v === 'custom' ? natural() : null; refresh(); },
  });
  const fields = sizeFields({ get: () => custom ?? natural(), natural, set: (s) => { custom = s; refresh(); } });
  const summary = h('p', { class: 'summary', 'aria-live': 'polite' });
  const note = h('p', { class: 'dim' });

  const save = async (share: boolean) => {
    const { photo } = app;
    if (!photo || app.ui.busy) return;
    const progress = app.notices.progress('Exporting', null);
    app.setUi({ busy: true });
    const state = app.history.committed;
    try {
      const result = await exportPhoto(photo, state, app.renderer, options(), (l, v) => progress.set(l, v));
      const filename = `${safeName(name.value)}.${EXTENSIONS[format]}`;
      if (share) {
        try { await navigator.share({ files: [new File([result.blob], filename, { type: result.blob.type })] }); } catch (e) {
          if (e instanceof DOMException && e.name === 'AbortError') return;
          // The tap that allowed sharing may have expired during a long export.
          download(result.blob, filename);
        }
      } else download(result.blob, filename);
      app.exported = state;
      app.notices.info(result.reduced
        ? `Saved at ${result.size.w} × ${result.size.h}, the largest size this device could render.`
        : `Saved ${filename}, ${result.size.w} × ${result.size.h}, ${formatBytes(result.blob.size)}.`);
    } catch (e) {
      app.notices.error(e);
    } finally {
      progress();
      app.setUi({ busy: false });
    }
  };
  const go = button({ label: 'Save photo', icon: 'export', kind: 'solid', onClick: () => void save(false) });
  go.classList.add('wide');
  const probe = new File([''], 'a.jpg', { type: 'image/jpeg' });
  const canShare = matchMedia('(pointer: coarse)').matches && !!navigator.canShare?.({ files: [probe] });
  const share = button({ label: 'Share or save to photos', onClick: () => void save(true) });
  share.classList.add('wide');

  let last: unknown[] = [];
  const view = group([
    still(h('h2', null, 'Export')), formats,
    { el: note, sync: (s) => {
      note.textContent = format === 'jpeg' && isTransparent(s) ? 'JPG cannot be transparent. Empty areas will be white; choose PNG or WebP to keep them clear.'
        : format === 'svg' ? 'True vector shapes, sharp at any size.' : isTransparent(s) ? 'Transparent areas are kept.' : '';
      note.hidden = !note.textContent;
    } },
    when(() => format === 'jpeg' || format === 'webp', slider({
      label: 'Quality', min: 10, max: 100, neutral: 92, unit: '%', get: () => quality,
      input: (v) => { quality = v; }, commit: (v) => { quality = v; refresh(); },
    })),
    sizeMode, when(() => custom !== null, fields),
    still(h('label', { class: 'field name' }, h('span', null, 'Name'), name, extension)),
    still(summary), still(go), ...(canShare ? [still(share)] : []),
    still(h('p', { class: 'dim' }, 'No watermark. Location and camera details are left out of the saved file.')),
  ], 'panel-body');

  const base = view.sync;
  view.sync = (s) => {
    if (!app.photo) return;
    const svg = svgAvailable(s);
    svgButton!.disabled = !svg.ok;
    svgButton!.title = svg.why;
    webpButton!.hidden = !webp;
    if (format === 'svg' && !svg.ok) format = 'png';
    base(s);
    extension.textContent = `.${EXTENSIONS[format]}`;
    go.disabled = share.disabled = app.ui.busy;
    const o = options();
    const key = [s, o.format, o.quality, o.size.w, o.size.h];
    if (key.every((v, i) => v === last[i])) return;
    last = key;
    const head = `${o.size.w} × ${o.size.h}`;
    summary.textContent = `${head}, estimating size`;
    clearTimeout(timer);
    const id = ++run;
    timer = setTimeout(async () => {
      if (!app.photo || app.ui.busy || !view.el.isConnected) { last = []; return; }
      try {
        const bytes = await estimateSize(app.photo, app.state, app.renderer, o);
        if (id === run) summary.textContent = `${head}, about ${formatBytes(bytes)}`;
      } catch { if (id === run) summary.textContent = head; }
    }, 300);
  };
  return view;
}
