// What the game printed for verification/probes/12b-pending.mcsim, twice the same (3.10.46 on iOS, 2026-12-29). Found in the review of PR 7.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from '../src/language/parser.ts';
import { Simulation } from '../src/engine/simulation.ts';
import { exportMcstructure, importMcstructure } from '../src/nbt/mcstructure.ts';

test('pack 12b: a waiting chain block restored by structure load behaves like the original', () => {
  const sim = new Simulation(parse(readFileSync(new URL('../verification/probes/12b-pending.mcsim', import.meta.url), 'utf8')));
  sim.advance(50);
  sim.activate('pending');
  sim.advance(150);
  assert.deepEqual(sim.events.flatMap((e) => (e.type === 'chat' && !e.block && /^P0/.test(e.text) ? [e.text] : [])), [
    'P01 不切换：原方块 1 次，副本 1 次',
    'P02 等待时都改成脉冲：原方块 0 次，副本 0 次',
    'P03 等待时都改成循环：原方块 0 次，副本 0 次',
    'P04 改成脉冲，5 刻后改回连锁：原方块 1 次，副本 1 次',
    'P05 先改成脉冲，再保存和载入：原方块 0 次，副本 1 次',
  ]);
});

test('the same holds for a structure that went through a .mcstructure file', () => {
  const sim = new Simulation(parse(`chain t(pos=(0, 1, 0), facing=east):
    cb(mode=imp, power=needs_redstone)
    /testfor @s
    cb(delay=20)
    /setblock ~ ~2 ~ gold_block
`));
  sim.activate('t');
  sim.advance(5);
  assert.equal(sim.runCommand('/structure save s 1 1 0 1 1 0 disk', null, [0, 0, 0]), true);
  const saved = importMcstructure(exportMcstructure(sim.library.get('mystructure:s')!));
  assert.equal(saved.waiting?.length, 1);
  sim.library.set('mystructure:s', saved);
  for (const x of [5, 8]) assert.equal(sim.runCommand(`/structure load s ${x} 1 0`, null, [0, 0, 0]), true);
  assert.equal(sim.runCommand('/setblock 5 1 0 command_block ["facing_direction"=5]', null, [0, 0, 0]), true);
  sim.advance(40);
  assert.deepEqual([1, 5, 8].map((x) => sim.world.getBlock([x, 3, 0])), ['minecraft:gold_block', 'minecraft:air', 'minecraft:gold_block']);
});
