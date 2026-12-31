/** mulberry32: small, fast and identical in every browser. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface LightLeaks { shapes: number[]; colors: number[] }

const LEAK_COLORS = [[1, 0.42, 0.08], [1, 0.2, 0.08], [1, 0.66, 0.2], [0.9, 0.12, 0.3]] as const;

/** Four leaks that enter from the edges of the frame, as they do in a camera. */
export function lightLeaks(seed: number): LightLeaks {
  const r = seededRandom(seed);
  const shapes: number[] = [], colors: number[] = [];
  for (let i = 0; i < 4; i++) {
    const side = Math.floor(r() * 4), along = r();
    const depth = -0.06 + r() * 0.08;
    const [x, y] = side === 0 ? [depth, along] : side === 1 ? [1 - depth, along] : side === 2 ? [along, depth] : [along, 1 - depth];
    const upright = side < 2;
    shapes.push(x!, y!, 0.14 + r() * 0.24, (upright ? Math.PI / 2 : 0) + (r() - 0.5) * 0.9);
    const color = LEAK_COLORS[Math.floor(r() * LEAK_COLORS.length)]!;
    const strength = i === 0 ? 0.95 : 0.2 + r() * 0.6;
    colors.push(...color.map((c) => c * strength));
  }
  return { shapes, colors };
}
