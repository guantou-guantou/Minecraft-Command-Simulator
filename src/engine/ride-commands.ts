import { diagnoseWords } from '../language/cmdlint.ts';
import { normalizeId, unquote } from '../language/parser.ts';
import { ENTITY_TYPES, EXTRA_ENTITY_TYPES } from '../language/ids.ts';
import { syntax, trace } from './args.ts';
import type { Cmd } from './registry.ts';
import { resolveTargets } from './selector.ts';
import { CommandError, label, type Entity, type Env } from './types.ts';

const failed = (m: string) => new CommandError('failed', m);
const KNOWN_ENTITIES = new Set([...ENTITY_TYPES, ...EXTRA_ENTITY_TYPES].map((id) => id.replace(/^minecraft:/, '')));

/** Seats of the vanilla vehicles. Any other type is assumed to have one seat, because a behavior pack decides it (minecraft:rideable). */
const SEATS: Record<string, number> = { boat: 2, chest_boat: 1, camel: 2, happy_ghast: 4 };
/** Entities that never carry passengers. */
const NO_RIDE = new Set(['player', 'leash_knot', 'lightning_bolt', 'fishing_hook']);
const RIDE_RULES = ['no_ride_change', 'reassign_rides', 'skip_riders'];

const shortType = (e: Entity) => e.type.replace(/^minecraft:/, '');
const seatsOf = (e: Entity) => SEATS[shortType(e)] ?? 1;
const byId = (env: Env, id: number | undefined) => (id === undefined ? undefined : env.world.entities.find((e) => e.id === id));
const vehicleOf = (env: Env, e: Entity) => byId(env, e.vehicle);
const ridersOf = (env: Env, v: Entity) => env.world.entities.filter((e) => e.vehicle === v.id);
const change = (env: Env, e: Entity, what: string) => env.emit({ type: 'change', tick: env.tick, line: env.line, target: label(e), what });

/** True when `rider` is the vehicle itself or sits (directly or through other vehicles) on top of it. */
function loops(env: Env, rider: Entity, vehicle: Entity): boolean {
  for (let v: Entity | undefined = vehicle, n = 0; v && n < 100; v = vehicleOf(env, v), n++) if (v === rider) return true;
  return false;
}

function dismount(env: Env, rider: Entity): boolean {
  const was = !!vehicleOf(env, rider);
  delete rider.vehicle;
  return was;
}

function spawn(cmd: Cmd, typeText: string, at: Entity, event: string | undefined, name: string | undefined): Entity {
  const { env } = cmd;
  const type = normalizeId(typeText);
  if (type === 'minecraft:player') throw failed('A player cannot be summoned');
  if (type.startsWith('minecraft:') && !KNOWN_ENTITIES.has(type.slice(10))) throw failed(`Unknown entity type "${type.slice(10)}"`);
  const e = env.world.addEntity(type, name === undefined ? null : unquote(name), at.pos, [...at.rot], { born: env.tick, dim: at.dim });
  change(env, e, `summoned at ${at.pos.join(', ')} by ride${event ? ` (spawn event ${event} is not simulated)` : ''}`);
  return e;
}

export function ride(cmd: Cmd): number {
  const { tokens, ctx, env } = cmd;
  const words = tokens.map((t) => t.text);
  const problem = diagnoseWords(words);
  if (problem) throw syntax(problem.message);
  const sub = words[2];
  const subjects = resolveTargets(words[1], ctx, env.world);
  if (!subjects.length) {
    trace(env, ctx, `ride ${words[1]}: no entity matches`, 'no_targets');
    return 0;
  }
  if (sub === 'start_riding') return startRiding(cmd, subjects, words);
  if (sub === 'stop_riding') {
    const done = subjects.filter((r) => dismount(env, r));
    if (!done.length) throw failed('None of the targets is riding');
    for (const r of done) change(env, r, 'stopped riding');
    return done.length;
  }
  if (sub === 'evict_riders') {
    let n = 0;
    for (const v of subjects) for (const r of ridersOf(env, v)) {
      dismount(env, r);
      change(env, r, `evicted from ${label(v)}`);
      n++;
    }
    if (!n) throw failed('None of the targets has riders');
    return n;
  }
  if (sub === 'summon_rider') return summonRider(cmd, subjects, words);
  return summonRide(cmd, subjects, words);
}

function startRiding(cmd: Cmd, riders: Entity[], words: string[]): number {
  const { ctx, env } = cmd;
  const rides = resolveTargets(words[3], ctx, env.world);
  if (!rides.length) {
    trace(env, ctx, `ride: no entity matches ${words[3]}`, 'no_targets');
    return 0;
  }
  if (rides.length > 1) throw failed('ride: the ride must be a single entity');
  const v = rides[0];
  const teleport = words[4] ?? 'teleport_rider';
  const fill = words[5] ?? 'until_full';
  if (NO_RIDE.has(shortType(v))) throw failed(`${label(v)} cannot be ridden`);
  if (teleport === 'teleport_ride' && riders.length !== 1) throw failed('ride: teleport_ride needs exactly one rider');
  const free = () => seatsOf(v) - ridersOf(env, v).length;
  const wanting = riders.filter((r) => r !== v && r.vehicle !== v.id && !loops(env, r, v));
  const chosen = fill === 'if_group_fits' ? (wanting.length <= free() ? wanting : []) : wanting.slice(0, Math.max(0, free()));
  if (!chosen.length) throw failed(`${label(v)} has no room for the riders`);
  for (const r of chosen) {
    r.vehicle = v.id;
    if (teleport === 'teleport_ride') v.pos = [...r.pos];
    else r.pos = [...v.pos];
    change(env, r, `started riding ${label(v)}`);
  }
  return chosen.length;
}

function summonRider(cmd: Cmd, rides: Entity[], words: string[]): number {
  const { env } = cmd;
  let n = 0;
  for (const v of rides) {
    if (NO_RIDE.has(shortType(v)) || seatsOf(v) - ridersOf(env, v).length <= 0) continue;
    spawn(cmd, words[3], v, words[4], words[5]).vehicle = v.id;
    n++;
  }
  if (!n) throw failed('No target can take another rider');
  return n;
}

function summonRide(cmd: Cmd, riders: Entity[], words: string[]): number {
  const { env } = cmd;
  const rule = RIDE_RULES.includes(words[4]) ? words[4] : 'reassign_rides';
  const rest = words.slice(RIDE_RULES.includes(words[4]) ? 5 : 4);
  let n = 0;
  for (const r of riders) {
    const riding = !!vehicleOf(env, r);
    if (rule === 'skip_riders' && riding) continue;
    if (rule === 'no_ride_change' && (riding || ridersOf(env, r).length)) continue;
    dismount(env, r);
    r.vehicle = spawn(cmd, words[3], r, rest[0], rest[1]).id;
    n++;
  }
  if (!n) throw failed('No target could get a new ride');
  return n;
}

export function event(cmd: Cmd): number {
  const { tokens, ctx, env } = cmd;
  const words = tokens.map((t) => t.text);
  const problem = diagnoseWords(words);
  if (problem) throw syntax(problem.message);
  const targets = resolveTargets(words[2], ctx, env.world);
  if (!targets.length) {
    trace(env, ctx, `event entity ${words[2]}: no entity matches`, 'no_targets');
    return 0;
  }
  trace(env, ctx, `event ${unquote(words[3])} accepted for ${targets.length} entity(ies): entity events come from a behavior pack, so nothing is simulated`);
  return targets.length;
}
