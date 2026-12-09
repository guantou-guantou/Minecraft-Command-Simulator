/**
 * The device an account logs in from. mpay ties every login to a registered device: it hands out the
 * device id and the AES key that encrypts the login parameters, so neither can be made up. Each install
 * registers its own device the first time it needs one and keeps it (the main process stores it
 * encrypted); no device identity is shipped with the program.
 *
 * Order of sources, highest first:
 *   1. NC_DEVICE_ID / NC_DEVICE_UDID / NC_DEVICE_KEY (debugging with a device you already own)
 *   2. the device the caller kept from an earlier run
 *   3. a freshly registered one
 */
import { randomBytes } from 'node:crypto';
import { GAME_ID, mpayForm, type Device } from './mpay.ts';

const BASE_MPAY = 'https://service.mkey.163.com/mpay';
const USER_AGENT = 'libhttpclient/1.0.0.0';

const hex = (bytes: number) => randomBytes(bytes).toString('hex');

/** The random parts of a new device: identifiers that only have to be unique, not issued by anyone. */
export const newDeviceDraft = (): Pick<Device, 'uniqueId' | 'udid' | 'androidId' | 'oaid' | 'clientIp'> => ({
  uniqueId: hex(16),
  udid: hex(20),
  androidId: hex(8),
  oaid: hex(8),
  clientIp: process.env.NC_CLIENT_IP ?? '',
});

/** Asks mpay for a device id and key. `fetchImpl` is replaceable so the request can be tested offline. */
export async function registerDevice(fetchImpl: typeof fetch = fetch): Promise<Device> {
  const draft = newDeviceDraft();
  const form = mpayForm();
  form.set('unique_id', draft.uniqueId);
  form.set('udid', draft.udid);
  form.set('device_udid', draft.udid);
  form.set('brand', 'OPPO');
  form.set('device_model', 'OPD2511');
  form.set('device_name', `OPPO-${hex(3)}`);
  form.set('device_type', 'Phone');
  form.set('system_name', 'android');
  // mpay answers 400 "用户请求参数错误" (code 1003) when this one is missing; the other fields are accepted without it.
  form.set('system_version', '17');
  form.set('init_urs_device', '0');
  form.set('mac', '02:00:00:00:00:00');
  form.set('resolution', '2400x3392');
  const transid = `${draft.androidId}_${Date.now()}_1`;
  form.set('transid', transid);
  form.set('mcount_transaction_id', transid);
  const res = await fetchImpl(`${BASE_MPAY}/games/${GAME_ID}/devices`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': USER_AGENT },
    body: form.toString(),
  });
  const text = await res.text();
  let out: { device?: { id?: unknown; key?: unknown }; reason?: string; msg?: string };
  try {
    out = JSON.parse(text) as typeof out;
  } catch {
    throw new Error(`设备注册响应解析失败 HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  const id = out.device?.id === undefined ? '' : String(out.device.id);
  const key = out.device?.key === undefined ? '' : String(out.device.key);
  if (!id || !/^[0-9a-f]{32}$/i.test(key)) {
    throw new Error(`设备注册失败 HTTP ${res.status}: ${out.reason ?? out.msg ?? text.slice(0, 200)}`);
  }
  return { deviceId: id, deviceKey: key.toLowerCase(), ...draft };
}

/** 环境变量覆盖（deviceId 和 udid 都给才生效，避免出现半套）。 */
export const deviceFromEnv = (): Device | null => {
  const deviceId = process.env.NC_DEVICE_ID;
  const udid = process.env.NC_DEVICE_UDID;
  const deviceKey = process.env.NC_DEVICE_KEY;
  if (!deviceId || !udid || !deviceKey) return null;
  return { deviceId, udid, deviceKey, uniqueId: process.env.NC_DEVICE_UNIQUE_ID ?? hex(16), ...(process.env.NC_CLIENT_IP ? { clientIp: process.env.NC_CLIENT_IP } : {}) };
};

const isDevice = (d: unknown): d is Device => {
  const o = d as Record<string, unknown> | null;
  return !!o && ['deviceId', 'udid', 'deviceKey', 'uniqueId'].every((k) => typeof o[k] === 'string' && o[k] !== '');
};

/** The device to use, and whether it was registered just now (the caller then has to keep it). */
export async function ensureDevice(kept?: unknown, register: () => Promise<Device> = registerDevice): Promise<{ device: Device; created: boolean }> {
  const fromEnv = deviceFromEnv();
  if (fromEnv) return { device: fromEnv, created: false };
  if (isDevice(kept)) return { device: kept, created: false };
  return { device: await register(), created: true };
}

export { isDevice };
