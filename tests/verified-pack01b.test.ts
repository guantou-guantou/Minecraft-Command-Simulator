import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from '../src/language/parser.ts';
import { Simulation } from '../src/engine/simulation.ts';
import { isSingleSelector } from '../src/engine/selector.ts';
import { gameText } from '../src/ui/gameText.ts';

/** What the game printed for verification/probes/01b-measure.mcsim (3.10.38.303811 on iOS, 2026-12-22). */
const PROGRAM = parse(readFileSync(new URL('../verification/probes/01b-measure.mcsim', import.meta.url), 'utf8'));
const zh = (s: string) => s.replace(/Armor Stand/g, '盔甲架').replace(/Minecart/g, '矿车');

function chat(sim: Simulation, chain: string, ticks = 1): string[] {
  const from = sim.events.length;
  sim.activate(chain);
  sim.advance(ticks);
  return sim.events.slice(from).flatMap((e) => {
    if (e.type !== 'chat' || e.block) return [];
    return [e.kind === 'say' ? zh((e.sender === null ? '' : `[${e.sender}] `) + e.text) : gameText(e.text, 'zh').replace(/\u00a7./g, '')];
  });
}
const has = (out: string[], lines: string[]) => { for (const l of lines) assert.ok(out.includes(l), `${l}\n--\n${out.join('\n')}`); };

test('positions, rotations and rym/ry bounds are the ones measured in the game', () => {
  const out = chat(new Simulation(PROGRAM), 'measure');
  has(out, [
    '[!: 游戏规则commandblockoutput已更新为true]', '[] 粘贴位置正确', '[!: 已为9个实体添加了标签“vp”]', '[!: 将18的[vp_x]设定为0]',
    '[!] Y01 vp_P1, vp_P6, vp_P2, vp_P7, vp_P5, 盔甲架, 盔甲架, vp_P9, vp_P8', '[!] Y02 ', '[!] Y03 vp_P2', '[!] Y04 vp_P9',
    'P1 V01: x=450 y=100 z=450 偏航=0 前方=0,1000', 'P3 V02: x=1050 y=100 z=1250 偏航=0 前方=0,1000', 'P4 V03: x=2050 y=100 z=1250 偏航=0 前方=0,1000',
    'P5 E13: x=800 y=100 z=1000 偏航=0 前方=0,1000', 'P6 E15: x=1050 y=277 z=650 偏航=0 前方=0,1000', 'P7 E22: x=2350 y=100 z=-800 偏航=0 前方=0,1000',
    'P8 E22w: x=3750 y=100 z=-900 偏航=0 前方=0,1000', 'P9 对照: x=3050 y=100 z=750 偏航=90 前方=-1000,0', 'X01 实体自己的分数: 450', 'X02 没有 as 的 tellraw',
  ]);
  // The game printed -1,-1000 here: the sine of 180 degrees is not quite 0 in its single precision numbers.
  assert.ok(out.some((l) => /^P2 E12: x=1050 y=100 z=750 偏航=-180 前方=(0|-1),-1000$/.test(l)));
});

test('if score fails for a selector that is not limited to one entity', () => {
  const sim = new Simulation(PROGRAM);
  const out = chat(sim, 'ifscore', 25);
  has(out, ['[!: 将vp_c1的[vp_s]设定为1]', '[!: 分数1在1到1范围内]', 'B01-B04: 1 1 0 1 ', 'B05-B08: 1 1 0 1 ', 'B09-B13: 0 0 1 1 1 ']);
  assert.deepEqual(['@s', '@p', '@n', '@r', '@e[c=1]', '@a[tag=x,c=-1]', 'fake'].map(isSingleSelector), Array(7).fill(true));
  assert.deepEqual(['@e', '@a', '@e[name=x]', '@e[c=2]', '@r[c=2]', '@e[name="c=1"]'].map(isSingleSelector), Array(6).fill(false));
});

test('a minecart ignores the name given to summon', () => {
  has(chat(new Simulation(PROGRAM), 'minecart'), [
    '[!: 已为矿车添加了标签“vp_m1”]', '[!] M01 矿车', '[!] M02 矿车', '[!] M03 ', '[!] M04 ', '[!] M07 矿车, 矿车', '[!] M08 矿车', '[!] M09 矿车, 矿车',
    '[!] M10 vp_S1, 矿车, 矿车', '[!] M11 矿车, 矿车', '[!] M12 vp_S1',
  ]);
});
