import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/language/parser.ts';
import { Simulation } from '../src/engine/simulation.ts';
import { evaluate, parseAnimationMolang, parseMolang } from '../src/engine/molang.ts';
import { SDBE_VARIABLES, prerequisiteCommands, standScript, transformCommand } from '../src/plugins/sdbe/core.ts';
import { MAIN_HAND, OFF_HAND, handMatrix, sdbeActive } from '../src/plugins/sdbe/forward.ts';

const stand = (extra = '') => {
  const sim = new Simulation(parse(`${standScript({ name: 's1', tag: 'smoothie:mbe', handle: 's1', position: [0.5, 2, 0.5], main: 'minecraft:gold_block', off: 'minecraft:diamond_block', mode: 'scene' })}\n`));
  if (extra) assert.ok(sim.runCommand(`/${extra}`, null, [0, 0, 0]));
  for (const c of prerequisiteCommands()) assert.ok(sim.runCommand(`/${c}`, null, [0, 0, 0]), c.slice(0, 80));
  return sim.world.entities[0];
};
const centre = (m: number[]) => [m[3], m[7], m[11]];

test('the 14 commands of the SDBE prerequisite all run, and mark the stand as active', () => {
  assert.equal(prerequisiteCommands().length, 14);
  assert.equal(sdbeActive({ molang: {} }), false);
  assert.equal(sdbeActive(stand()), true);
});

test('the Molang evaluator reads scopes, math.sign and the queries the prerequisites use', () => {
  const vars: Record<string, number | string | null> = { a: 3 };
  evaluate(parseMolang('(v.a==3)?{v.b=1;v.c=2;}:{v.b=5;};v.d=math.sign(-7);'), { vars, temp: {}, query: () => 0 });
  assert.deepEqual([vars.b, vars.c, vars.d], [1, 2, -1]);
  const e = { molang: {} as Record<string, number | string | null> };
  evaluate(parseAnimationMolang('v.x=q.body_y_rotation(0);'), { vars: e.molang, temp: {}, query: (n) => (n === 'body_y_rotation' ? 90 : 0) });
  assert.equal(e.molang.x, 90);
});

test('by default each hand\'s block fills the cell the stand stands in (user, 2026-12), both in the same place', () => {
  const e = stand();
  const [l, r] = [handMatrix(e, 'L'), handMatrix(e, 'R')];
  assert.deepEqual(centre(l), [0.5, 2.5, 0.5]);
  assert.deepEqual(centre(r), [0.5, 2.5, 0.5]);
  assert.ok(l.every((x, i) => Math.abs(x - r[i]) < 1e-9));
});

test('the base positions are per hand and the shared offset is added left and subtracted right (rt is -1 by default)', () => {
  const e = stand('playanimation @e[tag=smoothie:mbe] animation.player.attack.positions none 0 "v.Lxbasepos=16;v.Rzbasepos=32;v.Txbasepos=8;" c');
  assert.deepEqual(centre(handMatrix(e, 'L')), [0.5 + 1 + 0.5, 2.5, 0.5]);
  assert.deepEqual(centre(handMatrix(e, 'R')), [0.5 - 0.5, 2.5, 0.5 + 2]);
});

test('a hand\'s rotation turns its block about its centre, and the positions are in 1/16 block', () => {
  const e = stand('playanimation @e[tag=smoothie:mbe] animation.player.attack.positions none 0 "v.Lzrot=90;v.xpos=8;v.ypos=16;" c');
  assert.deepEqual(centre(handMatrix(e, 'L')).map((x) => +x.toFixed(9)), [1, 3.5, 0.5]);
  assert.deepEqual(centre(handMatrix(e, 'R')).map((x) => +x.toFixed(9)), [1, 3.5, 0.5]);
  const m = handMatrix(e, 'L');
  const r = handMatrix(e, 'R');
  assert.ok(Math.abs(m[0] - r[0]) > 0.5, 'only the left block is turned');
});

test('the set command knows the SDBE variables and rejects others', () => {
  assert.match(transformCommand({ selector: '@e[tag=a]', values: { Lxbasepos: 4, scale: 2 } }), /"v\.Lxbasepos=4;v\.scale=2;"/);
  assert.throws(() => transformCommand({ selector: '@e', values: { bogus: 1 } }), /Unknown SDBE variable/);
  assert.equal(new Set(SDBE_VARIABLES.map((v) => v.name)).size, SDBE_VARIABLES.length);
});

test('q.is_name_any compares the executor\'s name tag with each string argument', () => {
  const sim = new Simulation(parse('a = ent(type=armor_stand, position=(0.5, 2, 0.5), name="b", tags=["t"])\n'));
  const cmd = `/playanimation @e[tag=t] animation.player.attack.positions none 0 "v.s=q.is_name_any('c')==1?0.01:2;v.k=q.is_name_any('a')==1?-3.5:q.is_name_any('x','b')==1?3:7;v.n=q.is_name_any('b')+q.is_name_any(0);v.y=-200*t.time;" c`;
  assert.ok(sim.runCommand(cmd, null, [0, 0, 0]));
  const m = sim.world.entities[0].molang;
  assert.deepEqual([m.s, m.k, m.n, Number(m.y) + 0], [2, 3, 1, 0]);
  assert.equal(sim.runCommand('/playanimation @e[tag=t] animation.player.attack.positions none 0 "v.a=q.is_name_any();" c', null, [0, 0, 0]), false);
});

test('the scale acts in the body frame after the hand\'s turn: a hand turned against the body is squashed obliquely, the other is a plate', () => {
  const e = stand('playanimation @e[tag=smoothie:mbe] animation.player.attack.positions none 0 "v.rt=1;v.yscale=0.01;v.scale=7;v.xrot=45;v.zrot=35;v.rxrot=-45;v.rzrot=-35;" c');
  const cosines = (m: number[]) => {
    const c = [0, 1, 2].map((j) => [m[j], m[4 + j], m[8 + j]]);
    const d = (a: number[], b: number[]) => (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (Math.hypot(...a) * Math.hypot(...b));
    return [d(c[0], c[1]), d(c[0], c[2]), d(c[1], c[2])].map(Math.abs);
  };
  assert.equal(MAIN_HAND, 'R');
  assert.equal(OFF_HAND, 'L');
  assert.ok(Math.max(...cosines(handMatrix(e, MAIN_HAND))) > 0.4, 'the main hand block is skewed');
  assert.ok(Math.max(...cosines(handMatrix(e, OFF_HAND))) < 1e-9, 'the off hand block is a thin plate with square corners');
});

test('the base positions are scaled with the body (they sit inside the scale)', () => {
  const e = stand('playanimation @e[tag=smoothie:mbe] animation.player.attack.positions none 0 "v.Lxbasepos=16;v.scale=2;v.yscale=0.5;v.xpos=8;" c');
  assert.deepEqual(centre(handMatrix(e, 'L')), [0.5 + 0.5 + 2, 2.5, 0.5]);
});

test('a Molang expression with several statements must end its last statement with ";"', () => {
  assert.throws(() => parseMolang('v.a=1;v.b=2'), /Expected ";" after the last statement/);
  assert.throws(() => parseMolang('v.a=1;return v.a'), /Expected ";"/);
  assert.doesNotThrow(() => parseMolang('v.a=1;v.b=2;'));
  assert.doesNotThrow(() => parseMolang('v.a=1;'));
  assert.doesNotThrow(() => parseMolang('v.a+1'));
  assert.doesNotThrow(() => parseAnimationMolang('v.a=1;v.b'), 'pack files keep their lenient reading');
  const sim = new Simulation(parse(''));
  assert.equal(sim.runCommand('/playanimation @e animation.x none 0 "v.a=1;v.b=2" c', null, [0, 0, 0]), false);
});

test('a unary "+" in a command expression is an error (the game drops the whole expression silently)', () => {
  assert.throws(() => parseMolang('v.a=+1;'), /unary "\+"/);
  assert.throws(() => parseMolang('v.a=q.life_time>0?-2:+3;'), /unary "\+"/);
  assert.doesNotThrow(() => parseMolang('v.a=1+2;v.b=-3+4;'));
  assert.doesNotThrow(() => parseAnimationMolang('+1'), 'pack files keep their lenient reading');
});

test('Molang temporary variables are one store shared by every expression and every entity, until the world is reset', () => {
  const src = 'a = ent(type=armor_stand, position=(0.5, 2, 0.5), name="a", tags=["t"])\nb = ent(type=armor_stand, position=(2.5, 2, 0.5), name="b", tags=["t"])\n';
  const sim = new Simulation(parse(src));
  const play = (sel: string, expr: string) => assert.ok(sim.runCommand(`/playanimation ${sel} animation.x none 0 "${expr}" c`, null, [0, 0, 0]));
  play('@e[name=a]', 't.n=(t.n??0)+1;v.a=t.n;');
  play('@e[name=b]', 't.n=(t.n??0)+1;v.b=t.n;');
  const [a, b] = sim.world.entities;
  assert.deepEqual([a.molang.a, b.molang.b], [1, 2], 'a temp variable written for one entity is read by the next, in another expression');
  sim.advance();
  assert.equal(sim.world.molangTemp.n, 4, 'the animations run again once per tick, each adding to the same variable');
  sim.reset();
  assert.equal(sim.world.molangTemp.n, undefined, 'a reset clears them');
});

test('a block shown in a hand is blended when it is glass or ice and opaque otherwise', async () => {
  const { PackData } = await import('../src/resources/pack.ts');
  const { sdbeBatches } = await import('../src/plugins/sdbe/forward.ts');
  const p = new PackData();
  p.blockFaces = (id: string) => ({ up: id, down: id, north: id, south: id, east: id, west: id });
  const e = stand();
  e.items['slot.weapon.mainhand:0'] = { id: 'minecraft:red_stained_glass', count: 1, data: 0, components: {} } as never;
  e.items['slot.weapon.offhand:0'] = { id: 'minecraft:gold_block', count: 1, data: 0, components: {} } as never;
  const out = new Map();
  sdbeBatches(p, e, out);
  const by = (t: string) => [...out.values()].find((b: { texture: string }) => b.texture.includes(t));
  assert.ok(by('red_stained_glass').alpha < 1);
  assert.equal(by('gold_block').alpha, undefined);
});
