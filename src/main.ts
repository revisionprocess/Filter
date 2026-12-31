import '@fontsource/barlow-semi-condensed/latin-400.css';
import '@fontsource/barlow-semi-condensed/latin-500.css';
import '@fontsource/barlow-semi-condensed/latin-600.css';
import './ui/style.css';
import { App } from './ui/app';
import { h } from './ui/dom';
import { Notices } from './ui/notices';
import { mountShell } from './ui/shell';
import { Stage } from './ui/stage';

const root = document.getElementById('app')!;
const canvas = document.createElement('canvas');
const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, powerPreference: 'high-performance' });

if (gl) {
  const app = new App(gl, new Notices());
  mountShell(app, new Stage(app, canvas), root);
} else {
  root.append(h('div', { class: 'unsupported' },
    h('h1', { class: 'brand' }, 'Filter'),
    h('p', null, 'Filter edits photos on your graphics processor and needs WebGL 2, which this browser does not provide.'),
    h('p', { class: 'dim' }, 'Update the browser, or turn on hardware acceleration in its settings, and reload this page.')));
}
