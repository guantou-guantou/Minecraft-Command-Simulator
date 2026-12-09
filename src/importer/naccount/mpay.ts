/**
 * NetEase account login (mpay) and the uni_sauth hop, ported from ncbuilder `login.go`.
 *
 * The account is bound to one device triple; using a different one is answered with
 * "用户登录已失效", so these constants are copied verbatim from the working client.
 */
import { createCipheriv, createHash, randomBytes } from 'node:crypto';

/** 账号触发风控（网易返回 400/403 + 安全风险/安全验证）。遇到它必须**立刻停手**，不能重试。 */
export class RiskControlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RiskControlError';
  }
}

const RISK_PATTERN = /安全风险|安全验证|risk control|risk_control|verify/i;

export const GAME_ID = 'aecfrxodyqaaaajp-g-x19';
export const JF_GAME_ID = 'x19';
const SDK_VERSION = '5.16.0';
const BASE_MPAY = 'https://service.mkey.163.com/mpay';
const UNI_SAUTH = 'https://mgbsdk.matrix.netease.com/x19/sdk/uni_sauth';
const USER_AGENT = 'libhttpclient/1.0.0.0';

export interface Device {
  /** Assigned by mpay when the device is registered (`devices` endpoint); never invented. */
  deviceId: string;
  udid: string;
  /** 16-byte AES-128 key, hex, assigned by mpay together with `deviceId`. Encrypts the mpay `params` blob. */
  deviceKey: string;
  uniqueId: string;
  /** Random per install: the prefix of the transaction ids and the advertising id the client reports. */
  androidId?: string;
  oaid?: string;
  /** The public address the client reports (`NC_CLIENT_IP`); empty when unknown. */
  clientIp?: string;
}

const md5hex = (s: string) => createHash('md5').update(s).digest('hex');

/** AES-128-ECB with PKCS#7, hex out. */
function aesEcbHex(keyHex: string, plain: Buffer): string {
  const key = Buffer.from(keyHex, 'hex');
  const cipher = createCipheriv('aes-128-ecb', key, null);
  return Buffer.concat([cipher.update(plain), cipher.final()]).toString('hex');
}

export function mpayForm(): URLSearchParams {
  const form = new URLSearchParams();
  form.set('app_channel', 'netease');
  form.set('app_mode', '2');
  form.set('game_id', GAME_ID);
  form.set('jf_game_id', JF_GAME_ID);
  form.set('gv', '840301327');
  form.set('gvn', '3.10.5.301327');
  form.set('cv', 'a5.16.0');
  form.set('sv', '37');
  form.set('app_type', 'games');
  form.set('pkg_channel', 'netease');
  form.set('mcount_app_key', 'EEkEEXLymcNjM42yLY3Bn6AO15aGy4yq');
  form.set('_cloud_extra_base64', 'e30=');
  form.set('sc', '1');
  return form;
}

export interface Accounts {
  sdkuid: string;
  mpayToken: string;
  device: Device;
}

/** Email + password login against mpay. */
export async function loginPassword(account: string, password: string, device: Device): Promise<Accounts> {
  const plain = Buffer.from(JSON.stringify({ password: md5hex(password), unique_id: device.uniqueId, username: account }), 'utf8');
  const form = mpayForm();
  form.set('un', Buffer.from(account, 'utf8').toString('base64'));
  form.set('params', aesEcbHex(device.deviceKey, plain));
  form.set('opt_fields', 'nickname,avatar,realname_status,mobile_bind_status,mask_related_mobile,related_login_status');
  form.set('device_id', device.deviceId);
  form.set('udid', device.udid);
  form.set('device_udid', device.udid);
  const now = Date.now();
  const transid = `${device.androidId ?? device.deviceId}_${now}_1`;
  form.set('transid', transid);
  form.set('mcount_transaction_id', transid);

  const res = await fetch(`${BASE_MPAY}/games/${GAME_ID}/devices/${device.deviceId}/users`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': USER_AGENT },
    body: form.toString(),
  });
  const text = await res.text();
  let out: { user?: { id?: unknown; token?: unknown }; reason?: string };
  try {
    out = JSON.parse(text) as typeof out;
  } catch {
    throw new Error(`mpay 响应解析失败 HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  const sdkuid = out.user?.id === undefined ? '' : String(out.user.id);
  const token = out.user?.token === undefined ? '' : String(out.user.token);
  if (!sdkuid || !token) {
    const detail = `${res.status}: ${out.reason ?? text.slice(0, 200)}`;
    // 400/403 + 风控字样 → 停下来人工处理，别把风控记录刷得更长
    if ([400, 403].includes(res.status) && RISK_PATTERN.test(detail)) {
      throw new RiskControlError(`mpay 登录触发风控 → ${detail}`);
    }
    throw new Error(`mpay 登录失败 HTTP ${detail}`);
  }
  return { sdkuid, mpayToken: token, device };
}

/** uni_sauth: mpay session -> oauth2 access token. */
export async function uniSauth(acc: Accounts): Promise<string> {
  const body = {
    gameid: JF_GAME_ID,
    login_channel: 'netease',
    app_channel: 'netease',
    platform: 'ad',
    sdkuid: acc.sdkuid,
    udid: acc.device.udid,
    sessionid: acc.mpayToken,
    sdk_version: SDK_VERSION,
    is_unisdk_guest: 0,
    ip: acc.device.clientIp ?? '',
    aim_info: JSON.stringify({ aim: acc.device.clientIp ?? '', country: 'CN', tz: '+0800', tzid: 'Asia/Shanghai', celluar_ip: '', operator: '46011', is_vpn_enabled: false }),
    source_app_channel: 'netease',
    source_platform: 'ad',
    get_access_token: '1',
    deviceid: acc.device.deviceId,
    client_login_sn: randomBytes(16).toString('hex'),
    step: '0',
    step2: '0',
    hostid: 0,
    sdklog: `{"device_model":"M511CD","os_name":"android","os_ver":"17","udid":${JSON.stringify(acc.device.udid)},"app_ver":"840301327","imei":"","area_code":"CN","is_emulator":0,"is_root":0,"oaid":${JSON.stringify(acc.device.oaid ?? '')},"msa_oaid":${JSON.stringify(acc.device.oaid ?? '')}}`,
  };
  const res = await fetch(UNI_SAUTH, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': USER_AGENT },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let out: { unisdk_login_json?: string };
  try {
    out = JSON.parse(text) as typeof out;
  } catch {
    throw new Error(`uni_sauth 响应解析失败: ${text.slice(0, 200)}`);
  }
  if (!out.unisdk_login_json) throw new Error(`uni_sauth 没返回 unisdk_login_json: ${text.slice(0, 200)}`);
  const decoded = JSON.parse(Buffer.from(out.unisdk_login_json, 'base64').toString('utf8')) as { oauth2?: { access_token?: string } };
  const access = decoded.oauth2?.access_token;
  if (!access) throw new Error('uni_sauth 没返回 access_token');
  return access;
}
