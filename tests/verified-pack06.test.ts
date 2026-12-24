import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from '../src/language/parser.ts';
import { Simulation } from '../src/engine/simulation.ts';
import { exportMcstructure, importMcstructure } from '../src/nbt/mcstructure.ts';
import { gameText } from '../src/ui/gameText.ts';

/**
 * What the game printed for verification/probes/06-structure.mcsim and 06b-structure.mcsim (3.10.39 on iOS, 2026-12-24).
 * Left out: the `direction` spelling of a door's state (the game knows both names) and the order of blocks that start in the same tick.
 */
const load = (name: string) => parse(readFileSync(new URL(`../verification/probes/${name}.mcsim`, import.meta.url), 'utf8'));
const PACK = load('06-structure');
const PACK_B = load('06b-structure');

type Line = { tick: number; text: string };
const chat = (sim: Simulation, from = 0): Line[] =>
  sim.events.slice(from).flatMap((e) => (e.type === 'chat' && !e.block ? [{ tick: e.tick, text: gameText(e.text, 'zh').replace(/\u00a7./g, '') }] : []));

/** The chat of one group without its first and last line and the receipts of the game rule. */
function run(program: typeof PACK, chain: string, ticks = 200): Line[] {
  const sim = new Simulation(program);
  sim.advance(5);
  sim.activate(chain);
  sim.advance(ticks);
  return chat(sim).filter((l) => !/commandblockoutput|====/.test(l.text));
}
const texts = (lines: Line[]) => lines.map((l) => l.text);
const saved = (n: string) => `[!: 已保存名为mystructure:vp6_${n}的结构]`;
const loaded = (n: string) => `[!: 已加载名为vp6_${n}的结构]`;
const three = (id: string, middle = '空气') => [`${id} 第一格是石头`, `${id} 第二格是${middle}`, `${id} 第三格是金块`];

test('pack 06 A: receipts and results of save, load and delete', () => {
  assert.deepEqual(texts(run(PACK, 'saveload')), [
    'A01 保存石头、空气、金块', saved('a'), 'A01 成功',
    'A02 同名再保存一次', saved('a'), 'A02 成功',
    'A03 载入到空气里', loaded('a'), 'A03 成功', ...three('A03'),
    'A04 原样再载入一次', loaded('a'), 'A04 成功',
    'A05 载入到泥土上，中间是空气', loaded('air'), 'A05 成功', ...three('A05'),
    'A06 载入到泥土上，中间是结构空位', loaded('void'), 'A06 成功', ...three('A06', '泥土'),
    'A07 保存时不含方块', saved('nob'), 'A07 成功', loaded('nob'), 'A07 载入成功', 'A07 第一格还是泥土',
    'A08 载入时不含方块', loaded('air'), 'A08 成功', 'A08 第一格还是泥土',
    'A09 载入装着 5 个钻石的箱子', loaded('chest'), 'A09 成功',
    'A10 载入不存在的结构',
    'A11 名字写全 mystructure:', '[!: 已加载名为mystructure:vp6_a的结构]', 'A11 成功', ...three('A11'),
    'A12 起点终点反着保存', saved('rev'), 'A12 成功', loaded('rev'), 'A12 载入成功', ...three('A12'),
    'A13 删除结构', '[!: 已删除结构mystructure:vp6_rev。]', 'A13 成功',
    'A14 再删除一次',
    'A15 完整度 0，载入到泥土上', loaded('air'), 'A15 成功', 'A15 第二格是泥土',
    'A16 完整度 100，载入到泥土上', loaded('air'), 'A16 成功', ...three('A16'),
    'A17 三格空气，载入到空气里', saved('empty'), 'A17 成功', loaded('empty'), 'A17 载入成功',
  ]);
});

test('pack 06 B: mirror x swaps north and south, mirror z east and west, and the mirror comes before the rotation', () => {
  const lines = texts(run(PACK, 'turn')).filter((l) => /在/.test(l));
  const want: Record<string, [string, string]> = {
    B01: ['西北', '西南'], B02: ['东北', '西北'], B03: ['东南', '东北'], B04: ['西南', '东南'], B05: ['西南', '西北'],
    B06: ['东北', '东南'], B07: ['东南', '东北'], B08: ['西北', '东北'], B09: ['东南', '西南'],
  };
  assert.deepEqual(lines, Object.entries(want).flatMap(([id, [gold, diamond]]) => [`${id} 金块在${gold}`, `${id} 钻石块在${diamond}`]));
});

test('pack 06 C and 06b K: the states of turned and mirrored blocks', () => {
  const kinds = ['命令方块', '楼梯', '原木', '告示牌', '活板门', '熔炉', '铁轨'];
  const want: Record<string, string[]> = {
    C1: ['南', '2', 'z', '5', '2', '南', '1'], C2: ['西', '1', 'x', '9', '1', '西', '0'],
    C3: ['东', '0', 'x', '7', '0', '东', '0'], C4: ['西', '1', 'x', '15', '1', '西', '0'],
  };
  const c = texts(run(PACK, 'states')).filter((l) => /^C\d (?!镜像|\d)/.test(l));
  assert.deepEqual(c, Object.entries(want).flatMap(([id, v]) => v.map((x, i) => `${id} ${kinds[i]} ${x}`)));
  const k = texts(run(PACK_B, 'states')).filter((l) => /可可果|轨|门/.test(l));
  assert.deepEqual(k, [
    'K0 可可果 0', 'K0 弯轨 6', 'K0 上坡轨 2',
    'K1 可可果 1', 'K1 弯轨 7', 'K1 上坡轨 5', 'K1 门 铰链 true',
    'K2 可可果 2', 'K2 弯轨 8', 'K2 上坡轨 3',
    'K3 可可果 2', 'K3 弯轨 9', 'K3 上坡轨 2', 'K3 门 cardinal 西',
    'K4 可可果 0', 'K4 弯轨 7', 'K4 上坡轨 3', 'K4 门 cardinal 东',
  ]);
});

test('pack 06 D and 06b J: position and yaw of saved entities', () => {
  const d = texts(run(PACK, 'entities')).filter((l) => /数量|位置|面朝|还在/.test(l));
  assert.deepEqual(d, [
    'D 每处的盔甲架数量（D09 载入了两次）：D01=1 D02=0 D03=0 D04=1 D05=1 D06=1 D07=1 D08=1 D09=2 ',
    'D01 位置在西北角', 'D01 面朝西（90）', 'D04 位置在东北角', 'D04 面朝北（-180）', 'D05 位置在东南角', 'D05 面朝东（-90）',
    'D06 位置在西南角', 'D06 面朝东（-90）', 'D07 位置在东北角', 'D07 面朝西（90）', 'D01 标签还在', 'D01 名字还在',
  ]);
  const j = texts(run(PACK_B, 'yaw')).filter((l) => /偏航/.test(l));
  assert.deepEqual(j, [30, -30, 150, -150, 120, 60, -120].map((v, i) => `J0${i + 1} 偏航 ${v}`));
});

/** The ticks between each `游戏时间` line of a tested block and the load (the first such line). */
function runTimes(lines: Line[]): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  let zero = 0;
  let id = '';
  for (const { text } of lines) {
    const added = /已为(\w+)添加/.exec(text);
    const time = /游戏时间为(\d+)/.exec(text);
    if (added) id = added[1];
    else if (time && id) {
      (out[id] ??= []).push(Number(time[1]) - zero);
      id = '';
    } else if (time) zero = Number(time[1]);
  }
  return out;
}

test('pack 06b N: a structure keeps the runs that were waiting, next to the fresh start of an always active block', () => {
  assert.deepEqual(runTimes(run(PACK_B, 'pending')), { N01: [25, 40, 65, 80], N02: [10, 40, 50, 80], N03: [25, 40], N04: [26] });
});

test('pack 06 E: always active blocks start after a load', () => {
  // E03 and E04 also have a line of stored runs; its phase depends on when the button was pressed (3 and 1 in the game).
  const t = runTimes(run(PACK, 'start'));
  assert.deepEqual([t.E01, t.E02, t.E05, t.E06], [[1, 2, 3], [1, 2, 3], [1, 1], [5, 5]]);
  assert.ok(t.E03.includes(1) && t.E04.includes(5));
});

test('pack 06 F and 06b L: the animation', () => {
  const f = texts(run(PACK, 'animate')).filter((l) => /刻/.test(l));
  const counts = [[1, 0], [11, 1], [21, 2], [31, 3], [39, 4], [43, 5], [60, 5]];
  assert.deepEqual(f, ['F01', 'F02'].flatMap((id) => counts.map(([t, n]) => `${id} 第 ${t} 刻：${n} 格`)));
  // The chain that counts ran before the loading chain in the game and runs after it here (the open order of chains in one tick), so it counts one more.
  const l = texts(run(PACK_B, 'animate', 230)).map((s) => s.replace(/=(\d+)/g, (_, n) => `=${Number(n) - 1}`));
  assert.deepEqual(l, [
    'L 基准：第 1 刻放下',
    'L1 逐格 8 秒：西北下=20 西南下=40 西北上=100 西南上=120 ', 'L1 逐格 8 秒：东北下=60 东南下=80 东北上=140 东南上=160 ',
    'L2 中间是空气，5 秒：第1格=20 第2格=40 第4格=80 第5格=100 ', 'L3 中间是结构空位，5 秒：第1格=20 第2格=40 第4格=80 第5格=100 ',
    'L4 上面站着盔甲架，6 秒：第1格=20 第2格=40 第3格=60 盔甲架=120',
    'L5 逐层 2 秒：西北下=20 西南下=20 西北上=40 西南上=40 ', 'L5 逐层 2 秒：东北下=20 东南下=20 东北上=40 东南上=40 ',
  ]);
});

test('pack 06 G: the same seed drops the same blocks, no seed differs', () => {
  const g = texts(run(PACK, 'integrity'));
  assert.ok(g.includes('G01 和 G02 完全相同'));
  assert.ok(!g.includes('G01 和 G03 完全相同') && !g.includes('G04 和 G05 完全相同'));
});

test('pack 06b M: the height of the world and names that do not exist', () => {
  assert.deepEqual(texts(run(PACK_B, 'limits')), [
    'M01 2 格高，载入到 y=318', loaded('two'), 'M01 成功', 'M02 2 格高，载入到 y=319（上面一格超出）',
    'M03 1 格高，载入到 y=319', loaded('one'), 'M03 成功', 'M04 1 格高，载入到 y=320', 'M05 1 格高，载入到 y=-65',
    'M06 保存 y=400 的一格', saved('high'), 'M06 成功', 'M07 把它载入到石头上', loaded('high'), 'M07 成功', 'M07 变成空气',
    'M08 载入不存在的 vp6_ghost', 'M09 删除 vp6_ghost', '[!: 已删除结构mystructure:vp6_ghost。]', 'M09 成功', 'M10 再删除一次 vp6_ghost', 'M11 删除从没载入过的 vp6_nope',
  ]);
});

test('pack 06 H: structure commands typed in the chat', () => {
  const sim = new Simulation(parse('region(from=(-1, -64, -1), to=(70, 319, 10))\np = ent(type=player, pos=(8, 10, 8), name=我)\nblock(type=stone, pos=(3, 10, 3))'));
  const say = (cmd: string): [boolean, string] => {
    const from = sim.events.length;
    return [sim.runCommand(cmd, sim.world.entities[0], [8, 10, 8]), texts(chat(sim, from)).join(' / ')];
  };
  const missing = (n: string) => `找不到结构mystructure:${n}。请确保名称填写正确后重试。`;
  assert.deepEqual(say('/structure save vp6_chat 3 10 3 3 10 3'), [true, '已保存名为mystructure:vp6_chat的结构']);
  assert.deepEqual(say('/structure load vp6_chat 5 10 3'), [true, '已加载名为vp6_chat的结构']);
  assert.deepEqual(say('/structure delete vp6_none'), [false, missing('vp6_none')]);
  assert.deepEqual(say('/structure load vp6_none 5 10 3'), [false, missing('vp6_none')]);
  assert.deepEqual(say('/structure delete vp6_none'), [true, '已删除结构mystructure:vp6_none。']);
  assert.deepEqual(say('/structure load vp6_chat 5 10 3 0_degrees none true true false 101'), [false, '完整性必须在0到100之间取值']);
  assert.deepEqual(say('/structure save vp6_big 0 10 0 64 10 0'), [false, '结构的大小不能大于（64，384，64），此结构为（65，1，1）']);
  assert.equal(say('/structure save vp6_big 0 10 0 63 10 0')[0], true);
  assert.deepEqual(say('/structure load vp6_chat 3 400 3'), [false, '无法在世界外放置方块。请尝试为<to: x y z>中的Y输入小于319的数值。']);
  assert.deepEqual(say('/structure load vp6_chat 3 -65 3'), [false, '无法在世界外放置方块。请尝试为<to: x y z>中的Y输入大于-64的数值。']);
  assert.equal(say('/structure save vp6_mode 3 10 3 3 10 3 memory')[0], true);
  assert.equal(say('/structure save vp6_mode 3 10 3 3 10 3 memory true')[0], false);
  assert.deepEqual(say('/structure save "vp6 名字" 3 10 3 3 10 3'), [true, '已保存名为mystructure:vp6 名字的结构']);
  assert.deepEqual(say('/structure load "vp6 名字" 7 10 3'), [true, '已加载名为vp6 名字的结构']);
});

test('a structure file keeps the waiting runs of command blocks', () => {
  const sim = new Simulation(parse('region(from=(0, 0, 0), to=(10, 10, 10))\nchain a(pos=(1, 1, 1), facing=east):\n    cb(mode=rep, power=always_on, delay=20, first_tick=false)\n    /say hi'));
  sim.advance(5);
  sim.runCommand('/structure save a 0 1 1 1 1 1', null, [0, 0, 0]);
  const tpl = sim.library.get('mystructure:a')!;
  assert.equal(tpl.waiting?.length, 1);
  assert.equal(tpl.waiting![0].cell, 1);
  assert.deepEqual(importMcstructure(exportMcstructure(tpl)).waiting, tpl.waiting);
});
