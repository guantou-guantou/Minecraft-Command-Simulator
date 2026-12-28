import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/language/parser.ts';
import { Simulation } from '../src/engine/simulation.ts';

const SRC = `A = ent(type=player, pos=(0.5, 4.0, 0.5), name=A)
B = ent(type=player, pos=(9.5, 4.0, 9.5), name=B)
h = ent(type=horse, pos=(5.5, 4.0, 5.5))
h2 = ent(type=horse, pos=(7.5, 4.0, 7.5))
boat = ent(type=boat, pos=(2.5, 4.0, 2.5))
`;
const world = () => new Simulation(parse(SRC));
const run = (s: Simulation, c: string) => s.runCommand(c, null, [0, 0, 0]);
const named = (s: Simulation, n: string) => s.world.entities.find((e) => e.name === n)!;
const horse = (s: Simulation, i = 0) => s.world.entities.filter((e) => e.type === 'minecraft:horse')[i];

test('start_riding mounts the rider and moves it to the ride by default', () => {
  const s = world();
  assert.equal(run(s, '/ride A start_riding @e[type=horse,c=1]'), true);
  assert.equal(named(s, 'A').vehicle, horse(s).id);
  assert.deepEqual(named(s, 'A').pos, horse(s).pos);
});

test('teleport_ride moves the ride to the rider instead', () => {
  const s = world();
  assert.equal(run(s, '/ride A start_riding @e[type=horse,c=1] teleport_ride'), true);
  assert.deepEqual(horse(s).pos, [0.5, 4, 0.5]);
  assert.equal(run(s, '/ride @a start_riding @e[type=horse,c=-1] teleport_ride'), false);
});

test('a one-seat ride takes riders until full, or none with if_group_fits', () => {
  const s = world();
  assert.equal(run(s, '/ride @a start_riding @e[type=horse,c=1] teleport_rider if_group_fits'), false);
  assert.equal(named(s, 'A').vehicle, undefined);
  assert.equal(run(s, '/ride @a start_riding @e[type=horse,c=1]'), true);
  assert.equal(s.world.entities.filter((e) => e.vehicle !== undefined).length, 1);
  assert.equal(run(s, '/ride @a start_riding @e[type=boat]'), true);
  assert.equal(s.world.entities.filter((e) => e.vehicle !== undefined).length, 2);
});

test('a ride cannot be a player, itself, or something that rides it', () => {
  const s = world();
  assert.equal(run(s, '/ride A start_riding B'), false);
  assert.equal(run(s, '/ride @e[type=horse,c=1] start_riding @e[type=horse,c=1]'), false);
  assert.equal(run(s, '/ride @e[type=horse,c=1] start_riding @e[type=horse,c=-1]'), true);
  assert.equal(run(s, '/ride @e[type=horse,c=-1] start_riding @e[type=horse,c=1]'), false);
});

test('stop_riding needs a rider, evict_riders works on an empty ride too', () => {
  const s = world();
  assert.equal(run(s, '/ride A stop_riding'), false);
  assert.equal(run(s, '/ride @e[type=horse] evict_riders'), true);
  assert.equal(run(s, '/ride A evict_riders'), false);
  run(s, '/ride A start_riding @e[type=horse,c=1]');
  assert.equal(run(s, '/ride @e[type=horse] evict_riders'), true);
  assert.equal(named(s, 'A').vehicle, undefined);
  run(s, '/ride A start_riding @e[type=horse,c=1]');
  assert.equal(run(s, '/ride A stop_riding'), true);
  assert.equal(run(s, '/ride A stop_riding'), false);
});

test('a ride that is removed releases its rider', () => {
  const s = world();
  run(s, '/ride A start_riding @e[type=horse,c=1]');
  run(s, '/kill @e[type=horse,c=1]');
  assert.equal(run(s, '/ride A stop_riding'), false);
});

test('summon_ride and summon_rider spawn at the target and mount', () => {
  const s = world();
  assert.equal(run(s, '/ride A summon_ride pig'), true);
  const pig = s.world.entities.find((e) => e.type === 'minecraft:pig')!;
  assert.equal(named(s, 'A').vehicle, pig.id);
  assert.deepEqual(pig.pos, [0.5, 4, 0.5]);
  assert.equal(run(s, '/ride A summon_ride cow skip_riders'), false);
  assert.equal(run(s, '/ride A summon_ride cow no_ride_change'), true);
  assert.equal(named(s, 'A').vehicle, pig.id);
  assert.equal(run(s, '/ride A summon_ride cow reassign_rides'), true);
  assert.equal(s.world.entities.filter((e) => e.type === 'minecraft:pig').length, 1);
  assert.equal(run(s, '/ride @e[type=horse,c=1] summon_rider zombie'), true);
  assert.equal(run(s, '/ride @e[type=horse,c=1] summon_rider zombie'), false);
  assert.equal(run(s, '/ride @e[type=boat] summon_rider zombie'), true);
});

test('ride reports no entity and bad syntax', () => {
  const s = world();
  assert.equal(run(s, '/ride @e[type=sheep] stop_riding'), false);
  assert.equal(run(s, '/ride A dance'), false);
  assert.equal(run(s, '/ride A summon_ride nosuchthing'), false);
});

test('event is accepted for matching entities and recorded', () => {
  const s = world();
  assert.equal(run(s, '/event entity @e[type=horse] minecraft:ageable_grow_up'), true);
  assert.ok(s.events.some((e) => e.type === 'trace' && /entity events come from a behavior pack/.test(e.message)));
  assert.equal(run(s, '/event entity @e[type=sheep] x'), false);
  assert.equal(run(s, '/event @s x'), false);
});
