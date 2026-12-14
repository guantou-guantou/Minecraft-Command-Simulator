import { useEffect, useRef } from 'react';

/** Keeps a scroll box at the bottom while new lines arrive, but only when it already was at the bottom (or has just been shown). */
export function useStickyScroll<T extends HTMLElement>(dep: unknown, visible = true) {
  const ref = useRef<T | null>(null);
  const stuck = useRef(true);
  const onScroll = () => {
    const el = ref.current;
    if (el) stuck.current = el.scrollHeight - el.scrollTop - el.clientHeight < 8;
  };
  useEffect(() => {
    const el = ref.current;
    if (el && visible && stuck.current) el.scrollTop = el.scrollHeight;
  }, [dep, visible]);
  return { ref, onScroll };
}
