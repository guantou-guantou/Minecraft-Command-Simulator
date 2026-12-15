import test from 'node:test';
import assert from 'node:assert/strict';
import { bdxToCells, buildBdx, parseBdx, templateCells, type BdxCell } from '../src/bdx/bdx.ts';
import { exportMcstructure, importMcstructure } from '../src/nbt/mcstructure.ts';
import { byte, compound, string } from '../src/nbt/nbt.ts';
import { buildBlockEntityData, buildSignNbt, parseBlockActorData } from '../src/importer/netease/block-entity.ts';
import { planImport } from '../src/importer/plan.ts';
import { importComplete, runPlan } from '../src/importer/runner.ts';
import { NeteaseTransport } from '../src/importer/transport/netease.ts';
import { MockTransport } from '../src/importer/transport/mock.ts';
import type { SignTask } from '../src/importer/nbt/sign.ts';

const at: SignTask['pos'] = [-6, 80, 12];
const task: SignTask = { pos: at, front: 'Hello World\n罐头的指令工具链\n三\n四', back: '', block: { id: 'minecraft:standing_sign', states: {} } };
const cell: BdxCell = { pos: [0,0,0], block: { id: 'minecraft:standing_sign', states: {},
  entityNbt: buildSignNbt([91, 7, 3], task.front, task.back) } };
const write = planImport([cell], [], { at, signMode: 'write' });

test('BDX 与 mcstructure 用粘贴位置，默认写入双面文字，显式 skip 才跳过', () => {
  const bdx = bdxToCells(parseBdx(buildBdx([cell]).content)).cells;
  const mc = templateCells(importMcstructure(exportMcstructure({ size: [1,1,1], blocks: [cell.block], origin: [3,4,5], entities: [] })));
  for (const cells of [bdx, mc]) {
    const p = planImport(cells, [], { at });
    assert.equal(p.signMode, 'write');
    assert.deepEqual(p.signs, [task]);
    assert.deepEqual(p.degraded, []);
    assert.equal(p.phases[0].batches[0][0], 'setblock -6 80 12 minecraft:standing_sign');
    const skip = planImport(cells, [], { at, signMode: 'skip' });
    assert.equal(skip.signs.length, 0);
    assert.equal(skip.degraded.length, 1);
  }
});

test('写入模式优先使用放置写牌，不再走旧的点击后写 56 路径', async () => {
  let placed = 0;
  let clickWrite = 0;
  const transport = Object.assign(new MockTransport(), {
    async syncSign(_task: SignTask, mode: string) {
      if (mode === 'write') clickWrite++;
      return { sent: false, status: 'match' as const, detail: 'old path' };
    },
    async writeSignPlaced(request: SignTask, options?: { tempY?: number }) {
      placed++;
      assert.deepEqual(request, task);
      assert.equal(options?.tempY, 96, '临时工作台放在整个结构上方 16 格');
      return { sent: true, status: 'match' as const, detail: 'placed' };
    },
  });
  const summary = await runPlan(transport, write);
  assert.equal(placed, 1);
  assert.equal(clickWrite, 0);
  assert.equal(summary.signsSent, 1);
  assert.equal(summary.signsMatched, 1);
  assert.equal(importComplete(summary), true);
});

test('旧版 Text、墙牌、背面单独存在、损坏字段、样式丢失分别处理', () => {
  const block = (entityNbt: BdxCell['block']['entityNbt']): BdxCell => ({
    pos: [1,2,3], block: { id: 'minecraft:birch_wall_sign', states: {}, entityNbt },
  });
  const source = (nbt: BdxCell['block']['entityNbt']) => planImport([block(nbt)], [], { at, signMode: 'write' });
  assert.deepEqual(source(compound({ Text: string('旧版') })).signs, [{ pos: [-5,82,15], front: '旧版', back: '', block: { id: 'minecraft:birch_wall_sign', states: {} } }]);
  assert.deepEqual(source(compound({ BackText: compound({ Text: string('背') }) })).signs, [{ pos: [-5,82,15], front: '', back: '背', block: { id: 'minecraft:birch_wall_sign', states: {} } }]);
  const bad = source(compound({ FrontText: compound({ Text: byte(0) }) }));
  assert.equal(bad.signs.length, 0);
  assert.equal(bad.degraded.length, 1);
  assert.equal(source(compound({ IsWaxed: byte(1), Text: string('A') })).degraded.length, 1);
});

test('仅回读混合结构不生成任何放置、清空、容器或命令方块任务', async () => {
  const p = planImport([cell, { pos: [1,0,0], block: { id: 'minecraft:command_block', states: {},
    entityNbt: compound({ Command: string('say hi') }) } }], [], { at, signMode: 'verify', clear: 'box', quietFeedback: true });
  assert.deepEqual(p.phases, []);
  assert.deepEqual(p.commandBlocks, []);
  assert.equal(p.stats.commands, 0);
  const transport = Object.assign(new MockTransport(), { async syncSign(request: SignTask, mode: string) {
    assert.deepEqual(request, task);
    assert.equal(mode, 'verify');
    return { sent: false, status: 'match' as const, detail: 'ok' };
  } });
  const summary = await runPlan(transport, p);
  assert.deepEqual(transport.commands, []);
  assert.equal(importComplete(summary), true);
  assert.equal(summary.signsSent, 0);
  assert.equal(summary.signsMatched, 1);
  assert.throws(() => planImport([], [], { at, signMode: 'verify' }), /没有可核对/);
});

test('拒绝或超时的放置不能修改原告示牌，重连也遵守此规则', async () => {
  for (const outcome of ['rejected','timeout'] as const) {
    const t = Object.assign(new MockTransport({ fallback: outcome }), { async syncSign(): Promise<never> { throw new Error('unexpected'); } });
    const s = await runPlan(t, write);
    const resumed = await runPlan(t, write, { resumeFrom: 1, previous: s });
    for (const r of [s,resumed]) {
      assert.equal(r.signFailures[0].status, 'skipped');
      assert.equal(importComplete(r), false);
    }
  }
});

test('未支持传输与部分回读失败都不能报告完整成功，失败后继续下一块', async () => {
  const s = await runPlan(new MockTransport(), write);
  assert.equal(importComplete(s), false);
  assert.equal(s.signFailures[0].status, 'skipped');
  const plan = planImport([cell, { ...cell, pos: [3,0,0] }], [], { at, signMode: 'write' });
  const t = Object.assign(new MockTransport(), { async syncSign(sign: SignTask) {
    return { sent: true, status: sign.pos[0] === -6 ? 'mismatch' as const : 'match' as const, detail: 'test' };
  } });
  const progress: number[] = [];
  const partial = await runPlan(t, plan, { onProgress: n => progress.push(n) });
  assert.deepEqual(progress, [2,3,4]);
  assert.equal(partial.signsSent, 2);
  assert.equal(partial.signsMatched, 1);
  assert.equal(importComplete(partial), false);
});

// Only the link is fake. Exercise the production inbound decoder, outbound packets and cache.
function localSession(onSend: (packet: Uint8Array, receive: (packet: Uint8Array) => void) => void) {
  const t = new NeteaseTransport({ address: 'local', auth: { kind: 'inline', login: async () => { throw new Error('offline'); } },
    signReadTimeoutMs: 25, signSettleMs: 0 });
  const target = t as unknown as { joined: boolean; link: unknown; onPackets: (p: Uint8Array[]) => void };
  const receive = (p: Uint8Array) => target.onPackets([p]);
  target.joined = true;
  target.link = { send: (p: Uint8Array) => onSend(p, receive), flush: async () => {}, close: () => {} };
  return { t, receive };
}
const packet = (front: string, back: string, pos = at) => buildBlockEntityData(pos, buildSignNbt(pos, front, back));

test('写入正面并清空背面，始终从目标取得编辑数据，保留目标的其他字段', async () => {
  const original = buildSignNbt(at, '旧', '需要清空');
  assert.ok(original.t === 'compound');
  original.v.Other = string('保留');
  let current = buildBlockEntityData(at, original);
  const ids: number[] = [];
  const { t } = localSession((p, receive) => {
    ids.push(p[0]);
    if (p[0] === 30) receive(current);
    else current = p;
  });
  const res = await t.syncSign(task, 'write');
  assert.equal(res.status, 'match');
  assert.equal(res.sent, true);
  assert.deepEqual(ids, [30,56,30]);
  const data = parseBlockActorData(current);
  assert.deepEqual(data.position, at);
  assert.ok(data.value.t === 'compound');
  assert.deepEqual(data.value.v.Other, string('保留'));
  assert.equal((await t.syncSign(task, 'verify')).status, 'match');
  assert.equal((await t.syncSign(task, 'write')).sent, false);
  assert.deepEqual(ids, [30,56,30,30,30]);
});

test('忽略旧缓存、其他位置、写入时的回显，回读超时或旧值须报告', async () => {
  for (const outcome of ['timeout','mismatch'] as const) {
    let clicks = 0;
    const { t, receive } = localSession((p, recv) => {
      if (p[0] === 56) recv(p);
      else {
        recv(packet(task.front, task.back, [1,2,3]));
        if (++clicks === 1 || outcome === 'mismatch') recv(packet('旧', ''));
      }
    });
    receive(packet(task.front, task.back));
    const result = await t.syncSign(task, 'write');
    assert.equal(result.status, outcome);
    assert.equal(result.sent, true);
    if (outcome === 'mismatch') assert.match(result.detail, /正面/);
  }
});

test('未打开、损坏、坐标不对、涂蜡或断线时不发送编辑', async () => {
  const waxed = buildSignNbt(at, '旧', '');
  assert.ok(waxed.t === 'compound');
  waxed.v.IsWaxed = byte(1);
  for (const [status,response] of [
    ['timeout', undefined], ['invalid', packet('a','b').slice(0,-1)],
    ['invalid', buildBlockEntityData(at, buildSignNbt([0,0,0], 'a','b'))],
    ['skipped', buildBlockEntityData(at, waxed)], ['disconnected', Uint8Array.of(5,0)],
  ] as const) {
    const sent: number[] = [];
    const { t } = localSession((p, recv) => { sent.push(p[0]); if (response) recv(response); });
    const r = await t.syncSign(task, 'write');
    assert.equal(r.status, status);
    assert.deepEqual(sent, [30]);
  }
});

test('另一次仅回读会话发现背面不同，不能重写或沿用首次回执', async () => {
  const other = { ...task, front: '', back: '背面' };
  const ids: number[] = [];
  const { t } = localSession((p, receive) => { ids.push(p[0]); receive(packet('', '')); });
  const result = await t.syncSign(other, 'verify');
  assert.equal(result.status, 'mismatch');
  assert.match(result.detail, /背面/);
  assert.equal(result.sent, false);
  assert.deepEqual(ids, [30]);
});

test('其他玩家编辑中的告示牌保持不变，非整数坐标不能写入', async () => {
  const target = buildSignNbt(at, '', '');
  assert.ok(target.t === 'compound');
  target.v.LockedForEditingBy = { t: 'long', v: 42n };
  const ids: number[] = [];
  const { t } = localSession((p, receive) => { ids.push(p[0]); receive(buildBlockEntityData(at, target)); });
  assert.equal((await t.syncSign(task, 'write')).status, 'skipped');
  assert.deepEqual(ids, [30]);
  assert.throws(() => planImport([cell], [], { at: [0.25,1,2], signMode: 'write' }), /整数/);
});

test('双面空白和写入前后不变分别标注，日志不泄露文字', async () => {
  const { t } = localSession((p, recv) => { if (p[0] === 30) recv(packet('', '')); });
  const target = { pos: at, front: '仅测试🔎', back: '' };
  const write = await t.syncSign(target, 'write');
  assert.equal(write.status, 'mismatch');
  assert.match(write.detail, /双面回读均为空/);
  assert.match(write.detail, /正面（目标 4 字符，回读 空，与写入前相同）/);
  assert.doesNotMatch(write.detail, /仅测试|背面/);
  const check = await t.syncSign(target, 'verify');
  assert.equal(check.sent, false);
  assert.match(check.detail, /双面回读均为空/);
  assert.doesNotMatch(check.detail, /写入前/);
});

test('格式、正反面和回读字段的差异只用于诊断，仍按双面原文严格判断', async () => {
  const expected = { pos: at, front: '甲\n乙', back: '丙' };
  for (const [front, back, note] of [
    ['甲\r\n乙', '丙', '仅换行格式不同'],
    ['甲\n乙', '丙\n', '仅首尾空白不同'],
    ['丙', '甲\n乙', '正反面内容对调'],
    ['玩家文字', '丙', 'FilteredText 与目标一致'],
  ]) {
    const nbt = buildSignNbt(at, front, back);
    assert.ok(nbt.t === 'compound' && nbt.v.FrontText.t === 'compound');
    if (front === '玩家文字') nbt.v.FrontText.v.FilteredText = string(expected.front);
    const { t } = localSession((_, recv) => recv(buildBlockEntityData(at, nbt)));
    const result = await t.syncSign(expected, 'verify');
    assert.equal(result.status, 'mismatch');
    assert.ok(result.detail.includes(note), result.detail);
    assert.doesNotMatch(result.detail, /甲|乙|丙|玩家文字/);
  }
});

test('有变化但仍不匹配时保留真实的写前长度，避免将已修改的模板用作基准', async () => {
  let first = true;
  const { t } = localSession((p, recv) => {
    if (p[0] !== 30) return;
    recv(packet(first ? '之前' : '之后的内容', ''));
    first = false;
  });
  const result = await t.syncSign(task, 'write');
  assert.equal(result.status, 'mismatch');
  assert.match(result.detail, /回读 5 字符，写入前 2 字符，内容有变化/);
  assert.doesNotMatch(result.detail, /之前|之后的内容|罐头/);
});
