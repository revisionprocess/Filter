/** Seven-segment date, as compact film and digital cameras printed it. */

const SEGMENTS: Record<string, string> = {
  '0': 'abcdef', '1': 'bc', '2': 'abged', '3': 'abgcd', '4': 'fgbc', '5': 'afgcd', '6': 'afgedc', '7': 'abc', '8': 'abcdefg', '9': 'abcdfg',
};

/** Height of the stamp as a fraction of the frame's long side. */
export const STAMP_HEIGHT = 0.03;
const ADVANCE = 0.72;

const widthOf = (ch: string) => (ch === ' ' ? 0.55 : ch === "'" ? 0.3 : ADVANCE);

/** Width over height, including the padding that the glow needs. */
export function stampAspect(text: string): number {
  return [...text].reduce((a, ch) => a + widthOf(ch), 0) + 0.8;
}

export function drawStamp(text: string, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  // One unit is the digit height; the canvas adds 0.4 of padding all round.
  const unit = height / 1.8;
  canvas.height = Math.max(4, Math.round(height));
  canvas.width = Math.max(4, Math.round(unit * stampAspect(text)));
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.lineCap = 'butt';
  const segments = new Path2D();
  let x = 0.4;
  const line = (x0: number, y0: number, x1: number, y1: number) => {
    segments.moveTo((x + x0 - 0.08 * (y0 - 0.5)) * unit, (0.4 + y0) * unit);
    segments.lineTo((x + x1 - 0.08 * (y1 - 0.5)) * unit, (0.4 + y1) * unit);
  };
  const w = 0.5, g = 0.05;
  for (const ch of text) {
    if (ch === "'") line(0.12, 0, 0.08, 0.24);
    const on = SEGMENTS[ch] ?? '';
    if (on.includes('a')) line(g, 0, w - g, 0);
    if (on.includes('b')) line(w, g, w, 0.5 - g);
    if (on.includes('c')) line(w, 0.5 + g, w, 1 - g);
    if (on.includes('d')) line(g, 1, w - g, 1);
    if (on.includes('e')) line(0, 0.5 + g, 0, 1 - g);
    if (on.includes('f')) line(0, g, 0, 0.5 - g);
    if (on.includes('g')) line(g, 0.5, w - g, 0.5);
    x += widthOf(ch);
  }
  // Glow by stacking wide faint strokes; canvas filters are not universal.
  for (const [width, alpha] of [[0.42, 0.1], [0.3, 0.16], [0.2, 0.3]] as const) {
    ctx.strokeStyle = `rgba(255,70,10,${alpha})`;
    ctx.lineWidth = width * unit;
    ctx.stroke(segments);
  }
  ctx.strokeStyle = '#ff9a3c';
  ctx.lineWidth = 0.11 * unit;
  ctx.stroke(segments);
  return canvas;
}
