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
