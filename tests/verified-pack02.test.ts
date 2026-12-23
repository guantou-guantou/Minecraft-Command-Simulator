import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from '../src/language/parser.ts';
import { Simulation } from '../src/engine/simulation.ts';
import { gameText } from '../src/ui/gameText.ts';

/** What the game printed for verification/probes/02-scoreboard.mcsim (3.10.38.303811 on iOS, 2026-12-23), line by line. */
const PROGRAM = parse(readFileSync(new URL('../verification/probes/02-scoreboard.mcsim', import.meta.url), 'utf8'));

function run(chain: string): { chat: string[]; errors: string[] } {
  const sim = new Simulation(PROGRAM);
  sim.runChain(chain);
  const chat: string[] = [];
  const errors: string[] = [];
  for (const e of sim.events) {
    if (e.type !== 'chat') continue;
    const text = gameText(e.kind === 'say' && e.sender !== null ? `[${e.sender}] ${e.text}` : e.text, 'zh').replace(/\u00a7./g, '').replace(/Armor Stand/g, '盔甲架');
    (e.block ? errors : chat).push(text);
  }
  return { chat, errors };
}
/** The lines between the start and the end mark of a group. */
const body = (chain: string) => run(chain).chat.filter((l) => !l.includes('commandblockoutput')).slice(1, -1);
const lines = (text: string) => text.trim().split('\n').map((l) => l.trimStart());

test('add, remove and set at the limits: a result out of range changes nothing and prints nothing', () => {
  assert.deepEqual(body('overflow'), lines(`
    A01 值=2147483647
    A02 值=2147483647
    [!: 已为A03添加-1到[vp_s](现在为2147483646)]
    A03 成功
    A03 值=2147483646
    [!: 已为A04添加1到[vp_s](现在为2147483647)]
    A04 成功
    A04 值=2147483647
    A05 值=2147483646
    A06 值=2147483642
    A07 值=-2147483648
    A08 值=-2147483648
    [!: 已为A09从[vp_s]中移除1(现在为-2147483648)]
    A09 成功
    A09 值=-2147483648
    A10 值=-2147483647
    A11 值=-2147483643
    A12 值=2147483645
    [!: 已为A13添加0到[vp_s](现在为5)]
    A13 成功
    A13 值=5
    [!: 将A14的[vp_s]设定为5]
    A14 成功
    A14 值=5
    [!: 已为A15添加2147483647到[vp_s](现在为2147483647)]
    A15 成功
    A15 值=2147483647
    [!: 将A16的[vp_s]设定为-2147483648]
    A16 成功
    A16 值=-2147483648
    A17 值=7
    A18 值=7
    A19 值=7
    A20 值=7`));
  // The last output of the blocks: A17 and A19 name the number, A01 and A06 are empty.
  assert.deepEqual(run('overflow').errors.filter((l) => l.includes('数字')), ['“2147483648”不是有效的数字', '“-2147483649”不是有效的数字', '“2147483648”不是有效的数字']);
  assert.equal(run('overflow').errors.some((l) => /overflow|溢出/.test(l)), false);
});

test('operation: overflow is an error, division rounds towards zero, a zero divisor succeeds without a change', () => {
  assert.deepEqual(body('operation'), lines(`
    B01 值=2147483647
    B02 值=2147483642
    B03 值=-2147483648
    B04 值=-2147483643
    B05 值=65536
    B06 值=1000000
    B07 值=-2147483648
    B08 值=-2147483648
    [!: 将B09的[vp_s]设定为3]
    B09 成功
    B09 值=3
    [!: 将B10的[vp_s]设定为-3]
    B10 成功
    B10 值=-3
    [!: 将B11的[vp_s]设定为-3]
    B11 成功
    B11 值=-3
    [!: 将B12的[vp_s]设定为-1]
    B12 成功
    B12 值=-1
    [!: 将B13的[vp_s]设定为1]
    B13 成功
    B13 值=1
    [!: 将B14的[vp_s]设定为7]
    B14 成功
    B14 值=7
    [!: 将B15的[vp_s]设定为7]
    B15 成功
    B15 值=7
    B16 值=7
    [!: 将B17的[vp_s]设定为3]
    B17 成功
    B17 值=3
    [!: 将B18的[vp_s]设定为3]
    B18 成功
    B18 值=3
    [!: 将B19的[vp_s]设定为7]
    B19 成功
    B19 值=7
    [!: 将B20的[vp_s]设定为3]
    B20 成功
    B20 值=3 / 7`));
  const { errors } = run('operation');
  assert.equal(errors.filter((l) => l === '操作导致整数溢出').length, 8);
  assert.ok(errors.includes('没有匹配的对象'));
});

test('several targets, *, reset, random, test and the lists', () => {
  // The user's world had 19 more score holders (the game said 39 in C07) and seven more objectives (nine in C20).
  assert.deepEqual(body('targets'), lines(`
    [!: 已为2个实体添加10到[vp_s]]
    C01 成功
    C01 值 C1=2147483642
    C01 值 C2=20
    C01 值 C3=10
    C01 完
    C02 值=5
    [!: 已为C03添加5到[vp_s](现在为5)]
    C03 成功
    C03 值=5
    [!: 已为C04从[vp_s]中移除5(现在为-5)]
    C04 成功
    C04 值=-5
    [!: 已重置玩家C05的vp_s分数]
    C05 成功
    C05 值=
    C06 值=
    [!: 已为20个实体添加1到[vp_w]]
    C07 成功
    C07 值=2 / 3
    C08 值=130
    [!: 已为3项目更新[vp_s]]
    C09 成功
    C09 值 C1=42
    C09 值 C2=42
    C09 值 C3=42
    C09 完
    C10 值=0
    C11 值=0
    [!: 分数5在1到9范围内]
    C12 成功
    C12 值=5
    C13 值=5
    C14 值=
    [!: 分数42在-2147483648到2147483647范围内]
    [!: 分数42在-2147483648到2147483647范围内]
    [!: 分数42在-2147483648到2147483647范围内]
    C15 成功
    C15 值=5
    C16 值=5
    C17 值=5
    C18 值=5
    [!: 正在为C19显示2个追踪记分项:]
    [!: - vp_w:1(vp_w)]
    [!: - vp_s:5(vp_s)]
    C19 成功
    C19 值=5
    [!: 记分板正在显示2个记分项]
    [!: - vp_s:显示为“vp_s”,类型为“dummy”]
    [!: - vp_w:显示为“vp_w”,类型为“dummy”]
    C20 成功
    C20 值=5`));
  const { errors } = run('targets');
  assert.ok(errors.includes('玩家C06没有分数记录'));
  assert.ok(errors.includes('操作导致整数溢出'));
});

test('if score with selectors, missing scores and ranges; name= does not match the type name', () => {
  const out = body('ifscore');
  const held = out.flatMap((l) => (l.endsWith('成立') ? [l.slice(0, 3)] : []));
  assert.deepEqual(held, ['D02', 'D03', 'D04', 'D06', 'D09', 'D11', 'D12', 'D13', 'D14']);
  assert.equal(out.filter((l) => l.endsWith('完')).length, 16);
  assert.deepEqual(out.slice(-3), ['[!] N01 盔甲架, vp_C3, vp_C2, vp_C1', '[!] N02 ', '[!] N03 ']);
});

test('typed in the chat: the same rules, and objectives are listed by code point', () => {
  const sim = new Simulation(parse(''));
  const say = (command: string) => {
    const from = sim.events.length;
    sim.runCommand(command, null, [0, 0, 0]);
    return sim.events.slice(from).flatMap((e) => (e.type === 'chat' ? [gameText(e.text, 'zh').replace(/\u00a7./g, '')] : []));
  };
  for (const c of ['objectives add vp_t dummy', 'players set vp_a vp_t 2147483647', 'players set vp_b vp_t 2147483642']) say(`/scoreboard ${c}`);
  assert.deepEqual(say('/scoreboard players add vp_a vp_t 1'), []);
  assert.deepEqual(say('/scoreboard players add vp_a vp_t 100'), []);
  assert.deepEqual(say('/scoreboard players add vp_b vp_t 10'), []);
  assert.deepEqual(say('/scoreboard players add vp_b vp_t 1'), ['已为vp_b添加1到[vp_t](现在为2147483643)']);
  assert.deepEqual(say('/scoreboard players set vp_b vp_t 2147483648'), ['“2147483648”不是有效的数字']);
  assert.deepEqual(say('/scoreboard players add vp_b vp_t 2147483648'), ['“2147483648”不是有效的数字']);
  assert.equal(sim.runCommand('/scoreboard players set vp_b vp_t 1.5', null, [0, 0, 0]), false);
  assert.deepEqual(say('/scoreboard players operation vp_b vp_t += vp_a vp_t'), ['操作导致整数溢出']);
  assert.deepEqual(say('/scoreboard players list vp_a'), ['正在为vp_a显示1个追踪记分项:', '- vp_t:2147483647(vp_t)']);
  assert.deepEqual(say('/scoreboard players list vp_b'), ['正在为vp_b显示1个追踪记分项:', '- vp_t:2147483643(vp_t)']);
  for (const o of ['死亡赋分', '击退', 'aur', '死亡检测', '公告']) say(`/scoreboard objectives add ${o} dummy`);
  assert.deepEqual(say('/scoreboard objectives list').slice(1).map((l) => l.split(':')[0]), ['- aur', '- vp_t', '- 公告', '- 击退', '- 死亡检测', '- 死亡赋分']);
});
