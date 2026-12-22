export type Panes = 'a' | 'ab' | 'b';
export const PANES: Panes[] = ['a', 'ab', 'b'];

/** What a phone shows, one at a time: the editor, the view, the side panel or the bottom panel. */
export type Screen = 'edit' | 'view' | 'side' | 'bottom';
export const SCREENS: Screen[] = ['edit', 'view', 'side', 'bottom'];

export interface Layout {
  version: 2;
  /** What the centre shows: the editor alone (`a`), both side by side (`ab`) or the view alone (`b`). */
  panes: Panes;
  /** The pane shown while both are chosen but the centre has room for only one. */
  solo: 'a' | 'b';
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
  /** Used on phones only, where the sizes and switches above are not. */
  screen: Screen;
}

export const DEFAULT_LAYOUT: Layout = { version: 2, panes: 'a', solo: 'a', share: 0.5, side: 360, sideOpen: true, inspector: 280, inspectorOpen: true, bottom: 220, bottomOpen: true, screen: 'edit' };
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
  if (r.solo === 'a' || r.solo === 'b') out.solo = r.solo;
  if (typeof r.share === 'number' && Number.isFinite(r.share)) out.share = Math.min(0.9, Math.max(0.1, r.share));
  else if (typeof r.split === 'number' && r.split > 0.04 && r.split < 0.96) out.share = r.split;
  for (const k of ['side', 'inspector', 'bottom'] as const) {
    const v = r[k];
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = Math.max(MIN[k], v);
  }
  for (const k of ['sideOpen', 'inspectorOpen', 'bottomOpen'] as const) {
    if (typeof r[k] === 'boolean') out[k] = r[k] as boolean;
  }
  if (SCREENS.includes(r.screen as Screen)) out.screen = r.screen as Screen;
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
/** Whether the centre is wide enough for both panes side by side. */
export const fitsBoth = (centerWidth: number) => centerWidth - SPLITTER >= 2 * MIN_PANE;

/**
 * Which panes the centre really shows (`panes`, also what the Write/View control shows), and how the width is shared between
 * them (`share` is the view's part). With no room for both, a choice of both shows `solo` alone.
 */
export function paneState(l: Pick<Layout, 'panes' | 'solo' | 'share'>, centerWidth: number): { panes: Panes; editor: boolean; scene: boolean; share: number } {
  const panes = l.panes === 'ab' && !fitsBoth(centerWidth) ? l.solo : l.panes;
  if (panes === 'a') return { panes, editor: true, scene: false, share: 0 };
  if (panes === 'b') return { panes, editor: false, scene: true, share: 1 };
  const room = centerWidth - SPLITTER;
  return { panes, editor: true, scene: true, share: clamp(l.share, MIN_PANE / room, 1 - MIN_PANE / room) };
}

/**
 * The layout after picking `to` in the control. While both are chosen but do not fit, the pick only says which one to show,
 * so both come back once there is room.
 */
export function pickPanes(l: Layout, to: Panes, both: boolean): Layout {
  return !both && l.panes === 'ab' && to !== 'ab' ? { ...l, solo: to } : { ...l, panes: to };
}

/** The layout with the editor in view: beside the view when both fit, else alone. */
export const withEditor = <T extends Pick<Layout, 'panes' | 'solo'>>(l: T): T => ({ ...l, panes: l.panes === 'a' ? 'a' : 'ab', solo: 'a' });

/** What a click on the editor button (`a`) or the view button (`b`) does: it adds or removes that pane, but never hides the last one. Without room for `both` it shows that pane alone. */
export function togglePane(panes: Panes, which: 'a' | 'b', both = true): Panes {
  if (!both) return which;
  if (which === 'a') return panes === 'a' ? 'a' : panes === 'ab' ? 'b' : 'ab';
  return panes === 'b' ? 'b' : panes === 'ab' ? 'a' : 'ab';
}

/** Which of the three states a pointer position over the control means (`x` from 0 to 1): left third, middle, right third; left or right half without room for `both`. */
export const panesAt = (x: number, both = true): Panes => (!both ? (x < 0.5 ? 'a' : 'b') : x < 0.34 ? 'a' : x > 0.66 ? 'b' : 'ab');

/**
 * The layout as the rest of the interface sees it on a phone: everything is closed but the screen in front. Outside the editor
 * the panes read `b`, so asking for the editor (`withEditor`) is a change that `fromCompact` notices.
 */
export const compactLayout = (l: Layout): Layout => ({ ...l, panes: l.screen === 'edit' ? 'a' : 'b', solo: 'a', sideOpen: l.screen === 'side', bottomOpen: l.screen === 'bottom', inspectorOpen: false });

/** Turns a change made to `compactLayout(l)` into the screen to show. The stored desktop layout is not touched. */
export function fromCompact(l: Layout, next: Layout): Layout {
  const was = compactLayout(l);
  const screen: Screen = next.sideOpen && !was.sideOpen ? 'side'
    : next.bottomOpen && !was.bottomOpen ? 'bottom'
    : next.panes !== was.panes ? 'edit'
    : (was.sideOpen && !next.sideOpen) || (was.bottomOpen && !next.bottomOpen) ? 'edit'
    : l.screen;
  return { ...l, screen };
}

export const maxBottom = (height: number) => height - MIN_CENTER_HEIGHT - SPLITTER;
