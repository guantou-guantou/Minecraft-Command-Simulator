import assert from 'node:assert/strict';
import test from 'node:test';
import type { ImportPlan } from '../src/importer/plan.ts';
import type { SendResult } from '../src/importer/transport.ts';
import type { SignTask } from '../src/importer/nbt/sign.ts';
import type { ConsoleContainerTask } from '../src/importer/console-task.ts';
import { ProgressPanel, formatPanelDuration } from '../src/importer/progress-panel.ts';

const sign: SignTask = { pos: [1, 1, 0], front: 'MCCS', back: '' };
const container: ConsoleContainerTask = {
  pos: [0, 1, 0],
  block: { id: 'minecraft:chest', states: {} },
  items: [
    { slot: 0, id: 'minecraft:apple', count: 2, data: 0 },
    { slot: 1, id: 'minecraft:diamond_sword', count: 1, data: 0, enchantments: { sharpness: 5 } },
  ],
};
const plan = {
  signMode: 'write',
  signs: [sign],
  consoleContainers: [container],
  phases: [
    { kind: 'place', batches: [['fill 0 0 0 1 0 0 minecraft:stone', 'setblock 2 0 0 minecraft:stone']] },
    { kind: 'items', batches: [['replaceitem block 3 0 0 slot.container 0 minecraft:apple 1 0']] },
  ],
  commandBlocks: [],
  stats: { blocks: 3, fills: 1, setblocks: 1, commands: 3, skippedAir: 0, entities: 0 },
  degraded: [],
  warnings: [],
} as ImportPlan;

const ok = (command: string): SendResult => ({ outcome: 'ok', command, at: 0, ms: 1 });

test('progress panel: title, blocks, items, data, stats and ETA', () => {
  const startedAt = 1_000_000;
  const panel = new ProgressPanel(plan, { startedAt });
  const initial = panel.render('place', startedAt + 65_000);
  assert.equal(initial.split('\n').length, 5);
  assert.match(initial, /ＭＣＣＳ/);
  assert.match(initial, /结构导入/);
  assert.match(initial, /阶段 §b放置/);
  assert.doesNotMatch(initial, /~/);
  assert.match(initial, /剩余 §f00:1[0-9]/);
  assert.match(initial, /已用 §f01:05/);
  assert.doesNotMatch(initial, /[\[\]]/);
  assert.ok(initial.includes(`§b方块 §8${'▏'.repeat(80)} §f0/3`), '80-cell block bar');
  assert.match(initial, /物品 .*§f0\/3/);
  assert.match(initial, /数据 .*§f0\/2/);
  assert.match(initial, /容器 §f0\/1/);
  assert.match(initial, /槽位 §f0\/2/);
  assert.match(initial, /命令 §f0\/3/);
  assert.match(initial, /告示牌 §f0\/1/);
});

test('progress panel: successful work fills all bars and finishes at zero ETA', () => {
  const continued = new ProgressPanel(plan, { startedAt: 1_000_000 });
  const place = plan.phases[0].batches[0];
  panelRecord(continued, place, toResults(place), 1_000);
  const items = plan.phases[1].batches[0];
  panelRecord(continued, items, toResults(items), 1_000);
  continued.recordContainerTask(container, true, 4_000);
  continued.recordSignTask(true, 2_000);
  const final = continued.render('done', 1_070_000);
  assert.match(final, /阶段 §a完成/);
  assert.match(final, /剩余 §a00:00/);
  assert.doesNotMatch(final, /~/);
  assert.match(final, /方块 .*§f3\/3 §a100%/);
  assert.match(final, /物品 .*§f3\/3 §a100%/);
  assert.match(final, /数据 .*§f2\/2 §a100%/);
  assert.match(final, /容器 §f1\/1/);
  assert.match(final, /槽位 §f2\/2/);
  assert.match(final, /命令 §f3\/3/);
  assert.match(final, /告示牌 §f1\/1/);
});

test('progress panel: zero-total rows are omitted', () => {
  const plain = {
    ...plan,
    signs: [],
    consoleContainers: [],
    phases: [{ kind: 'place', batches: [['setblock 0 0 0 minecraft:stone']] }],
    stats: { blocks: 1, fills: 0, setblocks: 1, commands: 1, skippedAir: 0, entities: 0 },
  } as ImportPlan;
  const plainPanel = new ProgressPanel(plain, { startedAt: 0 });
  const plainText = plainPanel.render('place', 1000);
  assert.match(plainText, /方块/);
  assert.doesNotMatch(plainText, /物品/);
  assert.doesNotMatch(plainText, /数据/);
  assert.doesNotMatch(plainText, /容器/);

  const signsOnly = {
    signMode: 'verify',
    signs: [sign],
    consoleContainers: [],
    phases: [],
    commandBlocks: [],
    stats: { blocks: 0, fills: 0, setblocks: 0, commands: 0, skippedAir: 0, entities: 0 },
    degraded: [],
    warnings: [],
  } as ImportPlan;
  const signPanel = new ProgressPanel(signsOnly, { startedAt: 0 });
  const signText = signPanel.render('signs', 1000);
  assert.doesNotMatch(signText, /方块/);
  assert.doesNotMatch(signText, /物品/);
  assert.match(signText, /数据/);
  assert.match(signText, /告示牌 §f0\/1/);
});

test('progress panel duration formatting', () => {
  assert.equal(formatPanelDuration(0), '00:00');
  assert.equal(formatPanelDuration(65_000), '01:05');
  assert.equal(formatPanelDuration(3_665_000), '1:01:05');
});

function toResults(commands: string[]): SendResult[] {
  return commands.map(ok);
}

function panelRecord(panel: ProgressPanel, commands: string[], results: SendResult[], ms: number): void {
  const kind = commands[0]?.startsWith('fill') || commands[0]?.startsWith('setblock') ? 'place' : 'items';
  panel.recordCommandBatch(kind, commands, results, ms);
}


test('progress panel: only command blocks with command text count toward the data bar', () => {
  const cb = (pos: [number, number, number], command: string) => ({
    pos,
    spec: {
      command, mode: 2 as const, needsRedstone: false, conditional: false,
      tickDelay: 0, executeOnFirstTick: false, shouldTrackOutput: true, name: '',
    },
  });
  const commandPlan = {
    signMode: 'write',
    signs: [],
    consoleContainers: [],
    phases: [],
    commandBlocks: [cb([0, 0, 0], 'say content'), cb([1, 0, 0], '   ')],
    stats: { blocks: 2, fills: 0, setblocks: 2, commands: 2, skippedAir: 0, entities: 0 },
    degraded: [],
    warnings: [],
  } as ImportPlan;
  const panel = new ProgressPanel(commandPlan, { startedAt: 0 });
  const initial = panel.render('restore', 1000);
  assert.match(initial, /数据 .*§f0\/1/);
  assert.match(initial, /命令方块 §f0\/1/);
  assert.match(initial, /命令 §f0\/2/);
  panel.recordCommandBlock(false);
  assert.match(panel.render('restore', 2000), /数据 .*§f0\/1/);
  panel.recordCommandBlock(true);
  const done = panel.render('done', 3000);
  assert.match(done, /数据 .*§f1\/1 §a100%/);
  assert.match(done, /命令方块 §f1\/1/);
});
