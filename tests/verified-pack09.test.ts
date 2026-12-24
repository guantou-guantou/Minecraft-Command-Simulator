import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from '../src/language/parser.ts';
import { Simulation } from '../src/engine/simulation.ts';
import { gameText } from '../src/ui/gameText.ts';

/**
 * What the game printed for verification/probes/09-open.mcsim (3.10.39 on iOS, 2026-12-24). Left out: group D, whose order the
 * simulator does not reproduce from five blocks on (see the results in 09-open.md), and the item that drops in E.
 */
const PACK = parse(readFileSync(new URL('../verification/probes/09-open.mcsim', import.meta.url), 'utf8'));
const chat = (sim: Simulation, from = 0) => sim.events.slice(from).flatMap((e) => (e.type === 'chat' && !e.block ? [gameText(e.text, 'zh').replace(/\u00a7./g, '')] : []));

function run(chain: string): string[] {
  const sim = new Simulation(PACK);
  sim.advance(3);
  sim.activate(chain);
  sim.advance(190);
  return chat(sim).filter((t) => !/commandblockoutput|====/.test(t));
}

test('pack 09 A: scoreboard', () => {
  const lines = run('score').map((t) => t.replace(/玩家-\d+的/, '玩家#的').replace(/\[vp_n\]设定为\d+/, '[vp_n]设定为N'));
  assert.deepEqual(lines, [
    'A01 2147483637 依次加 5、100、3，中间一个会溢出', 'A01 现在是 2147483642（…42 停止，…45 跳过，…37 全部不算）',
    'A02 三个目标 5、100、3，test 1 到 10', '[!: 分数5在1到10范围内]', '[!: 分数3在1到10范围内]', 'A02 成功',
    'A03 players list 的顺序（按 c、a、b 建立）', '[!: 正在为w显示3个追踪记分项:]', '[!: - vp_b:3(vp_b)]', '[!: - vp_a:2(vp_a)]', '[!: - vp_c:1(vp_c)]', 'A03 成功',
    'A04 random 成功的回执', '[!: 将w的[vp_n]设定为N]', 'A04 成功', 'A05 reset 不写记分项', '[!: 已重置玩家w的分数]', 'A05 成功',
    'A06 三个目标 remove', '[!: 已为3个实体从[vp_n]中移除1]', 'A06 成功',
    'A07 三个目标 reset', '[!: 已重置玩家#的vp_n分数]', '[!: 已重置玩家#的vp_n分数]', '[!: 已重置玩家#的vp_n分数]', 'A07 成功',
    'A08 scores 里写超大的数', 'A08 1..9 成立',
  ]);
});

test('pack 09 B: rotations and collision boxes', () => {
  assert.deepEqual(run('collide'), [
    'B01 tp 写偏航 -60', 'B01 偏航 -60', 'B02 summon 写偏航 -60', 'B02 偏航 -60', 'B03 照 B01 的朝向传送', 'B03 偏航 -60', 'B04 照 B02 的朝向传送', 'B04 偏航 -60',
    'B05 tp 写偏航 45', 'B05 偏航 45', 'B06 anchored eyes 加 facing 坐标（和脚一样高）', 'B06 俯仰约 42',
    // The pack holds what the simulator did before: these three did not block in the game.
    'B16 不同：梯子，游戏里 tp 成功', 'B17 不同：雪片，游戏里 tp 成功', 'B33 不同：脚手架，游戏里 tp 成功', 'B 碰撞箱 24 种，和模拟器一致 21 种',
  ]);
});

test('pack 09 C: animations of turned structures, filters, keep and chests', () => {
  assert.deepEqual(run('blocks'), [
    'C01 不转，第几个出现：西北=1 西南=2 东北=3 东南=4 ', 'C02 转 90 度，第几个出现：西北=2 西南=4 东北=1 东南=3 ',
    'C03 转 180 度，第几个出现：西北=4 西南=3 东北=2 东南=1 ', 'C04 镜像 x，第几个出现：西北=2 西南=1 东北=4 东南=3 ',
    'C05 clone 过滤只写朝向，来源是有条件的命令方块', 'C06 fill 用 destroy 拿空气填空气', 'C07 相同的箱子，setblock keep', 'C08 接着往第 0 格 keep 放泥土（成功说明被清空了）',
    'C09 先放东边的箱子：第 0 格在西边（成功表示不在西边）', '[!: 已用泥土个1替换了slot.container的第0个槽位]', 'C09 成功', 'C10 第 0 格在东边（成功表示不在东边）',
    'C11 三个箱子一排，西边的第 27 格', '[!: 已用石头个1替换了slot.container的第27个槽位]', 'C11 成功',
    'C12 三个箱子一排，中间的第 27 格', '[!: 已用石头个1替换了slot.container的第27个槽位]', 'C12 成功', 'C13 三个箱子一排，东边的第 27 格',
  ]);
});

test('pack 09: a condition typed in the chat that does not hold', () => {
  const sim = new Simulation(parse('p = ent(type=player, pos=(0, 1, 0), name=我)'));
  const say = (cmd: string) => {
    const from = sim.events.length;
    sim.runCommand(cmd, sim.world.entities[0], [0, 1, 0]);
    return chat(sim, from);
  };
  assert.deepEqual(say('/execute if block ~ ~ ~ bedrock'), ['执行子命令if block测试失败。']);
  assert.deepEqual(say('/execute unless entity @s'), ['执行子命令unless entity测试失败。']);
  assert.deepEqual(say('/execute if block ~ ~ ~ bedrock run say 1'), ['执行子命令if block测试失败。']);
  assert.deepEqual(say('/structure load vp9_none ~ ~ ~'), ['找不到结构mystructure:vp9_none。请确保名称填写正确后重试。']);
});
