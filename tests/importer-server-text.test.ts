import assert from 'node:assert/strict';
import test from 'node:test';
import { Writer } from '../src/importer/net/bytes.ts';
import { parseCommandOutput, parseText, plainJson, receiptOutput } from '../src/importer/netease/server-text.ts';

const w = () => new Writer();

test('Text 包：聊天、系统消息、翻译消息', () => {
  const chat = w().u8(9).u8(1).bool(false).str('Steve').str('hello').str('').str('').end();
  assert.deepEqual(parseText(chat), ['<Steve> hello']);
  const sys = w().u8(9).u8(6).bool(false).str('welcome').str('').str('').end();
  assert.deepEqual(parseText(sys), ['welcome']);
  const tr = w().u8(9).u8(2).bool(true).str('commands.list').varint(2).str('1').str('10').str('').str('').end();
  assert.deepEqual(parseText(tr), ['commands.list(1, 10)']);
  const json = w().u8(9).u8(10).bool(false).str('{"rawtext":[{"text":"a"},{"text":"b"}]}').str('').str('').end();
  assert.deepEqual(parseText(json), ['ab']);
  assert.deepEqual(parseText(new Uint8Array([9, 1])), []);
});

test('CommandOutput 包：消息和参数，坏包返回空', () => {
  const p = w().u8(79).varint(5).bytes(new Uint8Array(16)).str('id-1').u8(3).varint(1).varint(1).bool(true).str('commands.list.players').varint(2).str('1').str('10').end();
  assert.deepEqual(parseCommandOutput(p), ['commands.list.players(1, 10)']);
  assert.deepEqual(parseCommandOutput(new Uint8Array([79, 5, 1])), []);
});

test('回执里除了 uuid 和 executeResult 的字段原样给出', () => {
  assert.equal(receiptOutput({ uuid: 'x', executeResult: true }), null);
  assert.equal(receiptOutput({ uuid: 'x', executeResult: true, message: 'ok', n: 2 }), 'message=ok n=2');
  assert.equal(plainJson('not json'), 'not json');
});
