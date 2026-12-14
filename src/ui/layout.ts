export interface Layout {
  version: 2;
  /** How the centre is shared: 0 is the editor alone, 1 is the view alone, anything between shows both side by side. */
  split: number;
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

export const DEFAULT_LAYOUT: Layout = { version: 2, split: 0, side: 360, sideOpen: true, inspector: 280, inspectorOpen: true, bottom: 220, bottomOpen: true };
export const MIN = { side: 220, inspector: 200, bottom: 100 } as const;
/** Narrowest either pane may get while both are shown. */
export const MIN_PANE = 300;
/** The split values the slider settles on: editor alone, both, view alone. */
export const SNAPS = [0, 0.5, 1] as const;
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
  if (typeof r.split === 'number' && Number.isFinite(r.split)) out.split = Math.min(1, Math.max(0, r.split));
  else if (r.preset === 'debug') out.split = 0.5;
  else if (r.preset === 'scene') out.split = 1;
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
/** Moves a split value to the nearest settle point when it is close to one. */
export const snapSplit = (v: number): number => SNAPS.find((s) => Math.abs(v - s) <= 0.05) ?? v;

/** Which panes the centre shows for a split value, and how the width is shared between them (`share` is the view's part). */
export function paneState(split: number, centerWidth: number): { editor: boolean; scene: boolean; share: number } {
  const room = centerWidth - SPLITTER;
  if (split <= 0.04) return { editor: true, scene: false, share: 0 };
  if (split >= 0.96) return { editor: false, scene: true, share: 1 };
  if (room < 2 * MIN_PANE) return split < 0.5 ? { editor: true, scene: false, share: 0 } : { editor: false, scene: true, share: 1 };
  return { editor: true, scene: true, share: clamp(split, MIN_PANE / room, 1 - MIN_PANE / room) };
}
export const maxBottom = (height: number) => height - MIN_CENTER_HEIGHT - SPLITTER;
