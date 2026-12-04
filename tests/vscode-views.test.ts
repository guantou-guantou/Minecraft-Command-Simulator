import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sessions } from '../vscode/src/session.ts';
import { profileNodes, worldNodes } from '../vscode/src/views.ts';

const SRC = 'A = ent(type=player, pos=(0.5, 4.0, 0.5), name=A)\n/scoreboard objectives add n dummy\nchain a at (0, 0, 0):\n    /scoreboard players set A n 7\n    /execute as @a \\\n        run say hi\n    /nosuchcommand\n';

function ran() {
  const s = new Sessions();
  s.act('u', SRC, 'run', { file: 'f', all: true }, 0);
  const session = s.get('u')!;
  return { sim: session.world!, text: session.text };
}

test('the world view shows the clock, scores, entities and blocks', () => {
  const { sim } = ran();
  const nodes = worldNodes(sim);
  assert.deepEqual(nodes.map((n) => n.label), ['Clock', 'Scoreboard', 'Entities', 'Blocks']);
  const score = nodes[1].children!.find((n) => n.label === 'n')!;
  assert.deepEqual(score.children!.map((c) => [c.label, c.description]), [['A', '7']]);
  const player = nodes[2].children!.find((n) => n.label === 'A')!;
  assert.equal(player.description, 'player');
  assert.equal(player.children!.find((c) => c.label === 'position')!.description, '(0.5, 4, 0.5)');
  assert.match(nodes[3].description!, /non-air/);
});

test('the profile view lists the commands that ran with their counts, and the line a click jumps to', () => {
  const { sim, text } = ran();
  const nodes = profileNodes(sim, text);
  const exec = nodes.find((n) => n.label.startsWith('/execute'))!;
  assert.match(exec.description!, /1 run\(s\)/);
  assert.equal(exec.line, 4);
  const bad = nodes.find((n) => n.label === '/nosuchcommand')!;
  assert.match(bad.description!, /1 failed/);
  assert.equal(bad.line, 6);
});

test('a world nothing has run in says so', () => {
  const s = new Sessions();
  s.act('u', SRC, 'reset', { file: 'f' });
  const fresh = new Sessions();
  fresh.act('v', SRC, 'command', { file: 'f', commands: [] });
  const sess = fresh.get('v')!;
  assert.deepEqual(profileNodes(sess.world!, sess.text).map((n) => n.label), ['No command has run yet']);
});
