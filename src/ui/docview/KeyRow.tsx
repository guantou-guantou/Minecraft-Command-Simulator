import { insertBracket } from '@codemirror/autocomplete';
import { redo, undo } from '@codemirror/commands';
import { runScopeHandlers, type EditorView } from '@codemirror/view';
import { useLang } from '../I18n.tsx';

/** What commands need all the time and phone keyboards hide behind one or two extra taps. */
const CHARS = ['/', '@', '~', '^', '_', '"', '=', '[', ']', '{', '}', '(', ')', ',', ':', '-', '#', '\\'];

/** Keys above the on-screen keyboard. The buttons never take the focus, so the keyboard stays open. */
export function KeyRow({ view }: { view: () => EditorView | null | undefined }) {
  const zh = useLang()[0] === 'zh';
  const type = (text: string) => {
    const v = view();
    if (!v) return;
    v.dispatch(insertBracket(v.state, text) ?? v.state.replaceSelection(text), { userEvent: 'input.type', scrollIntoView: true });
  };
  /** Through the editor's own key bindings: Tab accepts a completion or indents. */
  const key = (name: string) => {
    const v = view();
    if (v) runScopeHandlers(v, new KeyboardEvent('keydown', { key: name }), 'editor');
  };
  const run = (command: typeof undo) => {
    const v = view();
    if (v) command(v);
  };
  return (
    <div className="keyrow" role="toolbar" onPointerDown={(e) => { if (e.pointerType === 'mouse') e.preventDefault(); }} onMouseDown={(e) => e.preventDefault()}>
      <button onClick={() => key('Tab')}>Tab</button>
      <button aria-label={zh ? '撤销' : 'Undo'} onClick={() => run(undo)}>↶</button>
      <button aria-label={zh ? '重做' : 'Redo'} onClick={() => run(redo)}>↷</button>
      {CHARS.map((c) => <button key={c} onClick={() => type(c)}>{c}</button>)}
    </div>
  );
}
