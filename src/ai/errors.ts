import type { ReplyLanguage } from './prompt.ts';

const STATUS: Record<number, { en: string; zh: string }> = {
  400: { en: 'The service did not accept the request. Check the model name in the settings.', zh: '服务商不接受这次请求。请检查设置里的模型名。' },
  401: { en: 'The API key is wrong or no longer valid. Enter it again in the settings.', zh: 'API key 不对或已失效。请在设置里重新填写。' },
  402: { en: 'The account has no balance left.', zh: '账户余额不足。' },
  403: { en: 'This API key is not allowed to do this.', zh: '这个 API key 没有权限。' },
  404: { en: 'The address or the model does not exist. Check both in the settings.', zh: '接口地址或模型不存在。请在设置里检查这两项。' },
  429: { en: 'Too many requests, or the quota is used up. Try again later.', zh: '请求太频繁或额度已用完。请稍后再试。' },
};
const SERVER = { en: 'The service has a problem or is busy. Try again later.', zh: '服务商出错或正忙。请稍后再试。' };
const NETWORK = { en: 'Cannot reach the service. Check the network and the address in the settings.', zh: '连不上服务商。请检查网络和设置里的接口地址。' };
const BROKEN = { en: 'The connection was lost before the answer was complete.', zh: '连接中断，回答没有收完。' };
const SILENT = { en: 'The service sent nothing for too long. Try again later.', zh: '服务商太久没有回应。请稍后再试。' };

/** What went wrong with a chat request in plain words, with the original message below it. Other messages stay as they are. */
export function explainError(text: string, lang: ReplyLanguage): string {
  const status = Number(/^HTTP (\d{3})\b/.exec(text)?.[1] ?? 0);
  const hint = STATUS[status] ?? (status >= 500 ? SERVER : /^Cannot reach /.test(text) ? NETWORK : /^Connection lost/.test(text) ? BROKEN : /^No answer for /.test(text) ? SILENT : undefined);
  return hint ? `${hint[lang]}\n${text}` : text;
}
