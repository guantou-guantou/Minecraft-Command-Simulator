import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BLOCK_STATE_SET, STATE_SETS, STATE_TYPES } from '../src/language/block-states.generated.ts';
import { BLOCK_IDS } from '../src/language/ids.generated.ts';
import { statesOf, valuesOf } from '../src/language/block-states.ts';

test('the generated data is consistent: every state has a type, every block exists, every set is used', () => {
  for (const set of STATE_SETS) for (const s of set) assert.ok(s in STATE_TYPES, s);
  const ids = new Set(BLOCK_IDS);
  assert.deepEqual(Object.keys(BLOCK_STATE_SET).filter((b) => !ids.has(b)), []);
  assert.deepEqual(new Set(Object.values(BLOCK_STATE_SET)).size, STATE_SETS.length);
});

test('the states of well known blocks', () => {
  assert.deepEqual(statesOf('command_block'), ['conditional_bit', 'facing_direction']);
  assert.deepEqual(statesOf('minecraft:chain_command_block'), ['conditional_bit', 'facing_direction']);
  assert.deepEqual(statesOf('chest'), ['minecraft:cardinal_direction']);
  assert.deepEqual(statesOf('stone'), []);
  assert.deepEqual(statesOf('nosuchblock'), []);
});

test('values: booleans are true and false, the hand-written lists are used, and unknown states offer nothing', () => {
  assert.deepEqual(valuesOf('conditional_bit').map((v) => v.value), ['true', 'false']);
  assert.deepEqual(valuesOf('facing_direction').map((v) => v.value), ['0', '1', '2', '3', '4', '5']);
  assert.deepEqual(valuesOf('bite_counter'), []);
});
