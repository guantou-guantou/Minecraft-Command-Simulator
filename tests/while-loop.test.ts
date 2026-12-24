import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/language/parser.ts';
import { Simulation } from '../src/engine/simulation.ts';
import { exportCommands, exportManifest } from '../src/export.ts';

const says = (s: Simulation) => s.events.flatMap((e) => (e.type === 'chat' && e.kind === 'say' ? [e.text] : []));
const errors = (s: Simulation) => s.events.flatMap((e) => (e.type === 'chat' && e.kind === 'error' ? [e.text] : []));
const make = (src: string, objectives = ['tmp']) => {
  const sim = new Simulation(parse(src));
  assert.deepEqual(sim.program.diagnostics, []);
  for (const o of objectives) sim.runCommand(`/scoreboard objectives add ${o} dummy`, null, [0, 0, 0]);
  return sim;
};
const score = (s: Simulation, obj: string, name: string) => s.world.scores.get(obj)?.get(`n:${name}`);

test('while <= N runs the commands N times in one tick and stops by itself', () => {
  const sim = make('chain a(pos=(0, 0, 0), facing=east):\n    while loop_1 tmp <= 8:\n        /say aaa\n');
  sim.activate('a');
  sim.advance(1);
  assert.equal(says(sim).length, 8);
  assert.equal(score(sim, 'tmp', 'loop_1'), 9);
  assert.deepEqual(errors(sim), []);
  assert.equal(sim.tick, 1);
});

test('while < N runs N-1 times; the count starts at 1', () => {
  const sim = make('chain a(pos=(0, 0, 0)):\n    while loop_1 tmp < 8:\n        /say aaa\n');
  sim.activate('a');
  sim.advance(1);
  assert.equal(says(sim).length, 7);
  const once = make('chain a(pos=(0, 0, 0)):\n    while loop_1 tmp < 1:\n        /say aaa\n');
  once.activate('a');
  once.advance(1);
  assert.equal(says(once).length, 1);
});

test('while compares with another score', () => {
  const sim = make('chain a(pos=(0, 0, 0)):\n    while loop_2 tmp <= limit tmp:\n        /say aaa\n');
  sim.runCommand('/scoreboard players set limit tmp 5', null, [0, 0, 0]);
  sim.activate('a');
  sim.advance(1);
  assert.equal(says(sim).length, 5);
  sim.runCommand('/scoreboard players set limit tmp 3', null, [0, 0, 0]);
  sim.activate('a');
  sim.advance(1);
  assert.equal(says(sim).length, 8);
});

test('several commands run in order every round, the ring grows by length', () => {
  const sim = make('chain a(pos=(0, 0, 0)):\n    while n tmp <= 3:\n        /say one\n        /say two\n        /say three\n');
  assert.equal(sim.program.chains[0].nodes.length, 1 + 6);
  sim.activate('a');
  sim.advance(1);
  assert.deepEqual(says(sim), ['one', 'two', 'three', 'one', 'two', 'three', 'one', 'two', 'three']);
});

test('the ring is 2 wide to the right of the direction of the chain, behind the blocks written before the loop', () => {
  const p = parse('chain a(pos=(0, 0, 0), facing=east):\n    /say first\n    while n tmp <= 2:\n        /say x\n');
  assert.deepEqual(p.diagnostics, []);
  const nodes = p.chains[0].nodes;
  assert.deepEqual(nodes.map((n) => [n.pos, n.facing]), [
    [[0, 0, 0], 'east'],
    [[1, 0, 0], 'east'],
    [[2, 0, 0], 'east'],
    [[3, 0, 0], 'south'],
    [[3, 0, 1], 'west'],
    [[2, 0, 1], 'north'],
  ]);
  assert.deepEqual(nodes.map((n) => n.cb.mode), ['imp', 'cha', 'cha', 'cha', 'cha', 'cha']);
  assert.ok(nodes.slice(2).every((n) => !n.cb.conditional && n.cb.delay === 0 && n.cb.power === 'always_on'));
  const north = parse('chain a(pos=(0, 0, 0), facing=north):\n    while n tmp <= 2:\n        /say x\n').chains[0].nodes;
  assert.deepEqual(north.map((n) => n.pos), [[0, 0, 0], [0, 0, -1], [0, 0, -2], [1, 0, -2], [1, 0, -1]]);
  const up = parse('chain a(pos=(0, 0, 0), facing=up):\n    while n tmp <= 2:\n        /say x\n').chains[0].nodes;
  assert.deepEqual(up.map((n) => n.pos), [[0, 0, 0], [0, 1, 0], [0, 2, 0], [1, 2, 0], [1, 1, 0]]);
});

test('the loop can be started by a block of another chain, and its first block takes cb(...) like any block', () => {
  const sim = make('chain h(pos=(-1, 0, 0), facing=east):\n    /say head\nchain a(pos=(0, 0, 0), facing=east):\n    cb(mode=cha, power=always_on)\n    while n tmp <= 3:\n        /say loop\n');
  sim.activate('h');
  sim.advance(1);
  assert.deepEqual(says(sim), ['head', 'loop', 'loop', 'loop']);
});

test('a delay on the block before the loop delays the whole loop', () => {
  const sim = make('chain a(pos=(0, 0, 0)):\n    cb(mode=imp, delay=3)\n    /say start\n    while n tmp <= 2:\n        /say loop\n');
  sim.activate('a');
  sim.advance(2); // a delay of 3 is two ticks after the signal (probe pack 04)
  assert.deepEqual(says(sim), []);
  sim.advance(1);
  assert.deepEqual(says(sim), ['start', 'loop', 'loop']);
});

test('the ring is saved as one structure like the user does once, and exported as a setup command', () => {
  const sim = make('chain a(pos=(0, 0, 0)):\n    while loop_1 tmp <= 2:\n        /say x\n');
  const ring = sim.library.get('mystructure:loop_1_ring') ?? sim.library.get('loop_1_ring');
  assert.deepEqual(ring?.size, [2, 1, 2]);
  assert.deepEqual([...sim.library.keys()], ['mystructure:loop_1_ring']);
  const text = exportCommands(sim.program.chains[0]);
  assert.ok(text.includes('# setup:'));
  assert.ok(text.includes('structure save loop_1_ring 1 0 0 2 0 1 false disk true'));
  assert.ok(text.includes('structure load loop_1_ring 1 0 0'));
  assert.ok(!text.includes('structure_void') && !text.includes('loop_1_c'));
  assert.ok(exportManifest(sim.program.chains[0]).includes('structure load loop_1_ring 1 0 0'));
  assert.ok(!/<<|>>/.test(text));
});

test('while mistakes are reported on the right line', () => {
  const messages = (src: string) => parse(src).diagnostics.map((d) => `${d.line}: ${d.message}`);
  const has = (src: string, re: RegExp) => assert.ok(messages(src).some((m) => re.test(m)), `${src} -> ${messages(src).join(' | ')}`);
  has('chain a(pos=(0,0,0)):\n    while 1bad tmp <= 3:\n        /say x\n', /not a valid loop name/);
  has('chain a(pos=(0,0,0)):\n    while l tmp <= x:\n        /say x\n', /not a whole number/);
  has('chain a(pos=(0,0,0)):\n    while l tmp = 3:\n        /say x\n', /write `while/);
  has('chain a(pos=(0,0,0)):\n    while l tmp <= 3:\n        cb(delay=2)\n        /say x\n', /cb\(\.\.\.\) is not allowed inside the loop/);
  has('chain a(pos=(0,0,0)):\n    while l tmp <= 3:\n', /needs at least one command/);
  has('chain a(pos=(0,0,0)):\n    while l tmp <= 3:\n        /say x\n    /say after\n', /must be the last part|after/);
  has('chain a(pos=(0,0,0)):\n    while l tmp <= 3:\n        /say x\nchain b(pos=(0,5,0)):\n    while l tmp <= 3:\n        /say y\n', /already used/);
  has('chain a:\n    while l tmp <= 3:\n        /say x\n', /needs a chain with a position/);
  has('chain a(pos=(0,0,0)):\n    if:\n        /say a\n    run:\n        /say b\n    while l tmp <= 3:\n        /say x\n', /cannot be combined|must contain exactly/);
});

test('a ring that has a spare cell is filled with a pass block', () => {
  const sim = make('chain a(pos=(0, 0, 0)):\n    while tmp n <= 2:\n        /say one\n        /say two\n        /say three\n'.replace('tmp n', 'n tmp'));
  const nodes = sim.program.chains[0].nodes;
  assert.equal(nodes.length, 1 + 6);
  assert.equal(nodes.filter((n) => n.command === '').length, 1);
  sim.activate('a');
  sim.advance(1);
  assert.deepEqual(says(sim), ['one', 'two', 'three', 'one', 'two', 'three']);
  const small = make('chain a(pos=(0, 0, 0)):\n    while n tmp <= 2:\n        /say one\n        /say two\n');
  assert.equal(small.program.chains[0].nodes.length, 1 + 4);
  assert.equal(small.program.chains[0].nodes.filter((n) => n.command === '').length, 0);
});

test('the structure the loop saves survives a shared library, as the interface uses it, and a reset', () => {
  const shared = new Map<string, import('../src/engine/structure.ts').StructureTemplate>();
  const sim = new Simulation(parse('chain a(pos=(0, 0, 0)):\n    while temp a <= 8:\n        /say aaa\n'), shared);
  assert.deepEqual([...shared.keys()], ['mystructure:temp_ring']);
  sim.runCommand('/scoreboard objectives add a dummy', null, [0, 0, 0]);
  sim.activate('a');
  sim.advance(1);
  assert.equal(says(sim).length, 8);
  shared.clear();
  sim.reset();
  assert.equal(shared.size, 1);
  sim.runCommand('/scoreboard objectives add a dummy', null, [0, 0, 0]);
  sim.activate('a');
  sim.advance(1);
  assert.equal(says(sim).length, 8);
});
test('only the refresher checks the score: the business and counter blocks hold the commands as written', () => {
  const sim = make('chain a(pos=(0, 0, 0)):\n    while loop_1 tmp <= 3:\n        /say aaa\n');
  const commands = sim.program.chains[0].nodes.map((n) => n.command);
  assert.deepEqual(commands.slice(0, 3), ['scoreboard players set loop_1 tmp 1', 'say aaa', 'scoreboard players add loop_1 tmp 1']);
  assert.equal(commands.filter((c) => c.startsWith('execute if score')).length, 1);
  assert.ok(commands.at(-1)!.startsWith('execute if score loop_1 tmp matches ..3 run structure load loop_1_ring '));
  const limit = make('chain a(pos=(0, 0, 0)):\n    while loop_2 tmp <= limit tmp:\n        /say aaa\n');
  assert.ok(limit.program.chains[0].nodes.at(-1)!.command.startsWith('execute if score loop_2 tmp <= limit tmp run structure load '));
});
test('a while loop can be the last part of a run:, behind the block that switches the head back', () => {
  const src = 'A = ent(type=player, pos=(0, 0, 0), name=A, tags=["go"])\nchain a at (0, 0, 0):\n    if:\n        /execute if entity @a[tag=go]\n    run:\n        /say start\n        while loop_1 tmp <= 3:\n            /say x\n';
  const sim = make(src);
  const nodes = sim.program.chains[0].nodes.map((n) => n.command);
  assert.equal(nodes[nodes.length - 1].startsWith('execute if score loop_1 tmp matches ..3 run structure load loop_1_ring '), true);
  const restore = nodes.findIndex((c) => c.startsWith('setblock') && c.includes('command_block') && !c.includes('chain_command_block'));
  const init = nodes.indexOf('scoreboard players set loop_1 tmp 1');
  assert.ok(restore > 0 && init === restore + 1, `restore ${restore}, init ${init}`);
  sim.activate('a');
  sim.advance(1);
  assert.deepEqual(says(sim), ['start', 'x', 'x', 'x']);
  assert.deepEqual([...sim.library.keys()], ['mystructure:loop_1_ring']);
  sim.advance(1);
  assert.deepEqual(says(sim), ['start', 'x', 'x', 'x', 'start', 'x', 'x', 'x']);
  const none = make(src.replace('tags=["go"]', 'tags=["no"]'));
  none.activate('a');
  none.advance(2);
  assert.deepEqual(says(none), []);
});

test('while in a nested run:, and the mistakes around a while in run:', () => {
  const ok = parse('chain a at (0, 0, 0):\n    if:\n        /say a\n    run:\n        /say b\n        if:\n            /say c\n        run:\n            /say d\n            while n tmp <= 2:\n                /say e\n');
  assert.deepEqual(ok.diagnostics, []);
  const messages = (src: string) => parse(src).diagnostics.map((d) => `${d.line}: ${d.message}`);
  const has = (src: string, re: RegExp) => assert.ok(messages(src).some((m) => re.test(m)), `${src} -> ${messages(src).join(' | ')}`);
  has('chain a at (0, 0, 0):\n    if:\n        /say a\n        while n tmp <= 2:\n            /say e\n    run:\n        /say b\n', /cannot contain while|if: is one|one command/);
  has('chain a at (0, 0, 0):\n    if:\n        /say a\n    run:\n        /say b\n        while n tmp <= 2:\n            /say e\n        /say after\n', /./);
  assert.deepEqual(messages('chain a at (0, 0, 0):\n    if:\n        /say a\n    run:\n        while n tmp <= 2:\n            /say e\n'), []);
  has('chain a at (0, 0, 0):\n    if:\n        /say a\n    run:\n        /say b\n        while n tmp <= 2:\n            /say e\nchain b at (0, 5, 0):\n    while n tmp <= 2:\n        /say f\n', /already used/);
});
test('run: can hold only a while loop, and the first block of a chain or of run: may be conditional', () => {
  const src = 'A = ent(type=player, pos=(0, 0, 0), name=A, tags=["go"])\nchain a at (0, 0, 0):\n    if:\n        /execute if entity @a[tag=go]\n    run:\n        while loop_1 tmp <= 3:\n            /say x\n';
  const sim = make(src);
  const nodes = sim.program.chains[0].nodes;
  assert.equal(nodes.findIndex((n) => n.command === 'scoreboard players set loop_1 tmp 1') > 0, true);
  sim.activate('a');
  sim.advance(1);
  assert.deepEqual(says(sim), ['x', 'x', 'x']);
  sim.advance(1);
  assert.deepEqual(says(sim), ['x', 'x', 'x', 'x', 'x', 'x']);
  const head = parse('chain a at (0, 0, 0):\n    if:\n        cb(mode=rep, power=needs_redstone, conditional=true)\n        /list\n    run:\n        /say aaa\n        while loop test <= 8:\n            /say bbb\nchain b at (20, 0, 0):\n    /say bbb\n');
  assert.deepEqual(head.diagnostics, []);
  const cond = new Simulation(parse('chain c(pos=(0, 0, 0)):\n    cb(conditional=true)\n    /say never\nchain d(pos=(0, 5, 0), facing=down):\n    /say d\n'));
  cond.activate('c');
  cond.advance(1);
  assert.deepEqual(says(cond), []);
});
test('a conditional chain head runs only when a block of another chain points at it and succeeded', () => {
  const src = (up: string) => `chain u(pos=(0, 0, 0), facing=east):\n    ${up}\nchain d(pos=(1, 0, 0), facing=east):\n    cb(mode=cha, conditional=true)\n    /say down\n`;
  const ok = new Simulation(parse(src('/say up')));
  ok.activate('u');
  ok.advance(1);
  assert.deepEqual(says(ok), ['up', 'down']);
  const bad = new Simulation(parse(src('/execute if entity @e[type=zombie]')));
  bad.activate('u');
  bad.advance(1);
  assert.deepEqual(says(bad), []);
});
test('reset clears the cells that ran in the last tick', () => {
  const sim = new Simulation(parse('chain a(pos=(0, 0, 0)):\n    /say hi\n'));
  sim.activate('a');
  sim.advance(1);
  assert.equal(sim.ranLastTick().size > 0, true);
  sim.reset();
  assert.equal(sim.ranLastTick().size, 0);
  assert.deepEqual(sim.ranOrderLastTick(), []);
});

test('a loop finishes all its rounds before another chain that is due in the same tick starts', () => {
  const sim = make('chain a(pos=(0, 0, 0)):\n    while n tmp <= 3:\n        /say loop\n        /say body\nchain b(pos=(0, 0, 10)):\n    /say b1\n    /say b2\n');
  sim.activate('a');
  sim.activate('b');
  sim.advance(1);
  assert.deepEqual(says(sim), ['loop', 'body', 'loop', 'body', 'loop', 'body', 'b1', 'b2']);
});

test('a ring that is rewritten with clone runs again in the same tick, one that is not runs once', () => {
  const ring = (y: number, last: string) => `/say round\n    cb(facing=south)\n    /scoreboard players add n tmp 1\n    cb(facing=west)\n    pass\n    cb(facing=north)\n    ${last}\n`;
  const reload = '/execute if score n tmp matches ..3 run clone 1 5 0 2 5 1 1 0 0';
  const script = (last: string) => `chain a(pos=(0, 0, 0), facing=east):\n    /scoreboard players set n tmp 0\n    ${ring(0, last)}chain copy(pos=(1, 5, 0), facing=east):\n    cb(mode=cha)\n    ${ring(5, last)}`;
  for (const [last, rounds] of [[reload, 4], ['/say end', 1]] as const) {
    const sim = make(script(last));
    sim.activate('a');
    sim.advance(1);
    assert.equal(says(sim).filter((t) => t === 'round').length, rounds);
    assert.deepEqual(errors(sim), []);
  }
});
