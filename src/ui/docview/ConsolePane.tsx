import { useRef, useState } from 'react';
import type { SimState } from './useSimulation.ts';
import type { SimEvent } from '../../engine/types.ts';
import { gameText } from '../gameText.ts';
import { useLang, useT } from '../I18n.tsx';
import { parseMcText } from '../mctext.ts';
import { useStickyScroll } from './useStickyScroll.ts';
import { emptyHistory, loadHistory, newer, older, remember, saveHistory } from '../termHistory.ts';

const MAX_ROWS = 500;

function McText({ text }: { text: string }) {
  return (
    <>
      {parseMcText(text).map((s, i) => (
        <span key={i} style={{ color: s.color ?? undefined, fontWeight: s.bold ? 'bold' : undefined, fontStyle: s.italic ? 'italic' : undefined }}>{s.text}</span>
      ))}
    </>
  );
}

interface Props {
  s: SimState;
  jump: (line: number) => void;
  visible: boolean;
  problems(): void;
}

export function ConsolePane({ s, jump, visible, problems }: Props) {
  const t = useT();
  const [lang] = useLang();
  const { sim, refresh } = s;
  const [termText, setTermText] = useState('');
  const termHist = useRef(emptyHistory(loadHistory()));
  const [execId, setExecId] = useState('');
  const chats = sim.events
    .filter((e): e is Extract<SimEvent, { type: 'chat' | 'screen' }> => (e.type === 'chat' && !e.block) || e.type === 'screen')
    .slice(-MAX_ROWS);
  const sticky = useStickyScroll<HTMLDivElement>(chats.length, visible);
  const executor = sim.world.entities.find((e) => String(e.id) === execId) ?? null;

  const submitTerm = () => {
    const text = termText.trim();
    if (!text || s.blocked) return;
    termHist.current = remember(termHist.current, text);
    saveHistory(termHist.current.items);
    sim.events.push({ type: 'chat', kind: 'system', tick: sim.tick, line: 0, sender: null, text: `> ${text}` });
    if (text.startsWith('/')) sim.runCommand(text, executor, executor ? [...executor.pos] : [0, 0, 0]);
    else sim.sendChat(text, executor);
    setTermText('');
    refresh();
  };

  return (
    <>
      <div className="scroll" ref={sticky.ref} onScroll={sticky.onScroll}>
        {chats.map((c, i) =>
          c.type === 'screen' ? (
            <div key={i} className="chat system" onClick={() => jump(c.line)}>
              [{c.slot} to {c.to}]{c.text ? ' ' : ''}<McText text={c.text} />
            </div>
          ) : (
            <div key={i} className={`chat ${c.kind}`} onClick={() => jump(c.line)}>
              {c.kind === 'say' || c.to ? `${c.to ? `(to ${c.to}) ` : ''}${c.sender === null && c.to ? '' : `[${c.sender ?? '@'}] `}` : ''}
              <McText text={c.kind === 'system' || c.kind === 'error' ? gameText(c.text, lang) : c.text} />
            </div>
          ),
        )}
      </div>
      {s.blocked && <div className="console-reason" role="status">
        {s.debugging ? (lang === 'zh' ? '停止调试后可发送命令' : 'Stop debugging to send commands') : s.invalid ? (s.project?.diagnostics.length
          ? <button onClick={problems}>{lang === 'zh' ? '暂不能发送 · 查看项目错误' : 'Cannot send · Show problems'}</button>
          : (lang === 'zh' ? '等待依赖加载或解决项目提示后再发送' : 'Resolve project notices or wait for dependencies'))
          : <>{lang === 'zh' ? '源码已变化，重新运行或重置后可发送。' : 'Source changed. Run or reset to send.'}
            <button onClick={s.reset}>{t('tb.reset')}</button></>}
      </div>}
      <div className="termin">
        <select value={execId} onChange={(e) => setExecId(e.target.value)} title={t('term.executorTip')}>
          <option value="">{t('term.console')}</option>
          {sim.world.entities.map((e) => <option key={e.id} value={e.id}>{e.handle ?? e.name ?? `${e.type}#${e.id}`}</option>)}
        </select>
        <input
          type="text"
          placeholder={t('term.placeholder')}
          value={termText}
          onChange={(e) => setTermText(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === 'Enter') submitTerm();
            else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.preventDefault();
              const r = (e.key === 'ArrowUp' ? older : newer)(termHist.current, termText);
              termHist.current = r.history;
              setTermText(r.text);
            }
          }}
        />
        <button disabled={s.blocked} onClick={submitTerm}>{t('term.send')}</button>
      </div>
    </>
  );
}
