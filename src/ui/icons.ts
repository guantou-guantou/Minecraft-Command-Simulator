/** Hand-drawn 24x24 line icons. Each value is one SVG path `d`; strokes only, drawn with `currentColor`. */
export const ICONS = {
  save: 'M5 3h11l4 4v14H4V3z M8 3v6h7V3 M8 21v-8h8v8',
  collapse: 'M8 3h13v13 M3 8h13v13H3z M6 14.5h7',
  newProject: 'M3 6h7l2 2h9v12H3z M9 14h6 M12 11v6',
  newFile: 'M13 3H5v18h14V9zm0 0v6h6 M9 14h6 M12 11v6',
  home: 'M3 11l9-8 9 8 M5 10v11h5v-7h4v7h5V10',
  arrowRight: 'M4 12h16m-6-6 6 6-6 6',
  project: 'M3 5h7l2 2h9v13H3z M8 10v6h3 M8 12h7 M15 16h2',
  code: 'M7 7l-5 5 5 5 M17 7l5 5-5 5 M14 4l-4 16',
  script: 'M7 3h7l4 4v14H7z M14 3v4h4 M10.5 12l-2 2 2 2 M14.5 12l2 2-2 2',
  world: 'M12 3l8 4.5v9L12 21l-8-4.5v-9z M4 7.5l8 4.5 8-4.5 M12 12v9',
  tools: 'M14.5 6.5a4 4 0 0 0-5 5L4 17l3 3 5.5-5.5a4 4 0 0 0 5-5l-2.5 2.5-2.5-.5-.5-2.5z',
  deliver: 'M4 15v4h16v-4 M12 3v11 M8 7l4-4 4 4',
  import: 'M4 19h16 M12 4v11 M8 11l4 4 4-4',
  ai: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z M18 16l.8 2.2L21 19l-2.2.8L18 22l-.8-2.2L15 19l2.2-.8z',
  runOnce: 'M14 2 4 14h7l-1 8 10-12h-7z',
  debug: 'M8 3 10 5h4l2-2 M8 9V8a4 3 0 0 1 8 0v1 M6 9h12v6a6 6 0 0 1-12 0z M12 13v8 M6 11 3 8 M18 11l3-3 M3 14h3m12 0h3 M7 18l-4 3m14-3 4 3',
  restartDebug: 'M3 9a9.5 9.5 0 1 1 0 6 M3 4v5h5 M10 10V9a2 2 0 0 1 4 0v1 M9 10h6v4a3 3 0 0 1-6 0z M7 12h2m6 0h2 M7 16l2-1m6 0 2 1',
  stop: 'M5 5h14v14H5z',
  nextTick: 'M3 12h13m-6-6 6 6-6 6 M21 5v14',
  play: 'M7 4.5v15l12-7.5z',
  pause: 'M8 5v14 M16 5v14',
  step: 'M3 13a8.5 8.5 0 0 1 16.7-2 M15 9l5 3 2-5 M14 18a2 2 0 1 1-4 0 2 2 0 1 1 4 0z',
  reset: 'M4 12a8 8 0 1 0 2.5-5.8 M4 4v4h4',
  sliders: 'M4 7h10 M18 7h2 M4 17h2 M10 17h10 M16 5v4 M8 15v4',
  inspector: 'M4 5h16v14H4z M15 5v14',
  bottomPanel: 'M4 5h16v14H4z M4 14h16',
  layout: 'M4 5h16v14H4z M4 11h16 M11 11v8',
  warning: 'M12 4l9 16H3z M12 10v4 M12 17v.5',
  error: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M9 9l6 6 M15 9l-6 6',
  ok: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M8 12l3 3 5-6',
  info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M12 11v5 M12 8v.5',
  log: 'M8 6h12 M8 12h12 M8 18h12 M4 6h.5 M4 12h.5 M4 18h.5',
  tests: 'M9 3h6 M10 3v6l-5 9a2 2 0 0 0 1.8 3h10.4a2 2 0 0 0 1.8-3l-5-9V3',
  console: 'M4 5h16v14H4z M7 10l3 2-3 2 M12 15h5',
  close: 'M6 6l12 12 M18 6L6 18',
  chevron: 'M6 9l6 6 6-6',
  folder: 'M3 6h7l2 2h9v11H3z',
  gear: 'M18.9 9.9 L21.4 10.1 L21.4 13.9 L18.9 14.1 L18.4 15.4 L20.0 17.3 L17.3 20.0 L15.4 18.4 L14.1 18.9 L13.9 21.4 L10.1 21.4 L9.9 18.9 L8.6 18.4 L6.7 20.0 L4.0 17.3 L5.6 15.4 L5.1 14.1 L2.6 13.9 L2.6 10.1 L5.1 9.9 L5.6 8.6 L4.0 6.7 L6.7 4.0 L8.6 5.6 L9.9 5.1 L10.1 2.6 L13.9 2.6 L14.1 5.1 L15.4 5.6 L17.3 4.0 L20.0 6.7 L18.4 8.6 Z M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
} as const;

export type IconName = keyof typeof ICONS;

/** A CSS `url(...)` of an icon, for `mask-image` (the shape takes the text colour). */
export const iconUri = (name: IconName): string =>
  `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'><path d='${ICONS[name]}'/></svg>`)}")`;
