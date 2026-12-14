/**
 * 两种登录方式的统一编排：邮箱密码 / 手机验证码。
 *
 * 两条路的前半段不同（mpay 的两个入口），后半段完全一致：
 *   mpay(账号) → uni_sauth → pe-authentication → { uid, token, displayName }
 * 这个结果就是后续换链（acquireChain）需要的身份。
 */
import { type Accounts, type Device, loginPassword, uniSauth } from './mpay.ts';
import { realDisplayName as _display } from './api.ts';
import { peAuth, type PeTemplate } from './pe.ts';
import { LOGIN_TEMPLATE } from './login-template.ts';
import { RiskControlError } from './mpay.ts';
import { finishSms, sendSms, verifySms } from './mpay-sms.ts';

export interface LoginResult {
  uid: string;
  token: string;
  displayName: string;
  /** 手机号首次登录时网易会新建账号 */
  isNewUser?: boolean;
  /**
   * mpay 的会话凭据。gameToken 只活几十分钟，但这两个能活几小时到几天——
   * 存下来之后过期时只要重跑 `uni_sauth → pe-authentication` 就能换新的，不必再发短信。
   */
  sdkuid?: string;
  mpayToken?: string;
}

const tail = async (acc: Accounts, template = LOGIN_TEMPLATE as unknown as PeTemplate): Promise<LoginResult> => {
  const access = await uniSauth(acc);
  const pe = await peAuth({
    template,
    sdkuid: acc.sdkuid,
    mpayToken: acc.mpayToken,
    accessToken: access,
    deviceId: acc.device.deviceId,
    udid: acc.device.udid,
    clientIp: acc.device.clientIp,
  });
  const displayName = (await _display(pe.uid, pe.token)) || '';
  return { uid: pe.uid, token: pe.token, displayName, sdkuid: acc.sdkuid, mpayToken: acc.mpayToken };
};

/**
 * 用保存下来的 mpay 会话**续期**：不需要短信、不需要密码。
 * 只有 mpay 会话本身失效时才需要重新登录。
 */
export async function refreshGameToken(
  sdkuid: string,
  mpayToken: string,
  device: Device,
  template = LOGIN_TEMPLATE as unknown as PeTemplate,
): Promise<LoginResult> {
  const acc: Accounts = { sdkuid, mpayToken, device };
  return tail(acc, template);
}

/** 邮箱 + 密码。 */
export async function loginWithPassword(account: string, password: string, device: Device): Promise<LoginResult> {
  const acc = await loginPassword(account, password, device);
  return tail(acc);
}

/** 手机号第 1 步：发验证码（可能返回"需要上行短信"）。 */
export const requestSms = (mobile: string, device: Device) => sendSms(mobile, device);

/** 手机号第 2+3 步：校验验证码 → 换票 → 走完尾段。 */
/** `upstreamContent` is the text the user texted to NetEase when it asked for an uplink message (then `code` is empty). */
export async function loginWithSms(mobile: string, code: string, device: Device, upstreamContent?: string): Promise<LoginResult> {
  const { ticket } = await verifySms(mobile, code, device, upstreamContent || undefined);
  const { accounts, isNewUser } = await finishSms(mobile, ticket, device);
  const result = await tail(accounts);
  return { ...result, isNewUser };
}

export { RiskControlError };
