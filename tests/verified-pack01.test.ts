import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from '../src/language/parser.ts';
import { Simulation } from '../src/engine/simulation.ts';
import { gameText } from '../src/ui/gameText.ts';

/** What the game printed for verification/probes/01-execute-selectors.mcsim (3.10.38.303811 on iOS, 2026-12-22). */
const SOURCE = readFileSync(new URL('../verification/probes/01-execute-selectors.mcsim', import.meta.url), 'utf8');

const world = () => new Simulation(parse(SOURCE));
const strip = (s: string) => s.replace(/\u00a7./g, '');
function chat(sim: Simulation, chain: string): string[] {
  const from = sim.events.length;
  sim.runChain(chain);
  // The gamerule feedback is missing in the screenshots of this pack but is there in every one of pack 01b, so it is left out here.
  return sim.events.slice(from).filter((e) => !(e.type === 'chat' && e.text.includes('Game rule'))).flatMap((e) => (e.type === 'chat' && !e.block ? [strip(gameText(e.kind === 'say' ? `[${e.sender}] ${e.text}` : e.text, 'zh'))] : []));
}

test('selectors list entities nearest first, equal distances in the order of summoning', () => {
  const sim = world();
  chat(sim, 'setup');
  const out = chat(sim, 'sel1');
  for (const line of [
    '[] S01 vp_O, vp_A, vp_E2, vp_W2, vp_S2, vp_N2', '[] S02 vp_O, vp_A', '[] S03 vp_E2, vp_W2, vp_S2, vp_N2, vp 远', '[] S04 vp_O, vp_A, vp_E2',
    '[] S05 vp 远, vp_N2', '[!] S06 vp_N2, vp_W2, vp_O, vp_A, vp_E2, vp 远, vp_S2', '[!] S07 ', '[!] S08 vp_N2, vp_O, vp_W2, vp_A, vp_E2, vp 远, vp_S2',
    '[!] S09 ', '[!] S10 vp_A, vp_E2', '[!] S11 vp_A',
  ]) assert.ok(out.includes(line), `${line}\n${out.join('\n')}`);
});

test('the second selector group: a missing @s is empty, a negative c takes the entity summoned last', () => {
  const sim = world();
  chat(sim, 'setup');
  assert.deepEqual(chat(sim, 'sel2').slice(1, -1), [
    '[!] S12 vp 远', '[] S13 vp_A', '[!] S14 vp_E2, vp_S2', '[!] S15 vp_A, vp_S2', '[!] S16 vp_A', '[] S17 vp_O, vp_A, vp_E2', '[] S18 vp_A',
    '[] S19 vp_E2', '[!] S20 []', '[!] S21 玩家', '[!] S22 ', '[] S23 vp_A', '[] S24 vp_N2',
  ]);
});

test('feedback of command blocks reads as in the game, and their errors stay out of the chat', () => {
  const sim = world();
  const out = chat(sim, 'setup');
  assert.deepEqual(out.slice(0, 3), ['[!: 已成功添加新记分项“vp_s”]', '[!: 已为vp_O添加了标签“vp”]', '[!: 已为vp_A添加了标签“vp”]']);
  assert.ok(out.includes('[!: 已为vp 远添加了标签“vp”]'));
  assert.ok(out.some((l) => /^\[!: 将-\d+的\[vp_s\]设定为3\]$/.test(l)), out.join('\n'));
  assert.ok(out.includes('[!: 已将vp_O传送至10.50, 1.00, 8.50]'));
  assert.ok(out.includes('[!: 已为盔甲架添加了标签“vp_R1”]'));
  assert.equal(out.some((l) => l.includes('目标数据') || l.includes('权限')), false);
  const refused = sim.events.filter((e) => e.type === 'chat' && e.block && e.text.includes('querytarget'));
  assert.equal(refused.length, 3);
  assert.equal(gameText((refused[0] as { text: string }).text, 'zh'), '命令权限级别错误:querytarget。');
  assert.equal(sim.runCommand('/querytarget @e[name=vp_O]', null, [0, 0, 0]), true);
});

test('kill lists its victims nearest first', () => {
  const sim = world();
  chat(sim, 'setup');
  chat(sim, 'exec');
  assert.deepEqual(chat(sim, 'cleanup'), [
    '[!: 移除了 vp_N2, vp_W2, vp_O, vp_A, vp_E2, vp_S2, vp 远]', '[!: 移除了 vp_T2, vp_T1, vp_T3, 盔甲架, 盔甲架]', '[!: 已成功移除记分项“vp_s”]', '[!] ==== 已清理 ====',
  ]);
});
