import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from '../src/language/parser.ts';
import { Simulation } from '../src/engine/simulation.ts';
import { gameText } from '../src/ui/gameText.ts';

/** What the game printed for verification/probes/03-teleport.mcsim (3.10.38.303811 on iOS, 2026-12-23). */
const PROGRAM = parse(readFileSync(new URL('../verification/probes/03-teleport.mcsim', import.meta.url), 'utf8'));
const plain = (text: string) => gameText(text, 'zh').replace(/\u00a7./g, '');

function run(chain: string) {
  const sim = new Simulation(PROGRAM);
  sim.activate(chain);
  sim.advance(1);
  const chat = sim.events.flatMap((e) => (e.type === 'chat' ? [{ text: plain(e.text), block: !!e.block }] : []));
  const lines = chat.filter((e) => !e.block).map((e) => e.text);
  return {
    errors: chat.filter((e) => e.block && !e.text.includes('Objective')).map((e) => e.text),
    /** Feedback of the tested commands: `A01 -> 10.50, 5.00, 10.50`. */
    moved: lines.flatMap((l) => { const m = /^\[!: 已将(.+)传送至(.+)\]$/.exec(l); return m ? [`${m[1]} -> ${m[2]}`] : []; }),
    passed: lines.flatMap((l) => (l.endsWith(' 成功') ? [l.slice(0, 3)] : [])),
    /** `x y z yaw pitch` by entity, positions in 0.01 blocks. */
    measured: Object.fromEntries(lines.flatMap((l) => { const m = /^(\w+) x=(\S+) y=(\S+) z=(\S+) 偏航=(\S+) 俯仰=(\S+)$/.exec(l); return m ? [[m[1], m.slice(2).join(' ')]] : []; })),
  };
}
const ids = (letter: string, n: number, without: number[]) => Array.from({ length: n }, (_, i) => i + 1).filter((i) => !without.includes(i)).map((i) => letter + String(i).padStart(2, '0'));

// The pitch reads one more than it is wherever the measuring had to turn further up than -89: tp stops there in the game, too.
test('coordinates: whole numbers, plus signs, ~ and ^ with and without anchored eyes', () => {
  const r = run('position');
  assert.deepEqual(r.passed, ids('A', 19, [8]));
  assert.deepEqual(r.moved, [
    'A01 -> 10.50, 5.00, 10.50', 'A02 -> -2.50, 5.00, -19.50', 'A03 -> -3.00, 5.50, -20.00', 'A04 -> 32.50, 4.50, -7.50', 'A05 -> 30.50, 4.50, -7.50',
    'A06 -> 27.00, 2.75, -8.00', 'A07 -> 10.50, 5.00, 10.50', 'A09 -> 21.50, 5.00, 9.50', 'A10 -> 19.50, 5.50, -7.50', 'A11 -> 17.68, 3.97, 11.50',
    'A12 -> 9.60, 4.29, 14.06', 'A13 -> 10.50, 3.00, 11.50', 'A14 -> 10.50, 5.00, 10.50', 'A15 -> -3.00, 5.00, -9.00', 'A16 -> 20.50, 6.78, 10.50',
    'A17 -> 20.50, 6.78, 10.50', 'A18 -> 20.50, 6.78, 10.50', 'A19 -> 20.50, 6.78, 10.50',
  ]);
  assert.deepEqual(r.measured, {
    A01: '1050 500 1050 90 21', A02: '-250 500 -1950 90 21', A03: '-300 550 -2000 90 21', A04: '3250 450 -750 90 21', A05: '3050 450 -750 90 21',
    A06: '2700 275 -800 90 21', A07: '1050 500 1050 90 21', A08: '2050 500 1050 90 21', A09: '2150 500 950 90 21', A10: '1950 550 -750 90 21',
    A11: '1768 397 1150 90 21', A12: '959 429 1406 90 21', A13: '1050 300 1150 90 21', A14: '1050 500 1050 90 21', A15: '-300 500 -900 90 21',
    A16: '2050 677 1050 90 21', A17: '2050 677 1050 90 21', A18: '2050 677 1050 90 21', A19: '2050 677 1050 90 21',
  });
});

test('rotation: what tp keeps, sets, clamps and looks at', () => {
  const r = run('rotation');
  assert.deepEqual(r.passed, ids('B', 23, [22, 23]));
  assert.equal(r.moved.at(-1), 'B21 -> T2');
  assert.deepEqual(r.errors, ['与选择器匹配的目标过多', '没有与选择器匹配的目标']);
  const at = (rot: string) => `1050 500 1050 ${rot}`;
  assert.deepEqual(r.measured, {
    B01: at('90 21'), B02: at('45 30'), B03: at('45 1'), B04: at('45 10'), B05: at('135 30'), B06: at('-90 1'), B07: at('-180 1'), B08: at('5 1'),
    B09: at('0 90'), B10: at('0 -89'), B11: at('90 21'), B12: at('30 21'), B13: at('-45 1'), B14: at('-90 -38'), B15: at('-90 1'), B16: at('-90 -19'),
    B17: at('-90 1'), B18: at('45 30'), B19: at('-45 1'), B20: at('-90 1'),
    B21: '1550 700 1250 -60 1', // the game measured -61: the yaw taken from an entity summoned at -60 is a little less there
    B22: '2050 500 1050 90 21', B23: '2050 500 1050 90 21',
  });
});

test('checkForBlocks compares the collision box of the entity with those of the blocks', () => {
  const r = run('blocked');
  assert.deepEqual(r.passed, ['C01', 'C06', 'C07', 'C10', 'C11']);
  assert.deepEqual(r.moved, ['C01 -> 2.50, 1.00, 18.50', 'C06 -> 17.50, 1.50, 18.50', 'C07 -> 20.50, 1.00, 18.50', 'C10 -> 5.50, 1.00, 18.50', 'C11 -> 5.50, 1.00, 18.50']);
  assert.deepEqual(r.errors.slice(0, 4), [
    '无法将C02传送到5.50, 1.00, 18.50，因为该区域有障碍物。', '无法将C03传送到8.50, 1.00, 18.50，因为该区域有障碍物。',
    '无法将C04传送到11.80, 1.00, 18.50，因为该区域有障碍物。', '无法将C05传送到14.50, 1.00, 18.50，因为该区域有障碍物。',
  ]);
  const stay = '2050 500 1050 90 21';
  assert.deepEqual(r.measured, {
    C01: '250 100 1850 90 21', C02: stay, C03: stay, C04: stay, C05: stay, C06: '1750 150 1850 90 21', C07: '2050 100 1850 90 21', C08: stay, C09: stay,
    C10: '550 100 1850 90 21', C11: '550 100 1850 90 21', C12: stay,
  });
});

test('targets and destinations: errors, feedback for an entity, bare names mean players', () => {
  const r = run('targets');
  assert.deepEqual(r.passed, ids('D', 15, [1, 2, 7, 10, 11, 14, 15]));
  assert.deepEqual(r.moved, [
    'D03 -> 10.50, 5.00, 10.50', 'D04 -> T1', 'D05a, D05b -> 10.50, 5.00, 10.50', 'D06a, D06b -> T1', 'D08 -> T1', 'D09 -> T1', 'D12 -> 10.50, 5.00, 10.50', 'D13 -> D13',
  ]);
  const none = '没有与选择器匹配的目标';
  assert.deepEqual(r.errors.slice(0, 5), [none, none, '与选择器匹配的目标过多', none, none]);
  const stay = '2050 500 1050 90 21';
  const t1 = '1550 500 1050 -60 1'; // -61 in the game, see B21
  assert.deepEqual(r.measured, {
    D03: '1050 500 1050 90 21', D04: t1, D05a: '1050 500 1050 90 21', D05b: '1050 500 1050 90 21', D06a: t1, D06b: t1, D07: stay, D08: t1, D09: t1, D10: stay,
    D11: stay, D12: '1050 500 1050 90 21', D13: '2050 500 1050 90 1', D14: stay, D15: stay,
  });
});

test('a player who is teleported is told so, and querytarget gives the height of the eyes', () => {
  const sim = new Simulation(parse('me = ent(type=player, pos=(0.5, 6.0, 0.5), name=我)'));
  const me = sim.world.entities[0];
  const type = (command: string) => {
    const from = sim.events.length;
    sim.runCommand(command, me, me.pos);
    return sim.events.slice(from).flatMap((e) => (e.type === 'chat' ? [plain(e.text)] : []));
  };
  assert.deepEqual(type('/tp @s 10 6 5 90 0'), ['你已被传送至10.50, 6.00, 5.50', '已将我传送至10.50, 6.00, 5.50']);
  type('/tp @s ~ ~ ~ 45 30');
  type('/tp @s ~1 ~ ~');
  assert.deepEqual([me.pos, me.rot], [[11.5, 6, 5.5], [45, 30]]);
  type('/tp @s 10 6 5 facing 15 6 5');
  assert.deepEqual(me.rot, [-90, 0]);
  assert.match(type('/querytarget @s')[0], /"y" : 7\.620009899139404,/);
  assert.deepEqual(type('/tp @s @s'), ['你已被传送至我', '已将我传送至我']);
});

test('a yaw without a pitch takes the pitch of the execution; tp to an entity levels a player too', () => {
  const sim = new Simulation(parse('me = ent(type=player, pos=(0.5, 6.0, 0.5), name=me)'));
  const me = sim.world.entities[0];
  const pitchAfter = (command: string) => {
    sim.runCommand('/tp @s ~ ~ ~ 45 30', me, me.pos);
    sim.runCommand(command, me, me.pos);
    return me.rot[1];
  };
  assert.equal(pitchAfter('/tp @s ~ ~ ~ 90'), 30);
  assert.equal(pitchAfter('/execute rotated 0 10 run tp @s ~ ~ ~ 90'), 10);
  assert.equal(pitchAfter('/tp @s @s'), 0);
  assert.equal(pitchAfter('/tp @s ~ ~ ~ 0 -90'), -89);
});

test('checkForBlocks: collision shapes that differ from the picture', () => {
  const sim = new Simulation(parse([
    'a = ent(type=armor_stand, pos=(50.5, 1.0, 0.5), name=a)', 'block(type=oak_fence, pos=(0, 0, 0))', 'block(type=water, pos=(3, 0, 0))', 'block(type=oak_button, pos=(6, 0, 0))', 'block(type=short_grass, pos=(9, 0, 0))',
  ].join('\n')));
  const free = (x: number, y: string) => sim.runCommand(`/tp @e[name=a] ${x}.5 ${y} 0.5 true`, null, [0, 0, 0]);
  assert.deepEqual([free(0, '1.0'), free(0, '1.5'), free(3, '0.0'), free(6, '0.0'), free(9, '0.0')], [false, true, true, true, true]);
});
