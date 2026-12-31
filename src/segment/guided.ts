/** Mean over a square window, in constant time per pixel. */
export function boxMean(src: Float32Array, w: number, h: number, r: number): Float32Array {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    let s = 0;
    for (let x = 0; x < Math.min(r, w); x++) s += src[y * w + x]!;
    for (let x = 0; x < w; x++) {
      if (x + r < w) s += src[y * w + x + r]!;
      if (x - r - 1 >= 0) s -= src[y * w + x - r - 1]!;
      tmp[y * w + x] = s / (Math.min(w - 1, x + r) - Math.max(0, x - r) + 1);
    }
  }
  for (let x = 0; x < w; x++) {
    let s = 0;
    for (let y = 0; y < Math.min(r, h); y++) s += tmp[y * w + x]!;
    for (let y = 0; y < h; y++) {
      if (y + r < h) s += tmp[(y + r) * w + x]!;
      if (y - r - 1 >= 0) s -= tmp[(y - r - 1) * w + x]!;
      out[y * w + x] = s / (Math.min(h - 1, y + r) - Math.max(0, y - r) + 1);
    }
  }
  return out;
}

/** Guided filter (He et al.): snaps a rough mask to edges in the guide image. */
export function guidedFilter(guide: Float32Array, mask: Float32Array, w: number, h: number, r: number, eps: number): Float32Array {
  const product = (a: Float32Array, b: Float32Array) => a.map((v, i) => v * b[i]!);
  const mi = boxMean(guide, w, h, r), mp = boxMean(mask, w, h, r);
  const cip = boxMean(product(guide, mask), w, h, r), cii = boxMean(product(guide, guide), w, h, r);
  const a = new Float32Array(w * h), b = new Float32Array(w * h);
  for (let i = 0; i < a.length; i++) {
    a[i] = (cip[i]! - mi[i]! * mp[i]!) / (cii[i]! - mi[i]! * mi[i]! + eps);
    b[i] = mp[i]! - a[i]! * mi[i]!;
  }
  const ma = boxMean(a, w, h, r), mb = boxMean(b, w, h, r);
  return ma.map((v, i) => v * guide[i]! + mb[i]!);
}
