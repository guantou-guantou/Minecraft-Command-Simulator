import type { Vec3 } from '../language/types.ts';
import { evaluate, MolangError, parseAnimationMolang, type MolangCtx, type MolangValue, type Script } from '../engine/molang.ts';

/** One component of a channel: a constant or a Molang expression. */
export type Component = number | Script;
export type Channel = 'rotation' | 'position' | 'scale';
export const CHANNELS: Channel[] = ['rotation', 'position', 'scale'];

export interface Animation {
  id: string;
  overridePrevious: boolean;
  /** Per bone and channel the three components (a scalar scale is repeated). Keyframed channels keep their first keyframe. */
  bones: Record<string, Partial<Record<Channel, [Component, Component, Component]>>>;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

function component(v: unknown): Component {
  if (typeof v === 'number') return v;
  if (typeof v === 'string') {
    const t = v.trim();
    if (t === '') return 0;
    const n = Number(t);
    return Number.isFinite(n) ? n : parseAnimationMolang(t);
  }
  return 0;
}

/** The value of a channel at time 0: a constant, an expression, [x, y, z], or keyframes (`{"0.0": ...}`, with pre/post). */
function channel(v: unknown): [Component, Component, Component] | null {
  if (isObj(v)) {
    if ('vector' in v) return channel(v.vector);
    if ('post' in v || 'pre' in v) return channel(v.post ?? v.pre);
    const times = Object.keys(v).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
    if (!times.length) return null;
    const key = Object.keys(v).find((k) => Number(k) === times[0])!;
    return channel(v[key]);
  }
  if (Array.isArray(v)) return [component(v[0]), component(v[1]), component(v[2])];
  if (typeof v === 'number' || typeof v === 'string') {
    const c = component(v);
    return [c, c, c];
  }
  return null;
}

/** The animations of one animations/*.json file. Expressions that do not parse are dropped with their channel. */
export function parseAnimationFile(json: unknown): Map<string, Animation> {
  const out = new Map<string, Animation>();
  const anims = isObj(json) && isObj(json.animations) ? json.animations : {};
  for (const [id, a] of Object.entries(anims)) {
    if (!isObj(a)) continue;
    const bones: Animation['bones'] = {};
    for (const [bone, chans] of Object.entries(isObj(a.bones) ? a.bones : {})) {
      if (!isObj(chans)) continue;
      const entry: Animation['bones'][string] = {};
      for (const ch of CHANNELS) {
        try {
          const c = channel(chans[ch]);
          if (c) entry[ch] = c;
        } catch {
          // an expression our Molang cannot read; leave the channel out
        }
      }
      bones[bone.toLowerCase()] = entry;
    }
    out.set(id, { id, overridePrevious: a.override_previous_animation === true, bones });
  }
  return out;
}

export interface BonePose {
  rotation: Vec3;
  position: Vec3;
  scale: Vec3;
}

export interface PoseInput {
  /** The bind pose rotation of each bone (lower-case names). */
  bind: Map<string, Vec3>;
  /** `this` in a position channel for each bone (lower-case names), see `positionBase`. */
  pivots?: Map<string, Vec3>;
  vars: Record<string, MolangValue>;
  query(name: string, args: number[]): number;
}

/**
 * Applies animations in order on top of the bind pose: rotations and positions add up, scales multiply. `this` is the value
 * the component has before the animation adds to it, so `x - this` makes it x. An animation with override_previous_animation
 * first puts the bones it moves back into the bind pose.
 */
export function poseBones(anims: Animation[], input: PoseInput): Map<string, BonePose> {
  const pose = new Map<string, BonePose>();
  const start = (b: string): BonePose => ({ rotation: [...(input.bind.get(b) ?? [0, 0, 0])] as Vec3, position: [0, 0, 0], scale: [1, 1, 1] });
  for (const [b] of input.bind) pose.set(b, start(b));
  for (const a of anims) {
    for (const [bone, chans] of Object.entries(a.bones)) {
      if (!pose.has(bone)) continue;
      if (a.overridePrevious) pose.set(bone, start(bone));
      const p = pose.get(bone)!;
      for (const ch of CHANNELS) {
        const c = chans[ch];
        if (!c) continue;
        const target = p[ch];
        for (let i = 0; i < 3; i++) {
          const pv = input.pivots?.get(bone);
          const base = ch === 'position' && pv ? pv[i] : 0;
          const ctx: MolangCtx = { vars: input.vars, temp: {}, query: input.query, this: base + target[i] };
          let raw: MolangValue | number = 0;
          if (typeof c[i] === 'number') raw = c[i] as number;
          else {
            try {
              raw = evaluate(c[i] as Script, ctx).value;
            } catch (e) {
              if (!(e instanceof MolangError)) throw e;
            }
          }
          const v = typeof raw === 'number' && Number.isFinite(raw) ? raw : 0;
          target[i] = ch === 'scale' ? target[i] * v : target[i] + v;
        }
      }
    }
  }
  return pose;
}
