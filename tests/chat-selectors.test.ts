import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/language/parser.ts';
import { Simulation } from '../src/engine/simulation.ts';

const sim = () => new Simulation(parse('Alex = ent(type=player, pos=(0, 0, 0), name=Alex)\nBob = ent(type=player, pos=(1, 0, 0), name=Bob)\n'));
const lastText = (s: Simulation) => {
  const chats = s.events.flatMap((e) => (e.type === 'chat' && e.kind !== 'error' ? [e.text] : []));
  return chats[chats.length - 1];
};

test('say replaces valid selectors and leaves other @ text as written', () => {
  const s = sim();
  assert.equal(s.runCommand('/say hi @a', null, [0, 0, 0]), true);
  assert.equal(lastText(s), 'hi Alex, Bob');
  assert.equal(s.runCommand('/say mail me at a@x.com or 5pm@home', null, [0, 0, 0]), true);
  assert.equal(lastText(s), 'mail me at a@x.com or 5pm@home');
  assert.equal(s.runCommand('/say @player and @p', null, [0, 0, 0]), true);
  assert.equal(lastText(s), '@player and Alex');
  assert.equal(s.runCommand('/say @a[name=Bob]!', null, [0, 0, 0]), true);
  assert.equal(lastText(s), 'Bob!');
});

test('me and title use the same rule', () => {
  const s = sim();
  assert.equal(s.runCommand('/me waves to @a[name=Bob] at b@y.org', null, [0, 0, 0]), true);
  assert.match(lastText(s), /waves to Bob at b@y\.org$/);
  assert.equal(s.runCommand('/title @a title see @home', null, [0, 0, 0]), true);
});
test('scoreboard players set/add/remove * applies to everything that has a score in that objective', () => {
  const s = new Simulation(parse('Alex = ent(type=player, pos=(0, 0, 0), name=Alex)\n'));
  const run = (c: string) => s.runCommand(c, null, [0, 0, 0]);
  run('/scoreboard objectives add a dummy');
  run('/scoreboard objectives add b dummy');
  run('/scoreboard players set Alex a 5');
  run('/scoreboard players set Fake a 7');
  run('/scoreboard players set Other b 1');
  const get = (name: string, obj: string) => s.world.scores.get(obj)!.get(s.world.scores.get(obj)!.has(`n:${name}`) ? `n:${name}` : `e:${s.findEntity(name)?.id}`);
  assert.equal(run('/scoreboard players add * a 2'), true);
  assert.deepEqual([get('Alex', 'a'), get('Fake', 'a'), get('Other', 'b')], [7, 9, 1]);
  assert.equal(run('/scoreboard players remove * a 1'), true);
  assert.deepEqual([get('Alex', 'a'), get('Fake', 'a')], [6, 8]);
  assert.equal(run('/scoreboard players set * a 0'), true);
  assert.deepEqual([get('Alex', 'a'), get('Fake', 'a'), get('Other', 'b')], [0, 0, 1]);
  assert.equal(s.world.scores.get('a')!.has('n:*'), false);
  assert.equal(run('/scoreboard players set * b 3'), true);
  assert.equal(get('Other', 'b'), 3);
  assert.equal(get('Alex', 'b'), undefined);
});
