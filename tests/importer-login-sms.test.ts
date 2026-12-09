import assert from 'node:assert/strict';
import test from 'node:test';
import { ensureDevice, registerDevice } from '../src/importer/naccount/device.ts';
import type { Device } from '../src/importer/naccount/mpay.ts';

/** A made-up device for the offline tests: nothing here is a real identifier. */
const DEVICE_PHONE: Device = { deviceId: 'test-device-id-d', udid: '0'.repeat(40), deviceKey: '1'.repeat(32), uniqueId: '2'.repeat(32), androidId: '3'.repeat(16), oaid: '4'.repeat(16) };

const realFetch = globalThis.fetch;
interface Call { url: string; body: string }
const mockFetch = (routes: Record<string, { status?: number; body: unknown }>) => {
  const calls: Call[] = [];
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    const body = String(init?.body ?? '');
    calls.push({ url: u, body });
    const key = Object.keys(routes).find((k) => u.includes(k));
    const r = key ? routes[key] : { status: 500, body: {} };
    return {
      ok: (r.status ?? 200) >= 200 && (r.status ?? 200) < 300,
      status: r.status ?? 200,
      text: async () => (typeof r.body === 'string' ? r.body : JSON.stringify(r.body)),
      headers: { get: () => null },
      arrayBuffer: async () => new TextEncoder().encode(typeof r.body === 'string' ? r.body : JSON.stringify(r.body)).buffer,
    } as unknown as Response;
  }) as typeof fetch;
  return calls;
};

test('短信登录：get_sms 正常发出去', async () => {
  const { sendSms } = await import('../src/importer/naccount/mpay-sms.ts');
  const calls = mockFetch({ 'get_sms': { body: { code: 0 } } });
  try {
    const r = await sendSms('13800138000', DEVICE_PHONE);
    assert.equal(r.ok, true);
    assert.equal(r.needUpstream, false);
    assert.match(calls[0].url, /api\/users\/login\/mobile\/get_sms/);
    assert.match(calls[0].body, /mobile=13800138000/);
    assert.match(calls[0].body, /device_id=test-device-id-d/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('短信登录：额度用完时返回"上行短信"要求', async () => {
  const { sendSms } = await import('../src/importer/naccount/mpay-sms.ts');
  mockFetch({ 'get_sms': { body: { code: 1001, reason: '额度不足', reply_sms: { number: '1069xxxx', content: 'MCLOGIN', tips: '请发送短信' } } } });
  try {
    const r = await sendSms('13800138000', DEVICE_PHONE);
    assert.equal(r.ok, false);
    assert.equal(r.needUpstream, true);
    assert.equal(r.upstreamNumber, '1069xxxx');
    assert.equal(r.upstreamContent, 'MCLOGIN');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('短信登录：verify_sms 拿 ticket，finish 拿 uid/token', async () => {
  const { verifySms, finishSms } = await import('../src/importer/naccount/mpay-sms.ts');
  mockFetch({
    'verify_sms': { body: { code: 0, ticket: 'TICKET-1' } },
    'mobile/finish': { body: { code: 0, user: { id: 1000000001, token: 'TOKEN-ABC', detect_is_new_user: false } } },
  });
  try {
    const { ticket } = await verifySms('13800138000', '123456', DEVICE_PHONE);
    assert.equal(ticket, 'TICKET-1');
    const { accounts, isNewUser } = await finishSms('13800138000', ticket, DEVICE_PHONE);
    assert.equal(accounts.sdkuid, '1000000001');
    assert.equal(accounts.mpayToken, 'TOKEN-ABC');
    assert.equal(isNewUser, false);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('短信登录：验证码错误时报出服务端原因', async () => {
  const { verifySms } = await import('../src/importer/naccount/mpay-sms.ts');
  mockFetch({ 'verify_sms': { body: { code: 2002, reason: '验证码错误' } } });
  try {
    await assert.rejects(() => verifySms('13800138000', '000000', DEVICE_PHONE), /验证码错误/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('设备：没有保存过就向 mpay 注册，注册的 id 和 key 由服务器给，已保存的直接复用，环境变量优先', async () => {
  const before = { ...process.env };
  try {
    delete process.env.NC_DEVICE_ID;
    delete process.env.NC_DEVICE_UDID;
    delete process.env.NC_DEVICE_KEY;
    const calls = mockFetch({ '/devices': { body: { device: { id: 'issued-by-server-d', key: 'AB'.repeat(16) } } } });
    const fresh = await ensureDevice(undefined, () => registerDevice(globalThis.fetch));
    assert.equal(fresh.created, true);
    assert.equal(fresh.device.deviceId, 'issued-by-server-d');
    assert.equal(fresh.device.deviceKey, 'ab'.repeat(16));
    assert.match(fresh.device.udid, /^[0-9a-f]{40}$/);
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /\/games\/[^/]+\/devices$/);
    assert.match(calls[0].body, /unique_id=[0-9a-f]{32}/);
    assert.match(calls[0].body, /system_version=17/, 'mpay rejects a registration without it (400, code 1003)');
    const again = await ensureDevice(fresh.device, () => Promise.reject(new Error('should not register')));
    assert.deepEqual([again.created, again.device.deviceId], [false, 'issued-by-server-d']);
    const other = await registerDevice(globalThis.fetch);
    assert.notEqual(other.udid, fresh.device.udid, 'each registration draws new identifiers');
    process.env.NC_DEVICE_ID = 'custom-device-1';
    process.env.NC_DEVICE_UDID = 'custom-udid-1';
    process.env.NC_DEVICE_KEY = 'cd'.repeat(16);
    assert.equal((await ensureDevice(fresh.device)).device.deviceId, 'custom-device-1');
  } finally {
    process.env = before;
    globalThis.fetch = realFetch;
  }
});

test('设备注册：服务器没给 id 或 key 时报错，不编一个', async () => {
  mockFetch({ '/devices': { body: { reason: 'nope' } } });
  try {
    await assert.rejects(() => registerDevice(globalThis.fetch), /设备注册失败/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('上行短信：发完短信后不再要验证码，用服务器给的内容做 up_content 去校验', async () => {
  const { verifySms } = await import('../src/importer/naccount/mpay-sms.ts');
  const calls = mockFetch({ verify_sms: { body: { ticket: 'tk-1' } } });
  try {
    const { ticket } = await verifySms('13800138000', '', DEVICE_PHONE, '登录验证-abc');
    assert.equal(ticket, 'tk-1');
    assert.match(calls[0].body, /smscode=&/);
    assert.match(calls[0].body, new RegExp(`up_content=${encodeURIComponent('登录验证-abc')}`));
    const normal = mockFetch({ verify_sms: { body: { ticket: 'tk-2' } } });
    await verifySms('13800138000', '123456', DEVICE_PHONE, '不该出现');
    assert.doesNotMatch(normal[0].body, /up_content/);
  } finally {
    globalThis.fetch = realFetch;
  }
});
