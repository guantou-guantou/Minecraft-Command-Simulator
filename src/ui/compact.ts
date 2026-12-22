import { useEffect, useState } from 'react';

/** A phone: narrow, or lying on its side. The height rule needs a touch screen, so a low desktop window keeps the desktop layout. */
export const COMPACT_QUERY = '(max-width: 767px), (max-height: 480px) and (pointer: coarse)';

/** Whether the one-screen-at-a-time layout is on. */
export function useCompact(): boolean {
  const [on, setOn] = useState(() => matchMedia(COMPACT_QUERY).matches);
  useEffect(() => {
    const q = matchMedia(COMPACT_QUERY);
    const update = () => setOn(q.matches);
    q.addEventListener('change', update);
    update();
    return () => q.removeEventListener('change', update);
  }, []);
  return on;
}

/** How much of the window the on-screen keyboard must cover to count as open (browser bars are smaller). */
const KEYBOARD = 120;

/**
 * Keeps the app above the on-screen keyboard: browsers lay the keyboard over the page, so the app gets the height that is
 * really visible (`--app-height`). Returns whether the keyboard is open.
 */
export function useVisibleHeight(on: boolean): boolean {
  const [keyboard, setKeyboard] = useState(false);
  useEffect(() => {
    const v = window.visualViewport;
    if (!on || !v) return;
    const root = document.documentElement;
    const fit = () => {
      if (v.scale > 1.01) return; // zoomed in by the user: the visible part says nothing about the keyboard
      root.style.setProperty('--app-height', `${Math.round(v.height)}px`);
      setKeyboard(window.innerHeight - v.height > KEYBOARD);
      if (window.scrollY) window.scrollTo(0, 0); // iOS scrolls the page to the focused field
    };
    fit();
    v.addEventListener('resize', fit);
    v.addEventListener('scroll', fit);
    return () => {
      v.removeEventListener('resize', fit);
      v.removeEventListener('scroll', fit);
      root.style.removeProperty('--app-height');
      setKeyboard(false);
    };
  }, [on]);
  return keyboard;
}
