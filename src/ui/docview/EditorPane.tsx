import { useEffect, useMemo, useState, type RefObject } from 'react';
import type { sceneFrom } from '../../language/complete.ts';
import { joinScript, wrapScript } from '../../language/format.ts';
import { MISSING_SLASH_THRESHOLD, addSlashes, findMissingSlash } from '../../language/missing-slash.ts';
import type { Diagnostic } from '../../language/types.ts';
import { CodeEditor, type EditorHandle } from '../CodeEditor.tsx';
import { loadHintMode, saveHintMode, type HintMode } from '../hints.ts';
import { useT } from '../I18n.tsx';

interface Props {
  text: string;
  setText: (text: string) => void;
  diagnostics: Diagnostic[];
  errLines: Set<number>;
  spans: { from: number; to: number }[];
  scene: ReturnType<typeof sceneFrom>;
  curLine: number;
  editor: RefObject<EditorHandle | null>;
  paneRef: RefObject<HTMLDivElement | null>;
  jump: (line: number, span?: { from: number; to: number }) => void;
}

export function EditorPane({ text, setText, diagnostics, errLines, spans, scene, curLine, editor, paneRef, jump }: Props) {
  const t = useT();
  const [softWrap, setSoftWrap] = useState(true);
  const [slashIgnored, setSlashIgnored] = useState(0);
  const missingSlash = useMemo(() => findMissingSlash(text), [text]);
  useEffect(() => {
    if (missingSlash.length < MISSING_SLASH_THRESHOLD) setSlashIgnored(0);
  }, [missingSlash.length]);
  const [showEol, setShowEol] = useState(false);
  const [hintMode, setHintMode] = useState<HintMode>(loadHintMode);
  return (
    <div className="pane" ref={paneRef}>
      <h3>
        {t('script.title')}
        <span className="tools">
          <label><input type="checkbox" checked={softWrap} onChange={(e) => setSoftWrap(e.target.checked)} /> {t('script.wrap')}</label>
          <label title={t('script.hintTip')}>{t('script.hint')} <select value={hintMode} onChange={(e) => { const m = e.target.value as HintMode; setHintMode(m); saveHintMode(m); }}>
            <option value="bar">{t('script.hintBar')}</option>
            <option value="float">{t('script.hintFloat')}</option>
            <option value="off">{t('script.hintOff')}</option>
          </select></label>
          <label title={t('script.eolTip')}><input type="checkbox" checked={showEol} onChange={(e) => setShowEol(e.target.checked)} /> {t('script.eol')}</label>
          <button title={t('script.splitTip')} onClick={() => setText(wrapScript(text, 100))}>{t('script.split')}</button>
          <button title={t('script.joinTip')} onClick={() => setText(joinScript(text))}>{t('script.join')}</button>
        </span>
      </h3>
      {missingSlash.length >= MISSING_SLASH_THRESHOLD && missingSlash.length > slashIgnored && (
        <div className="slashbar">
          <span>{t('slash.found', { n: missingSlash.length })}</span>
          <button onClick={() => setText(addSlashes(text, missingSlash))}>{t('slash.fix', { n: missingSlash.length })}</button>
          <button onClick={() => setSlashIgnored(missingSlash.length)}>{t('slash.dismiss')}</button>
        </div>
      )}
      <CodeEditor value={text} onChange={setText} errLines={errLines} curLine={curLine} editorRef={editor} wrap={softWrap} eol={showEol} hintMode={hintMode} scene={scene} spans={spans} />
      {diagnostics.length > 0 && (
        <div className="diags">
          {diagnostics.map((d, i) => <div key={i} onClick={() => jump(d.line, d.span)}>line {d.line}: {d.message}</div>)}
        </div>
      )}
    </div>
  );
}
