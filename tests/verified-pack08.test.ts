import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from '../src/language/parser.ts';
import { Simulation } from '../src/engine/simulation.ts';
import { gameText } from '../src/ui/gameText.ts';

/**
 * What the game printed for verification/probes/08-pc.mcsim (Windows, 2026-12-24). The pack judges itself and prints what differs from
 * its expectations; the expectation of B24 was wrong, so the game reports it, and so must the simulator.
 */
const PACK = parse(readFileSync(new URL('../verification/probes/08-pc.mcsim', import.meta.url), 'utf8'));

function run(chain: string): string[] {
  const sim = new Simulation(PACK);
  sim.advance(3);
  sim.activate(chain);
  sim.advance(190);
  return sim.events.flatMap((e) => (e.type === 'chat' && !e.block ? [gameText(e.text, 'zh').replace(/\u00a7./g, '')] : [])).filter((t) => !/commandblockoutput|====/.test(t));
}

test('pack 08 A and B: the rules of packs 01 to 07', () => {
  assert.deepEqual(run('select'), ['A 组 21 项，和手机端一致 21 项']);
  assert.deepEqual(run('world'), ['B24 不同：hasitem 写 data=-1 不匹配', 'B 组 33 项，和手机端一致 32 项']);
});

test('pack 08 C: timing', () => {
  const lines = run('timing');
  assert.equal(lines.at(-1), 'C 组 5 项，和手机端一致 5 项');
  const times: Record<string, number[]> = {};
  let zero = 0;
  let id = '';
  for (const text of lines) {
    const time = /游戏时间为(\d+)/.exec(text);
    const added = /已为(T\d)添加/.exec(text);
    if (added) id = added[1];
    else if (time && id) {
      (times[id] ??= []).push(Number(time[1]) - zero);
      id = '';
    } else if (time) zero = Number(time[1]);
  }
  assert.deepEqual(times, { T1: [1, 2, 3], T2: [1, 6, 11], T3: [5, 10, 15], T4: [5], T5: [25, 40, 65] });
});

test('pack 08 D: receipts', () => {
  assert.deepEqual(run('receipts'), [
    '[!: 已为vp8添加了标签“vp8t”]', '[!: 已将vp8传送至4.50, 1.00, 48.50]', '[!: 已填充2个方块]', '[!: 已复制2个方块]',
    '[!: 已保存名为mystructure:vp8_msg的结构]', '[!: 已加载名为vp8_msg的结构]', '[!: 已删除结构mystructure:vp8_msg。]',
    '[!: 已用钻石个5替换了vp8的slot.weapon.mainhand的第0个槽位]', '[!: 已用钻石剑个1替换了vp8的slot.weapon.mainhand的第0个槽位]', '[!: 已将魔咒应用于vp8的物品上]',
    '[!: 将v的[vp_n]设定为3]', '[!: 已为v添加4到[vp_n](现在为7)]', '[!: 移除了 vp8]', '命令方块的 say', '命令方块的 tellraw',
  ]);
});

test('data values: give takes 0 to 32767, replaceitem takes any number (typed in the chat, 2026-12-24)', () => {
  const sim = new Simulation(parse('p = ent(type=player, pos=(0, 1, 0), name=我)'));
  const player = sim.world.entities[0];
  const say = (cmd: string): [boolean, string] => {
    const from = sim.events.length;
    const ok = sim.runCommand(cmd, player, [0, 1, 0]);
    return [ok, sim.events.slice(from).flatMap((e) => (e.type === 'chat' ? [gameText(e.text, 'zh')] : [])).join(' / ')];
  };
  assert.deepEqual(say('/give @s diamond 1 32768'), [false, '你输入的数字(32768)太大了，至多为32767']);
  assert.deepEqual(say('/give @s diamond 1 -1'), [false, '你输入的数字(-1)太小了，至少为0']);
  assert.deepEqual(player.items, {});
  assert.equal(say('/give @s diamond 1 32767')[0], true);
  say('/clear @s');
  const matches = (data: number) => sim.runCommand(`/testfor @s[hasitem={item=diamond,data=${data}}]`, player, [0, 1, 0]);
  for (const stored of [32768, 65541, -1, -7, 0]) {
    assert.deepEqual(say(`/replaceitem entity @s slot.hotbar 0 diamond 1 ${stored}`), [true, '已用钻石个1替换了我的slot.hotbar的第0个槽位'], String(stored));
    for (const data of [stored, 0, -1, -2, -99]) assert.equal(matches(data), true, `${stored} by ${data}`);
    for (const data of [2, 5]) assert.equal(matches(data), false, `${stored} by ${data}`);
  }
});

test('pack 08, the retest: a negative data value in hasitem counts as 0', () => {
  const sim = new Simulation(parse('p = ent(type=player, pos=(0, 1, 0), name=我)'));
  const say = (cmd: string) => {
    const from = sim.events.length;
    sim.runCommand(cmd, sim.world.entities[0], [0, 1, 0]);
    return sim.events.slice(from).flatMap((e) => (e.type === 'chat' ? [gameText(e.text, 'zh')] : []));
  };
  const find = (data: number) => say(`/testfor @s[hasitem={item=diamond_sword,data=${data}}]`);
  say('/give @s diamond_sword 1 0');
  assert.deepEqual([find(-1), find(-2)], [['发现我'], ['发现我']]);
  say('/clear @s diamond_sword');
  say('/give @s diamond_sword 1 100');
  assert.deepEqual(find(-1), ['没有与选择器匹配的目标']);
});
