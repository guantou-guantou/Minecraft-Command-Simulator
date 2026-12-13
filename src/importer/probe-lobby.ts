/**
 * 联机大厅（LobbyGame）接口探测：用一个有效账号的 token 打候选路径，
 * 只为了区分"路径不存在"和"路径存在但参数不对"。
 *
 *   node importer/cli.js probe-lobby
 *
 * 读 ~/.mcsim-importer/account.json（uid + token），不需要房间号。
 */
import './runtime.ts';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { probeGateway } from './naccount/api.ts';

const CANDIDATES: { path: string; body: string }[] = [
  { path: '/online-lobby-room-enter/get', body: '{"room_id":"1"}' },
  { path: '/online-lobby-game-enter/get', body: '{"room_id":"1"}' },
  { path: '/online-lobby-room-enter', body: '{"room_id":"1"}' },
  { path: '/online-lobby-game-enter', body: '{"room_id":"1"}' },
  { path: '/online-lobby/enter', body: '{"room_id":"1"}' },
  { path: '/online-lobby-game/enter', body: '{"room_id":"1"}' },
  { path: '/online-lobby-room/get', body: '{"room_id":"1"}' },
  { path: '/online-lobby-game/get', body: '{"room_id":"1"}' },
  { path: '/lobby-room-enter/get', body: '{"room_id":"1"}' },
  { path: '/lobby-game-enter/get', body: '{"room_id":"1"}' },
  { path: '/lobby/enter', body: '{"room_id":"1"}' },
  { path: '/rental-server-room-enter/get', body: '{"room_id":"1"}' },
  // 对照组：已知存在的路径，用来确认签名/请求本身是好的
  { path: '/pe-user-detail/get', body: '{}' },
];

const KNOWN = ['/online-lobby-room/get', '/online-lobby-room-enter', '/online-lobby-game-enter'];
const BODIES = ['{}', '{"room_id":"1"}', '{"room_number":"1"}', '{"server_id":"1"}', '{"entity_id":"1"}', '{"roomid":"1"}'];

export async function probeLobbyMain(paramsOnly = false): Promise<number> {
  const file = join(process.env.NC_STATE_DIR || join(homedir(), '.mcsim-importer'), 'account.json');
  if (!existsSync(file)) {
    process.stderr.write(`没有 ${file}\n`);
    return 2;
  }
  const acc = JSON.parse(readFileSync(file, 'utf8')) as { uid?: string; token?: string };
  if (!acc.uid || !acc.token) {
    process.stderr.write('account.json 里缺 uid / token\n');
    return 2;
  }
  const style = (text: string): string => {
    const t = text.trim();
    if (!t) return '空响应';
    if (t.startsWith('<')) return 'HTML';
    try {
      const j = JSON.parse(t) as { code?: number; message?: string };
      return `code=${j.code ?? '?'}${j.message ? ` message=${j.message.slice(0, 40)}` : ''}`;
    } catch {
      return `非 JSON: ${t.slice(0, 60)}`;
    }
  };
  const styleOf = style;
  if (paramsOnly) {
    // 第二轮：路径已确认存在，只探参数名 —— 不同的报错能反推出字段
    for (const path of KNOWN) {
      process.stdout.write(`=== ${path}\n`);
      for (const body of BODIES) {
        let line: string;
        try {
          const r = await probeGateway(path, body, acc.uid, acc.token);
          line = `${r.status}  ${styleOf(r.text)}`;
        } catch (err) {
          line = `异常 ${err instanceof Error ? err.message.slice(0, 60) : String(err)}`;
        }
        process.stdout.write(`  ${body.padEnd(24)} ${line}\n`);
        await new Promise((r) => setTimeout(r, 600));
      }
    }
    return 0;
  }
  for (const c of CANDIDATES) {
    let line: string;
    try {
      const r = await probeGateway(c.path, c.body, acc.uid, acc.token);
      line = `${r.status}  ${style(r.text)}`;
    } catch (err) {
      line = `异常 ${err instanceof Error ? err.message.slice(0, 60) : String(err)}`;
    }
    process.stdout.write(`${c.path.padEnd(34)} ${line}\n`);
    // 慢慢打：网关对高频请求有风控
    await new Promise((r) => setTimeout(r, 600));
  }
  return 0;
}
