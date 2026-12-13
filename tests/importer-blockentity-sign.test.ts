import assert from 'node:assert/strict';
import test from 'node:test';
import { buildBlockEntityData, buildClickBlock, buildSignNbt, parseBlockActorData, parseUpdateBlock } from '../src/importer/netease/block-entity.ts';
import { Reader, Writer } from '../src/importer/net/bytes.ts';

test('UpdateBlock(21) 解析：x/z 走 zigzag、y 无符号', () => {
  const w = new Writer();
  w.varint(21);
  w.zigzag(210);
  w.varint((-39) >>> 0);
  w.zigzag(-20);
  w.varint(12345);
  const u = parseUpdateBlock(w.end());
  assert.deepEqual(u, { position: [210, -39, -20], runtimeId: 12345 });
});

test('ClickBlock(30) 的字段顺序与公开协议一致', () => {
  const pkt = buildClickBlock([210, -39, -20], 12345, [210.5, -37.5, -19.5], 1);
  const r = new Reader(pkt);
  assert.equal(r.varint(), 30, 'pid');
  assert.equal(r.zigzag(), 0, 'LegacyRequestID');
  assert.equal(r.varint(), 2, 'TransactionData = UseItem');
  assert.equal(r.varint(), 0, 'Actions 数量');
  assert.equal(r.varint(), 0, 'ActionType = ClickBlock');
  assert.equal(r.varint(), 1, 'TriggerType = PlayerInput');
  assert.equal(r.zigzag(), 210, 'x');
  assert.equal(r.varint(), (-39 >>> 0), 'y 无符号');
  assert.equal(r.zigzag(), -20, 'z');
  assert.equal(r.zigzag(), 1, 'block face');
  assert.equal(r.zigzag(), 0, 'hotbar');
  assert.equal(r.zigzag(), 0, 'item air');
  assert.ok(Math.abs(r.f32le() - 210.5) < 1e-6);
  assert.ok(Math.abs(r.f32le() - -37.5) < 1e-6);
  assert.ok(Math.abs(r.f32le() - -19.5) < 1e-6);
  r.f32le(); r.f32le(); r.f32le();
  assert.equal(r.varint(), 12345, 'BlockRuntimeID');
  assert.equal(r.varint(), 1, 'ClientPrediction');
  assert.equal(r.remaining, 0, '不能有多余字节');
});

test('告示牌 NBT：字段与 nc 抓包一致（含 x/y/z、id、isMovable、LockedForEditingBy）', () => {
  const pkt = buildBlockEntityData([210, -39, -20], buildSignNbt([210, -39, -20], '第一行\n第二行', '背面'));
  const back = parseBlockActorData(pkt);
  assert.deepEqual(back.position, [210, -39, -20]);
  const root = (back.value as { v: Record<string, { t: string; v: unknown }> }).v;
  assert.equal(root.id.v, 'Sign');
  assert.equal(root.isMovable.v, 1);
  assert.equal(root.x.v, 210);
  assert.equal(root.y.v, -39);
  assert.equal(root.z.v, -20);
  assert.equal(root.IsWaxed.v, 0);
  const front = root.FrontText.v as Record<string, { v: unknown }>;
  assert.equal(front.Text.v, '第一行\n第二行');
  assert.equal(front.PersistFormatting.v, 1);
  assert.equal(front.SignTextColor.v, -16777216);
  assert.deepEqual(root.LockedForEditingBy, { t: 'long', v: -1n });
  assert.equal(front.TextOwner.v, '');
  assert.equal(front.FilteredText.v, '');
  assert.equal(front.HideGlowOutline.v, 0);
  const backText = root.BackText.v as Record<string, { v: unknown }>;
  assert.equal(backText.Text.v, '背面');
});
