import assert from 'node:assert/strict';
import test from 'node:test';
import { buildRequestAbility } from '../src/importer/netease/abilities.ts';
import { buildBlockPickRequest } from '../src/importer/netease/block-pick.ts';
import { Reader } from '../src/importer/net/bytes.ts';

test('RequestAbility: ability id is a ZigZag varint32', () => {
  // A raw 9 decodes as -5 on the server, which silently drops the flight request.
  // ZigZag(9) is 18, and that form makes the live server answer UpdateAbilities flying=true.
  const pkt = buildRequestAbility(9, true);
  const r = new Reader(pkt);
  assert.equal(r.varint(), 184);
  assert.equal(r.zigzag(), 9, 'ability id 9 (Flying)');
  assert.equal(r.u8(), 1, 'value type = bool');
  assert.equal(r.bool(), true, 'flying=true');
  assert.equal(r.f32le(), 0, 'float placeholder');
});

test('BlockPickRequest: BlockPos Y is a ZigZag varint, not an unsigned varint', () => {
  const pkt = buildBlockPickRequest({ pos: [1100, 200, 1100], withData: true, hotbarSlot: 7 });
  const r = new Reader(pkt);
  assert.equal(r.varint(), 34);
  assert.deepEqual([r.zigzag(), r.zigzag(), r.zigzag()], [1100, 200, 1100]);
  assert.equal(r.bool(), true, 'withData');
  assert.equal(r.u8(), 7, 'hotbar slot');
});
