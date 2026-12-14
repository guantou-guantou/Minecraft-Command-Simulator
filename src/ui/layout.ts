export interface Layout {
  version: 2;
  /** Width of the side panel (the part next to the activity bar) and whether it is shown. */
  side: number;
  sideOpen: boolean;
  /** Width of the inspector on the right and whether it is shown. */
  inspector: number;
  inspectorOpen: boolean;
  /** Height of the bottom panel and whether it is shown. */
  bottom: number;
  bottomOpen: boolean;
}

export const DEFAULT_LAYOUT: Layout = { version: 2, side: 360, sideOpen: true, inspector: 280, inspectorOpen: true, bottom: 220, bottomOpen: true };
export const MIN = { side: 220, inspector: 200, bottom: 100 } as const;
export const ACTIVITY = 48;
export const SPLITTER = 6;
export const MIN_CENTER = 320;
export const MIN_CENTER_HEIGHT = 160;

const KEY = 'mcsim:layout';

export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(Math.max(lo, hi), v));

/** Reads a stored layout. Anything that is not a version 2 layout (the old four-column numbers included) gives the defaults. */
export function sanitize(raw: unknown): Layout {
  const out = { ...DEFAULT_LAYOUT };
  if (!raw || typeof raw !== 'object' || (raw as Record<string, unknown>).version !== 2) return out;
  const r = raw as Record<string, unknown>;
  for (const k of ['side', 'inspector', 'bottom'] as const) {
    const v = r[k];
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = Math.max(MIN[k], v);
  }
  for (const k of ['sideOpen', 'inspectorOpen', 'bottomOpen'] as const) {
    if (typeof r[k] === 'boolean') out[k] = r[k] as boolean;
  }
  return out;
}

export function loadLayout(): Layout {
  try {
    return sanitize(JSON.parse(localStorage.getItem(KEY) ?? 'null'));
  } catch {
    return { ...DEFAULT_LAYOUT };
  }
}

export function saveLayout(l: Layout): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(l));
  } catch {
    /* layout persistence is optional */
  }
}

/** Widest the side panel may get: the centre keeps MIN_CENTER and the inspector (when shown) keeps its width. */
export const maxSide = (total: number, l: Layout) => total - ACTIVITY - (l.inspectorOpen ? l.inspector + SPLITTER : 0) - 2 * SPLITTER - MIN_CENTER;
export const maxInspector = (total: number, l: Layout) => total - ACTIVITY - (l.sideOpen ? l.side + SPLITTER : 0) - 2 * SPLITTER - MIN_CENTER;
export const maxBottom = (height: number) => height - MIN_CENTER_HEIGHT - SPLITTER;
