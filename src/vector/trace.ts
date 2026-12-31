/** Turns a map of flat colour regions into real vector outlines. */

export interface LabelMap {
  w: number;
  h: number;
  /** Palette index per pixel; 255 is empty. */
  labels: Uint8Array;
  /** CSS colours, indexed by label. */
  colors: string[];
  /** Label that is not drawn, or -1. */
  hidden: number;
}

type Loop = { x: number; y: number }[];

/** Regions smaller than this, in label-map pixels, are dropped. */
const MIN_AREA = 5;
const TOLERANCE = 0.3;

/**
 * Follows the cracks between pixels where `inside` changes. Every loop is
 * closed, and outer loops and holes run in opposite directions.
 */
export function traceLoops(inside: (x: number, y: number) => boolean, w: number, h: number): Loop[] {
  // Directions: 0 right, 1 down, 2 left, 3 up. The region lies on the right.
  const DX = [1, 0, -1, 0], DY = [0, 1, 0, -1];
  const at = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && inside(x, y);
  /** Whether the unit edge leaving corner (x,y) in direction d is a boundary. */
  const isEdge = (x: number, y: number, d: number) => {
    switch (d) {
      case 0: return at(x, y) && !at(x, y - 1);
      case 1: return at(x - 1, y) && !at(x, y);
      case 2: return at(x - 1, y - 1) && !at(x - 1, y);
      default: return at(x, y - 1) && !at(x - 1, y - 1);
    }
  };
  const seen = new Uint8Array((w + 1) * (h + 1));
  const loops: Loop[] = [];
  for (let y = 0; y <= h; y++) for (let x = 0; x <= w; x++) {
    // Every loop has a rightward edge, so starting there finds them all.
    if (!isEdge(x, y, 0) || seen[y * (w + 1) + x]! & 1) continue;
    const loop: Loop = [];
    let cx = x, cy = y, d = 0;
    do {
      seen[cy * (w + 1) + cx]! |= 1 << d;
      loop.push({ x: cx, y: cy });
      cx += DX[d]!;
      cy += DY[d]!;
      // Turning right first keeps diagonal neighbours in separate loops.
      d = [(d + 1) % 4, d, (d + 3) % 4].find((n) => isEdge(cx, cy, n))!;
    } while (cx !== x || cy !== y || d !== 0);
    loops.push(loop);
  }
  return loops;
}

export function area(loop: Loop): number {
  let a = 0;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) a += loop[j]!.x * loop[i]!.y - loop[i]!.x * loop[j]!.y;
  return a / 2;
}

/** Rounds off pixel stairs. Purely local, so shared borders stay shared. */
function smooth(loop: Loop, w: number, h: number): Loop {
  const pinned = loop.map((p) => p.x === 0 || p.y === 0 || p.x === w || p.y === h);
  let cur = loop;
  for (let it = 0; it < 4; it++) {
    const n = cur.length;
    cur = cur.map((p, i) => {
      if (pinned[i]) return p;
      const a = cur[(i + n - 1) % n]!, b = cur[(i + 1) % n]!;
      return { x: p.x / 2 + (a.x + b.x) / 4, y: p.y / 2 + (a.y + b.y) / 4 };
    });
  }
  return cur;
}

/** Ramer-Douglas-Peucker on a closed loop. */
export function simplify(loop: Loop, tolerance: number): Loop {
  const n = loop.length;
  if (n < 5) return loop;
  let far = 0, best = -1;
  for (let i = 1; i < n; i++) {
    const d = (loop[i]!.x - loop[0]!.x) ** 2 + (loop[i]!.y - loop[0]!.y) ** 2;
    if (d > best) { best = d; far = i; }
  }
  const keep = new Uint8Array(n + 1);
  keep[0] = keep[far] = keep[n] = 1;
  const at = (i: number) => loop[i % n]!;
  const stack: [number, number][] = [[0, far], [far, n]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const p = at(a), q = at(b), dx = q.x - p.x, dy = q.y - p.y, len = Math.hypot(dx, dy);
    let max = 0, k = -1;
    for (let i = a + 1; i < b; i++) {
      const r = at(i);
      const d = len < 1e-9 ? Math.hypot(r.x - p.x, r.y - p.y) : Math.abs((r.x - p.x) * dy - (r.y - p.y) * dx) / len;
      if (d > max) { max = d; k = i; }
    }
    if (max > tolerance) { keep[k] = 1; stack.push([a, k], [k, b]); }
  }
  return loop.filter((_, i) => keep[i]);
}

const num = (v: number) => String(Math.round(v * 100) / 100);

/** Smooth cubic path through the points, with real corners where they turn hard. */
function toPath(loop: Loop): string {
  const n = loop.length;
  const corner = loop.map((p, i) => {
    const a = loop[(i + n - 1) % n]!, b = loop[(i + 1) % n]!;
    const ux = p.x - a.x, uy = p.y - a.y, vx = b.x - p.x, vy = b.y - p.y;
    return (ux * vx + uy * vy) / (Math.hypot(ux, uy) * Math.hypot(vx, vy) || 1) < 0.5;
  });
  let d = `M${num(loop[0]!.x)} ${num(loop[0]!.y)}`;
  for (let i = 0; i < n; i++) {
    const p0 = loop[(i + n - 1) % n]!, p1 = loop[i]!, p2 = loop[(i + 1) % n]!, p3 = loop[(i + 2) % n]!;
    const flat1 = corner[i]!, flat2 = corner[(i + 1) % n]!;
    if (flat1 && flat2) { d += `L${num(p2.x)} ${num(p2.y)}`; continue; }
    const len = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const handle = (a: { x: number; y: number }, b: { x: number; y: number }) => {
      const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      return { x: ((b.x - a.x) / l) * len / 3, y: ((b.y - a.y) / l) * len / 3 };
    };
    const h1 = flat1 ? { x: 0, y: 0 } : handle(p0, p2), h2 = flat2 ? { x: 0, y: 0 } : handle(p1, p3);
    d += `C${num(p1.x + h1.x)} ${num(p1.y + h1.y)} ${num(p2.x - h2.x)} ${num(p2.y - h2.y)} ${num(p2.x)} ${num(p2.y)}`;
  }
  return `${d}Z`;
}

/**
 * One path per ink. Each ink is drawn underneath all later ones, like
 * overprinted screens, so neighbouring regions can never show a gap.
 */
export function labelsToSvg(map: LabelMap, width: number, height: number): string {
  const { w, h, labels, colors, hidden } = map;
  const order = colors.map((_, i) => i).filter((i) => i !== hidden);
  const rank = new Uint8Array(256);
  order.forEach((label, i) => { rank[label] = i + 1; });
  const paths: string[] = [];
  order.forEach((label, i) => {
    const loops = traceLoops((x, y) => rank[labels[y * w + x]!]! > i, w, h)
      .filter((l) => Math.abs(area(l)) >= MIN_AREA)
      .map((l) => simplify(smooth(l, w, h), TOLERANCE))
      .filter((l) => l.length > 2);
    if (loops.length) paths.push(`<path fill="${colors[label]}" d="${loops.map(toPath).join('')}"/>`);
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" fill-rule="evenodd">\n${paths.join('\n')}\n</svg>\n`;
}
