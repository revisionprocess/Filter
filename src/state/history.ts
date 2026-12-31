import type { EditState } from './types';

export interface HistoryEntry { label: string; state: EditState }

const LIMIT = 200;

/**
 * Linear undo history over immutable snapshots. Snapshots share structure, so
 * an entry costs only what the edit changed.
 *
 * A gesture (slider drag, brush stroke) is previewed with `preview` and becomes
 * a single entry when it is committed.
 */
export class History {
  private entries: HistoryEntry[];
  private index = 0;
  private live: EditState | null = null;
  private listeners = new Set<(state: EditState, prev: EditState, live: boolean) => void>();
  private last: EditState;

  constructor(initial: EditState) {
    this.entries = [{ label: 'Original', state: initial }];
    this.last = initial;
  }

  get state(): EditState { return this.live ?? this.entries[this.index]!.state; }
  get committed(): EditState { return this.entries[this.index]!.state; }
  get canUndo(): boolean { return this.index > 0 || this.live !== null; }
  get canRedo(): boolean { return this.index < this.entries.length - 1; }
  get position(): number { return this.index; }
  get list(): readonly HistoryEntry[] { return this.entries; }

  subscribe(fn: (state: EditState, prev: EditState, live: boolean) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Shows a state without recording it. */
  preview(state: EditState): void {
    this.live = state;
    this.emit(true);
  }

  /** Records a state (by default whatever is being previewed). */
  commit(label: string, state: EditState = this.state): void {
    this.live = null;
    if (state !== this.committed) {
      this.entries.length = this.index + 1;
      this.entries.push({ label, state });
      if (this.entries.length > LIMIT) this.entries.splice(1, this.entries.length - LIMIT);
      this.index = this.entries.length - 1;
    }
    this.emit(false);
  }

  /** Drops an uncommitted preview. */
  cancel(): void {
    if (!this.live) return;
    this.live = null;
    this.emit(false);
  }

  undo(): void {
    if (this.live) return this.cancel();
    if (this.index > 0) this.go(this.index - 1);
  }

  redo(): void { if (this.canRedo) this.go(this.index + 1); }

  go(index: number): void {
    if (index < 0 || index >= this.entries.length) return;
    this.live = null;
    this.index = index;
    this.emit(false);
  }

  reset(initial: EditState): void {
    this.entries = [{ label: 'Original', state: initial }];
    this.index = 0;
    this.live = null;
    this.emit(false);
  }

  private emit(live: boolean): void {
    const prev = this.last;
    this.last = this.state;
    for (const fn of [...this.listeners]) fn(this.state, prev, live);
  }
}
