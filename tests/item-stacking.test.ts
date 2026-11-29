import { test } from 'node:test';
import assert from 'node:assert/strict';
import { maxStack, sameItemKind } from '../src/language/items.ts';

test('filled buckets do not stack, the empty bucket stacks to 16', () => {
  for (const id of ['water_bucket', 'lava_bucket', 'milk_bucket', 'powder_snow_bucket', 'cod_bucket', 'minecraft:axolotl_bucket']) assert.equal(maxStack(id), 1, id);
  assert.equal(maxStack('bucket'), 16);
  assert.equal(maxStack('stone'), 64);
});

test('items with the same components in a different key order stack', () => {
  const a = { id: 'minecraft:stone', count: 1, data: 0, components: { item_lock: { mode: 'lock_in_slot' }, can_place_on: { blocks: ['dirt'] } } };
  const b = { ...a, components: { can_place_on: { blocks: ['dirt'] }, item_lock: { mode: 'lock_in_slot' } } };
  assert.equal(sameItemKind(a, b), true);
  assert.equal(sameItemKind(a, { ...b, components: { can_place_on: { blocks: ['grass'] }, item_lock: { mode: 'lock_in_slot' } } }), false);
  assert.equal(sameItemKind({ ...a, components: { x: [1, 2] } }, { ...a, components: { x: [2, 1] } }), false);
});