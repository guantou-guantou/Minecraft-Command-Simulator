// Found in the review of PR 7: two villagers saved under both type names lost their tags to each other.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { entityCommandCells } from '../src/bdx/entity-commands.ts';
import type { SavedEntity } from '../src/engine/structure.ts';
import { Simulation } from '../src/engine/simulation.ts';
import { parse } from '../src/language/parser.ts';
import { summonType } from '../src/nbt/summon-type.ts';

const saved = (type: string, tag: string, name: string | null = null): SavedEntity => ({ type, name, pos: [0.5, 1, 0.5], rot: [0, 0], tags: [tag], items: {} });

/** The tags of the entities after the exported commands ran, one line per entity in the order they were summoned. */
function summoned(entities: SavedEntity[]): string[] {
  const sim = new Simulation(parse('region(from=(-8, -8, -8), to=(48, 16, 16))\n'));
  const { cells } = entityCommandCells(entities, { start: [4, 1, 4], selfDestruct: false });
  for (const c of cells) {
    if (c.block.cb) assert.equal(sim.runCommand(`/${c.block.cb.command}`, null, c.pos.map((v) => v + 0.5) as [number, number, number]), true, c.block.cb.command);
  }
  return sim.world.entities.map((e) => `${e.type} ${[...e.tags].join(',')}`);
}

test('summonType changes villager_v2 only and keeps the prefix', () => {
  assert.deepEqual(['minecraft:villager_v2', 'villager_v2', 'minecraft:villager', 'minecraft:zombie_villager_v2', 'minecraft:cow'].map(summonType),
    ['minecraft:villager', 'villager', 'minecraft:villager', 'minecraft:zombie_villager_v2', 'minecraft:cow']);
});

test('villagers of both type names at one place keep their own tags', () => {
  const both = ['minecraft:villager A', 'minecraft:villager B'];
  assert.deepEqual(summoned([saved('minecraft:villager', 'A'), saved('minecraft:villager_v2', 'B')]), both);
  assert.deepEqual(summoned([saved('minecraft:villager_v2', 'A'), saved('minecraft:villager', 'B')]), both);
});

test('names that become the same in the commands count as the same name', () => {
  assert.deepEqual(summoned([saved('minecraft:cow', 'A', 'a"b'), saved('minecraft:cow', 'B', "a'b")]), ['minecraft:cow A', 'minecraft:cow B']);
});

// Second review of PR 7: the selector for an unnamed entity has no name filter, so it also matches named ones that came before.
test('named and unnamed villagers at one place keep their own tags in every order', () => {
  const named = (tag: string, name = 'Bob') => saved('minecraft:villager', tag, name);
  const plain = (tag: string) => saved('minecraft:villager', tag);
  const tags = (list: SavedEntity[]) => summoned(list).map((s) => s.split(' ')[1]);
  assert.deepEqual(tags([named('A'), plain('B')]), ['A', 'B']);
  assert.deepEqual(tags([plain('A'), named('B')]), ['A', 'B']);
  assert.deepEqual(tags([named('A'), plain('B'), named('C')]), ['A', 'B', 'C']);
  assert.deepEqual(tags([plain('A'), named('B'), plain('C')]), ['A', 'B', 'C']);
  assert.deepEqual(tags([named('A'), named('B', 'Eve'), plain('C')]), ['A', 'B', 'C']);
  // An empty name is written as no name.
  assert.deepEqual(tags([named('A'), named('B', '')]), ['A', 'B']);
});

test('types with and without the minecraft: prefix at one place count as the same type', () => {
  const types = ['villager', 'minecraft:villager', 'villager_v2', 'minecraft:villager_v2'];
  for (const a of types) for (const b of types) {
    assert.deepEqual(summoned([saved(a, 'A'), saved(b, 'B')]), ['minecraft:villager A', 'minecraft:villager B'], `${a} + ${b}`);
    assert.deepEqual(summoned([saved(a, 'A', 'Bob'), saved(b, 'B')]), ['minecraft:villager A', 'minecraft:villager B'], `${a} named + ${b}`);
  }
  assert.deepEqual(summoned([saved('cow', 'A'), saved('minecraft:cow', 'B')]), ['minecraft:cow A', 'minecraft:cow B']);
});

test('a different type or a place out of reach needs no extra mark', () => {
  const marks = (list: SavedEntity[]) => entityCommandCells(list, { start: [4, 1, 4], selfDestruct: false }).cells.some((c) => c.block.cb?.command.includes('add mcsim_old'));
  const far = { ...saved('villager', 'B'), pos: [2.5, 1, 0.5] as SavedEntity['pos'] };
  assert.equal(marks([saved('villager', 'A', 'Bob'), far]), false);
  assert.equal(marks([saved('villager', 'A'), saved('minecraft:cow', 'B')]), false);
  assert.equal(marks([saved('villager', 'A'), saved('villager', 'B', 'Bob')]), false);
  assert.equal(marks([saved('villager', 'A', 'Bob'), saved('villager', 'B')]), true);
});
