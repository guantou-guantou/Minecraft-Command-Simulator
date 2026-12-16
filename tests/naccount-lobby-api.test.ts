import assert from 'node:assert/strict';
import test from 'node:test';
import { enterLobbyRoom, getLobbyRoomInfo } from '../src/importer/naccount/api.ts';
import { md5Hex, tok17 } from '../src/importer/naccount/crypto.ts';

test('lobby room entry claims with tok17 then sends the room manifest version', async () => {
  const calls: Array<{ path: string; body: string; headers: Record<string, string> }> = [];
  const originalFetch = globalThis.fetch;
  const resId = '1000000000000000001';
  // Synthetic IDs for the mocked lobby API.
  const roomId = '1000000000000000002';
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    const body = String(init?.body ?? '');
    calls.push({ path: url.pathname, body, headers: init?.headers as Record<string, string> });
    if (url.pathname === '/online-lobby-room/get') {
      return new Response(JSON.stringify({ code: 0, entity: { res_id: resId, lobby_manifest_version: 'manifest-from-room' } }), { status: 200 });
    }
    if (url.pathname === '/pe-purchase-item/') {
      return new Response(JSON.stringify({ code: 0, message: '正常返回' }), { status: 200 });
    }
    if (url.pathname === '/online-lobby-room-enter') {
      return new Response(JSON.stringify({ code: 0, message: '正常返回' }), { status: 200 });
    }
    throw new Error(`unexpected fetch ${url.pathname}`);
  }) as typeof fetch;
  try {
    await enterLobbyRoom(roomId, '1000000001', 'test-token', '000000');
    assert.deepEqual(calls.map((c) => c.path), ['/online-lobby-room/get', '/pe-purchase-item/', '/online-lobby-room-enter']);
    assert.equal(calls[0].body, JSON.stringify({ room_id: roomId }));
    const purchaseBody = JSON.stringify({ item_id: resId });
    assert.equal(calls[1].body, purchaseBody);
    assert.equal(calls[1].headers['user-token'], tok17(md5Hex('test-token'), '/pe-purchase-item/', purchaseBody));
    const enterBody = JSON.parse(calls[2].body) as Record<string, unknown>;
    assert.equal(enterBody.lobby_manifest_version, 'manifest-from-room');
    assert.equal(enterBody.password, '000000');
    assert.equal(enterBody.room_id, roomId);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('lobby room detail exposes the component id used for the claim', async () => {
  const originalFetch = globalThis.fetch;
  const roomId = '1000000000000000002';
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    assert.equal(url.pathname, '/online-lobby-room/get');
    return new Response(JSON.stringify({ code: 0, entity: { res_id: '123', lobby_manifest_version: 'v' } }), { status: 200 });
  }) as typeof fetch;
  try {
    const room = await getLobbyRoomInfo(roomId, '1000000001', 'test-token');
    assert.equal(room.res_id, '123');
    assert.equal(room.lobby_manifest_version, 'v');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
