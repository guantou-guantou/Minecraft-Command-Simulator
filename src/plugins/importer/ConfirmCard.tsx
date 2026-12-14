import { useState } from 'react';
import type { ImporterPlanSummary } from '../../ui/desktop.ts';
import { Icon } from '../../ui/Icon.tsx';
import { useT } from '../../ui/I18n.tsx';
import { copyText } from './clipboard.ts';
import { describeDegraded, type DegradedKind } from './result.ts';

const DEG_KEY = { nbt: 'deg.nbt', extra: 'deg.extra', unmapped: 'deg.unmapped', itemNbt: 'deg.itemNbt', invalid: 'deg.invalid' } as const;
const SHOWN = 20;

interface Props {
  plan: ImporterPlanSummary | null;
  loading: boolean;
  serverText: string;
  sceneDim: string | null;
  onConfirm: () => void;
  onBack: () => void;
}

export function ConfirmCard({ plan, loading, serverText, sceneDim, onConfirm, onBack }: Props) {
  const t = useT();
  const [ack, setAck] = useState(false);
  if (loading || !plan) return <div className="confirmcard muted">{t('confirm.previewing')}</div>;
  const kinds = (reason: string) => describeDegraded(reason).map((d) => (d.kind === 'other' ? d.raw : t(DEG_KEY[d.kind as Exclude<DegradedKind, 'other'>], { n: d.slot ?? '' }))).join('; ');
  const lines = plan.degraded.map((d) => `${d.pos.join(' ')}  ${d.block.replace('minecraft:', '')}  ${kinds(d.reason)}`);
  const row = (k: string, v: string) => <tr><th>{k}</th><td>{v}</td></tr>;
  return (
    <div className="confirmcard">
      <h4>{t('confirm.title')}</h4>
      <table className="proptable">
        <tbody>
          {row(t('confirm.server'), serverText)}
          {row(t('confirm.file'), `${plan.name} (${plan.format})`)}
          {row(t('confirm.area'), t('confirm.areaText', { from: plan.from.join(', '), to: plan.to.join(', '), size: plan.size.join(' x ') }))}
          {row(t('confirm.dim'), t('confirm.dimText'))}
          {row(t('confirm.contents'), t('confirm.contentText', { blocks: plan.blocks, commands: plan.commands, fills: plan.fills, setblocks: plan.setblocks, cb: plan.commandBlocks, slots: plan.containerCommands }))}
        </tbody>
      </table>
      {sceneDim && sceneDim !== 'overworld' && <p className="muted">{t('confirm.sceneDim', { dim: sceneDim })}</p>}
      <div className="nxstatus warn noicon"><Icon name="warning" size={14} /> <b>{t('confirm.risk')}</b>: {t('confirm.riskText')}</div>
      {plan.warnings.map((w) => <div key={w} className="muted"><Icon name="info" size={13} /> {w}</div>)}
      {plan.degradedTotal > 0 && (
        <div className="invsec">
          <div><Icon name="warning" size={14} /> <b>{t('confirm.notWritten', { n: plan.degradedTotal })}</b></div>
          <div className="degradedlist">
            {lines.slice(0, SHOWN).map((l, i) => <div key={i}>{l}</div>)}
            {plan.degradedTotal > SHOWN && <div className="muted">{t('confirm.moreN', { n: plan.degradedTotal - SHOWN })}</div>}
          </div>
          <button onClick={() => void copyText(lines.join('\n'))}>{t('confirm.copyList')}</button>
        </div>
      )}
      <label className="nxrow"><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} /> {t('confirm.ack')}</label>
      <div className="row">
        <button className="primary" disabled={!ack} onClick={onConfirm}>{t('confirm.go')}</button>
        <button onClick={onBack}>{t('confirm.back')}</button>
      </div>
    </div>
  );
}
