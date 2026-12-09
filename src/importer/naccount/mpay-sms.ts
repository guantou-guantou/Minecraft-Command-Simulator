/**
 * 网易手机号 + 短信验证码登录（移植自 ncbuilder `internal/naccount/phone.go`，MIT）。
 *
 * 三步，全部打 mpay（和邮箱登录同一个 host，只是路径不同）：
 *   1) get_sms    发验证码           → 可能返回 reply_sms（额度用完时要求"上行短信"）
 *   2) verify_sms 校验验证码         → ticket
 *   3) finish     用 ticket 换 user  → user.id（SDKUID）+ user.token
 *
 * 拿到 SDKUID + token 之后，后半段（uni_sauth → pe-auth → 换链）与邮箱登录完全一致。
 */
import { gunzipSync } from 'node:zlib';
import { GAME_ID, JF_GAME_ID, RiskControlError, type Accounts, type Device } from './mpay.ts';

const BASE_MPAY = 'https://service.mkey.163.com/mpay';
const USER_AGENT = 'libhttpclient/1.0.0.0';

/** 网页端/客户端一致的一组公共参数；device_id 必须和后面 finish 用的一致。 */
const phoneCommon = (device: Device): Record<string, string> => ({
  device_id: device.deviceId,
  urs_udid: device.udid,
  game_id: GAME_ID,
  gv: '840301327',
  gvn: '3.10.5.301327',
  cv: 'a5.16.0',
  sv: '37',
  app_type: 'games',
  app_mode: '2',
  jf_game_id: JF_GAME_ID,
  pkg_channel: 'netease',
  app_channel: 'netease',
  mcount_app_key: 'EEkEEXLymcNjM42yLY3Bn6AO15aGy4yq',
  _cloud_extra_base64: 'e30=',
  sc: '1',
});

interface SmsPostResult {
  status: number;
  text: string;
  json: Record<string, unknown> | null;
}

const post = async (path: string, params: Record<string, string>, device: Device, query = ''): Promise<SmsPostResult> => {
  const form = new URLSearchParams(phoneCommon(device));
  for (const [k, v] of Object.entries(params)) form.set(k, v);
  const transid = `${device.androidId ?? device.deviceId}_${Date.now()}_1`;
  form.set('transid', transid);
  form.set('mcount_transaction_id', transid);
  const res = await fetch(`${BASE_MPAY}${path}${query}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': USER_AGENT },
    body: form.toString(),
  });
  // 网关会回 gzip（`accept-encoding` 是 fetch 自动加的），直接 text() 会得到乱码二进制，
  // JSON.parse 失败后会被误判成"风控"。这里先看魔数再解压。
  const raw = Buffer.from(await res.arrayBuffer());
  const body = raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : raw;
  const text = body.toString('utf8');
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    json = null;
  }
  return { status: res.status, text, json };
};

const str = (v: unknown): string => (v === undefined || v === null ? '' : String(v));

export interface SmsSendResult {
  /** 验证码真的发出去了 */
  ok: boolean;
  /** 网易要求"上行短信"：用本机把 content 发到 number，然后回来继续 */
  needUpstream: boolean;
  upstreamNumber?: string;
  upstreamContent?: string;
  tips?: string;
  message: string;
}

/** 第一步：给手机号发验证码。 */
export async function sendSms(mobile: string, device: Device): Promise<SmsSendResult> {
  const { status, text, json } = await post('/api/users/login/mobile/get_sms', { mobile, up_content: '手机登录' }, device);
  const reply = json?.reply_sms as { number?: string; content?: string; tips?: string } | undefined;
  if (reply?.number) {
    return {
      ok: false,
      needUpstream: true,
      upstreamNumber: reply.number,
      upstreamContent: reply.content,
      tips: reply.tips,
      message: str(json?.reason) || '需要上行短信验证',
    };
  }
  const code = Number(json?.code ?? Number.NaN);
  if (status === 200 && (code === 0 || code === 200)) {
    return { ok: true, needUpstream: false, message: '验证码已发送' };
  }
  // HTTP 200 但响应体为空/没有 code：网易对"已经发出去了"也常常什么都不说。
  // 实测用户能收到短信，所以这种情况按成功处理，真正的判据放在 verify_sms。
  if (status === 200 && !str(json?.reason) && !str(json?.message) && (Number.isNaN(code) || code === 0)) {
    return { ok: true, needUpstream: false, message: '验证码已请求（服务端未返回细节，没收到就再发一次）' };
  }
  const message = str(json?.reason) || str(json?.message) || (status === 200 ? '网易没有返回明确结果（可能是风控）' : `HTTP ${status}`);
  if ([400, 403].includes(status) && /安全|风控|verify/i.test(message)) {
    throw new RiskControlError(`短信登录触发风控 → ${status}: ${message}`);
  }
  return { ok: false, needUpstream: false, message };
}

/** 第二步：校验验证码换 ticket。上行短信场景 code 传空、带 up_content 再试。 */
export async function verifySms(mobile: string, code: string, device: Device, upstreamContent = '手机登录'): Promise<{ ticket: string }> {
  const params: Record<string, string> = { mobile, login_for: '1', smscode: code };
  if (!code) params.up_content = upstreamContent;
  const { status, text, json } = await post('/api/users/login/mobile/verify_sms', params, device);
  const ticket = str(json?.ticket);
  if (ticket) return { ticket };
  const message = str(json?.reason) || str(json?.message) || text.slice(0, 160);
  if ([400, 403].includes(status) && /安全|风控|verify/i.test(message)) {
    throw new RiskControlError(`验证码校验触发风控 → ${status}: ${message}`);
  }
  throw new Error(`验证码校验失败：${message || `HTTP ${status}`}`);
}

/** 第三步：ticket 换 user（新手机号在这一步自动建号）。 */
export async function finishSms(mobile: string, ticket: string, device: Device): Promise<{ accounts: Accounts; isNewUser: boolean }> {
  const un = Buffer.from(mobile, 'utf8').toString('base64');
  const { status, text, json } = await post(
    '/api/users/login/mobile/finish',
    {
      device_id: device.deviceId,
      ticket,
      urs_udid: device.udid,
      login_for: '1',
      opt_fields: 'nickname,avatar,realname_status,mobile_bind_status,exit_popup_info,mask_related_mobile,related_login_status,detect_is_new_user',
    },
    device,
    `?un=${encodeURIComponent(un)}`,
  );
  const user = json?.user as Record<string, unknown> | undefined;
  const sdkuid = str(user?.id);
  const token = str(user?.token);
  if (!sdkuid || !token) {
    const message = str(json?.reason) || text.slice(0, 160);
    throw new Error(`换票失败：${message || `HTTP ${status}`}`);
  }
  const flag = user?.detect_is_new_user;
  const isNewUser = typeof flag === 'boolean' ? flag : typeof flag === 'number' ? flag !== 0 : false;
  return { accounts: { sdkuid, mpayToken: token, device }, isNewUser };
}
