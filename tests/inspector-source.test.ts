import assert from 'node:assert/strict';
import test from 'node:test';
import { Simulation } from '../src/engine/simulation.ts';
import { parse } from '../src/language/parser.ts';
import { sourceOfBlock, sourceOfEntity } from '../src/ui/inspectorSource.ts';

const SCRIPT = [
  'a = ent(type=armor_stand, position=(0, 0, 0))',
  'ent(type=pig, position=(4, 0, 4))',
  'block(type=gold_block, pos=(1, 2, 3))',
  'fill(type=stone, from=(10, 0, 10), to=(12, 0, 12))',
  'chain c at (5, 5, 5):',
  '    /say hi',
].join('\n');

test('an entity declared with a name jumps to its declaration; an unnamed one does not', () => {
  const program = parse(SCRIPT);
  const sim = new Simulation(program);
  const named = sim.world.entities.find((e) => e.handle === 'a')!;
  const pig = sim.world.entities.find((e) => e.type === 'minecraft:pig')!;
  assert.equal(sourceOfEntity(program, named), 1);
  assert.equal(sourceOfEntity(program, pig), null);
});

test('declared and filled blocks jump to their declaration while they are still what was declared', () => {
  const program = parse(SCRIPT);
  const sim = new Simulation(program);
  const gold = sim.world.dimension('overworld').blocks.get('1,2,3')!;
  assert.deepEqual(sourceOfBlock(program, gold, 'overworld', '1,2,3'), { line: 3, kind: 'decl' });
  const stone = sim.world.dimension('overworld').blocks.get('11,0,11')!;
  assert.deepEqual(sourceOfBlock(program, stone, 'overworld', '11,0,11'), { line: 4, kind: 'decl' });
  assert.equal(sourceOfBlock(program, { ...gold, id: 'minecraft:dirt' }, 'overworld', '1,2,3'), null);
  assert.equal(sourceOfBlock(program, gold, 'nether', '1,2,3'), null);
});

test('a command block jumps to its chain line only while the command is still the one written there', () => {
  const program = parse(SCRIPT);
  const sim = new Simulation(program);
  const cb = sim.world.dimension('overworld').blocks.get('5,5,5')!;
  assert.deepEqual(sourceOfBlock(program, cb, 'overworld', '5,5,5'), { line: 6, kind: 'chain' });
  const changed = { ...cb, cb: { ...cb.cb!, command: 'say changed' } };
  assert.equal(sourceOfBlock(program, changed, 'overworld', '5,5,5'), null);
});
