import type { BdxCell } from '../../bdx/bdx.ts';
import type { BlockStates, Vec3 } from '../../language/types.ts';
import type { Nbt } from '../../nbt/nbt.ts';

export type SignMode = 'skip' | 'write' | 'verify';
export interface SignTask {
  pos: Vec3;
  front: string;
  back: string;
  /** 原告示牌方块类型/状态；写入后恢复用（文字写入不会改它）。 */
  block?: { id: string; states: BlockStates };
}

export interface SignResult {
  sent: boolean;
  status: 'match' | 'mismatch' | 'timeout' | 'invalid' | 'skipped' | 'disconnected' | 'error';
  detail: string;
}

export function signModeOf(value: unknown): SignMode {
  if (value === undefined) return 'write';
  if (value === 'skip' || value === 'write' || value === 'verify') return value;
  throw new Error('告示牌模式必须是 skip / write / verify');
}

type SignSource = { task?: SignTask; problem?: string };
const faceText = (side: Nbt | undefined) => side?.t === 'compound' && side.v.Text?.t === 'string' ? side.v.Text.v : undefined;

function styled(side: Nbt | undefined): boolean {
  if (side?.t !== 'compound') return false;
  const { SignTextColor, IgnoreLighting, HideGlowOutline } = side.v;
  return !!(IgnoreLighting?.v || HideGlowOutline?.v || (SignTextColor && SignTextColor.v !== -16777216));
}

/** Only text is portable. Never copy source coordinates, owners or editing state to the destination. */
export function signSource({ pos, block }: BdxCell): SignSource | null {
  if (!/^minecraft:(?:[a-z_]+_)?(?:standing|wall)_sign$/.test(block.id)) return null;
  const nbt = block.entityNbt;
  if (!nbt) return null;
  if (nbt.t !== 'compound' || (nbt.v.id && nbt.v.id.v !== 'Sign')) return { problem: '告示牌实体类型不符' };
  const { FrontText, BackText, Text, IsWaxed } = nbt.v;
  const legacy = !FrontText && !BackText && Text?.t === 'string';
  const front = legacy ? Text.v : faceText(FrontText);
  const back = legacy ? '' : faceText(BackText);
  if ((front === undefined && back === undefined) || (FrontText && front === undefined) || (BackText && back === undefined)) {
    return { problem: '告示牌文字字段缺失或类型错误' };
  }
  const task: SignTask = { pos, front: front ?? '', back: back ?? '', block: { id: block.id, states: block.states } };
  return IsWaxed?.v || styled(FrontText) || styled(BackText)
    ? { task, problem: '只核对文字，未还原告示牌样式或涂蜡状态' } : { task };
}
