import { useEffect, useRef, type RefObject } from 'react';

export interface TwoFinger {
  /** A second finger came down: whatever one finger started (turning, a tap) is off. */
  start(): void;
  /** `ratio` above 1: the fingers moved apart. `dx`, `dy`: how far their middle moved. `x`, `y`: where it is (client pixels). */
  move(ratio: number, dx: number, dy: number, x: number, y: number): void;
}

type Pt = { x: number; y: number };

/**
 * Watches a canvas for two-finger gestures. While two fingers are (or were) down, the pointer events do not reach the canvas's own
 * handlers, until all fingers are up again. One finger, a pen and the mouse are left alone.
 */
export function trackTwoFingers(el: EventTarget, on: TwoFinger): () => void {
  const pts = new Map<number, Pt>();
  let two = false;
  const middle = () => {
    const [a, b] = [...pts.values()];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) };
  };
  const touch = (e: PointerEvent) => e.pointerType === 'touch';
  const down = (ev: Event) => {
    const e = ev as PointerEvent;
    if (!touch(e)) return;
    if (pts.size < 2) pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 2 && !two) {
      two = true;
      on.start();
    }
    if (!two) return;
    e.stopPropagation();
    (el as Partial<Element>).setPointerCapture?.(e.pointerId);
  };
  const move = (ev: Event) => {
    const e = ev as PointerEvent;
    if (!touch(e) || !two) {
      if (pts.has(e.pointerId)) pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      return;
    }
    e.stopPropagation();
    if (!pts.has(e.pointerId)) return;
    const was = pts.size === 2 ? middle() : null;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (!was) return;
    const now = middle();
    on.move(now.d / was.d, now.x - was.x, now.y - was.y, now.x, now.y);
  };
  const up = (ev: Event) => {
    const e = ev as PointerEvent;
    if (!touch(e)) return;
    pts.delete(e.pointerId);
    if (!two) return;
    e.stopPropagation();
    if (!pts.size) two = false;
  };
  const events: [string, (e: Event) => void][] = [['pointerdown', down], ['pointermove', move], ['pointerup', up], ['pointercancel', up]];
  events.forEach(([n, f]) => el.addEventListener(n, f));
  return () => events.forEach(([n, f]) => el.removeEventListener(n, f));
}

/** `trackTwoFingers` for a canvas that may come and go; the handlers of the latest render are used. */
export function useTwoFingers(ref: RefObject<HTMLElement | null>, on: TwoFinger): void {
  const live = useRef(on);
  live.current = on;
  const watched = useRef<{ el: HTMLElement; stop: () => void } | null>(null);
  useEffect(() => {
    if (watched.current?.el === ref.current) return;
    watched.current?.stop();
    const el = ref.current;
    watched.current = el && { el, stop: trackTwoFingers(el, { start: () => live.current.start(), move: (...a) => live.current.move(...a) }) };
  });
  useEffect(() => () => {
    watched.current?.stop();
    watched.current = null;
  }, []);
}
