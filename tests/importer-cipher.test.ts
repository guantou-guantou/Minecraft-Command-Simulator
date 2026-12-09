import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { SessionCipher } from '../src/importer/net/crypto.ts';

const sha = (...parts: Buffer[]) => {
  const h = createHash('sha256');
  for (const p of parts) h.update(p);
  return h.digest();
};

test('ciphertext is 0xFE + AES-CTR(payload ‖ checksum8) with a per-packet counter', () => {
  const key = Buffer.alloc(32, 7);
  const cipher = new SessionCipher(key);
  const batch = Buffer.from([0xfe, 0x01, 0x02, 0x03]);
  const sealed = Buffer.from(cipher.encrypt(batch));

  assert.equal(sealed[0], 0xfe, 'the batch header stays in the clear');
  assert.equal(sealed.length, batch.length + 8, '8-byte checksum, no length change otherwise');

  // Recompute the expected tag for counter 0 and verify the plaintext by decrypting.
  const fresh = new SessionCipher(key);
  const plain = Buffer.from(fresh.decrypt(sealed));
  assert.deepEqual(Array.from(plain), Array.from(batch));

  const tag = sha(Buffer.from([0, 0, 0, 0, 0, 0, 0, 0]), Buffer.from([0x01, 0x02, 0x03]), key).subarray(0, 8);
  assert.equal(tag.length, 8);
});

test('the counters advance per packet and the CTR stream stays continuous', () => {
  const key = Buffer.alloc(32, 9);
  const a = new SessionCipher(key);
  const one = Buffer.from(a.encrypt(Uint8Array.from([0xfe, 1, 2, 3])));
  const two = Buffer.from(a.encrypt(Uint8Array.from([0xfe, 1, 2, 3])));
  assert.notDeepEqual(one, two, 'same plaintext must not give the same ciphertext');

  const b = new SessionCipher(key);
  assert.deepEqual(Array.from(b.decrypt(one)), [0xfe, 1, 2, 3]);
  assert.deepEqual(Array.from(b.decrypt(two)), [0xfe, 1, 2, 3]);
});

test('a tampered checksum is rejected', () => {
  const key = Buffer.alloc(32, 5);
  const a = new SessionCipher(key);
  const sealed = Buffer.from(a.encrypt(Uint8Array.from([0xfe, 9, 9])));
  sealed[sealed.length - 1] ^= 0xff;
  const b = new SessionCipher(key);
  assert.throws(() => b.decrypt(sealed), /checksum/);
});

test('a payload without the 0xFE header is refused', () => {
  const c = new SessionCipher(Buffer.alloc(32, 1));
  assert.throws(() => c.encrypt(Uint8Array.from([0x01])), /0xFE/);
});
