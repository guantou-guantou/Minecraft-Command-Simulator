/**
 * Keyboard shortcuts of the desktop menu, for the browser. Shortcuts the browser keeps for itself (Ctrl+N, Ctrl+W, Ctrl+Tab)
 * are left out: the tab bar has buttons for them.
 */
export function menuAction(e: KeyboardEvent, mac: boolean): string | null {
  const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (mod && !e.altKey) {
    const k = e.key.toLowerCase();
    if (k === 'o' && !e.shiftKey) return 'open';
    if (k === 'b' && e.shiftKey) return 'buildProject';
    if (k === 's') return e.shiftKey ? 'saveAs' : 'save';
    return null;
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  switch (e.key) {
    case 'F5': return e.shiftKey ? 'reset' : 'run';
    case 'F6': return e.shiftKey ? 'tick20' : 'tick';
    case 'F8': return e.shiftKey ? 'debugStop' : 'debug';
    case 'F9': return e.shiftKey ? null : 'breakpoint';
    case 'F10': return e.shiftKey ? null : 'debugStep';
    case 'F1': return e.shiftKey ? null : 'help';
    default: return null;
  }
}
