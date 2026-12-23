import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/language/parser.ts';
import { Simulation } from '../src/engine/simulation.ts';

const sim = () => new Simulation(parse('Alex = ent(type=player, pos=(0, 0, 0), name=Alex)\nBob = ent(type=player, pos=(1, 0, 0), name=Bob)\n'));
const lastText = (s: Simulation) => {
  const chats = s.events.flatMap((e) => (e.type === 'chat' && e.kind !== 'error' ? [e.text] : []));
  return chats[chats.length - 1];
};

test('say replaces every selector, wherever it stands, and leaves an @ before other letters as written', () => {
  const s = sim();
  assert.equal(s.runCommand('/say hi @a', null, [0, 0, 0]), true);
  assert.equal(lastText(s), 'hi Alex, Bob');
  assert.equal(s.runCommand('/say mail me at a@x.com or 5pm@home', null, [0, 0, 0]), true);
  assert.equal(lastText(s), 'mail me at a@x.com or 5pm@home');
  assert.equal(s.runCommand('/say a@a.com', null, [0, 0, 0]), true);
  assert.equal(lastText(s), 'aAlex, Bob.com');
  assert.equal(s.runCommand('/say @p', null, [0, 0, 0]), true);
  assert.equal(lastText(s), 'Alex');
  assert.equal(s.runCommand('/say @a[name=Bob]!', null, [0, 0, 0]), true);
  assert.equal(lastText(s), 'Bob!');
});

test('me and title use the same rule', () => {
  const s = sim();
  assert.equal(s.runCommand('/me waves to @a[name=Bob] at b@y.org', null, [0, 0, 0]), true);
  assert.match(lastText(s), /waves to Bob at b@y\.org$/);
  assert.equal(s.runCommand('/title @a title see @home', null, [0, 0, 0]), true);
});
test('scoreboard players set/add/remove * applies to everything that has a score in any objective', () => {
  const s = new Simulation(parse('Alex = ent(type=player, pos=(0, 0, 0), name=Alex)\n'));
  const run = (c: string) => s.runCommand(c, null, [0, 0, 0]);
  run('/scoreboard objectives add a dummy');
  run('/scoreboard objectives add b dummy');
  run('/scoreboard players set Alex a 5');
  run('/scoreboard players set Fake a 7');
  run('/scoreboard players set Other b 1');
  const get = (name: string, obj: string) => s.world.scores.get(obj)!.get(s.world.scores.get(obj)!.has(`n:${name}`) ? `n:${name}` : `e:${s.findEntity(name)?.id}`);
  assert.equal(run('/scoreboard players add * a 2'), true);
  // Probe pack 02 (C07): a holder without a score in this objective gets one.
  assert.deepEqual([get('Alex', 'a'), get('Fake', 'a'), get('Other', 'a'), get('Other', 'b')], [7, 9, 2, 1]);
  assert.equal(run('/scoreboard players remove * a 1'), true);
  assert.deepEqual([get('Alex', 'a'), get('Fake', 'a')], [6, 8]);
  assert.equal(run('/scoreboard players set * a 0'), true);
  assert.deepEqual([get('Alex', 'a'), get('Fake', 'a'), get('Other', 'b')], [0, 0, 1]);
  assert.equal(s.world.scores.get('a')!.has('n:*'), false);
  assert.equal(run('/scoreboard players set * b 3'), true);
  assert.equal(get('Other', 'b'), 3);
  assert.equal(get('Alex', 'b'), 3);
});

test('scoreboard * is a wildcard in operation, random, test and execute if score too', () => {
  const s = new Simulation(parse('Alex = ent(type=player, pos=(0, 0, 0), name=Alex)\n'));
  const run = (c: string) => s.runCommand(c, null, [0, 0, 0]);
  const get = (name: string, obj: string) => s.world.scores.get(obj)!.get(s.world.scores.get(obj)!.has(`n:${name}`) ? `n:${name}` : `e:${s.findEntity(name)?.id}`);
  run('/scoreboard objectives add a dummy');
  run('/scoreboard objectives add b dummy');
  run('/scoreboard players set Alex a 5');
  run('/scoreboard players set Fake a 7');
  run('/scoreboard players set Other b 2');
  assert.equal(run('/scoreboard players operation * a += Other b'), true);
  assert.deepEqual([get('Alex', 'a'), get('Fake', 'a')], [7, 9]);
  assert.equal(run('/scoreboard players operation Alex a = * b'), true);
  assert.equal(get('Alex', 'a'), 2);
  assert.equal(run('/scoreboard players operation Alex a = * a'), true);
  assert.equal(run('/scoreboard players random * a 3 3'), false);
  assert.equal(run('/scoreboard players random * a 3 4'), true);
  assert.ok(['Alex', 'Fake', 'Other'].every((n) => [3, 4].includes(get(n, 'a')!)));
  run('/scoreboard players set * a 3');
  assert.equal(s.world.scores.get('a')!.has('n:*'), false);
  assert.equal(run('/execute if score * b matches 2 run say one'), true);
  assert.equal(run('/execute if score * a matches 3 run say two'), false);
});
