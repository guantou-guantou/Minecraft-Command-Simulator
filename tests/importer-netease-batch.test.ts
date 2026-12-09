import test from 'node:test';
import assert from 'node:assert/strict';
import { NeteaseBatcher } from '../src/importer/netease/batch.ts';
import { NeteaseDeflate } from '../src/importer/netease/compression.ts';

test('netease batch: one continuous deflate stream, batches decoded in order', async () => {
  const sender = new NeteaseBatcher();
  sender.setMode('deflate');
  const batches = [
    [new Uint8Array([0x01, 1, 2, 3])],
    [new Uint8Array([0x02, 9]), new Uint8Array(300).fill(7)],
    [new Uint8Array([0x0b])],
  ];
  const wire: Uint8Array[] = [];
  for (const batch of batches) wire.push(await sender.encode(batch));

  // Each batch is its own payload, but all three share one deflate stream.
  assert.ok(wire.every((w) => w[0] === 0xfe && w.length > 1));

  const receiver = new NeteaseBatcher();
  receiver.setMode('deflate');
  const got: number[] = [];
  for (const payload of wire) {
    const packets = await receiver.decode(payload);
    got.push(...packets.map((p) => p[0]));
  }
  assert.deepEqual(got, [0x01, 0x02, 0x07, 0x0b]);
  sender.close();
  receiver.close();
});

test('netease batch: a packet split across two batches is joined by the leftover buffer', async () => {
  const stream = new NeteaseDeflate();
  const whole = new Uint8Array([5, 0x01, 0x0a, 0x0b, 0x0c, 0x0d]);
  const first = await stream.compress(whole.subarray(0, 3));
  const second = await stream.compress(whole.subarray(3));
  const receiver = new NeteaseBatcher();
  receiver.setMode('deflate');
  const payloadA = new Uint8Array(1 + first.length);
  payloadA[0] = 0xfe;
  payloadA.set(first, 1);
  const payloadB = new Uint8Array(1 + second.length);
  payloadB[0] = 0xfe;
  payloadB.set(second, 1);
  assert.deepEqual(await receiver.decode(payloadA), []);
  const packets = await receiver.decode(payloadB);
  assert.equal(packets.length, 1);
  assert.deepEqual([...packets[0]], [0x01, 0x0a, 0x0b, 0x0c, 0x0d]);
  stream.close();
  receiver.close();
});
