/** Runs U²-Net (small) on the device. Loaded only when first needed. */
import * as ort from 'onnxruntime-web/wasm';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import { guidedFilter } from './guided';

export interface SegmentRequest {
  modelUrl: string;
  /** Photo squeezed to 320x320, RGBA. */
  input: Uint8ClampedArray;
  /** Photo at working size, RGBA, used to refine edges. */
  guide: Uint8ClampedArray;
  w: number;
  h: number;
}
export type SegmentResponse =
  | { type: 'progress'; label: string; value: number | null }
  | { type: 'mask'; mask: Uint8Array }
  | { type: 'none' }
  | { type: 'error'; message: string };

const SIZE = 320;
const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];
let session: ort.InferenceSession | null = null;

const reply = (m: SegmentResponse, transfer: Transferable[] = []) => postMessage(m, { transfer });

async function download(url: string): Promise<Uint8Array> {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`The selection model could not be loaded (${res.status}).`);
  const total = Number(res.headers.get('content-length')) || 0;
  const chunks: Uint8Array[] = [];
  let received = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.length;
    reply({ type: 'progress', label: 'Loading selection model', value: total ? Math.min(1, received / total) : null });
  }
  const out = new Uint8Array(received);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

async function load(url: string): Promise<ort.InferenceSession> {
  // GitHub Pages cannot send the headers that WebAssembly threads require.
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = { wasm: new URL(wasmUrl, self.location.href).href };
  ort.env.logLevel = 'error';
  const model = await download(url);
  reply({ type: 'progress', label: 'Starting selection model', value: null });
  return ort.InferenceSession.create(model, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
}

addEventListener('message', async (e: MessageEvent<SegmentRequest>) => {
  const { modelUrl, input, guide, w, h } = e.data;
  try {
    session ??= await load(modelUrl);
    reply({ type: 'progress', label: 'Finding the subject', value: null });
    const px = SIZE * SIZE;
    const data = new Float32Array(px * 3);
    let max = 1;
    for (let i = 0; i < input.length; i += 4) max = Math.max(max, input[i]!, input[i + 1]!, input[i + 2]!);
    for (let i = 0; i < px; i++) for (let c = 0; c < 3; c++) data[c * px + i] = (input[i * 4 + c]! / max - MEAN[c]!) / STD[c]!;
    const result = await session.run({ [session.inputNames[0]!]: new ort.Tensor('float32', data, [1, 3, SIZE, SIZE]) });
    const raw = result[session.outputNames[0]!]!.data as Float32Array;

    let lo = Infinity, hi = -Infinity, sum = 0;
    for (const v of raw) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    for (const v of raw) if (v > 0.5) sum++;
    if (hi < 0.5 || sum < px * 0.002) return reply({ type: 'none' });

    const grey = new Float32Array(w * h), coarse = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) grey[i] = (0.299 * guide[i * 4]! + 0.587 * guide[i * 4 + 1]! + 0.114 * guide[i * 4 + 2]!) / 255;
    for (let y = 0; y < h; y++) {
      const fy = Math.min(SIZE - 1, Math.max(0, ((y + 0.5) * SIZE) / h - 0.5)), y0 = Math.floor(fy), y1 = Math.min(SIZE - 1, y0 + 1), ty = fy - y0;
      for (let x = 0; x < w; x++) {
        const fx = Math.min(SIZE - 1, Math.max(0, ((x + 0.5) * SIZE) / w - 0.5)), x0 = Math.floor(fx), x1 = Math.min(SIZE - 1, x0 + 1), tx = fx - x0;
        const v = (raw[y0 * SIZE + x0]! * (1 - tx) + raw[y0 * SIZE + x1]! * tx) * (1 - ty) + (raw[y1 * SIZE + x0]! * (1 - tx) + raw[y1 * SIZE + x1]! * tx) * ty;
        coarse[y * w + x] = (v - lo) / (hi - lo);
      }
    }
    // The network sees 320 px; the guide restores edges at working size.
    const r = Math.max(2, Math.round((Math.max(w, h) / SIZE) * 2.2));
    const fine = guidedFilter(grey, coarse, w, h, r, 6e-4);
    const mask = new Uint8Array(w * h);
    for (let i = 0; i < mask.length; i++) {
      const t = Math.min(1, Math.max(0, (fine[i]! - 0.22) / 0.56));
      mask[i] = Math.round(t * t * (3 - 2 * t) * 255);
    }
    reply({ type: 'mask', mask }, [mask.buffer]);
  } catch (err) {
    session = null;
    reply({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
});
