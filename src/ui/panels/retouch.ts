import type { RetouchTool } from '../../state/types';
import type { App } from '../app';
import { button, group, row, segmented, still, toggle, when } from '../controls';
import type { View } from '../controls';
import { h } from '../dom';
import { brushControls } from './shared';

const HINTS: Record<RetouchTool, string> = {
  spot: 'Tap a blemish. Texture comes from nearby and blends into its surroundings.',
  heal: 'Paint over a flaw. Texture is borrowed; colour and light are rebuilt from the edges.',
  clone: 'Copies pixels exactly. Set a source, then paint.',
  dodge: 'Paint to brighten.',
  burn: 'Paint to darken.',
  blur: 'Paint to soften.',
  sharpen: 'Paint to sharpen.',
};

export function retouchPanel(app: App): View {
  const tools = segmented<RetouchTool>({
    label: 'Retouch tool', tiles: true,
    options: [
      { value: 'spot', label: 'Spot', icon: 'spot' }, { value: 'heal', label: 'Heal', icon: 'retouch' }, { value: 'clone', label: 'Clone', icon: 'clone' },
      { value: 'dodge', label: 'Dodge', icon: 'dodge' }, { value: 'burn', label: 'Burn', icon: 'burn' }, { value: 'blur', label: 'Blur', icon: 'blur' }, { value: 'sharpen', label: 'Sharpen', icon: 'sharpen' },
    ],
    get: () => app.ui.retouch,
    set: (tool) => app.setUi({
      retouch: tool, cloneSource: null, cloneOffset: null, picking: tool === 'clone',
      // Toning and sharpening build up gradually; replacing pixels should not.
      retouchBrush: { ...app.ui.retouchBrush, flow: ['dodge', 'burn', 'blur', 'sharpen'].includes(tool) ? 0.15 : 1 },
    }),
  });
  tools.el.classList.add('four');
  const hint = h('p', { class: 'dim', 'aria-live': 'polite' });
  const sampled = () => app.ui.retouch === 'clone' || app.ui.retouch === 'heal';
  const pick = button({ label: 'Set source', icon: 'target', onClick: () => app.setUi({ picking: !app.ui.picking }) });
  const auto = button({ label: 'Automatic source', kind: 'quiet', onClick: () => app.setUi({ cloneSource: null, cloneOffset: null, picking: false }) });
  return group([
    tools,
    { el: hint, sync: () => {
      const { retouch, picking, cloneSource } = app.ui;
      hint.textContent = !retouch ? 'Choose a tool to begin.'
        : picking ? 'Tap the photo where the copy should come from.'
        : retouch === 'clone' && cloneSource ? 'Paint to copy from the marked source. Alt-click also sets a source.' : HINTS[retouch];
    } },
    when(sampled, group([
      { el: h('div', { class: 'row' }, pick, auto), sync: () => {
        pick.setAttribute('aria-pressed', String(app.ui.picking));
        auto.hidden = app.ui.retouch !== 'heal' || !app.ui.cloneSource;
      } },
      when(() => app.ui.retouch === 'clone' || !!app.ui.cloneSource, toggle('Aligned sampling', () => app.ui.aligned, (aligned) => app.setUi({ aligned, cloneOffset: null }))),
    ])),
    when(() => app.ui.retouch !== null, brushControls(() => app.ui.retouchBrush, (retouchBrush) => app.setUi({ retouchBrush }))),
    when((s) => s.retouch.length > 0, still(row(button({ label: 'Remove all retouching', icon: 'reset', kind: 'quiet', onClick: () => app.commit('Retouching removed', { retouch: [] }) })))),
  ], 'panel-body');
}
