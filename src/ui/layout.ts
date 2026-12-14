export type Panes = 'a' | 'ab' | 'b';
export const PANES: Panes[] = ['a', 'ab', 'b'];

export interface Layout {
  version: 2;
  /** What the centre shows: the editor alone (`a`), both side by side (`ab`) or the view alone (`b`). */
  panes: Panes;
  /** The view's part of the width when both are shown. */
  share: number;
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

export const DEFAULT_LAYOUT: Layout = { version: 2, panes: 'a', share: 0.5, side: 360, sideOpen: true, inspector: 280, inspectorOpen: true, bottom: 220, bottomOpen: true };
export const MIN = { side: 220, inspector: 200, bottom: 100 } as const;
/** Narrowest either pane may get while both are shown. */
export const MIN_PANE = 300;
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
  if (PANES.includes(r.panes as Panes)) out.panes = r.panes as Panes;
  else if (typeof r.split === 'number' && Number.isFinite(r.split)) out.panes = r.split <= 0.04 ? 'a' : r.split >= 0.96 ? 'b' : 'ab';
  else if (r.preset === 'debug') out.panes = 'ab';
  else if (r.preset === 'scene') out.panes = 'b';
  if (typeof r.share === 'number' && Number.isFinite(r.share)) out.share = Math.min(0.9, Math.max(0.1, r.share));
  else if (typeof r.split === 'number' && r.split > 0.04 && r.split < 0.96) out.share = r.split;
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
/** Which panes the centre shows, and how the width is shared between them (`share` is the view's part). */
export function paneState(panes: Panes, share: number, centerWidth: number): { editor: boolean; scene: boolean; share: number } {
  const room = centerWidth - SPLITTER;
  if (panes === 'a' || (panes === 'ab' && room < 2 * MIN_PANE)) return { editor: true, scene: false, share: 0 };
  if (panes === 'b') return { editor: false, scene: true, share: 1 };
  return { editor: true, scene: true, share: clamp(share, MIN_PANE / room, 1 - MIN_PANE / room) };
}

/** What a click on the editor button (`a`) or the view button (`b`) does: it adds or removes that pane, but never hides the last one. */
export function togglePane(panes: Panes, which: 'a' | 'b'): Panes {
  if (which === 'a') return panes === 'a' ? 'a' : panes === 'ab' ? 'b' : 'ab';
  return panes === 'b' ? 'b' : panes === 'ab' ? 'a' : 'ab';
}

/** Which of the three states a pointer position over the control means (`x` from 0 to 1): left third, middle, right third. */
export const panesAt = (x: number): Panes => (x < 0.34 ? 'a' : x > 0.66 ? 'b' : 'ab');

export const maxBottom = (height: number) => height - MIN_CENTER_HEIGHT - SPLITTER;
