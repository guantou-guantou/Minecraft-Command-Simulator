import { useState } from 'react';
import { useT } from '../../ui/I18n.tsx';
import type { Vec3 } from '../../language/types.ts';
import { choosePack, usePack } from '../../ui/usePack.ts';
import type { PluginContext } from '../host.ts';
import { SdbeGL } from './SdbeGL.tsx';
import {
  SDBE_SET_ANIMATION, SDBE_SET_CONTROLLER, SDBE_TAG, SDBE_VARIABLES, prerequisiteCommands, prerequisiteScript, selectorFor, standScript, standSetupCommands, transformCommand,
  type StandSpec,
} from './core.ts';

const O: Vec3 = [0, 0, 0];

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="fm-section">
      <div className="nxhead">{title}</div>
      {children}
    </div>
  );
}

export function SdbePanel({ ctx }: { ctx: PluginContext }) {
  const t = useT();
  const pack = usePack();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const attempt = (f: () => string) => {
    try {
      setMessage({ ok: true, text: f() });
    } catch (e) {
      setMessage({ ok: false, text: (e as Error).message });
    }
  };
  const runAll = (cmds: string[]): string => {
    let failed = 0;
    for (const c of cmds) if (!ctx.sim.runCommand(`/${c}`, null, O)) failed++;
    ctx.refresh();
    if (failed) throw new Error(`${failed} of ${cmds.length} command(s) failed; see the execution log and the chat`);
    return `Ran ${cmds.length} command(s) in the live simulation`;
  };

  const [tag, setTag] = useState(SDBE_TAG);
  const [chainName, setChainName] = useState('sdbe_render');
  const [name, setName] = useState('sdbe1');
  const [handle, setHandle] = useState('sdbe1');
  const [pos, setPos] = useState<[string, string, string]>(['0.5', '65', '0.5']);
  const [main, setMain] = useState('minecraft:gold_block');
  const [off, setOff] = useState('minecraft:diamond_block');
  const [mode, setMode] = useState<'scene' | 'commands'>('scene');
  const [selector, setSelector] = useState(selectorFor(SDBE_TAG));
  const [enabled, setEnabled] = useState<Record<string, boolean>>({});
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(SDBE_VARIABLES.map((v) => [v.name, String(v.default)])));

  const spec = (): StandSpec => ({ name, tag, handle, main, off, mode, position: pos.some((p) => p.trim() === '' || !Number.isFinite(Number(p))) ? null : (pos.map(Number) as Vec3) });
  const currentTransform = () =>
    transformCommand({ selector, values: Object.fromEntries(SDBE_VARIABLES.filter((v) => enabled[v.name]).map((v) => [v.name, Number(values[v.name])])), animation: SDBE_SET_ANIMATION, controller: SDBE_SET_CONTROLLER });

  return (
    <div className="nx">
      {message && <div className={`nxstatus ${message.ok ? 'ok' : 'bad'}`}>{message.text}</div>}

      <Section title={t('fm.preview')}>
        <div className="nxrow">
          <span className="nxlabel">{t('fm.pack')}</span>
          <span className="muted fmbe-pack" title={pack.status?.path}>
            {pack.loading ? t('fm.packLoading') : pack.status?.ok ? `${pack.status.name} ${pack.status.minEngine}`.trim() : t('fm.packNone')}
          </span>
          <button onClick={() => void choosePack()}>{t('fm.packChoose')}</button>
        </div>
        {pack.error && <div className="nxstatus bad">{pack.error}</div>}
        {pack.data ? <SdbeGL sim={ctx.sim} pack={pack.data} /> : <div className="muted">{t('sd.packNeeded')}</div>}
      </Section>

      <Section title={t('sd.s1')}>
        <div className="nxrow">
          <span className="nxlabel">{t('sd.tag')}</span>
          <input value={tag} onChange={(e) => { setTag(e.target.value); setSelector(selectorFor(e.target.value)); }} />
          <span className="nxlabel" style={{ width: 'auto' }}>{t('fm.chain')}</span>
          <input style={{ width: 110 }} value={chainName} onChange={(e) => setChainName(e.target.value)} />
        </div>
        <div className="nxrow">
          <button onClick={() => attempt(() => { ctx.insertText(prerequisiteScript(tag, chainName)); return `Inserted the chain (one repeating block and ${prerequisiteCommands(tag).length - 1} chain blocks)`; })}>{t('fm.insertChain')}</button>
          <button onClick={() => attempt(() => runAll(prerequisiteCommands(tag)))}>{t('fm.runOnceNow')}</button>
        </div>
      </Section>

      <Section title={t('sd.s2')}>
        <div className="nxrow"><span className="nxlabel">{t('fm.nameTag')}</span><input value={name} onChange={(e) => setName(e.target.value)} /></div>
        <div className="nxrow"><span className="nxlabel">{t('world.position')}</span>{pos.map((p, i) => <input key={i} style={{ width: 56 }} value={p} onChange={(e) => setPos(pos.map((o, k) => (k === i ? e.target.value : o)) as [string, string, string])} />)}</div>
        <div className="nxrow"><span className="nxlabel">{t('sd.main')}</span><input value={main} onChange={(e) => setMain(e.target.value)} /></div>
        <div className="nxrow"><span className="nxlabel">{t('sd.off')}</span><input value={off} onChange={(e) => setOff(e.target.value)} /></div>
        <div className="nxrow">
          <select value={mode} onChange={(e) => setMode(e.target.value as 'scene' | 'commands')}>
            <option value="scene">{t('fm.modeScene')}</option>
            <option value="commands">{t('fm.modeCommands')}</option>
          </select>
          {mode === 'scene' && <input style={{ width: 80 }} title={t('fm.handle')} value={handle} onChange={(e) => setHandle(e.target.value)} />}
        </div>
        <div className="nxrow">
          <button onClick={() => attempt(() => { ctx.insertText(standScript(spec())); return 'Inserted into the script'; })}>{t('fm.insertIntoScript')}</button>
          <button onClick={() => attempt(() => runAll(standSetupCommands({ ...spec(), mode: 'commands' })))}>{t('fm.createNow')}</button>
        </div>
      </Section>

      <Section title={t('sd.s3')}>
        <div className="nxrow"><span className="nxlabel">{t('fm.targets')}</span><input style={{ flex: 1 }} value={selector} onChange={(e) => setSelector(e.target.value)} /></div>
        <table>
          <thead><tr><th /><th>{t('fm.variable')}</th><th>{t('fm.value')}</th><th>{t('fm.unit')}</th></tr></thead>
          <tbody>
            {SDBE_VARIABLES.map((v) => (
              <tr key={v.name}>
                <td><input type="checkbox" checked={!!enabled[v.name]} onChange={(e) => setEnabled({ ...enabled, [v.name]: e.target.checked })} /></td>
                <td>v.{v.name}</td>
                <td><input style={{ width: 70 }} value={values[v.name]} onChange={(e) => { setValues({ ...values, [v.name]: e.target.value }); setEnabled({ ...enabled, [v.name]: true }); }} /></td>
                <td className="muted">{v.group}, {v.hint}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="nxrow">
          <button onClick={() => attempt(() => runAll([currentTransform()]))}>{t('fm.applyNow')}</button>
          <button onClick={() => attempt(() => { ctx.insertText(`/${currentTransform()}`); return 'Inserted into the script'; })}>{t('fm.insertCommand')}</button>
        </div>
        <textarea className="nxbox" readOnly rows={3} value={(() => { try { return `/${currentTransform()}`; } catch (e) { return (e as Error).message; } })()} />
      </Section>
    </div>
  );
}
