import type { SegmentRequest, SegmentResponse } from './worker';

export type Progress = (label: string, value: number | null) => void;
export class NoSubjectError extends Error { constructor() { super('No clear subject was found.'); } }

let worker: Worker | null = null;
let idle: ReturnType<typeof setTimeout> | undefined;

/** Frees the model's memory after a while without use. */
const RELEASE_AFTER = 120_000;

/** Finds the main subject. Everything runs in a worker on this device. */
export function segment(request: Omit<SegmentRequest, 'modelUrl'>, onProgress: Progress): Promise<Uint8Array> {
  clearTimeout(idle);
  worker ??= new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  const w = worker;
  return new Promise<Uint8Array>((resolve, reject) => {
    const drop = (e: Error) => { w.terminate(); if (worker === w) worker = null; reject(e); };
    w.onerror = () => drop(new Error('Automatic selection is not available in this browser.'));
    w.onmessage = (e: MessageEvent<SegmentResponse>) => {
      const m = e.data;
      if (m.type === 'progress') return onProgress(m.label, m.value);
      if (m.type === 'error') return drop(new Error(m.message));
      idle = setTimeout(() => { w.terminate(); if (worker === w) worker = null; }, RELEASE_AFTER);
      if (m.type === 'none') reject(new NoSubjectError()); else resolve(m.mask);
    };
    const modelUrl = new URL('models/u2netp.onnx', document.baseURI).href;
    w.postMessage({ ...request, modelUrl } satisfies SegmentRequest, [request.input.buffer, request.guide.buffer]);
  });
}
