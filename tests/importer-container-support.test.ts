import assert from 'node:assert/strict';
import test from 'node:test';
import { byte, compound, list, short, string, type Nbt } from '../src/nbt/nbt.ts';
import { applyBlockEntity } from '../src/nbt/mcstructure.ts';
import type { BlockData } from '../src/engine/types.ts';
import { planImport } from '../src/importer/plan.ts';
import { CONTAINER_SIZE, SHULKER_BOX_IDS } from '../src/language/items.ts';
import { containerExtraNbtFields, isConsoleNbtContainer, isShulkerBox, stackContainerForBlock } from '../src/importer/container-support.ts';

const at: [number, number, number] = [0, 64, 0];

function item(slot: number, name: string, count = 1, tag?: Nbt): Nbt {
  return compound({ Slot: byte(slot), Count: byte(count), Name: string(name), Damage: short(0), ...(tag ? { tag } : {}) });
}
const swordTag = compound({ ench: list(10, [compound({ id: short(9), lvl: short(5) })]) });

function containerCell(id: string, items: Nbt[], extra: Record<string, Nbt> = {}): Parameters<typeof planImport>[0][number] {
  const block: BlockData = { id, states: {} };
  applyBlockEntity(block, compound({ id: string(id), Items: list(10, items), ...extra }));
  return { pos: [0, 0, 0], block };
}

test('all shulker box colors and undyed shulkers are known 27-slot workbench containers', () => {
  for (const id of SHULKER_BOX_IDS) {
    assert.equal(CONTAINER_SIZE[id], 27, id);
    assert.equal(isShulkerBox(id), true, id);
    assert.equal(isConsoleNbtContainer(id), true, id);
    assert.equal(stackContainerForBlock(id), 31, id);
    assert.equal(containerExtraNbtFields(id).has('facing'), true, id);
  }
});

test('measured protocol-898 stack container ids: storage containers 7, barrel 59, shulker 31', () => {
  assert.equal(stackContainerForBlock('minecraft:chest'), 7);
  assert.equal(stackContainerForBlock('minecraft:hopper'), 7);
  assert.equal(stackContainerForBlock('minecraft:barrel'), 59);
  assert.equal(isConsoleNbtContainer('minecraft:trapped_chest'), true);
  assert.equal(stackContainerForBlock('minecraft:trapped_chest'), 7);
  assert.equal(stackContainerForBlock('minecraft:dispenser'), 7);
  assert.equal(stackContainerForBlock('minecraft:dropper'), 7);
});

test('planner routes NBT items in hopper, barrel and colored shulkers to the workbench', () => {
  const p = planImport([
    containerCell('minecraft:hopper', [
      item(0, 'minecraft:apple', 4), item(1, 'minecraft:diamond_sword', 1, swordTag),
    ]),
    containerCell('minecraft:barrel', [
      item(0, 'minecraft:apple', 3), item(1, 'minecraft:diamond_sword', 1, swordTag),
    ]),
    containerCell('minecraft:red_shulker_box', [
      item(0, 'minecraft:diamond_chestplate', 1, compound({ Trim: compound({ Material: string('gold'), Pattern: string('sentry') }) })),
    ], { facing: byte(1) }),
  ], [], { at, nbtItems: true });
  assert.equal(p.degraded.length, 0);
  assert.deepEqual(p.consoleContainers.map((t) => t.block.id).sort(), [
    'minecraft:barrel', 'minecraft:hopper', 'minecraft:red_shulker_box',
  ].sort());
  assert.equal(p.consoleContainers.find((t) => t.block.id === 'minecraft:red_shulker_box')?.items[0]?.trim?.pattern, 'sentry');
});

test('hopper rejects slot 5 and shulker facing is the only extra NBT field accepted', () => {
  const badSlot = planImport([containerCell('minecraft:hopper', [item(5, 'minecraft:apple', 1)])], [], { at, nbtItems: true });
  assert.equal(badSlot.consoleContainers.length, 0);
  assert.equal(badSlot.degraded.length, 1);
  const badShulker = planImport([containerCell('minecraft:red_shulker_box', [item(0, 'minecraft:apple', 1)], { extra: byte(1) })], [], { at, nbtItems: true });
  assert.equal(badShulker.consoleContainers.length, 0);
  assert.equal(badShulker.degraded.length, 1);
});
