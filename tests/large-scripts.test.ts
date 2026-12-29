import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import type { BdxCell } from '../src/bdx/bdx.ts';
import { cellsToMcsim } from '../src/convert/to-mcsim.ts';
import { Simulation } from '../src/engine/simulation.ts';
import { runTests, runTestsInSteps } from '../src/engine/testrun.ts';
import type { BlockData } from '../src/engine/types.ts';
import { World, cloneBlock } from '../src/engine/world.ts';
import { parse } from '../src/language/parser.ts';
import { NbtWriter, compound, double, float, int, list, long, readNbt, short, string, byte, type Nbt } from '../src/nbt/nbt.ts';

test('a structure with more than 130000 separate blocks can become a script', () => {
  const cells: BdxCell[] = Array.from({ length: 150_000 }, (_, i) => ({ pos: [i * 2, 0, 0], block: { id: 'minecraft:stone', states: {} } }));
  const r = cellsToMcsim(cells, [], { offset: [0, 0, 0], fills: true, entities: true, source: 'x' });
  assert.equal(r.stats.blocks, 150_000);
});

test('cloneBlock copies every part of a block', () => {
  const full: BlockData = {
    id: 'minecraft:chest', states: { a: 1, b: true }, cb: { command: 'say', delay: 2, power: 'always_on', line: 4, rotation: [1, 2], name: 'n', firstTick: true, track: false },
    items: { 'slot.container:0': { id: 'minecraft:stone', count: 1, data: 0, components: { x: { y: [1] } } } }, entityNbt: compound({ id: string('Chest'), l: list(3, [int(1)]) }),
  };
  const { items: _i, entityNbt: _n, ...bare } = full;
  for (const b of [full, bare]) {
    const c = cloneBlock(b);
    assert.deepEqual(c, b);
    assert.notEqual(c.states, b.states);
    assert.notEqual(c.cb, b.cb);
    assert.notEqual(c.cb!.rotation, b.cb!.rotation);
  }
  assert.notEqual(cloneBlock(full).items!['slot.container:0'].components, full.items!['slot.container:0'].components);
});

test('a block in the world does not follow changes of the object it was written from', () => {
  const w = new World(null);
  const b: BlockData = { id: 'minecraft:command_block', states: { facing_direction: 1 }, cb: { command: 'say a', delay: 0, power: 'always_on', line: 1, rotation: [0, 0] } };
  w.setBlockData([0, 0, 0], b);
  b.states.facing_direction = 2;
  b.cb!.command = 'say b';
  b.cb!.rotation[0] = 90;
  const kept = w.getBlockData([0, 0, 0]);
  assert.deepEqual([kept.states.facing_direction, kept.cb!.command, kept.cb!.rotation[0]], [1, 'say a', 0]);
});

test('the NBT writer keeps every kind of value when its buffer grows', () => {
  const each = (i: number): Nbt => compound({ // i starts at 1, because -0 reads back as 0
    b: byte(-(i % 100) - 1), s: short(-i), i: int(i * 100_003), l: long(BigInt(i) * -5_000_000_000n), f: float(i / 4), d: double(i / 3), t: string(`文字${i}`),
    by: { t: 'bytes', v: [i % 128, -1] }, is: { t: 'ints', v: [i, -i] }, ls: { t: 'longs', v: [BigInt(i)] }, e: list(8, []),
  });
  const root = compound({ all: list(10, Array.from({ length: 500 }, (_, i) => each(i + 1))), big: string('x'.repeat(60_000)) });
  const bytes = new NbtWriter().write(root, 'root');
  assert.deepEqual(readNbt(bytes), { name: 'root', value: root });
});

test('a command block inside fills names the first fill of its dimension, small or large', () => {
  const said = (text: string) => parse(text).diagnostics.map((d) => `${d.line}: ${d.message}`).filter((m) => m.includes('inside the fill'));
  const chain = 'chain a(pos=(1, 64, 1), facing=east):\n    /say a\n    /say b\n';
  assert.deepEqual(said(`fill(type=dirt, from=(2, 64, 1), to=(2, 64, 1))\nfill(type=stone, from=(0, 60, 0), to=(9, 70, 9))\n${chain}`), [
    '4: Command block at (1, 64, 1) is inside the fill(...) on line 2',
    '5: Command block at (2, 64, 1) is inside the fill(...) on line 1',
  ]);
  assert.deepEqual(said(`fill(type=stone, from=(0, 60, 0), to=(9, 70, 9), dm=nether)\nfill(type=stone, from=(1, 64, 1), to=(1, 64, 1), dm=nether)\n${chain}`), []);
});

test('a fill past the safe integers is checked without counting through its cells', () => {
  // In another process, because an endless loop here could not be stopped by a time limit of the test.
  const script = (at: string, pos = '0,0,0') => `fill(type=stone, from=(${at}), to=(${at}))\nchain a(pos=(${pos})):\n    /say ok\n`;
  const scripts = [script('1e16,0,0'), script('0,-1e16,0'), script('0,0,1e300'), script('9007199254740991,0,0'), script('1e16,0,0', '1e16,0,0')];
  const code = `import { parse } from ${JSON.stringify(new URL('../src/language/parser.ts', import.meta.url).href)};
    console.log(JSON.stringify(${JSON.stringify(scripts)}.map((s) => parse(s).diagnostics.map((d) => d.line + ': ' + d.message))));`;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 20_000 });
  assert.equal(run.error, undefined);
  assert.equal(run.status, 0, run.stderr);
  const outside = (at: string) => `1: fill(...) from (${at}) to (${at}) is outside the simulated region`;
  const big = '10000000000000000, 0, 0';
  assert.deepEqual(JSON.parse(run.stdout), [
    [outside(big)], [outside('0, -10000000000000000, 0')], [outside('0, 0, 1e+300')], [outside('9007199254740991, 0, 0')],
    [outside(big), `3: Command block at (${big}) is inside the fill(...) on line 1`, `3: Command block at (${big}) is outside the simulated region`],
  ]);
});

const SCRIPT = `chain a:\n    /say hi\n${Array.from({ length: 6 }, (_, i) => `test t${i}:\n    run a\n    expect chat contains "${i === 3 ? 'no' : 'hi'}"\n`).join('')}`;

test('tests run in steps give the results of a run in one go, and let other work in between', async () => {
  const program = parse(SCRIPT);
  const names = new Set(program.tests.map((t) => t.name));
  let others = 0;
  const timer = setInterval(() => others++, 0);
  const seen: number[] = [];
  const makeSim = () => {
    const until = performance.now() + 4;
    while (performance.now() < until);
    return new Simulation(program);
  };
  const steps = await runTestsInSteps(program, makeSim, names, (r) => { seen.push(r.length); return true; }, 1);
  clearInterval(timer);
  assert.deepEqual(steps, runTests(program));
  assert.deepEqual(seen, [1, 2, 3, 4, 5, 6]);
  assert.ok(others >= 3);
});

test('a run in steps can be stopped and runs only the named tests', async () => {
  const program = parse(SCRIPT);
  const slow = () => { const until = performance.now() + 4; while (performance.now() < until); return new Simulation(program); };
  const part = await runTestsInSteps(program, slow, new Set(['t1', 't3', 't5']), (r) => r.length < 2, 1);
  assert.deepEqual(part.map((r) => [r.name, r.passed]), [['t1', true], ['t3', false]]);
});
