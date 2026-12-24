import type { ImporterPlanSummary } from '../../ui/desktop.ts';

export type Verdict = 'ok' | 'partial' | 'failed';

/** What an import did, in the four groups the result page shows. Nothing counts as done unless the server or a read-back said so. */
export interface Classified {
  verdict: Verdict;
  confirmed: { commands: number; itemSlots: number; signsMatched: number; structureBlocks: number };
  failed: { stopped: string | null; notSent: number; commandBlocksUnsent: number; signFailures: { pos: number[]; detail: string }[] };
  skipped: { degraded: number; entities: number };
  unconfirmed: { rejected: number; timeouts: number; commandBlocksSent: number; signsNotMatched: number; containerSlotsNotOk: number; structureBlocksNotOk: number };
}

const num = (s: Record<string, unknown>, k: string) => Number(s[k] ?? 0) || 0;

export function classifyResult(summary: Record<string, unknown>, plan: ImporterPlanSummary | null): Classified {
  const containerSlotsOk = num(summary, 'containerSlotsOk');
  const commandItemSlots = Math.max(0, num(summary, 'itemSlotsOk') - containerSlotsOk);
  const itemSlots = commandItemSlots + containerSlotsOk;
  const containerSlotsNotOk = Math.max(0, num(summary, 'containerSlots') - containerSlotsOk);
  const commandBlocks = num(summary, 'commandBlocks');
  const commandBlocksSent = num(summary, 'commandBlocksSent');
  const signFailures = ((Array.isArray(summary.signFailures) ? summary.signFailures : []) as { pos: number[]; detail: string }[]).map((f) => ({ pos: f.pos, detail: f.detail }));
  const structureBlocks = num(summary, 'structureBlocks');
  const structureBlocksOk = num(summary, 'structureBlocksOk');
  const structureBlocksNotOk = Math.max(0, structureBlocks - structureBlocksOk);
  const stopped = summary.stopped ? String(summary.reason ?? '') || 'stopped' : null;
  const sent = num(summary, 'commands');
  const classified: Classified = {
    verdict: 'ok',
    confirmed: { commands: Math.max(0, num(summary, 'ok') - commandItemSlots), itemSlots, signsMatched: num(summary, 'signsMatched'), structureBlocks: structureBlocksOk },
    failed: {
      stopped,
      notSent: plan && stopped ? Math.max(0, plan.commands - sent) : 0,
      commandBlocksUnsent: Math.max(0, commandBlocks - commandBlocksSent),
      signFailures,
    },
    skipped: { degraded: plan?.degradedTotal ?? num(summary, 'degradedBlocks'), entities: plan?.entities ?? 0 },
    unconfirmed: {
      rejected: num(summary, 'rejected'),
      timeouts: num(summary, 'timeouts'),
      commandBlocksSent,
      signsNotMatched: Math.max(0, num(summary, 'signsSent') - num(summary, 'signsMatched')),
      containerSlotsNotOk,
      structureBlocksNotOk,
    },
  };
  const f = classified.failed;
  if (f.stopped || f.notSent || f.commandBlocksUnsent || f.signFailures.length) classified.verdict = 'failed';
  else {
    const u = classified.unconfirmed;
    if (u.rejected || u.timeouts || u.commandBlocksSent || u.signsNotMatched || u.containerSlotsNotOk || u.structureBlocksNotOk || classified.skipped.degraded || classified.skipped.entities) classified.verdict = 'partial';
  }
  return classified;
}

export type DegradedKind = 'nbt' | 'extra' | 'unmapped' | 'itemNbt' | 'invalid' | 'other';

/** What a degraded block is missing, as a kind the page translates (and the slot number when there is one). */
export function describeDegraded(reason: string): { kind: DegradedKind; slot?: number; raw: string }[] {
  return reason.split(', ').map((raw) => {
    let m: RegExpExecArray | null;
    if (raw === 'unsupported block NBT') return { kind: 'nbt' as const, raw };
    if (raw === 'additional block NBT') return { kind: 'extra' as const, raw };
    if (raw === 'unmapped container entries') return { kind: 'unmapped' as const, raw };
    if ((m = /^unsupported item NBT in slot (\d+)$/.exec(raw))) return { kind: 'itemNbt' as const, slot: Number(m[1]), raw };
    if ((m = /^invalid item or slot (-?\d+)$/.exec(raw))) return { kind: 'invalid' as const, slot: Number(m[1]), raw };
    return { kind: 'other' as const, raw };
  });
}
