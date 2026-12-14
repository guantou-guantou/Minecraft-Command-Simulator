/** Hand-drawn 24x24 line icons. Each value is one SVG path `d`; strokes only, drawn with `currentColor`. */
export const ICONS = {
  script: 'M7 3h7l4 4v14H7z M14 3v4h4 M10.5 12l-2 2 2 2 M14.5 12l2 2-2 2',
  world: 'M12 3l8 4.5v9L12 21l-8-4.5v-9z M4 7.5l8 4.5 8-4.5 M12 12v9',
  tools: 'M14.5 6.5a4 4 0 0 0-5 5L4 17l3 3 5.5-5.5a4 4 0 0 0 5-5l-2.5 2.5-2.5-.5-.5-2.5z',
  deliver: 'M4 15v4h16v-4 M12 3v11 M8 7l4-4 4 4',
  import: 'M4 19h16 M12 4v11 M8 11l4 4 4-4',
  ai: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z M18 16l.8 2.2L21 19l-2.2.8L18 22l-.8-2.2L15 19l2.2-.8z',
  play: 'M7 4.5v15l12-7.5z',
  pause: 'M8 5v14 M16 5v14',
  step: 'M5 5l9 7-9 7z M18 5v14',
  reset: 'M4 12a8 8 0 1 0 2.5-5.8 M4 4v4h4',
  sliders: 'M4 7h10 M18 7h2 M4 17h2 M10 17h10 M16 5v4 M8 15v4',
  inspector: 'M4 5h16v14H4z M15 5v14',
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
} as const;

export type IconName = keyof typeof ICONS;

/** A CSS `url(...)` of an icon, for `mask-image` (the shape takes the text colour). */
export const iconUri = (name: IconName): string =>
  `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'><path d='${ICONS[name]}'/></svg>`)}")`;
