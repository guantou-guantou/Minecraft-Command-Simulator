import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from '../src/language/parser.ts';
import { Simulation } from '../src/engine/simulation.ts';
import { gameText } from '../src/ui/gameText.ts';

/** What the game printed for verification/probes/11b-entities.mcsim (3.10.46 on iOS, 2026-12-28). A09 to A11 are left out: they depend on when a redstone block starts to power its neighbours. */
const PACK = parse(readFileSync(new URL('../verification/probes/11b-entities.mcsim', import.meta.url), 'utf8'));

function run(chain: string, ticks: number): { sim: Simulation; lines: string[] } {
  const sim = new Simulation(PACK);
  sim.advance(3);
  sim.activate(chain);
  sim.advance(ticks);
  const lines = sim.events.flatMap((e) => (e.type === 'chat' && !e.block ? [gameText(e.text, 'zh').replace(/\u00a7./g, '')] : [])).filter((t) => !t.includes('commandblockoutput') && !t.includes('===='));
  return { sim, lines };
}

test('pack 11b A: instant effects on a creeper', () => {
  const { lines } = run('instant', 330);
  const left = lines.flatMap((t) => (/还活着/.test(t) ? [`${t.slice(0, 3)} ${/还活着 (\d+)/.exec(t)?.[1]}`] : []));
  assert.deepEqual(left, ['A01 2', 'A02 3', 'A03 4', 'A04 5', 'A05 3', 'A06 6', 'A07 4', 'A08 6']);
});

test('pack 11b B: spreadplayers puts entities one block too high and lets them fall', () => {
  const { lines } = run('heights', 380);
  const heights = lines.filter((t) => /y=[\d.]+$/.test(t));
  const want = ([['B01', 6, 5], ['B02', 2, 1], ['B03', 3, 1.5], ['B04', 2, 1.0625], ['B05', 2, 1]] as const).flatMap(([id, first, later]) => [
    `${id} 刚放下 y=${first}`, `${id} 刚放下 y=${first}`, `${id} 30 刻后 y=${later}`, `${id} 30 刻后 y=${later}`,
  ]);
  assert.deepEqual(heights, want);
  assert.ok(lines.includes('[!: 已将2个玩家成功扩散至 4.00,32.00 周围]'));
});

test('pack 11b C: villagers and summon_rider', () => {
  const { lines } = run('misc', 120);
  assert.deepEqual(lines, [
    'C01 summon villager_v2', 'C02 找 villager_v2', 'C03 找 villager', 'C04 summon villager', 'C04 成功',
    'C05 找 villager_v2', '[!: 发现村民]', 'C05 找到', 'C06 找 villager', '[!: 发现村民]', 'C06 成功',
    'C07 空矿车 summon_rider chicken', '[!: 以下坐骑已成功召唤骑手:矿车]', 'C07 成功',
    'C08 空矿车 summon_rider pig', '[!: 以下坐骑已成功召唤骑手:矿车]', 'C08 成功',
    'C09 空船 summon_rider chicken', '[!: 以下坐骑已成功召唤骑手:船]', 'C09 成功',
  ]);
  // D08 of pack 11: a cart that is taken. The game says so in the last output of the block.
  const sim = new Simulation(parse('region(from=(-5, 0, -5), to=(5, 9, 5))\ncart = ent(type=minecart, pos=(0, 1, 0), tags=[full])\npig = ent(type=pig, pos=(0, 1, 0))'));
  assert.equal(sim.runCommand('/ride @e[type=pig] start_riding @e[tag=full]', null, [0, 0, 0]), true);
  const from = sim.events.length;
  assert.equal(sim.runCommand('/ride @e[tag=full] summon_rider chicken', null, [0, 0, 0]), false);
  assert.ok(sim.events.slice(from).some((e) => e.type === 'chat' && gameText(e.text, 'zh') === '以下坐骑因被坐满而无法骑乘:矿车'));
});
