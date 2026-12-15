import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { sceneFrom } from '../../language/complete.ts';
import { joinScript, wrapScript } from '../../language/format.ts';
import { MISSING_SLASH_THRESHOLD, addSlashes, findMissingSlash } from '../../language/missing-slash.ts';
import { CodeEditor, type EditorHandle } from '../CodeEditor.tsx';
import { Icon } from '../Icon.tsx';
import { loadHintMode, saveHintMode, type HintMode } from '../hints.ts';
import { useT } from '../I18n.tsx';

interface Props {
  bp?:import('../breakpointGutter.ts').BreakpointEditor;
  onCursor?: (line: number, column: number) => void;
  navigation?: import('../CodeEditor.tsx').Navigation;
  text: string;
  setText: (text: string) => void;
  errLines: Set<number>;
  spans: { from: number; to: number }[];
  scene: ReturnType<typeof sceneFrom>;
  curLine: number;
  editor: RefObject<EditorHandle | null>;
}

export function EditorPane({ bp, onCursor, navigation, text, setText, errLines, spans, scene, curLine, editor }: Props) {
  const t = useT();
  const [softWrap, setSoftWrap] = useState(true);
  const [slashIgnored, setSlashIgnored] = useState(0);
  const missingSlash = useMemo(() => findMissingSlash(text), [text]);
  useEffect(() => {
    if (missingSlash.length < MISSING_SLASH_THRESHOLD) setSlashIgnored(0);
  }, [missingSlash.length]);
  const [showEol, setShowEol] = useState(false);
  const [hintMode, setHintMode] = useState<HintMode>(loadHintMode);
  const [optOpen, setOptOpen] = useState(false);
  const optRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!optOpen) return;
    const close = (e: MouseEvent) => {
      if (!optRef.current?.contains(e.target as Node)) setOptOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [optOpen]);
  return (
    <div className="pane">
      <h3>
        {navigation ? <span className="projectpath" title={navigation.file}>{navigation.file}</span> : t('script.title')}
        <span className="tools" ref={optRef}>
          <button className={optOpen ? 'on' : ''} aria-expanded={optOpen} onClick={() => setOptOpen(!optOpen)}><Icon name="sliders" size={14} /> {t('script.options')}</button>
          {optOpen && (
            <div className="optpop">
              <label><input type="checkbox" checked={softWrap} onChange={(e) => setSoftWrap(e.target.checked)} /> {t('script.wrap')}</label>
              <label title={t('script.hintTip')}>{t('script.hint')} <select value={hintMode} onChange={(e) => { const m = e.target.value as HintMode; setHintMode(m); saveHintMode(m); }}>
                <option value="bar">{t('script.hintBar')}</option>
                <option value="float">{t('script.hintFloat')}</option>
                <option value="off">{t('script.hintOff')}</option>
              </select></label>
              <label title={t('script.eolTip')}><input type="checkbox" checked={showEol} onChange={(e) => setShowEol(e.target.checked)} /> {t('script.eol')}</label>
              <button title={t('script.splitTip')} onClick={() => setText(wrapScript(text, 100))}>{t('script.split')}</button>
              <button title={t('script.joinTip')} onClick={() => setText(joinScript(text))}>{t('script.join')}</button>
            </div>
          )}
        </span>
      </h3>
      {missingSlash.length >= MISSING_SLASH_THRESHOLD && missingSlash.length > slashIgnored && (
        <div className="slashbar">
          <span>{t('slash.found', { n: missingSlash.length })}</span>
          <button onClick={() => setText(addSlashes(text, missingSlash))}>{t('slash.fix', { n: missingSlash.length })}</button>
          <button onClick={() => setSlashIgnored(missingSlash.length)}>{t('slash.dismiss')}</button>
        </div>
      )}
      <CodeEditor bp={bp} onCursor={onCursor} navigation={navigation} value={text} onChange={setText} errLines={errLines} curLine={curLine} editorRef={editor} wrap={softWrap} eol={showEol} hintMode={hintMode} scene={scene} spans={spans} />
    </div>
  );
}
