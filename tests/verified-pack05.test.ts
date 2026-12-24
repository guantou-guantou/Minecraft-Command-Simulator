import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from '../src/language/parser.ts';
import type { Vec3 } from '../src/language/types.ts';
import { cloneTooLarge } from '../src/engine/args.ts';
import { Simulation } from '../src/engine/simulation.ts';
import { gameText } from '../src/ui/gameText.ts';

/**
 * What the game printed for verification/probes/05-blocks.mcsim (3.10.38 on iOS, 2026-12-24). The test plays the redstone blocks
 * as in verified-pack04.test.ts. Not simulated and left out here: the items that `destroy` drops.
 */
const PROGRAM = parse(readFileSync(new URL('../verification/probes/05-blocks.mcsim', import.meta.url), 'utf8'));
const SIDES: Vec3[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

function run(chain: string): { tick: number; text: string }[] {
  const sim = new Simulation(PROGRAM);
  const world = sim.world;
  const signals: { tick: number; pos: Vec3; on: boolean }[] = [];
  const set = world.setBlockData.bind(world);
  const powers = (id: string) => id.endsWith('redstone_block');
  world.setBlockData = ((pos: Vec3, data, dim) => {
    const was = powers(world.getBlock(pos));
    set(pos, data, dim);
    if (powers(data.id) === was) return;
    for (const d of SIDES) {
      const next = pos.map((v, i) => v + d[i]) as Vec3;
      if (world.getBlock(next).endsWith('command_block')) signals.push({ tick: sim.tick + 2, pos: next, on: !was });
    }
  }) as typeof world.setBlockData;
  sim.activate(chain);
  for (let i = 0; i < 130; i++) {
    for (const s of signals.filter((x) => x.tick === sim.tick)) (s.on ? sim.activateAt(s.pos) : sim.deactivateAt(s.pos));
    sim.advance(1);
  }
  return sim.events.flatMap((e) => (e.type === 'chat' && !e.block ? [{ tick: e.tick, text: gameText(e.text, 'zh').replace(/\u00a7./g, '') }] : []));
}

/** One line per test: `+` succeeded, `-` failed, the number of the receipt, and what the checks after it found. */
function results(chain: string): Record<string, string> {
  const out: Record<string, string> = {};
  let id = '';
  let count = '';
  for (const { text } of run(chain)) {
    const receipt = /^\[!: 已(?:填充|复制)(\d+)个方块\]$/.exec(text);
    const m = /^([A-D]\d\d) (.*)$/.exec(text);
    if (receipt) count = receipt[1];
    else if (m && m[1] !== id) {
      id = m[1];
      count = '';
      out[id] = '-';
    } else if (m && m[2] === '成功') out[id] = `+${count}`;
    else if (m) out[id] += ` ${m[2]}`;
  }
  return out;
}

test('group A: setblock fails on the same block, except with destroy; states that are not written get their default', () => {
  assert.deepEqual(results('setblock'), {
    A01: '-', A02: '+', A03: '-', A04: '+', A05: '+ 变成竖放 y', A06: '+', A07: '+', A08: '-', A09: '+', A10: '-', A11: '-', A12: '-',
  });
  assert.ok(!run('setblock').some((l) => l.text.includes('方块已放置')), 'a command block prints no receipt for setblock');
});

test('group B: fill counts the blocks that changed, destroy counts every block', () => {
  assert.deepEqual(results('fill'), {
    B01: '+27', B02: '-', B03: '+26', B04: '+1 中心是空气', B05: '-', B06: '+27 中心是空气', B07: '+26 中心还是石头', B08: '+26 中心还是石头', B09: '-',
    B10: '+27', B11: '+1', B12: '-', B13: '+3', B14: '+1', B15: '-', B16: '-', B17: '+27', B18: '+9',
  });
});

test('group C: clone counts air and equal blocks, and only force may overlap', () => {
  assert.deepEqual(results('clone'), {
    C01: '+3', C02: '+3', C03: '+2 中间还是泥土', C04: '+1 第三格还是泥土', C05: '+3', C06: '+3 来源变成空气', C07: '+2 来源变成空气 中间还是泥土', C08: '-',
    C09: '+3 第二格是石头 第三格是空气 第四格是金块', C10: '-', C11: '+3', C12: '-', C13: '+3 第一格是石头', C14: '-', C15: '+3', C16: '+3',
  });
});

test('group D: switching command blocks succeeds unless nothing changes', () => {
  const got = results('switch');
  assert.equal(Object.keys(got).length, 13);
  for (const [id, v] of Object.entries(got)) assert.equal(v, id === 'D06' ? '-' : id === 'D09' ? '+1' : '+', id);
});

test('group D: the settings of the switched blocks, as the block window showed them', () => {
  const sim = new Simulation(PROGRAM);
  sim.activate('switch');
  sim.advance(20);
  const start = PROGRAM.chains.find((c) => c.name === 'D01')!.nodes[0].pos!;
  const got = Array.from({ length: 13 }, (_, i) => {
    const b = sim.world.getBlockData([start[0] + (i % 7) * 2, 1, start[2] + Math.floor(i / 7) * 4 + 2]);
    const kind = b.id.replace(/^minecraft:|_?command_block$/g, '') || 'impulse';
    return `${kind} ${b.states.conditional_bit === true} ${b.cb ? `${b.cb.power} ${b.cb.delay} ${!!b.cb.command}` : 'new'}`;
  });
  assert.deepEqual(got, [
    'chain false needs_redstone 7 true', 'repeating false always_on 7 true', 'impulse false always_on 7 true', 'chain false needs_redstone 7 true',
    'impulse true always_on 7 true', 'chain false needs_redstone 7 true', 'impulse false always_on 7 true', 'chain false new', 'chain false always_on 7 true',
    'chain false always_on 7 true', 'impulse false new', 'chain false new', 'repeating false new',
  ]);
});

test('placing the same container fails but empties it, with setblock and with fill', () => {
  for (const cmd of ['/setblock 3 10 3 chest', '/fill 3 10 3 3 10 3 chest']) {
    const sim = new Simulation(parse(''));
    sim.runCommand('/setblock 3 10 3 chest', null, [0, 0, 0]);
    assert.ok(sim.runCommand('/replaceitem block 3 10 3 slot.container 0 diamond 5', null, [0, 0, 0]));
    assert.equal(Object.keys(sim.world.getBlockData([3, 10, 3]).items ?? {}).length, 1);
    assert.equal(sim.runCommand(cmd, null, [0, 0, 0]), false, cmd);
    const b = sim.world.getBlockData([3, 10, 3]);
    assert.deepEqual([b.id, Object.keys(b.items ?? {}).length], ['minecraft:chest', 0], cmd);
  }
});

test('group E: cloned always active blocks start one tick later, switched ones do not start', () => {
  const rounds: Record<string, number[]>[] = [];
  let start = 0;
  for (const { tick, text } of run('place')) {
    if (text.startsWith('E 第')) {
      rounds.push({});
      start = tick;
    }
    const m = /已为(E\d\d)添加/.exec(text);
    if (m) (rounds.at(-1)![m[1]] ??= []).push(tick - start);
  }
  assert.deepEqual(rounds, [
    { E01: [1, 2, 3], E02: [1, 2, 3], E03: [1, 6, 11], E04: [5, 10, 15], E05: [1], E06: [5] },
    {},
    { E05: [1], E06: [5] },
    {},
  ]);
});

test('group F: a ring that clone writes again runs the wanted number of times in one tick', () => {
  const out = run('ring');
  assert.deepEqual(out.filter((l) => / 共 /.test(l.text)).map((l) => l.text), ['F01 共 5 轮，填充方块 5 次', 'F02 共 2 轮，填充方块 4 次', 'F03 共 5 轮，填充方块 10 次']);
  for (const id of ['F01', 'F02', 'F03']) assert.equal(new Set(out.filter((l) => l.text.includes(`已为${id}添加`)).map((l) => l.tick)).size, 1, id);
});

test('typed in the chat: receipts and errors', () => {
  const sim = new Simulation(parse(''));
  const say = (cmd: string) => {
    const from = sim.events.length;
    sim.runCommand(cmd, null, [0, 0, 0]);
    return sim.events.slice(from).flatMap((e) => (e.type === 'chat' ? [gameText(e.text, 'zh')] : [])).join('|');
  };
  const game: [string, string][] = [
    ['/setblock 3 10 3 stone', '方块已放置'],
    ['/setblock 3 10 3 stone', '该方块无法放置'],
    ['/setblock 3 10 3 gold_block keep', '该方块无法放置'],
    ['/setblock 3 400 3 stone', '该方块无法放置'],
    ['/fill 3 10 3 3 10 3 stone', '已填充0个方块'],
    ['/fill 3 10 3 5 10 3 gold_block replace dirt', '已填充0个方块'],
    ['/fill 3 400 3 3 401 3 stone', '无法在世界外放置方块'],
    ['/fill 0 20 0 31 51 31 air', '已填充0个方块'],
    ['/fill 0 20 0 31 52 31 air', '指定区域的方块太多（33792 > 32768）'],
    ['/clone 3 10 3 3 10 3 5 10 3', '已复制1个方块'],
    ['/clone 3 10 3 3 10 3 5 10 3', '已复制1个方块'],
    ['/clone 3 10 3 4 10 3 4 10 3', '源区域与目标区域不能重叠'],
    ['/clone 3 12 3 5 12 3 3 14 3 masked', '未复制任何方块'],
    ['/clone 3 10 3 3 10 3 3 400 3', '无法访问世界外的方块'],
    ['/clone 0 20 0 31 52 31 0 60 0', '已复制33792个方块'],
    ['/fill 3 10 3 5 10 3 air', '已填充2个方块'],
    ['/setblock 3 10 3 air destroy', '方块已放置'],
  ];
  for (const [cmd, want] of game) assert.equal(say(cmd), want, cmd);
});

test('the limit of clone (from the wiki and MCPE-183836, not measured on the NetEase version)', () => {
  assert.equal(cloneTooLarge([32, 321, 64]), false); // 657408 blocks: the report says the game clones them
  assert.equal(cloneTooLarge([655361, 2, 2]), false);
  assert.equal(cloneTooLarge([655362, 2, 2]), true);
  const sim = new Simulation(parse(''));
  assert.equal(sim.runCommand('/clone 0 0 0 99 99 99 0 150 0', null, [0, 0, 0]), false);
  assert.ok(sim.events.some((e) => e.type === 'chat' && e.text === 'Too many blocks in the specified area (1000000 > 655360)'));
});

test('a setblock that fails does not stop the other branches of an execute', () => {
  const sim = new Simulation(parse('a = ent(type=pig, pos=(0.0, 0, 0.0))\nb = ent(type=pig, pos=(4.0, 0, 0.0))\nblock(type=stone, pos=(0, 0, 0))'));
  assert.ok(sim.runCommand('/execute as @e[type=pig] at @s run setblock ~ ~ ~ stone', null, [0, 0, 0]));
  assert.equal(sim.world.getBlock([4, 0, 0]), 'minecraft:stone');
});

test('a repeating block that clones itself runs once per tick', () => {
  const sim = new Simulation(parse('chain r(pos=(0, 0, 0), facing=east):\n    cb(mode=rep, power=always_on)\n    /clone ~ ~ ~ ~ ~ ~ ~ ~ ~ replace force'));
  sim.advance(10);
  assert.equal(sim.events.filter((e) => e.type === 'chat' && e.text.includes('blocks cloned')).length, 10);
});
