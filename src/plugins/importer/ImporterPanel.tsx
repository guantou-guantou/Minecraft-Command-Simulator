import { StructurePreview } from './StructurePreview.tsx';
import { ImportTransfer } from '../../ui/importTransfer.ts';
import { importOrigin } from '../../ui/importPosition.ts';
import type { Vec3 } from '../../language/types.ts';
import type { ImportArtifact } from '../../project/preview.ts';
import { useContext, useEffect, useRef, useState } from 'react';
import { desktop, type ImporterEvent, type ImporterPlanSummary, type ImporterStatus, type ImporterRun } from '../../ui/desktop.ts';
import { useLang, useT } from '../../ui/I18n.tsx';
import type { PluginContext } from '../host.ts';
import type { Dimension } from '../../language/dimension.ts';
import { SceneExportError } from '../../engine/scene-export.ts';
import { guardFunctions } from '../../ui/functionsGuard.ts';
import { sceneToBdx, toBase64 } from './sceneBdx.ts';
import { ConfirmCard } from './ConfirmCard.tsx';
import { serverFields } from './yamlServer.ts';
import { copyText } from './clipboard.ts';
import { redactText } from './redact.ts';
import { classifyResult } from './result.ts';
import { ResultView } from './ResultView.tsx';

/**
 * 导入面板：登录一次（邮箱密码 / 手机验证码），之后每次只需要结构文件 + 坐标。
 *
 * 渲染层**不碰**协议代码，也不碰密码：一切通过 `desktop.importer*` 交给主进程，
 * 真正的导入跑在打包进来的子进程里（`dist-importer/importer/cli.js gui`）。
 */
type ImportTarget = { file: string; at: Vec3; scene?: { origin: Vec3; dim: Dimension } };
const fieldsOf = (p: Vec3): [string, string, string] => [String(p[0]), String(p[1]), String(p[2])];

export function ImporterPanel({ ctx }: { ctx: PluginContext }) {
  const t = useT();
  const [status, setStatus] = useState<ImporterStatus | null>(null);
  const [tab, setTab] = useState<'password' | 'sms'>('password');
  const [relogin, setRelogin] = useState(false);
  const session = status?.session ?? null;
  const useSession = Boolean(session) && !relogin;
  const [account, setAccount] = useState('');
  const [password, setPassword] = useState('');
  const [mobile, setMobile] = useState('');
  const [code, setCode] = useState('');
  const [scene, setScene] = useState<'rental' | 'lobby'>('rental');
  const [serverNumber, setServerNumber] = useState('');
  const [serverId, setServerId] = useState('');
  const [serverPassword, setServerPassword] = useState('');
  const [signMode, setSignMode] = useState<'skip' | 'write' | 'verify'>('write');
  const [file, updateFile] = useState('');
  const [artifact,setArtifact]=useState<ImportArtifact>();
  const transfer=useContext(ImportTransfer);
  const zh=useLang()[0]==='zh';
  const fileSection=useRef<HTMLDivElement>(null);
  const setFile=(path:string)=>{setArtifact(undefined); updateFile(path);};
  const [at, setAt] = useState<[string, string, string]>(['0', '64', '0']);
  const [customAt, setCustomAt] = useState(false);
  const [staging, setStaging] = useState(false);
  const destination = importOrigin(at);
  const [saved, setSaved] = useState('');
  const [sms, setSms] = useState('');
  const [upstream, setUpstream] = useState<{ number: string; content: string } | null>(null);
  const [cooldown, setCooldown] = useState(0);
  const [agreed, setAgreed] = useState(false);
  const [run, setRun] = useState<ImporterRun | null>(null);
  const [starting, setStarting] = useState(false);
  const running = starting || !!run;
  const termOn = !!run?.terminal && !run.stopping;
  const [stage, setStage] = useState('');
  const [perm, setPerm] = useState('');
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [result, setResult] = useState('');
  const [plan, setPlan] = useState<ImporterPlanSummary | null>(null);
  const planRef = useRef<ImporterPlanSummary | null>(null);
  const [confirm, setConfirm] = useState<ImportTarget | null>(null);
  const [lastSummary, setLastSummary] = useState<Record<string, unknown> | null>(null);
  const [logCopied, setLogCopied] = useState(false);
  const [withTerm, setWithTerm] = useState(true);
  const [term, setTerm] = useState<string[]>([]);
  const [termInput, setTermInput] = useState('');
  const history = useRef<{ list: string[]; at: number }>({ list: [], at: 0 });
  const termRef = useRef<HTMLDivElement | null>(null);

  const api = desktop;
  useEffect(() => {
    if (!api) return;
    // A panel may mount in another script while the shared child is already active.
    let snapshotValid = true;
    const off = api.onImporterEvent((event: ImporterEvent) => {
      if (event.type === 'run') {
        snapshotValid = false;
        setRun(event.run);
      } else if (event.type === 'stage') setStage(event.status === 'start' ? `${event.name}…` : `${event.name} ✓`);
      else if (event.type === 'progress') setProgress({ done: event.done, total: event.total });
      else if (event.type === 'permission') {
        setPerm(
          event.state === 'granted'
            ? ''
            : event.state === 'timeout'
              ? t('importer.permTimeout')
              : t('importer.permWaiting', { n: event.attempts, s: Math.round(event.waitedMs / 1000) }),
        );
      }
      else if (event.type === 'log') {
        const line = `${event.level === 'warn' ? '! ' : ''}${event.message}`;
        setTerm((l) => [...l.slice(-499), line]);
      } else if (event.type === 'terminal') {
        const mark = event.outcome === 'ok' ? '✓' : '✗';
        setTerm((l) => [...l.slice(-499), `${mark} ${event.command}${event.outcome === 'ok' ? '' : ` — ${event.outcome}${event.message ? `: ${event.message}` : ''}`} (${event.ms} ms)`]);
      }
      else if (event.type === 'error') {
        if (event.kind === 'risk') void api.importerStatus().then(setStatus);
        setResult(`${t('importer.failed')}: ${event.message}`);
        setTerm((l) => [...l, `! ${event.message}`]);
      } else if (event.type === 'result') {
        const s = event.summary;
        if (s.loginOnly || s.terminal) return;
        const n = (key: string) => Number(s[key] ?? 0);
        const verifyOnly = s.signMode === 'verify';
        if (!verifyOnly) {
          setLastSummary(s);
          return;
        }
        const parts = [t(event.ok ? (verifyOnly ? 'importer.signCheckDone' : 'importer.done') : 'importer.partial')];
        if (!verifyOnly) parts.push(t('importer.receipts', { ok: n('ok'), rejected: n('rejected'), timeouts: n('timeouts'), ms: n('ms') }));
        if (n('signs')) parts.push(t('importer.signResult', { sent: n('signsSent'), matched: n('signsMatched'), total: n('signs') }));
        if (n('itemSlots')) parts.push(t('importer.slots', { ok: n('itemSlotsOk'), total: n('itemSlots') }));
        if (n('commandBlocks')) parts.push(t('importer.blocksSent', { sent: n('commandBlocksSent'), total: n('commandBlocks') }));
        if (n('degradedBlocks')) parts.push(t('importer.incomplete', { n: n('degradedBlocks') }));
        if (n('warnings')) parts.push(t('importer.warnings', { n: n('warnings') }));
        setResult(parts.join(' · '));
      } else if (event.type === 'session') {
        void api.importerStatus().then(setStatus);
      } else if (event.type === 'exit') {
        snapshotValid = false;
        setRun(null);
        setPerm('');
        setStage('');
        if (event.terminal) setTerm((l) => [...l, t('importer.disconnected')]);
      }
    });
    void api.importerStatus().then((next) => {
      setStatus(next);
      if (snapshotValid) setRun(next.run);
    });
    return () => { snapshotValid = false; off(); };
  }, [api, t]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const id = setTimeout(() => setCooldown((n) => n - 1), 1000);
    return () => clearTimeout(id);
  }, [cooldown]);

  useEffect(() => {
    termRef.current?.scrollTo({ top: termRef.current.scrollHeight });
  }, [term]);

  const pending=transfer?.pending;
  useEffect(()=>{
    if (!pending || !transfer || !api) return;
    transfer.finish();
    if (running || staging || confirm) {
      void api.choose(zh?'请先结束当前导入或退出确认页，再发送构建产物。':'Finish the current import or close confirmation first.', ['OK']);
      return;
    }
    updateFile(pending.file);
    setArtifact(pending);
    requestAnimationFrame(()=>fileSection.current?.scrollIntoView({block:'center'}));
  },[pending]);

  if (!api) return <div className="muted">Desktop only</div>;

  const pickFile = async () => {
    const path = await api.importerPickFile();
    if (path) setFile(path);
  };

  const loadYamlConfig = async () => {
    try {
      const picked = await api.importerPickYaml();
      if (!picked) return;
      const c = picked.config;
      if (c.scene !== undefined) setScene(c.scene);
      const server = serverFields({ serverNumber, serverId, serverPassword }, c);
      setServerNumber(server.serverNumber);
      setServerId(server.serverId);
      setServerPassword(server.serverPassword);
      if (c.file !== undefined) setFile(c.file);
      if (c.at !== undefined) {
        setAt(fieldsOf(c.at));
        setCustomAt(true);
      }
      if (c.signMode !== undefined) setSignMode(c.signMode);
      if (c.withTerm !== undefined) setWithTerm(c.withTerm);
      setResult(t('importer.yamlLoaded', { name: picked.name }));
    } catch (err) {
      setResult(`${t('importer.failed')}: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const coordinateFields = (
    <label>
      {t(signMode === 'verify' ? 'importer.verifyAt' : 'importer.at')}
      <span className="row">
        {[0, 1, 2].map((i) => (
          <input
            key={i} aria-label={'XYZ'[i]}
            style={{ width: 72 }} disabled={staging}
            value={at[i]}
            onChange={(e) => {
              const next: typeof at = [...at];
              next[i] = e.target.value;
              setAt(next);
              setCustomAt(true);
            }}
          />
        ))}
      </span>
    </label>
  );

  const structureFields=<div className="importStructure" ref={fileSection}>
      <h4>{t('importer.file')}</h4>
      <label>
        <span className="row">
          <input title={file} value={file} onChange={(e) => setFile(e.target.value)} placeholder="*.bdx / *.mcstructure / *.mcsim" />
          <button onClick={pickFile}>{t('importer.choose')}</button>
        </span>
      </label>
      {coordinateFields}
      <StructurePreview key={JSON.stringify([file,at,artifact?.digest])} file={file} at={at} artifact={artifact} disabled={running}/>
    </div>;


  if (status && (!status.enabled || !status.consented)) {
    return (
      <div className="nx">
        {structureFields}
        <div className="nxhead">{t('importer.consentTitle')}</div>
        <div className="muted">{t('importer.consentIntro')}</div>
        <ol className="muted">
          {(['1', '2', '3', '4', '5', '6', '7'] as const).map((n) => <li key={n}>{t(`importer.consent${n}` as 'importer.consent1')}</li>)}
        </ol>
        <label className="nxrow"><input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} /> {t('importer.consentCheck')}</label>
        <div className="nxrow">
          <button
            disabled={!agreed || !status.canEncrypt}
            onClick={async () => {
              await api.importerAcceptConsent();
              await api.importerSetEnabled(true);
              setStatus(await api.importerStatus());
            }}
          >
            {t('importer.consentAccept')}
          </button>
          {!status.canEncrypt && <span className="nxstatus bad">{t('importer.noencrypt')}</span>}
        </div>
      </div>
    );
  }

  const saveCredentials = async () => {
    await api.importerSaveCredentials(tab === 'sms' ? { mobile } : { account, password });
    setPassword('');
    setSaved(t('importer.saved'));
    setStatus(await api.importerStatus());
  };

  const login = async () => {
    setResult('');
    try {
      // The code was sent to the number typed here, but the main process logs in with the SAVED number: save what is typed first,
      // otherwise a new number is verified as the old one and the (correct) code is rejected.
      if (tab === 'sms' && mobile) await api.importerSaveCredentials({ mobile });
      else if (tab === 'password' && account && password) await api.importerSaveCredentials({ account, password });
      const loginResult = await api.importerLogin({ kind: tab, ...(tab === 'sms' ? { code, ...(upstream && !code ? { upstream: upstream.content } : {}) } : {}) });
      if (!loginResult.ok) return;
      setUpstream(null);
      setStatus(await api.importerStatus());
      setCode('');
      setRelogin(false);
    } catch (err) {
      setResult(`${t('importer.failed')}: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const sendCode = async () => {
    const r = await api.importerSendSms(mobile);
    if (r.needUpstream) {
      setUpstream({ number: r.upstreamNumber ?? '', content: r.upstreamContent ?? '' });
      setSms(t('importer.upstream', { content: r.upstreamContent ?? '', number: r.upstreamNumber ?? '' }));
    }
    else {
      setUpstream(null);
      setSms(r.ok ? t('importer.sent') : r.message);
      if (r.ok) setCooldown(60);
    }
  };

  const serverReq = () => ({
    ...(scene === 'lobby'
      ? { serverNumber, roomId: serverNumber, ...(serverPassword ? { roomPassword: serverPassword } : {}) }
      : { serverNumber, ...(serverId ? { serverId } : {}), ...(serverPassword ? { serverPassword } : {}) }),
  });

  const termConnect = async () => {
    setTerm([]);
    setResult('');
    setStarting(true);
    try {
      await api.importerStart({ kind: useSession ? 'session' : tab, ...(!useSession && tab === 'sms' ? { code } : {}), ...serverReq(), terminal: true });
    } catch (err) {
      setTerm((l) => [...l, `! ${err instanceof Error ? err.message : String(err)}`]);
    } finally {
      setStarting(false);
    }
  };

  const cancel = async () => {
    if (!run || run.stopping) return;
    try {
      await api.importerCancel(run.id);
    } catch (err) {
      setResult(`${t('importer.failed')}: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const termSend = async () => {
    const line = termInput.trim();
    if (!line || !run || !termOn) return;
    setTermInput('');
    const h = history.current;
    if (h.list[h.list.length - 1] !== line) h.list.push(line);
    h.at = h.list.length;
    setTerm((l) => [...l.slice(-499), `> ${line}`]);
    try {
      await api.importerTerminalSend(run.id, line);
    } catch (err) {
      setTerm((l) => [...l, `! ${err instanceof Error ? err.message : String(err)}`]);
    }
  };

  const termKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const h = history.current;
    if (e.key === 'Enter') void termSend();
    else if (e.key === 'ArrowUp' && h.list.length) {
      h.at = Math.max(0, h.at - 1);
      setTermInput(h.list[h.at] ?? '');
      e.preventDefault();
    } else if (e.key === 'ArrowDown') {
      h.at = Math.min(h.list.length, h.at + 1);
      setTermInput(h.list[h.at] ?? '');
      e.preventDefault();
    }
  };

  const start = async (target: ImportTarget) => {
    setTerm([]);
    setResult('');
    setLastSummary(null);
    setProgress(null);
    setStarting(true);
    try {
      await api.importerStart({
        kind: useSession ? 'session' : tab,
        ...(!useSession && tab === 'sms' ? { code } : {}),
        ...serverReq(),
        signMode,
        file: target.file,
        at: target.at,
        ...(withTerm ? { terminal: true } : {}),
      });
    } catch (err) {
      setResult(`${t('importer.failed')}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setStarting(false);
    }
  };

  /** Reads the file and plans the import offline, then shows the check page; nothing is sent until it is confirmed. */
  const request = async (target: ImportTarget) => {
    if (signMode === 'verify') return start(target);
    setResult('');
    setLastSummary(null);
    setPlan(null);
    planRef.current = null;
    setConfirm(target);
    try {
      const p = await api.importerPreview({ file: target.file, at: target.at, signMode });
      planRef.current = p;
      setPlan(p);
    } catch (err) {
      setConfirm(null);
      setResult(`${t('importer.failed')}: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const secrets = [serverNumber, serverId, serverPassword, account, mobile, status?.credentials?.account, status?.credentials?.mobile, session?.uid, session?.displayName];
  const copyLog = async () => {
    setLogCopied(await copyText(redactText(term.join('\n'), secrets)));
    setTimeout(() => setLogCopied(false), 2000);
  };

  /** The BDX is relative to the scene minimum. Translate it only in the import plan. */
  const saveAndImport = async () => {
    if (staging || !destination) return;
    setStaging(true);
    try {
      const dim = (ctx.panelState.get('dim') as Dimension | undefined) ?? 'overworld';
      if (!(await guardFunctions(ctx.program, ctx.program.chains.flatMap((c) => c.nodes.map((n) => n.command)), t))) return;
      const r = sceneToBdx(ctx.program, dim);
      const path = await api.importerStageBdx(toBase64(r.content));
      setFile(path);
      const target = customAt ? destination : r.origin;
      setAt(fieldsOf(target));
      await request({ file: path, at: target, scene: { origin: r.origin, dim } });
    } catch (err) {
      setResult(`${t('importer.failed')}: ${err instanceof SceneExportError ? err.message : err instanceof Error ? err.message : String(err)}`);
    } finally {
      setStaging(false);
    }
  };

  if (confirm) {
    const source = confirm.scene;
    const changed = !destination || destination.some((v, i) => v !== confirm.at[i]);
    return (
      <div className="pane importer">
        {source && plan && <div className="importStructure">
          {coordinateFields}
          <div className="row">
            <small>{t('importer.sceneOrigin')} · {source.origin.join(', ')}</small>
            <button onClick={() => { setAt(fieldsOf(source.origin)); setCustomAt(false); }}>{t('importer.restoreOrigin')}</button>
          </div>
          <StructurePreview key={JSON.stringify(at)} file={confirm.file} at={at} disabled={false}/>
          {destination?.some((v, i) => v !== source.origin[i]) && <p className="muted">{t('importer.moveHint')}</p>}
        </div>}
        {changed ? <div className="row">
          <button className="primary" disabled={!destination} onClick={() => destination && void request({ ...confirm, at: destination })}>{t('importer.replan')}</button>
          <button onClick={() => setConfirm(null)}>{t('confirm.back')}</button>
        </div> : <ConfirmCard
          plan={plan}
          loading={!plan}
          serverText={scene === 'lobby' ? `${t('importer.lobbyId')}: ${serverNumber}` : serverNumber}
          sceneDim={source?.dim ?? null}
          onBack={() => setConfirm(null)}
          onConfirm={() => {
            setConfirm(null);
            void start(confirm);
          }}
        />}
      </div>
    );
  }

  const credText = !status ? '' : status.credentials ? `${status.credentials.account || status.credentials.mobile} · ${t('importer.saved')}` : t('importer.notSaved');

  return (
    <div className="pane importer">
      <p className="muted">{t('importer.tip')}</p>
      <div className="row">
        <button disabled={running || staging} onClick={() => void loadYamlConfig()}>{t('importer.importYaml')}</button>
        <span className="muted">{t('importer.importYamlHint')}</span>
      </div>
      {status && !status.cliExists && <p className="warn">{t('importer.nocli')}</p>}
      {status && !status.canEncrypt && <p className="warn">{t('importer.noencrypt')}</p>}
      {status && status.riskRemainingMs > 0 && (
        <p className="warn">
          {t('importer.riskCooling', { n: Math.ceil(status.riskRemainingMs / 60000) })}{' '}
          <button onClick={async () => { await api.importerClearRisk(); setStatus(await api.importerStatus()); }}>{t('importer.riskClear')}</button>
        </p>
      )}
      {status && !status.linkKeyReady && (
        <p className="warn">
          {t('importer.linkKeyMissing')}{' '}
          <button onClick={async () => { await api.importerImportLinkKey(); setStatus(await api.importerStatus()); }}>{t('importer.linkKeyImport')}</button>
        </p>
      )}
      <p className="muted">
        <button disabled={running} onClick={async () => { await api.importerSetEnabled(false); setStatus(await api.importerStatus()); }}>{t('importer.disable')}</button>
      </p>

      <h4>{t('importer.server')}</h4>
      <label>
        {t('importer.scene')}
        <select value={scene} onChange={(e) => setScene(e.target.value as 'rental' | 'lobby')}>
          <option value="rental">{t('importer.sceneRental')}</option>
          <option value="lobby">{t('importer.sceneLobby')}</option>
        </select>
      </label>
      <label>
        {scene === 'lobby' ? t('importer.lobbyId') : t('importer.serverNumber')}
        <input
          value={serverNumber}
          placeholder={scene === 'lobby' ? t('importer.lobbyIdHint') : t('importer.serverNumberHint')}
          onChange={(e) => {
            const v = e.target.value.trim();
            setServerNumber(v);
            // 只填一个框就够：15 位以上自动当联机大厅，4-8 位当租赁服
            if (/^\d{15,20}$/.test(v)) setScene('lobby');
            else if (/^\d{4,8}$/.test(v)) setScene('rental');
          }}
        />
      </label>
      {scene === 'rental' && (
        <label>
          {t('importer.serverId')}
          <input value={serverId} onChange={(e) => setServerId(e.target.value.trim())} placeholder={t('importer.serverIdAuto')} />
        </label>
      )}
      <label>
        {scene === 'lobby' ? t('importer.roomPassword') : t('importer.serverPassword')}
        <input type="password" value={serverPassword} onChange={(e) => setServerPassword(e.target.value)} autoComplete="off" />
      </label>

      {structureFields}
      <label>
        {t('importer.signMode')}
        <select disabled={running} value={signMode} onChange={e => setSignMode(e.target.value as typeof signMode)}>
          <option value="skip">{t('importer.signSkip')}</option>
          <option value="write">{t('importer.signWrite')}</option>
          <option value="verify">{t('importer.signVerify')}</option>
        </select>
      </label>
      {signMode !== 'skip' && <p className="muted">{t(signMode === 'verify' ? 'importer.signVerifyTip' : 'importer.signWriteTip')}</p>}

      <h4>{t('importer.login')}</h4>
      {useSession ? (
        <div className="row">
          <span>
            {t('importer.loggedIn', { name: session?.displayName || session?.uid || '' })}
          </span>
          <button onClick={() => setRelogin(true)}>{t('importer.relogin')}</button>
        </div>
      ) : (
      <>
      {session && (
        <div className="row">
          <span className="muted">{t('importer.reloginHint')}</span>
          <button onClick={() => setRelogin(false)}>{t('importer.useSession')}</button>
        </div>
      )}
      <div className="row">
        <button className={tab === 'password' ? 'on' : ''} onClick={() => setTab('password')}>
          {t('importer.byPassword')}
        </button>
        <button className={tab === 'sms' ? 'on' : ''} onClick={() => setTab('sms')}>
          {t('importer.bySms')}
        </button>
      </div>
      {tab === 'password' ? (
        <>
          <label>
            {t('importer.account')}
            <input value={account} onChange={(e) => setAccount(e.target.value.trim())} autoComplete="off" />
          </label>
          <label>
            {t('importer.password')}
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="off" />
          </label>
        </>
      ) : (
        <>
          <label>
            {t('importer.mobile')}
            <input value={mobile} onChange={(e) => setMobile(e.target.value.trim())} autoComplete="off" />
          </label>
          <label>
            {t('importer.code')}
            <span className="row">
              <input value={code} onChange={(e) => setCode(e.target.value.trim())} autoComplete="off" style={{ width: 110 }} />
              <button disabled={cooldown > 0 || !mobile} onClick={sendCode}>
                {cooldown > 0 ? t('importer.countdown', { n: cooldown }) : t('importer.sendCode')}
              </button>
            </span>
          </label>
        </>
      )}
      {tab === 'sms' && upstream && <p className="warn">{sms}</p>}
      <div className="row">
        <button className="primary" disabled={running} onClick={login}>{tab === 'sms' && upstream && !code ? t('importer.upstreamSent') : t('importer.doLogin')}</button>
        <button onClick={saveCredentials}>{t('importer.save')}</button>
        <span className="muted">{saved || credText}</span>
        {session && (
          <button
            onClick={async () => {
              await api.importerForgetSession();
              setStatus(await api.importerStatus());
            }}
          >
            {t('importer.forget')}
          </button>
        )}
      </div>
      {sms && <p className="muted">{sms}</p>}
      </>
      )}

      <div className="row">
        <button className="primary" disabled={running || staging || !destination || !file || !serverNumber || !useSession} onClick={() => destination && void request({ file, at: destination })}>
          {running && !run?.holding ? t('importer.running') : t(signMode === 'verify' ? 'importer.startSignCheck' : 'importer.start')}
        </button>
        <button disabled={signMode === 'verify' || running || staging || !destination || !serverNumber || !useSession} title={t('importer.saveImportTip')} onClick={() => void saveAndImport()}>
          {t('importer.saveImport')}
        </button>
        <button disabled={!run || run.stopping} onClick={() => void cancel()}>
          {t(run?.holding ? 'importer.termDisconnect' : 'importer.cancel')}
        </button>
        <span className="muted">{run?.stopping ? t('importer.stopping') : run?.holding ? t('importer.terminalHeld') : stage}</span>
      </div>
      {!useSession && <p className="muted">{t('importer.needLogin')}</p>}
      {perm && <p className="warn">{perm}</p>}

      {progress && (
        <progress max={progress.total || 1} value={progress.done}>
          {progress.done}/{progress.total}
        </progress>
      )}
      {result && <p>{result}</p>}
      {lastSummary && <ResultView result={classifyResult(lastSummary, plan)} logText={() => redactText(term.join('\n'), secrets)} />}
      <h4>{t('importer.termTitle')}</h4>
      <p className="muted">{t('importer.termTip')}</p>
      <label className="nxrow"><input type="checkbox" checked={withTerm} disabled={running} onChange={(e) => setWithTerm(e.target.checked)} /> {t('importer.termWithImport')}</label>
      <div className="row">
        <button disabled={running || !serverNumber || !useSession} onClick={() => void termConnect()}>{t('importer.termConnect')}</button>
        <button disabled={!termOn} onClick={() => void cancel()}>{t('importer.termDisconnect')}</button>
        <button onClick={() => setTerm([])}>{t('importer.termClear')}</button>
        <button onClick={() => void copyLog()}>{logCopied ? t('res.copied') : t('res.copyLog')}</button>
      </div>
      <div className="log" ref={termRef} style={{ height: 220, overflow: 'auto', fontFamily: 'monospace', fontSize: 12 }}>
        {term.map((line, i) => (
          <div key={i}>{line}</div>
        ))}
      </div>
      <input
        style={{ width: '100%', fontFamily: 'monospace' }}
        disabled={!termOn}
        value={termInput}
        placeholder={t('importer.termHint')}
        onChange={(e) => setTermInput(e.target.value)}
        onKeyDown={termKey}
      />

    </div>
  );
}
