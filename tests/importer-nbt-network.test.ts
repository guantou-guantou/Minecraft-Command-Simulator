import assert from 'node:assert/strict';
import test from 'node:test';
import { patchSignText, verifySignText, readNetworkNbt, writeNetworkNbt } from '../src/importer/netease/nbt-network.ts';
import { buildSignNbt } from '../src/importer/netease/block-entity.ts';

test('网络 NBT：字符串长度是 varint（不是 u16），往返一致', () => {
  const nbt = buildSignNbt([0, -60, 0], 'aaaaa', 'bbbbbb');
  const bytes = writeNetworkNbt(nbt);
  // 根 compound：0a，名字长度 varint 0，第一个 tag 0a（BackText）
  assert.equal(bytes[0], 0x0a);
  assert.equal(bytes[1], 0x00, '根名字长度 varint 0');
  const back = readNetworkNbt(bytes);
  const v = back.value as { v: Record<string, { v: Record<string, { v: string }> }> };
  assert.equal(v.v.FrontText.v.Text.v, 'aaaaa');
  assert.equal(v.v.BackText.v.Text.v, 'bbbbbb');
  assert.equal(back.length, bytes.length, '正好读完');
});

const REAL_HEX =
  '3800c4ffffff0f000a000a084261636b54657874080c46696c74657265645465787400010f48696465476c6f774f75746c696e6500010e49676e6f72654c69676874696e6700011150657273697374466f726d617474696e6701030d5369676e54657874436f6c6f72ffffff0f080454657874066262626262620809546578744f776e6572086436653732643439000a0946726f6e7454657874080c46696c74657265645465787400010f48696465476c6f774f75746c696e6500010e49676e6f72654c69676874696e6700011150657273697374466f726d617474696e6701030d5369676e54657874436f6c6f72ffffff0f0804546578740561616161610809546578744f776e6572086436653732643439000107497357617865640004124c6f636b6564466f7245646974696e6742790108026964045369676e010969734d6f7661626c6501030178000301797703017a0000';

test('按面替换：更新 Text 和 FilteredText，TextOwner 等字段原样保留', () => {
  const bytes = Uint8Array.from(REAL_HEX.match(/../g)!.map((h) => parseInt(h, 16)));
  const nbt = bytes.subarray(8);
  const patched = patchSignText(nbt, 'HELLO', 'WORLD');
  const text = Buffer.from(patched).toString('latin1');
  assert.ok(text.includes('HELLO'), '正面的新文本应出现');
  assert.ok(text.includes('WORLD'), '背面的新文本应出现');
  assert.ok(!text.includes('aaaaa') && !text.includes('bbbbbb'), '旧文本应被替换');
  // 关键字段必须原样保留
  assert.ok(text.includes('d6e72d49'), 'TextOwner 必须保留');
  assert.ok(text.includes('LockedForEditingBy'), 'LockedForEditingBy 必须保留');
  assert.equal(patched[0], 0x0a, '根仍是 compound');
  // 两面的 TextOwner 都要原样保留
  assert.equal((text.match(/d6e72d49/g) ?? []).length, 2);
  // Text 与 FilteredText 都写成了同样的内容
  assert.equal((text.match(/HELLO/g) ?? []).length, 2);
  assert.equal((text.match(/WORLD/g) ?? []).length, 2);
});

test('真实告示牌：负坐标、颜色、64 位值逐字节往返', () => {
  const raw = Uint8Array.from(Buffer.from(REAL_HEX, 'hex').subarray(8));
  const { name, value, length } = readNetworkNbt(raw);
  assert.equal(length, raw.length);
  assert.ok(value.t === 'compound' && value.v.FrontText.t === 'compound');
  assert.deepEqual(value.v.y, { t: 'int', v: -60 });
  assert.deepEqual(value.v.LockedForEditingBy, { t: 'long', v: -1n });
  assert.deepEqual(value.v.FrontText.v.SignTextColor, { t: 'int', v: -16777216 });
  assert.deepEqual(writeNetworkNbt(value, name), raw);
});

test('网络 NBT 集合长度和整数使用有符号变长编码，拒绝负长度', () => {
  const raw = Uint8Array.from([
    10, 0, 7, 1, 97, 4, 255, 5, 9, 1, 98, 8, 2, 1, 120,
    11, 1, 99, 4, 1, 128, 1, 12, 1, 100, 2, 3, 0,
  ]);
  const { value, length } = readNetworkNbt(raw);
  assert.equal(length, raw.length);
  assert.deepEqual(value, { t: 'compound', v: {
    a: { t: 'bytes', v: [-1, 5] }, b: { t: 'list', of: 8, v: [{ t: 'string', v: 'x' }] },
    c: { t: 'ints', v: [-1, 64] }, d: { t: 'longs', v: [-2n] },
  } });
  assert.deepEqual(writeNetworkNbt(value), raw);
  assert.throws(() => readNetworkNbt(Uint8Array.of(10, 0, 7, 0, 1, 0, 0)));
});

test('回读按正反面精确匹配中文、换行、空文本，不受键顺序影响', () => {
  const original = buildSignNbt([1, 2, 3], 'abc', 'def');
  assert.ok(original.t === 'compound');
  const reversed = writeNetworkNbt({ t: 'compound', v: Object.fromEntries(Object.entries(original.v).reverse()) });
  assert.equal(verifySignText(reversed, 'a', 'd').ok, false);
  assert.equal(verifySignText(reversed, '', '').ok, false);
  const front = '正面\n' + '长'.repeat(80);
  const edited = patchSignText(reversed, front, '');
  assert.equal(verifySignText(edited, front, '').ok, true);
  assert.equal(verifySignText(edited, '', front).ok, false);
  assert.notEqual(verifySignText(undefined, '', '').detail, verifySignText(edited.slice(0, 3), '', '').detail);
});

test('网络 NBT：整数边界、空列表和截断数据', () => {
  const value = { t: 'compound', v: {
    ints: { t: 'ints', v: [-2147483648, 2147483647] },
    longs: { t: 'longs', v: [-(1n << 63n), (1n << 63n) - 1n] },
    empty: { t: 'list', of: 10, v: [] },
    short: { t: 'short', v: -32768 },
  } } satisfies import('../src/nbt/nbt.ts').Nbt;
  const bytes = writeNetworkNbt(value, '边界');
  assert.deepEqual(readNetworkNbt(bytes), { value, name: '边界', length: bytes.length });
  for (let i = 0; i < bytes.length; i++) assert.throws(() => readNetworkNbt(bytes.subarray(0, i)));
});
