import { wrapCommand } from '../../language/format.ts';
import { SDBE_PREREQ } from './data.ts';

export const SDBE_TAG = 'smoothie:mbe';
export const SDBE_SET_ANIMATION = 'animation.player.attack.positions';
export const SDBE_SET_CONTROLLER = 'smoothie:setvariable';
export const ARMOR_STAND = 'minecraft:armor_stand';
export const MAIN_SLOT = 'slot.weapon.mainhand:0';
export const OFF_SLOT = 'slot.weapon.offhand:0';

const NAME = /^[\w:.-]+$/;
const checkName = (value: string, what: string): string => {
  if (!NAME.test(value)) throw new Error(`${what} may only contain letters, digits, ":", ".", "_" and "-"`);
  return value;
};

export const selectorFor = (tag: string) => `@e[tag=${checkName(tag, 'The tag')}]`;

/** The prerequisite commands (without a leading slash) aimed at entities carrying `tag`. */
export const prerequisiteCommands = (tag = SDBE_TAG): string[] =>
  SDBE_PREREQ.map((p) => `playanimation ${selectorFor(tag)} ${p.animation} none ${p.blend} "${p.expression}" ${p.controller}`);

/** A chain that runs the prerequisite every tick: a repeating block followed by chain blocks. */
export function prerequisiteScript(tag = SDBE_TAG, chainName = 'sdbe_render', width = 100): string {
  checkName(chainName, 'The chain name');
  return [`chain ${chainName}:`, '    cb(mode=rep, power=always_on)', ...prerequisiteCommands(tag).flatMap((c) => wrapCommand(`    /${c}`, width))].join('\n');
}

export interface SdbeVariable {
  name: string;
  default: number;
  group: 'position' | 'rotation' | 'scale' | 'left hand' | 'right hand' | 'both hands' | 'both hands rotation';
  hint: string;
}

const xyz = (prefix: string, suffix: string, group: SdbeVariable['group'], hint: string): SdbeVariable[] =>
  ['x', 'y', 'z'].map((a) => ({ name: `${prefix}${a}${suffix}`, default: 0, group, hint }));

/**
 * The variables of the EX Edition prerequisite, with the units of the EX FMBE: positions in 1/16 block, rotations in degrees.
 * `rt` is -1 unless set; the shared offsets `T*basepos` are added to the left hand and multiplied by sign(rt) for the right.
 */
export const SDBE_VARIABLES: SdbeVariable[] = [
  ...xyz('', 'pos', 'position', '1/16 block'),
  ...xyz('', 'rot', 'rotation', 'degrees'),
  { name: 'scale', default: 1, group: 'scale', hint: 'overall' },
  { name: 'xzscale', default: 1, group: 'scale', hint: 'x and z' },
  { name: 'yscale', default: 1, group: 'scale', hint: 'y' },
  ...xyz('L', 'basepos', 'left hand', '1/16 block, follows rotation'),
  ...xyz('L', 'rot', 'left hand', 'degrees, turns the left block about its centre'),
  ...xyz('R', 'basepos', 'right hand', '1/16 block, follows rotation'),
  ...xyz('R', 'rot', 'right hand', 'degrees, turns the right block about its centre'),
  ...xyz('T', 'basepos', 'both hands', '1/16 block, +left and sign(rt) times it for the right'),
  ...xyz('ex_', 'rot', 'both hands rotation', 'degrees, extra turn of both blocks about their centres'),
  { name: 'rt', default: -1, group: 'both hands', hint: 'sign of the shared offset on the right hand' },
];

export interface TransformSpec {
  selector: string;
  values: Record<string, number>;
  animation?: string;
  controller?: string;
}

/** `playanimation <selector> <animation> none 0 "v.a=1;v.b=2;" <controller>` for the given variable values. */
export function transformCommand(spec: TransformSpec): string {
  if (!spec.selector.trim()) throw new Error('The target selector is empty');
  const entries = Object.entries(spec.values);
  if (!entries.length) throw new Error('Tick at least one variable');
  const known = new Set(SDBE_VARIABLES.map((v) => v.name));
  for (const [k, v] of entries) {
    if (!known.has(k)) throw new Error(`Unknown SDBE variable "${k}"`);
    if (!Number.isFinite(v)) throw new Error(`The value of ${k} is not a number`);
  }
  return `playanimation ${spec.selector.trim()} ${spec.animation ?? SDBE_SET_ANIMATION} none 0 "${entries.map(([k, v]) => `v.${k}=${v};`).join('')}" ${spec.controller ?? SDBE_SET_CONTROLLER}`;
}

export interface StandSpec {
  name: string;
  tag: string;
  handle: string;
  position: [number, number, number] | null;
  main: string;
  off: string;
  mode: 'scene' | 'commands';
}

export function standSetupCommands(spec: StandSpec): string[] {
  checkName(spec.name, 'The name');
  checkName(spec.tag, 'The tag');
  const [x, y, z] = spec.position ?? ['~', '~', '~'];
  const cmds = [`summon armor_stand ${x} ${y} ${z} ~ ~ minecraft:3d_armor_stand "${spec.name}"`.replace(' minecraft:3d_armor_stand', '')];
  if (spec.main.trim()) cmds.push(`replaceitem entity @n[name="${spec.name}"] slot.weapon.mainhand 0 ${spec.main.trim()}`);
  if (spec.off.trim()) cmds.push(`replaceitem entity @n[name="${spec.name}"] slot.weapon.offhand 0 ${spec.off.trim()}`);
  cmds.push(`tag @e[name="${spec.name}"] add ${spec.tag}`);
  return cmds;
}

export function standScript(spec: StandSpec): string {
  if (spec.mode === 'commands') return ['chain sdbe_setup:', ...standSetupCommands(spec).map((c) => `    /${c}`)].join('\n');
  checkName(spec.name, 'The name');
  checkName(spec.tag, 'The tag');
  if (!/^[A-Za-z_]\w*$/.test(spec.handle)) throw new Error('The handle must be an identifier such as sdbe1');
  if (!spec.position) throw new Error('A scene declaration needs a position');
  const lines = [`${spec.handle} = ent(type=armor_stand, position=(${spec.position.join(', ')}), name="${spec.name}", tags=["${spec.tag}"])`];
  if (spec.main.trim()) lines.push(`item(target=${spec.handle}, slot=slot.weapon.mainhand, type=${spec.main.trim()})`);
  if (spec.off.trim()) lines.push(`item(target=${spec.handle}, slot=slot.weapon.offhand, type=${spec.off.trim()})`);
  return lines.join('\n');
}
