import { useEffect, useMemo, useRef, useState } from 'react';
import { checkChange, diffLines, splitReply, type ChangeCheck } from '../ai/blocks.ts';
import { buildRequest, type ChatMessage, type Quote } from '../ai/messages.ts';
import { explainError } from '../ai/errors.ts';
import { buildSystemPrompt } from '../ai/prompt.ts';
import { desktop, type AiSettings } from './desktop.ts';
import { isChatDirty, type ChatState } from './docs.ts';
import { useLang, useT } from './I18n.tsx';
import { Markdown } from './Markdown.tsx';
import { splitArgs } from '../acp/args.ts';
import { AcpConnection, closeAcp, listenAcp, type AcpHooks } from '../acp/connection.ts';
import { buildAcpPrompt } from '../acp/prompt.ts';
import type { PermissionRequest } from '../acp/client.ts';
import { emptyTurn, type Turn } from '../acp/transcript.ts';
import { matchCommands, tokens } from '../acp/config.ts';

export interface ChatApi {
  chat: ChatState;
  set(messages: ChatMessage[]): void;
  save(): Promise<boolean>;
  saveAs(): Promise<boolean>;
  open(): Promise<void>;
}

/** What the pane needs from the editor it sits next to. */
export interface AiHost {
  scriptText: string;
  /** The selected lines, or null when nothing is selected. */
  selection(): Quote | null;
  /** The selection (or the cursor, when from equals to) as offsets in the script. */
  range(): { from: number; to: number };
  replace(from: number, to: number, text: string): void;
  diagnostics: { line: number; message: string }[];
  /** Moves to a line of the editor (1-based) and selects it. */
  goto(line: number): void;
}

interface Pending {
  code: string;
  from: number;
  to: number;
  base: string;
  check: ChangeCheck;
  old: string;
  replacement: string;
}

const short = (s: string) => (s.length > 40 ? `${s.slice(0, 40)}...` : s).replace(/\s+/g, ' ');

interface PendingWrite {
  content: string;
  base: string;
  check: ChangeCheck;
  resolve(): void;
  reject(e: Error): void;
}

const STATUS_MARK: Record<string, string> = { completed: '✓', failed: '✗', in_progress: '…', pending: '·' };

export function AiPane({ host, chatApi, docId, docName }: { host: AiHost; chatApi: ChatApi; docId: number; docName: string }) {
  const t = useT();
  const [lang] = useLang();
  const [settings, setSettings] = useState<AiSettings | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [form, setForm] = useState({ enabled: false, baseUrl: '', model: '', includeScript: true, key: '', backend: 'api' as 'api' | 'acp', acpCommand: '', acpArgs: '', acpCwd: '' });
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [input, setInput] = useState('');
  const [quotes, setQuotes] = useState<Quote[]>([]);
  const [stream, setStream] = useState<{ id: string; text: string; thought: string } | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [acpTurn, setAcpTurn] = useState<Turn | null>(null);
  const [perm, setPerm] = useState<{ req: PermissionRequest; resolve(r: { optionId: string } | 'cancelled'): void } | null>(null);
  const [writeReq, setWriteReq] = useState<PendingWrite | null>(null);
  const [, setMetaRev] = useState(0);
  const [envName, setEnvName] = useState('');
  const [envValue, setEnvValue] = useState('');
  const [, bump] = useState(0);
  const live = useRef({ chatApi, stream, testId: '', host, perm, writeReq, t });
  live.current = { chatApi, stream, testId: live.current.testId, host, perm, writeReq, t };
  const listRef = useRef<HTMLDivElement>(null);
  /** Follow the end of the conversation only while the user is at the end. */
  const stick = useRef(true);

  const load = (s: AiSettings) => {
    setSettings(s);
    setForm({ enabled: s.enabled, baseUrl: s.baseUrl, model: s.model, includeScript: s.includeScript, key: '', backend: s.backend, acpCommand: s.acpCommand, acpArgs: s.acpArgs, acpCwd: s.acpCwd });
  };
  useEffect(() => {
    void desktop?.aiGetSettings().then((s) => {
      load(s);
      if (!s.enabled) setShowSettings(true);
    });
  }, []);

  useEffect(() => {
    const off = desktop?.onAiEvent((e) => {
        const { chatApi: api, stream: cur, testId } = live.current;
        if (e.id === testId) {
          live.current.testId = '';
          if (e.type === 'done') setNote({ ok: true, text: t('ai.testOk') });
          else if (e.type === 'error') setNote({ ok: false, text: explainError(e.text, lang) });
          return;
        }
        if (!cur || e.id !== cur.id) return;
        // Several pieces can arrive before the next drawing, so the ref is changed at once.
        const put = (s: typeof cur | null) => { live.current.stream = s; setStream(s); };
        if (e.type === 'delta') put({ ...cur, text: cur.text + e.text });
        else if (e.type === 'thought') put({ ...cur, thought: cur.thought + e.text });
        else {
          const text = e.type === 'done' ? e.text : cur.text;
          if (text || cur.thought) api.set([...api.chat.messages, { role: 'assistant', content: e.type === 'cancelled' ? `${text}\n\n${t('ai.stopped')}`.trim() : text, ...(cur.thought ? { thought: cur.thought } : {}) }]);
          if (e.type === 'error') setNote({ ok: false, text: explainError(e.text, lang) });
          put(null);
        }
    });
    return () => {
      off?.();
    };
  }, [t, lang]);
  useEffect(() => {
    const el = listRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [chatApi.chat.messages.length, stream?.text, stream?.thought, acpTurn]);
  useEffect(() => listenAcp(docId, () => setMetaRev((n) => n + 1)), [docId]);
  useEffect(() => {
    return () => {
      live.current.perm?.resolve('cancelled');
      live.current.writeReq?.reject(new Error('The pane was closed'));
    };
  }, []);

  const browseWorkingFolder = async () => {
    try {
      const folder = await desktop?.aiChooseWorkingFolder(form.acpCwd.trim());
      if (folder) setForm((prev) => ({ ...prev, acpCwd: folder }));
    } catch (e) {
      setNote({ ok: false, text: (e as Error).message });
    }
  };

  /** Saves the form; resolves to the saved settings (the state is only updated in the next drawing), or null when saving failed. */
  const saveSettings = async (): Promise<AiSettings | null> => {
    const r = await desktop?.aiSetSettings({ enabled: form.enabled, baseUrl: form.baseUrl, model: form.model, includeScript: form.includeScript, backend: form.backend, acpCommand: form.acpCommand, acpArgs: form.acpArgs, acpCwd: form.acpCwd, ...(form.key ? { key: form.key } : {}) });
    if (!r) return null;
    if (r.error) {
      setNote({ ok: false, text: r.error });
      return null;
    }
    if (r.settings) {
      load(r.settings);
      setNote({ ok: true, text: t('ai.settingsSaved') });
    }
    return r.settings ?? null;
  };
  const changeEnv = async (change: { envSet?: Record<string, string>; envRemove?: string[] }) => {
    const r = await desktop?.aiSetSettings(change);
    if (r?.error) setNote({ ok: false, text: r.error });
    else if (r?.settings) setSettings(r.settings);
  };
  const addEnv = async () => {
    if (!envName.trim()) return;
    await changeEnv({ envSet: { [envName.trim()]: envValue } });
    setEnvName('');
    setEnvValue('');
  };
  const removeKey = async () => {
    const r = await desktop?.aiSetSettings({ key: '' });
    if (r?.settings) load(r.settings);
  };
  const makeHooks = (): AcpHooks => ({
    getText: () => live.current.host.scriptText,
    onTurn: (turn) => setAcpTurn(turn),
    permission: (req) => new Promise((resolve) => setPerm({ req, resolve })),
    write: (content) =>
      new Promise<void>((resolve, reject) => {
        const base = live.current.host.scriptText;
        setWriteReq({ content, base, check: checkChange(base, 0, base.length, content), resolve, reject });
      }),
    onClosed: (reason) => {
      live.current.perm?.resolve('cancelled');
      live.current.writeReq?.reject(new Error(reason));
      setPerm(null);
      setWriteReq(null);
      setNote({ ok: false, text: live.current.t('ai.acpClosed', { reason }) });
    },
  });
  const acpConfigOf = (s: AiSettings | null) => ({ command: (s?.acpCommand ?? '').trim(), args: splitArgs(s?.acpArgs ?? ''), cwd: (s?.acpCwd ?? '').trim(), envRev: s?.acpEnvRev ?? 0 });
  
  const testAcp = async (s: AiSettings | null = settings) => {
    const cfg = acpConfigOf(s);
    if (!cfg.command) return setNote({ ok: false, text: t('ai.acpNoCommand') });
    setNote({ ok: true, text: t('ai.acpConnecting') });
    try {
      const c = await AcpConnection.open(docId, docName, cfg, makeHooks());
      setNote({ ok: true, text: t('ai.acpConnected', { name: c.info.name ?? cfg.command }) });
    } catch (e) {
      setNote({ ok: false, text: (e as Error).message });
    }
  };
  const test = async () => {
    const saved = await saveSettings();
    if (!saved) return;
    if (form.backend === 'acp') return void testAcp(saved);
    const id = `test-${Date.now()}`;
    live.current.testId = id;
    const r = await desktop?.aiChat(id, [{ role: 'user', content: 'Reply with OK.' }], { test: true });
    if (r?.error) setNote({ ok: false, text: r.error });
  };

  const request = (next: ChatMessage) =>
    buildRequest(chatApi.chat.messages, next, { language: lang, script: settings?.includeScript ? host.scriptText : undefined, diagnostics: host.diagnostics });
  const next: ChatMessage = { role: 'user', content: input.trim(), ...(quotes.length ? { quotes } : {}) };
  const preview = useMemo(() => (showSettings ? '' : request(next).map((m) => `[${m.role}]\n${m.content}`).join('\n\n')), [showSettings, input, quotes, chatApi.chat.messages, settings, host.scriptText, lang]);

  const sendAcp = async () => {
    const fresh = (await desktop?.aiGetSettings()) ?? settings;
    if (fresh) setSettings(fresh);
    const cfg = acpConfigOf(fresh);
    if (!cfg.command) return setNote({ ok: false, text: t('ai.acpNoCommand') });
    setNote(null);
    const userMsg = next;
    stick.current = true;
    chatApi.set([...chatApi.chat.messages, userMsg]);
    setInput('');
    setQuotes([]);
    setStream({ id: 'acp', text: '', thought: '' });
    setAcpTurn(emptyTurn());
    let conn = AcpConnection.find(docId);
    if (conn && conn.key !== AcpConnection.configKey(cfg)) {
      closeAcp(docId);
      conn = undefined;
    }
    let stop = 'end_turn';
    let failed: string | null = null;
    try {
      if (!conn) {
        setNote({ ok: true, text: t('ai.acpConnecting') });
        conn = await AcpConnection.open(docId, docName, cfg, makeHooks());
        setNote(null);
      } else conn.hooks = makeHooks();
      if (conn.busy) throw new Error(t('ai.acpBusy'));
      const script = fresh?.includeScript && conn.lastScript !== host.scriptText ? host.scriptText : undefined;
      const blocks = buildAcpPrompt({ first: conn.prompts === 0, language: lang, text: userMsg.content, quotes: userMsg.quotes, diagnostics: host.diagnostics, script, scriptPath: conn.virtualPath, embedded: conn.info.embeddedContext });
      if (script !== undefined) conn.lastScript = script;
      stop = await conn.ask(blocks);
    } catch (e) {
      failed = (e as Error).message;
    }
    const turn = conn?.turn ?? emptyTurn();
    const stopped = stop === 'cancelled' ? `\n\n${t('ai.stopped')}` : '';
    const empty = !turn.text && !turn.tools.length && !turn.thought;
    if (!empty || (!failed && stop !== 'cancelled')) {
      api().set([...api().chat.messages, { role: 'assistant', content: (turn.text || (empty ? t('ai.acpEmpty') : '')) + stopped, ...(turn.thought ? { thought: turn.thought } : {}), ...(turn.tools.length ? { tools: turn.tools } : {}) }]);
    }
    if (failed) setNote({ ok: false, text: failed });
    setPerm(null);
    setWriteReq(null);
    setStream(null);
    setAcpTurn(null);
  };
  const api = () => live.current.chatApi;

  const found = settings?.backend === 'acp' ? AcpConnection.find(docId) : undefined;
  /** The options belong to the agent that was started with the current settings; after a change they are hidden until the next question restarts it. */
  const conn = found && found.key === AcpConnection.configKey(acpConfigOf(settings)) ? found : undefined;
  const setOption = async (id: string, value: string | boolean) => {
    try {
      await conn?.setConfig(id, value);
    } catch (e) {
      setNote({ ok: false, text: (e as Error).message });
    }
  };
  const slash = conn ? matchCommands(input, conn.commands) : [];
  const usage = conn?.usage;
  const usagePct = usage ? Math.min(100, Math.round((usage.used / usage.size) * 100)) : 0;

  const send = async () => {
    if (!input.trim() || stream) return;
    if (settings?.backend === 'acp') return void sendAcp();
    setNote(null);
    stick.current = true;
    const messages = request(next);
    const id = `chat-${Date.now()}`;
    chatApi.set([...chatApi.chat.messages, next]);
    live.current.stream = { id, text: '', thought: '' };
    setStream({ id, text: '', thought: '' });
    setInput('');
    setQuotes([]);
    const r = await desktop?.aiChat(id, messages);
    if (r?.error) {
      setNote({ ok: false, text: r.error });
      setStream(null);
    }
  };

  const quoteSelection = () => {
    const q = host.selection();
    if (!q) return setNote({ ok: false, text: t('ai.quoteNone') });
    setNote(null);
    setQuotes([...quotes, q]);
  };

  const preparePending = (code: string, replace: boolean) => {
    const r = host.range();
    if (replace && r.from === r.to) return setNote({ ok: false, text: t('ai.needSelection') });
    const text = host.scriptText;
    const atLineStart = r.from === 0 || text[r.from - 1] === '\n';
    const replacement = replace ? code : atLineStart ? `${code}\n` : `\n${code}`;
    const old = replace ? text.slice(r.from, r.to) : '';
    setNote(null);
    setPending({ code, from: r.from, to: replace ? r.to : r.from, base: text, check: checkChange(text, r.from, replace ? r.to : r.from, replacement), old, replacement });
  };
  const apply = () => {
    if (!pending) return;
    if (host.scriptText !== pending.base) {
      setPending(null);
      return setNote({ ok: false, text: t('ai.changed') });
    }
    host.replace(pending.from, pending.to, pending.replacement);
    setPending(null);
  };

  const copy = (text: string) => void navigator.clipboard?.writeText(text).then(() => setNote({ ok: true, text: t('ai.copied') }));
  const newChat = async () => {
    if (isChatDirty({ chat: chatApi.chat } as never) && (await desktop?.choose(t('ai.discard'), [t('ai.discardYes'), t('ai.cancel')])) !== 0) return;
    chatApi.set([]);
    closeAcp(docId);
  };
  const dirty = isChatDirty({ chat: chatApi.chat } as never);

  /** While the answer has not begun, the reasoning is shown open. */
  const renderMessage = (m: ChatMessage, key: string, open = false) => (
    <div key={key} className={`aimsg ${m.role}`}>
      <div className="aiwho">{m.role === 'user' ? t('ai.you') : t('ai.assistant')}</div>
      {m.thought && <details key={open ? 'open' : 'done'} className="aithought" open={open}><summary>{t('ai.thought')}</summary><div className="aitext">{m.thought}</div></details>}
      {m.tools?.map((c) => <div key={c.id} className="aitool" title={c.detail ?? ''}><span>{STATUS_MARK[c.status] ?? '·'}</span> <b>{c.title}</b> <span className="muted">{c.kind}</span>{c.detail && <div className="aitooldetail">{short(c.detail)}</div>}</div>)}
      {m.quotes?.map((q, i) => (
        <button key={i} className="aiquote" onClick={() => host.goto(q.fromLine)} title={q.text}>{t('ai.lines', { from: q.fromLine, to: q.toLine })}: {short(q.text)}</button>
      ))}
      {m.role === 'user' ? (
        <div className="aitext">{m.content}</div>
      ) : (
        splitReply(m.content).map((s, i) =>
          s.kind === 'text' ? (
            <Markdown key={i} text={s.text} />
          ) : (
            <div key={i} className="aicode">
              <div className="aibar">
                <button onClick={() => copy(s.text)}>{t('ai.copy')}</button>
                <button disabled={s.open} onClick={() => preparePending(s.text, false)}>{t('ai.insert')}</button>
                <button disabled={s.open} onClick={() => preparePending(s.text, true)}>{t('ai.replace')}</button>
              </div>
              <pre>{s.text}</pre>
            </div>
          ),
        )
      )}
    </div>
  );

  return (
    <div className="aipane" onMouseEnter={() => bump((n) => n + 1)}>
      <div className="aihead">
        <button onClick={() => setShowSettings(!showSettings)}>{t('ai.settings')}</button>
        <button onClick={() => copy(buildSystemPrompt(lang, { script: host.scriptText, diagnostics: host.diagnostics }))}>{t('ai.copyPrompt')}</button>
        <span className="aifile">{chatApi.chat.path ? chatApi.chat.path.split(/[\\/]/).pop() : ''}{dirty ? ` ● ${t('ai.unsaved')}` : ''}</span>
      </div>
      <div className="aihead">
        <button onClick={() => void chatApi.save()} disabled={!chatApi.chat.messages.length && !chatApi.chat.path}>{t('ai.save')}</button>
        <button onClick={() => void chatApi.saveAs()} disabled={!chatApi.chat.messages.length}>{t('ai.saveAs')}</button>
        <button onClick={() => void chatApi.open()}>{t('ai.open')}</button>
        <button onClick={() => void newChat()} disabled={!chatApi.chat.messages.length && !chatApi.chat.path}>{t('ai.new')}</button>
      </div>
      {note && <div className={`nxstatus ${note.ok ? 'ok' : 'bad'}`}>{note.text}</div>}
      {showSettings && settings && (
        <div className="aiset">
          <label><input type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} /> {t('ai.enabled')}</label>
          <div className="nxrow"><span className="nxlabel">{t('ai.backend')}</span><select value={form.backend} onChange={(e) => setForm({ ...form, backend: e.target.value as 'api' | 'acp' })}><option value="api">{t('ai.backendApi')}</option><option value="acp">{t('ai.backendAcp')}</option></select></div>
          {form.backend === 'acp' ? (
            <>
              <div className="nxrow"><span className="nxlabel">{t('ai.acpCommand')}</span><input style={{ flex: 1 }} value={form.acpCommand} onChange={(e) => setForm({ ...form, acpCommand: e.target.value })} /></div>
              <div className="nxrow"><span className="nxlabel">{t('ai.acpArgs')}</span><input style={{ flex: 1 }} value={form.acpArgs} onChange={(e) => setForm({ ...form, acpArgs: e.target.value })} /></div>
              <div className="acp-folder">
                <span>{t('ai.acpCwd')}</span>
                <input aria-label={t('ai.acpCwd')} placeholder={t('ai.acpCwdHint')} title={form.acpCwd || t('ai.acpCwdHint')}
                  value={form.acpCwd} onChange={(e) => setForm({ ...form, acpCwd: e.target.value })} />
                <button type="button" onClick={() => void browseWorkingFolder()}>{t('ai.browseCwd')}</button>
              </div>
              <div className="nxhead">{t('ai.acpEnv')}</div>
              {settings.acpEnvNames.map((n) => <div className="nxrow" key={n}><span>{n} = ••••</span><button onClick={() => void changeEnv({ envRemove: [n] })}>{t('ai.acpEnvRemove')}</button></div>)}
              <div className="nxrow">
                <input style={{ width: 130 }} placeholder={t('ai.acpEnvName')} value={envName} onChange={(e) => setEnvName(e.target.value)} />
                <input style={{ flex: 1 }} type="password" autoComplete="off" disabled={!settings.canEncrypt} placeholder={t('ai.acpEnvValue')} value={envValue} onChange={(e) => setEnvValue(e.target.value)} />
                <button disabled={!envName.trim() || !settings.canEncrypt} onClick={() => void addEnv()}>{t('ai.acpEnvAdd')}</button>
              </div>
              <div className="muted">{settings.canEncrypt ? t('ai.acpEnvHint') : t('ai.noEncrypt')}</div>
              <div className="muted">{t('ai.acpTrust')}</div>
            </>
          ) : (
            <>
          <div className="nxrow"><span className="nxlabel">{t('ai.baseUrl')}</span><input style={{ flex: 1 }} value={form.baseUrl} onChange={(e) => setForm({ ...form, baseUrl: e.target.value })} /></div>
          <div className="nxrow"><span className="nxlabel">{t('ai.model')}</span><input style={{ flex: 1 }} value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })} /></div>
          <div className="nxrow">
            <span className="nxlabel">{t('ai.key')}</span>
            <input style={{ flex: 1 }} type="password" autoComplete="off" disabled={!settings.canEncrypt} value={form.key} placeholder={settings.hasKey ? t('ai.keySaved') : ''} onChange={(e) => setForm({ ...form, key: e.target.value })} />
            {settings.hasKey && <button onClick={() => void removeKey()}>{t('ai.keyRemove')}</button>}
          </div>
          {!settings.canEncrypt && <div className="muted">{t('ai.noEncrypt')}</div>}
            </>
          )}
          <label><input type="checkbox" checked={form.includeScript} onChange={(e) => setForm({ ...form, includeScript: e.target.checked })} /> {t('ai.includeScript')}</label>
          <div className="nxrow"><button onClick={() => void saveSettings()}>{t('ai.saveSettings')}</button><button onClick={() => void test()}>{t('ai.test')}</button></div>
        </div>
      )}
      {!showSettings && settings && !settings.enabled && <div className="muted">{t('ai.off')}</div>}
      <div className="ailist" ref={listRef} onScroll={() => { const el = listRef.current; if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}>
        {chatApi.chat.messages.map((m, i) => renderMessage(m, `m${i}`))}
        {stream && !acpTurn && renderMessage({ role: 'assistant', content: stream.text || '...', ...(stream.thought ? { thought: stream.thought } : {}) }, 'stream', !stream.text)}
        {acpTurn && renderMessage({ role: 'assistant', content: acpTurn.text || '...', ...(acpTurn.thought ? { thought: acpTurn.thought } : {}), ...(acpTurn.tools.length ? { tools: acpTurn.tools } : {}) }, 'acp', !acpTurn.text)}
        {acpTurn && acpTurn.plan.length > 0 && <div className="aiplan"><b>{t('ai.plan')}</b>{acpTurn.plan.map((p, i) => <div key={i}>{STATUS_MARK[p.status] ?? '·'} {p.content}</div>)}</div>}
      </div>
      {perm && (
        <div className="aipending">
          <div className="nxhead">{t('ai.permission')}</div>
          {(() => {
            const call = perm.req.toolCall;
            const known = AcpConnection.find(docId)?.turn.tools.find((c) => c.id === call.toolCallId);
            const raw = call.rawInput === undefined ? '' : JSON.stringify(call.rawInput, null, 1);
            return (
              <>
                <div><b>{String(call.title ?? known?.title ?? call.toolCallId ?? '')}</b> <span className="muted">{String(call.kind ?? known?.kind ?? '')}</span></div>
                {raw && <pre className="aidiff">{raw.length > 2000 ? `...` : raw}</pre>}
              </>
            );
          })()}
          <div className="nxrow">
            {perm.req.options.map((o) => <button key={o.optionId} onClick={() => { perm.resolve({ optionId: o.optionId }); setPerm(null); }}>{o.name}</button>)}
            <button onClick={() => { perm.resolve('cancelled'); setPerm(null); }}>{t('ai.cancel')}</button>
          </div>
        </div>
      )}
      {writeReq && (
        <div className="aipending">
          <div className="nxhead">{t('ai.writeRequest')}</div>
          <pre className="aidiff">{diffLines(writeReq.base, writeReq.content).map((d, i) => <div key={i} className={`d${d.kind === '+' ? 'add' : d.kind === '-' ? 'del' : 'same'}`}>{d.kind} {d.text}</div>)}</pre>
          {writeReq.check.added.length ? (
            <div className="nxstatus bad">{t('ai.problemsAdded', { n: writeReq.check.added.length })}{writeReq.check.added.slice(0, 6).map((d, i) => <div key={i}>{d.message}</div>)}</div>
          ) : (
            <div className="nxstatus ok">{t('ai.noProblems')}</div>
          )}
          <div className="nxrow">
            <button onClick={() => { if (host.scriptText !== writeReq.base) { writeReq.reject(new Error(t('ai.writeStale'))); } else { host.replace(0, writeReq.base.length, writeReq.content); writeReq.resolve(); } setWriteReq(null); }}>{t('ai.apply')}</button>
            <button onClick={() => { writeReq.reject(new Error(t('ai.rejected'))); setWriteReq(null); }}>{t('ai.reject')}</button>
          </div>
        </div>
      )}
      {pending && (
        <div className="aipending">
          <div className="nxhead">{t('ai.changes')}</div>
          <pre className="aidiff">{diffLines(pending.old, pending.code).map((d, i) => <div key={i} className={`d${d.kind === '+' ? 'add' : d.kind === '-' ? 'del' : 'same'}`}>{d.kind} {d.text}</div>)}</pre>
          {pending.check.added.length ? (
            <div className="nxstatus bad">{t('ai.problemsAdded', { n: pending.check.added.length })}{pending.check.added.slice(0, 6).map((d, i) => <div key={i}>{d.message}</div>)}</div>
          ) : (
            <div className="nxstatus ok">{t('ai.noProblems')}</div>
          )}
          <div className="nxrow"><button onClick={apply}>{t('ai.apply')}</button><button onClick={() => setPending(null)}>{t('ai.cancel')}</button></div>
        </div>
      )}
      {conn && !showSettings && (conn.config.length > 0 || usage) && (
        <div className="aimeta">
          {conn.config.map((o) =>
            o.type === 'boolean' ? (
              <label key={o.id} title={o.description ?? ''}><input type="checkbox" checked={o.currentValue === true} onChange={(e) => void setOption(o.id, e.target.checked)} /> {o.name}</label>
            ) : (
              <label key={o.id} title={o.description ?? ''}>
                {o.name}{' '}
                <select value={String(o.currentValue)} onChange={(e) => void setOption(o.id, e.target.value)}>
                  {o.groups.map((g, i) => {
                    const items = g.options.map((v) => <option key={v.value} value={v.value} title={v.description ?? ''}>{v.name}</option>);
                    return g.name ? <optgroup key={i} label={g.name}>{items}</optgroup> : items;
                  })}
                </select>
              </label>
            ),
          )}
          {usage && (
            <span className="aiusage" title={`${usage.used} / ${usage.size}`}>
              <span className="aiusagebar"><i style={{ width: `${usagePct}%` }} /></span> {t('ai.usage', { used: tokens(usage.used), size: tokens(usage.size), pct: usagePct })}
              {usage.cost ? ` · ${t('ai.cost', { amount: usage.cost.amount.toFixed(usage.cost.amount < 1 ? 4 : 2), currency: usage.cost.currency })}` : ''}
            </span>
          )}
        </div>
      )}      <div className="aiinput">
        {quotes.map((q, i) => (
          <span key={i} className="aiquote">
            <button onClick={() => host.goto(q.fromLine)}>{t('ai.lines', { from: q.fromLine, to: q.toLine })}: {short(q.text)}</button>
            <button onClick={() => setQuotes(quotes.filter((_, k) => k !== i))}>x</button>
          </span>
        ))}
        {slash.length > 0 && (
          <div className="aislash">
            {slash.map((c) => <button key={c.name} onClick={() => setInput(`/${c.name} `)}>/{c.name} <span className="muted">{c.description}{c.hint ? ` - ${c.hint}` : ''}</span></button>)}
          </div>
        )}
        <textarea rows={3} value={input} placeholder={t('ai.placeholder')} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void send(); } }} />
        <div className="nxrow">
          <button onClick={quoteSelection}>{t('ai.quote')}</button>
          {stream ? <button onClick={() => { if (stream.id === 'acp') { AcpConnection.find(docId)?.cancel(); perm?.resolve('cancelled'); setPerm(null); writeReq?.reject(new Error(t('ai.rejected'))); setWriteReq(null); } else void desktop?.aiCancel(stream.id); }}>{t('ai.stop')}</button> : <button disabled={!input.trim() || !settings?.enabled} onClick={() => void send()}>{t('ai.send')}</button>}
        </div>
        {!showSettings && (
          <details>
            <summary>{t('ai.preview')}</summary>
            <pre className="aipreview">{preview}</pre>
          </details>
        )}
      </div>
    </div>
  );
}