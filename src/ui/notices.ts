import { h } from './dom';
import { icon } from './icons';

interface Action { label: string; run(): void }
export interface ProgressHandle { (): void; set(label: string, value: number | null): void }

/** Short messages and progress, announced to screen readers. */
export class Notices {
  readonly el = h('div', { class: 'notices', role: 'status', 'aria-live': 'polite' });
  private timer: ReturnType<typeof setTimeout> | undefined;
  private message: HTMLElement | null = null;

  info(text: string, action?: Action): void {
    clearTimeout(this.timer);
    this.message?.remove();
    const el = h('div', { class: 'notice' }, h('p', null, text),
      action && h('button', { type: 'button', class: 'btn solid', onclick: () => { el.remove(); action.run(); } }, action.label),
      h('button', { type: 'button', class: 'btn quiet only', 'aria-label': 'Dismiss', onclick: () => el.remove() }, icon('close')));
    this.message = el;
    this.el.append(el);
    this.timer = setTimeout(() => el.remove(), action ? 12_000 : 5_000);
  }

  error(e: unknown): void { this.info(e instanceof Error ? e.message : String(e)); }

  /** Shows progress until the returned function is called. */
  progress(label: string, value: number | null): ProgressHandle {
    const text = h('p', null, label), bar = h('progress', { max: 1, 'aria-label': 'Progress' });
    const el = h('div', { class: 'notice busy' }, text, bar);
    const set = (l: string, v: number | null) => {
      if (text.textContent !== l) text.textContent = l;
      if (v === null) bar.removeAttribute('value'); else bar.value = v;
    };
    set(label, value);
    this.el.append(el);
    return Object.assign(() => el.remove(), { set });
  }
}
