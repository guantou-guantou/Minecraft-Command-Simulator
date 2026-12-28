import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from '../src/language/parser.ts';
import { Simulation } from '../src/engine/simulation.ts';

/** What the game printed for verification/probes/12-gates.mcsim (3.10.46 on iOS, 2026-12-28). A00 is left out: the blocks were placed one by one while command blocks were on. */
test('pack 12: break chains', () => {
  const sim = new Simulation(parse(readFileSync(new URL('../verification/probes/12-gates.mcsim', import.meta.url), 'utf8')));
  sim.advance(3);
  sim.activate('gates');
  sim.advance(300);
  const lines = sim.events.flatMap((e) => (e.type === 'chat' && !e.block && /^A0[1-7]/.test(e.text) ? [e.text] : []));
  assert.deepEqual(lines, [
    'A01 触发 3 次，每次先复位条件：第一条后 3 次，最后一条 3 次',
    'A02 条件保持 5 刻，不复位：5 次',
    'A03 先复位条件，再延迟 10 刻：最后一条 11 次',
    'A04 延迟 10 刻以后才复位条件：开头 11 次，结尾 11 次',
    'A05 run 的第一个方块延迟 5 刻：1 次',
    'A06 两级，第二次里层条件才成立：外层 2 次，里层 1 次',
    'A07 if 前面有一条命令：1 次',
  ]);
});
