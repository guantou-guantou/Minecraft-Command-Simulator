import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from '../src/language/parser.ts';
import { diagnoseWords } from '../src/language/cmdlint.ts';
import { Simulation } from '../src/engine/simulation.ts';
import { gameText } from '../src/ui/gameText.ts';

/**
 * What the game printed for verification/probes/11-entities.mcsim (3.10.46 on iOS, 2026-12-28) and what the last output of its blocks
 * showed. Left out, see 11-entities.md: D08 (in the game a mob had got into the cart), D15 (the simulator does not know the events of an
 * entity) and the receipts of loot, which is not simulated. What pack 11 left open is in verified-pack11b.test.ts.
 */
const PACK = parse(readFileSync(new URL('../verification/probes/11-entities.mcsim', import.meta.url), 'utf8'));

function run(chain: string, ticks: number): { sim: Simulation; items: Record<string, string[]> } {
  const sim = new Simulation(PACK);
  sim.advance(3);
  sim.activate(chain);
  sim.advance(ticks);
  const items: Record<string, string[]> = {};
  let at = '';
  for (const e of sim.events) {
    if (e.type !== 'chat' || e.block) continue;
    const t = gameText(e.text, 'zh').replace(/\u00a7./g, '');
    const m = /^([A-D]\d\d) (.*)$/.exec(t);
    if (m) {
      if (m[1] !== at) items[(at = m[1])] = [];
      else items[at].push(m[2]);
    } else if (at && t.startsWith('[!: ') && !t.includes('commandblockoutput')) items[at].push(t.slice(4, -1));
  }
  return { sim, items };
}

test('pack 11 A: instant effects on the undead', () => {
  const { sim } = run('instant', 330);
  const left = (id: string) => sim.events.flatMap((e) => (e.type === 'chat' && e.text.startsWith(`${id} `) ? [Number(/还活着 (\d+)/.exec(e.text)?.[1])] : []))[0];
  assert.deepEqual(['A03', 'A04', 'A08'].map(left), [4, 5, 6]);
});

test('pack 11 C: spreadplayers', () => {
  const { sim, items } = run('spread', 300);
  const receipt = (x: number, z: number) => `已将4个玩家成功扩散至 ${x}.00,${z}.00 周围`;
  const start = (id: string) => items[id].slice(0, 2);
  assert.deepEqual(start('C01'), [receipt(4, 79), '成功']);
  assert.deepEqual(start('C02'), [receipt(16, 79), '成功']);
  assert.deepEqual(items.C03, Array(4).fill('水底（y=1）'));
  assert.deepEqual(start('C04'), [receipt(4, 90), '成功']);
  assert.deepEqual(items.C05, [receipt(16, 90), '成功', ...Array(4).fill('整格高度（y=2）')]);
  assert.deepEqual(start('C06'), [receipt(28, 90), '成功']);
  assert.deepEqual(start('C07'), [receipt(28, 90), '成功']);
  assert.deepEqual([items.C08, items.C09], [[], []]);
  const errors = sim.events.flatMap((e) => (e.type === 'chat' && e.block ? [gameText(e.text, 'zh').replace(/[\d.]+\)$/, 'N)')] : []));
  assert.ok(errors.includes('无法将4个玩家扩散至 28.00,79.00 周围(玩家数量过多 - 最大玩家数为 N)'), 'C03');
  assert.ok(errors.includes('无法将16个玩家扩散至 28.00,90.00 周围(玩家数量过多 - 最大玩家数为 N)'), 'C08');
  assert.ok(errors.some((t) => /^你输入的数字\(3\.00\)太小了.至少为4\.00$/.test(t)), 'C09');
});

test('pack 11 D: ride and event', () => {
  const { sim, items } = run('syntax', 300);
  const want: Record<string, string[]> = {
    D01: ['以下骑手已成功添加至坐骑:vp11c, vp11c', '成功', '已将船传送至7.50, 1.00, 107.50', '已为D01添加1到[vp_n](现在为1)', '已为D01添加1到[vp_n](现在为2)', '移动坐骑后，跟着走的：2 只'],
    D02: ['以下骑手已成功添加至坐骑:vp11c', '成功', '已将运输船传送至7.50, 1.00, 107.50', '已为D02添加1到[vp_n](现在为1)', '移动坐骑后，跟着走的：1 只'],
    D03: ['已将船传送至7.50, 1.00, 107.50', '移动坐骑后，跟着走的：0 只'],
    D04: ['已将船传送至7.50, 1.00, 107.50', '移动坐骑后，跟着走的：0 只'],
    D05: ['以下骑手已成功添加至坐骑:vp11p', '成功'],
    D06: ['以下骑手已成功停止骑乘:vp11p', '成功'],
    D07: [],
    D09: ['以下坐骑已成功驱逐骑手:矿车', '成功'],
    D10: ['以下坐骑已成功驱逐骑手:矿车', '成功'],
    D11: ['以下骑手已成功召唤坐骑:vp11p', '成功'],
    D12: ['坐骑未召唤,由于以下实体已拥有坐骑:vp11p', '成功'],
    D13: ['以下骑手已成功召唤坐骑:vp11p', '成功'],
    D14: ['已成功执行minecraft:ageable_grow_up于:minecraft:pig', '成功'],
  };
  for (const [id, lines] of Object.entries(want)) assert.deepEqual(items[id], lines, id);
  const errors = sim.events.flatMap((e) => (e.type === 'chat' && e.block ? [gameText(e.text, 'zh')] : []));
  assert.ok(errors.includes('这组骑手不适合骑乘。'), 'D03');
  assert.ok(errors.includes('指定的骑手太多。一次只允许一个用于teleport_ride。'), 'D04');
});

test('pack 11 D: names and commands the game refuses', () => {
  const { sim } = run('syntax', 300);
  assert.ok(sim.events.some((e) => e.type === 'chat' && e.block && gameText(e.text, 'zh') === '命令权限级别错误:place。'));
  const bad = (c: string) => diagnoseWords(c.split(' '))?.index ?? null;
  assert.equal(bad('loot spawn ~ ~2 ~ loot entities/cow'), 6);
  assert.equal(bad('loot spawn ~ ~2 ~ loot "entities/cow"'), null);
  assert.equal(bad('execute as @a run locate biome plains'), 6);
  assert.equal(bad('locate biome minecraft:plains'), null);
  assert.equal(bad('locate biome minecraft_plains'), 2);
});
