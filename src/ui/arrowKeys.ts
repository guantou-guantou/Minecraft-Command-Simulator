import type { KeyboardEvent } from 'react';

/**
 * Arrow-key movement along a row (or column) of buttons: the key moves the focus to the next or previous enabled button,
 * and for tabs (`select`) also presses it. Home and End go to the ends.
 */
export function arrowKeys(vertical: boolean, select: boolean) {
  const next = vertical ? 'ArrowDown' : 'ArrowRight';
  const prev = vertical ? 'ArrowUp' : 'ArrowLeft';
  return (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== next && e.key !== prev && e.key !== 'Home' && e.key !== 'End') return;
    const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0 || buttons.length < 2) return;
    e.preventDefault();
    const to = e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length - 1 : (at + (e.key === next ? 1 : -1) + buttons.length) % buttons.length;
    buttons[to].focus();
    if (select) buttons[to].click();
  };
}
