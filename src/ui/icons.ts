/** Icons on a 24px grid, 1.5px strokes. Drawn for Filter. */
const PATHS = {
  filters: '<circle cx="9.5" cy="9.5" r="5.5"/><circle cx="14.5" cy="14.5" r="5.5"/>',
  adjust: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  transform: '<path d="M7 3v14h14M3 7h14v14"/>',
  select: '<path d="M4 8V5.500a1.5 1.5 0 0 1 1.5-1.500H8M16 4h2.500A1.5 1.5 0 0 1 20 5.500V8M20 16v2.500a1.5 1.5 0 0 1-1.5 1.500H16M8 20H5.500A1.5 1.5 0 0 1 4 18.500V16"/><circle cx="12" cy="10" r="2.5"/><path d="M7.5 17c.6-2.3 2.3-3.5 4.5-3.500s3.9 1.2 4.5 3.5"/>',
  retouch: '<path d="m9 6 9 9a2.5 2.5 0 0 1 0 3.500l-.5.5a2.5 2.5 0 0 1-3.5 0l-9-9a2.5 2.5 0 0 1 0-3.500L5.5 6A2.5 2.5 0 0 1 9 6Z"/><path d="M11.5 10.500h.01M10.5 13h.01M13 13h.01M12.5 15h.01"/>',
  export: '<path d="M12 15V4M8 8l4-4 4 4M5 14v4.500A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.500V14"/>',
  undo: '<path d="M8 5 4 9l4 4M4 9h9.500a5.5 5.5 0 0 1 0 11H9"/>',
  redo: '<path d="m16 5 4 4-4 4M20 9h-9.500a5.5 5.5 0 0 0 0 11H15"/>',
  history: '<path d="M4 12a8 8 0 1 0 2.5-5.800M4 4v4h4M12 8v4.500l3 1.8"/>',
  compare: '<path d="M12 3v18M9 6H5.500A1.5 1.5 0 0 0 4 7.500v9A1.5 1.5 0 0 0 5.5 18H9M15 6h3.500A1.5 1.5 0 0 1 20 7.500v9a1.5 1.5 0 0 1-1.5 1.500H15"/>',
  open: '<path d="M4 17V7a1.5 1.5 0 0 1 1.5-1.500h4l2 2.500h7A1.5 1.5 0 0 1 20 9.500V17a1.5 1.5 0 0 1-1.5 1.500h-13A1.5 1.5 0 0 1 4 17Z"/>',
  menu: '<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="2.5"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  reset: '<path d="M5 12a7 7 0 1 0 2-4.900M5 4v3.500h3.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  trash: '<path d="M5 7h14M10 7V4.500h4V7M7 7l.8 12h8.400L17 7M10.5 10.500v5M13.5 10.500v5"/>',
  rotateLeft: '<path d="M4 9h9a6 6 0 0 1 6 6v4M8 5 4 9l4 4"/>',
  rotateRight: '<path d="M20 9h-9a6 6 0 0 0-6 6v4M16 5l4 4-4 4"/>',
  flipH: '<path d="M12 4v16M9 8v8H4l5-8ZM15 8v8h5l-5-8Z"/>',
  flipV: '<path d="M4 12h16M8 9h8V4L8 9ZM8 15h8v5l-8-5Z"/>',
  lock: '<path d="M6.5 11h11v8.500h-11zM9 11V8a3 3 0 0 1 6 0v3"/>',
  unlock: '<path d="M6.5 11h11v8.500h-11zM9 11V7a3 3 0 0 1 5.8-1"/>',
  brush: '<path d="M20 4 10.5 13.500M9.5 12.500l2 2c-.2 3-2 4.5-6.5 4.5 1.8-1.2 1.5-2.5 1.7-3.9.3-1.7 1.5-2.6 2.8-2.600Z"/>',
  eraser: '<path d="m13 5 6 6-7.5 7.500H8l-3.5-3.500a1.5 1.5 0 0 1 0-2L13 5ZM9 9l6 6M8 18.500h11"/>',
  lassoAdd: '<path d="M8 15.500C5.5 14.6 4 13 4 11c0-3.3 3.6-6 8-6s8 2.7 8 6"/><circle cx="8.5" cy="17" r="1.8"/><path d="M17 14v6M14 17h6"/>',
  lassoErase: '<path d="M8 15.500C5.5 14.6 4 13 4 11c0-3.3 3.6-6 8-6s8 2.7 8 6"/><circle cx="8.5" cy="17" r="1.8"/><path d="M14 17h6"/>',
  eye: '<path d="M3 12s3.2-6 9-6 9 6 9 6-3.2 6-9 6-9-6-9-6Z"/><circle cx="12" cy="12" r="2.5"/>',
  eyeOff: '<path d="M5 8.500C3.7 10 3 12 3 12s3.2 6 9 6c1.2 0 2.3-.3 3.3-.7M19 15.500c1.3-1.5 2-3.5 2-3.500s-3.2-6-9-6c-1.2 0-2.3.3-3.3.7M4 4l16 16"/>',
  dice: '<rect x="4.5" y="4.5" width="15" height="15" rx="2.5"/><path d="M9 9h.01M15 9h.01M12 12h.01M9 15h.01M15 15h.01" stroke-width="2"/>',
  wand: '<path d="m5 19 9.5-9.500M16 4v4M14 6h4M19 11v3M17.5 12.500h3M9 4v2M8 5h2"/>',
  spot: '<circle cx="12" cy="12" r="7.5" stroke-dasharray="2.5 2.2"/><circle cx="12" cy="12" r="2"/>',
  clone: '<path d="M12 4v7M9 11h6l1.5 4h-9L9 11ZM6 19h12"/><circle cx="12" cy="5" r="2"/>',
  dodge: '<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.400M18.4 5.6 17 7M7 17l-1.4 1.4"/>',
  burn: '<path d="M18.5 14.500A7.5 7.5 0 0 1 9.5 5.500a7.5 7.5 0 1 0 9 9Z"/>',
  blur: '<path d="M12 4s6 6 6 10a6 6 0 0 1-12 0c0-4 6-10 6-10Z"/>',
  sharpen: '<path d="M12 4 4.5 19h15L12 4Z"/>',
  target: '<circle cx="12" cy="12" r="5"/><path d="M12 3v5M12 16v5M3 12h5M16 12h5"/>',
  copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="1.5"/><path d="M15.5 8.500V6A1.5 1.5 0 0 0 14 4.500H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.500h2.5"/>',
  paste: '<path d="M9 5.500H6.500A1.5 1.5 0 0 0 5 7v11.500A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.500V7a1.5 1.5 0 0 0-1.5-1.500H15M9 4h6v3H9zM12 10.500v6M9.5 14l2.5 2.5 2.5-2.5"/>',
} as const;

export type IconName = keyof typeof PATHS;

export function icon(name: IconName): SVGSVGElement {
  const t = document.createElement('template');
  t.innerHTML = `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${PATHS[name]}</svg>`;
  return t.content.firstChild as SVGSVGElement;
}
