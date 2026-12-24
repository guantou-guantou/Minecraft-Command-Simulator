import { useState } from 'react';
import { Icon, type IconName } from '../../ui/Icon.tsx';
import { useT } from '../../ui/I18n.tsx';
import { copyText } from './clipboard.ts';
import type { Classified } from './result.ts';

interface Props {
  result: Classified;
  /** The log as it stands, with private details already hidden. */
  logText: () => string;
}

export function ResultView({ result, logText }: Props) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const { confirmed, failed, skipped, unconfirmed } = result;
  const conf = [
    confirmed.commands > 0 && t('res.cmds', { n: confirmed.commands }),
    confirmed.itemSlots > 0 && t('res.slots', { n: confirmed.itemSlots }),
    confirmed.signsMatched > 0 && t('res.signsOk', { n: confirmed.signsMatched }),
    confirmed.structureBlocks > 0 && t('res.structureBlocks', { n: confirmed.structureBlocks }),
  ].filter(Boolean) as string[];
  const fail = [
    failed.stopped && t('res.stopped', { reason: failed.stopped }),
    failed.notSent > 0 && t('res.notSent', { n: failed.notSent }),
    failed.commandBlocksUnsent > 0 && t('res.cbUnsent', { n: failed.commandBlocksUnsent }),
    failed.signFailures.length > 0 && t('res.signFail', { n: failed.signFailures.length }),
  ].filter(Boolean) as string[];
  const skip = [
    skipped.degraded > 0 && t('res.degraded', { n: skipped.degraded }),
    skipped.entities > 0 && t('res.entities', { n: skipped.entities }),
  ].filter(Boolean) as string[];
  const unconf = [
    unconfirmed.rejected > 0 && t('res.rejected', { n: unconfirmed.rejected }),
    unconfirmed.timeouts > 0 && t('res.timeouts', { n: unconfirmed.timeouts }),
    unconfirmed.commandBlocksSent > 0 && t('res.cbSent', { n: unconfirmed.commandBlocksSent }),
    unconfirmed.signsNotMatched > 0 && t('res.signsNot', { n: unconfirmed.signsNotMatched }),
    unconfirmed.containerSlotsNotOk > 0 && t('res.containersNot', { n: unconfirmed.containerSlotsNotOk }),
    unconfirmed.structureBlocksNotOk > 0 && t('res.structureBlocksNot', { n: unconfirmed.structureBlocksNotOk }),
  ].filter(Boolean) as string[];
  const banner: { icon: IconName; cls: string; key: 'res.ok' | 'res.partial' | 'res.failed' } =
    result.verdict === 'ok' ? { icon: 'ok', cls: 'ok', key: 'res.ok' } : result.verdict === 'partial' ? { icon: 'warning', cls: 'warn', key: 'res.partial' } : { icon: 'error', cls: 'bad', key: 'res.failed' };
  const group = (icon: IconName, title: string, lines: string[]) => (
    <div className="resgroup">
      <div className="reshead"><Icon name={icon} size={15} /> <b>{title}</b> <span className="muted">{lines.length ? '' : t('res.none')}</span></div>
      {lines.map((l) => <div key={l} className="resline">{l}</div>)}
    </div>
  );
  return (
    <div className="resultview">
      <div className={`nxstatus noicon ${banner.cls}`}><Icon name={banner.icon} size={15} /> <b>{t(banner.key)}</b></div>
      {group('ok', t('res.confirmed'), conf)}
      {group('error', t('res.failedGroup'), fail)}
      {group('warning', t('res.skipped'), skip)}
      {group('info', t('res.unconfirmed'), unconf)}
      <button onClick={async () => { setCopied(await copyText(logText())); setTimeout(() => setCopied(false), 2000); }}>{copied ? t('res.copied') : t('res.copyLog')}</button>
    </div>
  );
}
