import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CLIENT_PACKET_BUDGET,
  buildBlockEntityData,
  buildCommandBlockUpdate,
  parseBlockActorData,
  parseCommandBlockUpdate,
} from '../src/importer/netease/block-entity.ts';
import { Reader, Writer } from '../src/importer/net/bytes.ts';
import { compound, int, string as nbtString } from '../src/nbt/nbt.ts';

test('command block: 78 的字段顺序与定长字段和小果实现一致', () => {
  const pkt = buildCommandBlockUpdate({
    position: [80, -60, 0],
    command: 'say hi',
    mode: 1,
    needsRedstone: false,
    conditional: false,
    tickDelay: 3,
  });
  const r = new Reader(pkt);
  assert.equal(r.varint(), 78, '包 id');
  assert.equal(r.u8(), 1, 'is_block');
  assert.equal(r.zigzag(), 80, 'x 走 zigzag');
  assert.equal(r.varint(), (-60 >>> 0), '默认 posStyle=y_u32：负 y 写 int32 补码');
  assert.equal(r.zigzag(), 0, 'z 走 zigzag');
  assert.equal(r.varint(), 1, 'mode=repeat');
  assert.equal(r.u8(), 0, 'needs_redstone');
  assert.equal(r.u8(), 0, 'conditional');
  assert.equal(r.str(), 'say hi');
  assert.equal(r.str(), '', 'last_output');
  assert.equal(r.str(), '', 'name');
  assert.equal(r.str(), '', 'filtered_name');
  assert.equal(r.u8(), 1, 'should_track_output 默认 true');
  assert.equal(r.u32le(), 3, 'tick_delay 是定长 i32 小端');
  assert.equal(r.u8(), 0, 'execute_on_first_tick');
  assert.equal(r.remaining, 0, '不能有多余字节');
});

test('command block: zigzag3 风格把 y 写成 zigzag（对照用）', () => {
  const pkt = buildCommandBlockUpdate(
    { position: [1, -64, 2], command: '', mode: 0, needsRedstone: true, conditional: false },
    { posStyle: 'zigzag3' },
  );
  const r = new Reader(pkt);
  r.varint();
  r.u8();
  assert.equal(r.zigzag(), 1);
  assert.equal(r.zigzag(), -64, 'zigzag3：y 走 zigzag');
  const back = parseCommandBlockUpdate(pkt, { posStyle: 'zigzag3' });
  assert.deepEqual(back.position, [1, -64, 2]);
  const u32 = buildCommandBlockUpdate({ position: [1, -64, 2], command: '', mode: 0, needsRedstone: true, conditional: false });
  const r2 = new Reader(u32);
  r2.varint();
  r2.u8();
  r2.zigzag();
  assert.equal(r2.varint(), (-64 >>> 0), '默认 y_u32：y=-64 → 0xFFFFFFC0');
});

test('command block: 78 能原样解回来，超长命令会被拦', () => {
  const spec = { position: [3, 70, -9] as [number, number, number], command: 'fill 0 0 0 1 1 1 stone', mode: 0 as const, needsRedstone: true, conditional: true, tickDelay: 7 };
  const back = parseCommandBlockUpdate(buildCommandBlockUpdate(spec));
  assert.deepEqual(back.position, spec.position);
  assert.equal(back.command, spec.command);
  assert.equal(back.tickDelay, 7);
  assert.equal(back.conditional, true);
  assert.throws(() => buildCommandBlockUpdate({ ...spec, command: 'x'.repeat(CLIENT_PACKET_BUDGET) }), /512|预算/);
});

test('block entity: 56 的 BlockPos（y 无符号）+ 网络 NBT 往返', () => {
  const nbt = compound({ id: nbtString('CommandBlock'), Command: nbtString('say hi'), TickDelay: int(3) });
  const pkt = buildBlockEntityData([10, -60, 20], nbt, '');
  const back = parseBlockActorData(pkt);
  assert.deepEqual(back.position, [10, -60, 20]);
  const value = back.value as { v: Record<string, { v: unknown }> };
  assert.equal(value.v.Command.v, 'say hi');
  assert.equal(value.v.TickDelay.v, 3);
});
