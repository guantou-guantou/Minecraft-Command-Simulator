import { useRef, useState, type RefObject } from 'react';
import type { SimState } from './useSimulation.ts';
import type { SimEvent } from '../../engine/types.ts';
import { gameText } from '../gameText.ts';
import { useLang, useT } from '../I18n.tsx';
import { parseMcText } from '../mctext.ts';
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
  termRef: RefObject<HTMLDivElement | null>;
  height: number;
}

export function ConsolePane({ s, jump, termRef, height }: Props) {
  const t = useT();
  const [lang] = useLang();
  const { sim, refresh } = s;
  const [termText, setTermText] = useState('');
  const termHist = useRef(emptyHistory(loadHistory()));
  const [execId, setExecId] = useState('');
  const chats = sim.events
    .filter((e): e is Extract<SimEvent, { type: 'chat' | 'screen' }> => e.type === 'chat' || e.type === 'screen')
    .slice(-MAX_ROWS);
  const executor = sim.world.entities.find((e) => String(e.id) === execId) ?? null;

  const submitTerm = () => {
    const text = termText.trim();
    if (!text) return;
    termHist.current = remember(termHist.current, text);
    saveHistory(termHist.current.items);
    sim.events.push({ type: 'chat', kind: 'system', tick: sim.tick, line: 0, sender: null, text: `> ${text}` });
    if (text.startsWith('/')) sim.runCommand(text, executor, executor ? [...executor.pos] : [0, 0, 0]);
    else sim.sendChat(text, executor);
    setTermText('');
    refresh();
  };

  return (
    <div className="terminal" ref={termRef} style={{ height, maxHeight: '60%' }}>
      <h3 style={{ margin: 0, padding: '4px 8px', fontSize: 12, background: '#252526', color: '#aaa' }}>{t('term.title')}</h3>
      <div className="scroll" ref={(el) => { if (el) el.scrollTop = el.scrollHeight; }}>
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
            if (e.key === 'Enter') submitTerm();
            else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.preventDefault();
              const r = (e.key === 'ArrowUp' ? older : newer)(termHist.current, termText);
              termHist.current = r.history;
              setTermText(r.text);
            }
          }}
        />
        <button onClick={submitTerm}>{t('term.send')}</button>
      </div>
    </div>
  );
}
