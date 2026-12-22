/**
 * The messages a NetEase client sends right after StartGame.
 *
 * A session that sends none of them is dropped a few seconds later with `Disconnect(reason=180)`
 * (ncbuilder, MIT, documents this; see THIRD-PARTY-NOTICES.md). The list and the order follow
 * ncbuilder's `internal/netease/join.go`, which it cross-checked against two other implementations.
 * Two details differ from ncbuilder on purpose and are switchable, because they were part of the
 * build that was tried on a live server and only a live run can say whether they are needed:
 *   - a leading empty `e` message (`NC_JOIN_EMPTY_E=0` removes it),
 *   - the module names `Preset` / `VIPEventSystem` with capitals (`NC_JOIN_LOWER_MODULES=1` uses ncbuilder's lower-case ones),
 *   - the official seven-argument `SyncUsingMod` shape and the permission/elytra/AI-switch RPCs
 *     seen in the 1.21.130 client capture (2026-12-18).
 */
import { encodeNeteaseJson, loginUid } from './json-message.ts';
import { encodePyRpc } from './frame.ts';

export interface JoinOptions {
  /** NetEase numeric uid as a string. */
  uid: string;
  /** Player unique id from StartGame; the UI events carry this one, not the uid. */
  entityUniqueId: string;
  skinId?: string;
  skinItemId?: string | null;
  /** Bot components from the account login (`outfit_info`), optional. */
  botComponent?: Record<string, number>;
  /** Omits ClientLoadAddonsFinishedFromGac: the server then treats us as a client without mods. */
  skipMcp?: boolean;
  /** Auth server + token for third-party verification. */
  authServer?: string;
  authToken?: string;
  /** PlayerUiInit payload variant; 0 disables it. */
  uiVariant?: 0 | 1 | 2 | 3 | 4;
  vipModule?: string;
}

export interface JoinMessage {
  name: string;
  /** NeteaseJson packet instead of a PyRpc frame. */
  json?: Uint8Array;
  pyRpc?: Uint8Array;
}

type Step = { name: string; json?: unknown; rpc?: unknown };

/** The payload of PlayerUiInit for each variant (1 is the default: the bare id). */
const uiPayload = (variant: number, o: JoinOptions): unknown =>
  variant === 2 ? { RuntimeID: o.entityUniqueId } : variant === 3 ? Number(o.uid) : variant === 4 ? { playerId: o.entityUniqueId } : o.entityUniqueId;

export function joinSequence(o: JoinOptions): JoinMessage[] {
  const lower = process.env.NC_JOIN_LOWER_MODULES === '1';
  const presetModule = lower ? 'preset' : 'Preset';
  const vipModule = o.vipModule ?? (lower ? 'vipEventSystem' : 'VIPEventSystem');
  const uiVariant = o.uiVariant ?? 1;
  const steps: (Step | null)[] = [
    process.env.NC_JOIN_EMPTY_E === '0' ? null : { name: 'e', rpc: ['e', [], null] },
    o.authServer && o.authToken ? { name: 'SyncAuthServer', rpc: ['SyncAuthServer', [o.authServer, o.authToken], null] } : null,
    process.env.NC_JOIN_LOGIN_UID === '0' ? null : { name: 'LOGIN_UID', json: loginUid(o.uid) },
    // Order follows the official 1.21.130 client: permission/elytra request, addons finished, then
    // SyncUsingMod with seven arguments. The old five-argument SyncUsingMod was accepted for chat
    // and commands, but a real client never sends it in that shape.
    { name: 'RequestElytraInitState', rpc: ['ModEventC2S', ['Minecraft', 'vipEventSystem', 'RequestElytraInitState', { pid: o.entityUniqueId }], null] },
    { name: 'RequestPermissionState', rpc: ['ModEventC2S', ['Minecraft', 'aiPartnerCommand', 'RequestPermissionState', { playerId: o.entityUniqueId }], null] },
    process.env.NC_JOIN_MCP !== '0' && !o.skipMcp ? { name: 'ClientLoadAddonsFinishedFromGac', rpc: ['ClientLoadAddonsFinishedFromGac', [], null] } : null,
    { name: 'SyncUsingMod', rpc: ['SyncUsingMod', [[], o.skinId ?? '', o.skinItemId ?? null, false, o.botComponent ?? {}, '-1', {}], null] },
    { name: 'SyncVipSkinUuid', rpc: ['SyncVipSkinUuid', [null], null] },
    { name: 'AiCommandSwitchChanged', rpc: ['ModEventC2S', ['Minecraft', 'aiCommand', 'AiCommandSwitchChanged', { playerId: o.entityUniqueId, switch: true }], null] },
    { name: 'OnPing', rpc: ['ModEventC2S', ['Minecraft', 'ping', 'OnPing', { t: Date.now() / 1000 }], null] },
    { name: 'C2SHeartBeat', rpc: ['C2SHeartBeat', [{ is_64: true, t: Math.floor(Date.now() / 1000), is_android: false }], null] },
    { name: 'GetLoadedInstances', rpc: ['ModEventC2S', ['Minecraft', presetModule, 'GetLoadedInstances', { playerId: o.entityUniqueId }], null] },
    { name: 'arenaGamePlayerFinishLoad', rpc: ['arenaGamePlayerFinishLoad', [], null] },
    uiVariant === 0 ? null : { name: 'PlayerUiInit', rpc: ['ModEventC2S', ['Minecraft', vipModule, 'PlayerUiInit', uiPayload(uiVariant, o)], null] },
  ];
  return steps.flatMap((s) => (s ? [s.json !== undefined ? { name: s.name, json: encodeNeteaseJson(s.json) } : { name: s.name, pyRpc: encodePyRpc(s.rpc) }] : []));
}
