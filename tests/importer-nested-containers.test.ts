import assert from 'node:assert/strict';
import test from 'node:test';
import { byte, compound, int, list, short, string, type Nbt } from '../src/nbt/nbt.ts';
import { applyBlockEntity } from '../src/nbt/mcstructure.ts';
import type { BlockData } from '../src/engine/types.ts';
import { planImport } from '../src/importer/plan.ts';
import { nestedContainerProblem } from '../src/importer/container-support.ts';

const at: [number, number, number] = [0, 64, 0];

function stack(slot: number, id: string, count = 1, extra: Record<string, Nbt> = {}): Nbt {
  return compound({ Slot: byte(slot), Count: byte(count), Name: string(id), Damage: short(0), WasPickedUp: byte(0), ...extra });
}

function nestedItem(slot: number, id: string, items: Nbt[], states: Record<string, Nbt> = {}): Nbt {
  return stack(slot, id, 1, {
    Block: compound({
      name: string(id),
      states: compound(states),
      val: short(0),
      version: int(18168865),
    }),
    tag: compound({
      Findable: byte(0),
      IsIgnoreShuffle: byte(0),
      IsOpened: byte(0),
      Items: list(10, items),
      display: compound({ Lore: list(8, [string('(+DATA)')]) }),
    }),
  });
}

function containerCell(id: string, items: Nbt[]): Parameters<typeof planImport>[0][number] {
  const block: BlockData = { id, states: {} };
  applyBlockEntity(block, compound({ id: string('Chest'), Items: list(10, items) }));
  return { pos: [0, 0, 0], block };
}

test('container nesting rules: shulker in shulker is forbidden, chest/shulker combinations are allowed', () => {
  assert.match(nestedContainerProblem('minecraft:red_shulker_box', 'minecraft:blue_shulker_box') ?? '', /shulker box/);
  assert.equal(nestedContainerProblem('minecraft:red_shulker_box', 'minecraft:chest'), null);
  assert.equal(nestedContainerProblem('minecraft:chest', 'minecraft:red_shulker_box'), null);
  assert.equal(nestedContainerProblem('minecraft:chest', 'minecraft:barrel'), null);
});

test('planner: nested container item becomes a recursive ConsoleItemSpec and retains Block states', () => {
  const inner = nestedItem(1, 'minecraft:chest', [stack(0, 'minecraft:apple', 2)], {
    'minecraft:cardinal_direction': string('north'),
  });
  const outer = nestedItem(0, 'minecraft:red_shulker_box', [stack(0, 'minecraft:diamond', 3), inner]);
  const p = planImport([containerCell('minecraft:chest', [outer])], [], { at, nbtItems: true });
  assert.equal(p.degraded.length, 0);
  assert.equal(p.consoleContainers.length, 1);
  const spec = p.consoleContainers[0].items[0];
  assert.equal(spec.id, 'minecraft:red_shulker_box');
  assert.equal(spec.nested?.block.id, 'minecraft:red_shulker_box');
  assert.deepEqual(spec.nested?.block.states, {});
  assert.equal(spec.nested?.items[0].id, 'minecraft:diamond');
  const child = spec.nested?.items[1];
  assert.equal(child?.id, 'minecraft:chest');
  assert.equal(child?.nested?.block.id, 'minecraft:chest');
  assert.deepEqual(child?.nested?.block.states, { 'minecraft:cardinal_direction': 'north' });
  assert.equal(child?.nested?.items[0].id, 'minecraft:apple');
});

test('planner: named and enchanted items inside a nested container keep their workbench fields', () => {
  const sword = stack(0, 'minecraft:diamond_sword', 1, {
    tag: compound({
      display: compound({ Name: string('嵌套之剑') }),
      ench: list(10, [compound({ id: short(9), lvl: short(2) })]),
    }),
  });
  const outer = nestedItem(0, 'minecraft:red_shulker_box', [sword]);
  const p = planImport([containerCell('minecraft:chest', [outer])], [], { at, nbtItems: true });
  assert.equal(p.degraded.length, 0);
  const inner = p.consoleContainers[0].items[0].nested?.items[0];
  assert.equal(inner?.id, 'minecraft:diamond_sword');
  assert.equal(inner?.customName, '嵌套之剑');
  assert.deepEqual(inner?.enchantments, { sharpness: 2 });
});

test('planner: a shulker box inside a shulker box is rejected instead of silently flattened', () => {
  const inner = nestedItem(0, 'minecraft:blue_shulker_box', [stack(0, 'minecraft:apple', 2)]);
  const outer = nestedItem(0, 'minecraft:red_shulker_box', [inner]);
  const p = planImport([containerCell('minecraft:red_shulker_box', [outer])], [], { at, nbtItems: true });
  assert.equal(p.degraded.length, 1);
  assert.match(p.degraded[0].reason, /shulker box cannot contain another shulker box/);
});

test('planner: unknown nested block-entity fields are rejected, not turned into a plain item', () => {
  const nested = nestedItem(0, 'minecraft:red_shulker_box', [stack(0, 'minecraft:apple', 1)]);
  // add a field the importer does not rebuild to the nested red shulker's block-entity tag
  const raw = nested.v as Record<string, Nbt>;
  const tag = raw.tag.v as Record<string, Nbt>;
  tag.SecretField = int(7);
  const p = planImport([containerCell('minecraft:chest', [nested])], [], { at, nbtItems: true });
  assert.equal(p.degraded.length, 1);
  const commands = p.phases.flatMap((phase) => phase.batches.flat()).filter((cmd) => cmd.startsWith('replaceitem'));
  assert.deepEqual(commands, []);
});
