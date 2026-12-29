import { box, checkVolume, floorVec, fmt, isCoordToken, readCoords, sameBlock, syntax, trace } from './args.ts';
import { TIME_NAMES, dayNumber, daytime, setDaytime } from './clock.ts';
import type { Cmd } from './registry.ts';
import { expandSelectors, resolveTargets } from './selector.ts';
import { CommandError, ctxDim, feedback, label, shownName, typedFeedback, type Difficulty, type Entity, type Env, type Weather } from './types.ts';
import type { Vec3 } from '../language/types.ts';
import { groundUnder, isGround } from './collision.ts';
import { AIR } from './world.ts';

const failed = (m: string) => new CommandError('failed', m);
const isPlayer = (e: Entity) => e.type === 'minecraft:player';
const chat = (env: Env, text: string, to?: string) => env.emit({ type: 'chat', kind: 'system', tick: env.tick, line: env.line, sender: null, text, ...(to ? { to } : {}) });
const change = (env: Env, target: string, what: string) => env.emit({ type: 'change', tick: env.tick, line: env.line, target, what });

function int(text: string | undefined, what: string, lo: number, hi: number): number {
  if (text === undefined || !/^-?\d+$/.test(text)) throw syntax(`${what} must be an integer, got "${text ?? ''}"`);
  const n = Number(text);
  if (n < lo || n > hi) throw syntax(`${what} must be between ${lo} and ${hi}, got ${n}`);
  return n;
}

function num(text: string | undefined, what: string, lo: number, hi: number): number {
  if (text === undefined || !/^-?(\d+\.?\d*|\.\d+)$/.test(text)) throw syntax(`${what} must be a number, got "${text ?? ''}"`);
  const n = Number(text);
  if (n < lo || n > hi) throw syntax(`${what} must be between ${lo} and ${hi}, got ${n}`);
  return n;
}

export function time({ tokens, env }: Cmd): number {
  const sub = tokens[1]?.text;
  const w = env.world;
  if (sub === 'set') {
    const a = tokens[2]?.text;
    if (a === undefined) throw syntax('Usage: time set <ticks|day|noon|sunset|night|midnight|sunrise>');
    if (tokens[3]) throw syntax(`time set: unexpected argument "${tokens[3].text}"`);
    // A name moves the clock forward to that time of day; a number is the total tick count, so it also changes the day.
    if (a in TIME_NAMES) setDaytime(w, TIME_NAMES[a]);
    else w.time = int(a, 'time', 0, 2147483647);
    chat(env, `Set the time to ${w.time}`);
    return 1;
  }
  if (sub === 'add') {
    const n = int(tokens[2]?.text, 'amount', -2147483647, 2147483647);
    if (tokens[3]) throw syntax(`time add: unexpected argument "${tokens[3].text}"`);
    w.time = Math.max(0, w.time + n);
    chat(env, `Added ${n} to the time`);
    return 1;
  }
  if (sub === 'query') {
    const what = tokens[2]?.text;
    if (tokens[3]) throw syntax(`time query: unexpected argument "${tokens[3].text}"`);
    if (what === 'daytime') chat(env, `Daytime is ${daytime(w)}`);
    else if (what === 'gametime') chat(env, `The game time is ${w.gameTime}`);
    else if (what === 'day') chat(env, `Day is ${dayNumber(w)}`);
    else throw syntax('time query: expected daytime, gametime or day');
    return 1;
  }
  throw syntax('Usage: time set <value> | time add <amount> | time query daytime|gametime|day');
}

const WEATHERS: Weather[] = ['clear', 'rain', 'thunder'];
const WEATHER_TEXT: Record<Weather, string> = { clear: 'Changing to clear weather', rain: 'Changing to rainy weather', thunder: 'Changing to rain and thunder' };

export function weather({ tokens, env }: Cmd): number {
  const a = tokens[1]?.text;
  const w = env.world;
  if (a === 'query') {
    if (tokens[2]) throw syntax(`weather query: unexpected argument "${tokens[2].text}"`);
    chat(env, `Weather state is: ${w.weather}`);
    return 1;
  }
  if (!a || !WEATHERS.includes(a as Weather)) throw syntax('Usage: weather clear|rain|thunder [duration] | weather query');
  const duration = tokens[2] ? int(tokens[2].text, 'duration', 0, 1000000) : 0;
  if (tokens[3]) throw syntax(`weather: unexpected argument "${tokens[3].text}"`);
  w.weather = a as Weather;
  w.weatherTicks = duration;
  typedFeedback(env, WEATHER_TEXT[a as Weather]);
  return 1;
}

const DIFFICULTIES: Record<string, Difficulty> = {
  peaceful: 'peaceful', p: 'peaceful', '0': 'peaceful', easy: 'easy', e: 'easy', '1': 'easy', normal: 'normal', n: 'normal', '2': 'normal', hard: 'hard', h: 'hard', '3': 'hard',
};

export function difficulty({ tokens, env }: Cmd): number {
  const d = DIFFICULTIES[tokens[1]?.text ?? ''];
  if (!d) throw syntax('Usage: difficulty peaceful|easy|normal|hard (or 0 to 3)');
  if (tokens[2]) throw syntax(`difficulty: unexpected argument "${tokens[2].text}"`);
  env.world.difficulty = d;
  chat(env, `Set game difficulty to ${d.toUpperCase()}`);
  return 1;
}

/**
 * `daylock` and `alwaysday`: locking also moves the clock to noon (probe pack 10, B12 to B16):
 * the next noon, as `time set noon` does (the retest of the pack).
 */
export function daylock({ tokens, env }: Cmd): number {
  const a = tokens[1]?.text;
  if (a !== undefined && a !== 'true' && a !== 'false') throw syntax(`daylock: expected true or false, got "${a}"`);
  if (tokens[2]) throw syntax(`daylock: unexpected argument "${tokens[2].text}"`);
  const lock = a !== 'false';
  if (lock) setDaytime(env.world, TIME_NAMES.noon);
  env.world.gamerules.dodaylightcycle = !lock;
  return 1;
}

const players = (text: string, cmd: Cmd) => resolveTargets(text, cmd.ctx, cmd.env.world).filter(isPlayer);

export function spawnpoint(cmd: Cmd): number {
  const { tokens, ctx, env } = cmd;
  let i = 1;
  let targets: Entity[];
  if (tokens[1] && !isCoordToken(tokens[1])) {
    targets = players(tokens[1].text, cmd);
    i = 2;
  } else if (ctx.executor && isPlayer(ctx.executor)) targets = [ctx.executor];
  else throw failed('spawnpoint: no player given and the executor is not a player');
  let pos: Vec3 | null = null;
  if (tokens[i]) {
    if (!isCoordToken(tokens[i])) throw syntax(`spawnpoint: expected a position, got "${tokens[i].text}"`);
    const r = readCoords(tokens, i, ctx);
    pos = floorVec(r.pos);
    i = r.next;
  }
  if (tokens[i]) throw syntax(`spawnpoint: unexpected argument "${tokens[i].text}"`);
  if (!targets.length) {
    trace(env, ctx, `spawnpoint ${tokens[1]?.text}: no player matches`, 'no_targets');
    return 0;
  }
  for (const p of targets) {
    p.spawn = pos ?? floorVec(p.pos);
    chat(env, `Set ${p.name ?? label(p)}'s spawn point to (${p.spawn.join(', ')})`);
    change(env, label(p), `spawn point ${fmt(p.spawn)}`);
  }
  return targets.length;
}

export function setworldspawn({ tokens, ctx, env }: Cmd): number {
  let pos: Vec3 = floorVec(ctx.pos);
  if (tokens[1]) {
    if (!isCoordToken(tokens[1])) throw syntax(`setworldspawn: expected a position, got "${tokens[1].text}"`);
    const r = readCoords(tokens, 1, ctx);
    if (tokens[r.next]) throw syntax(`setworldspawn: unexpected argument "${tokens[r.next].text}"`);
    pos = floorVec(r.pos);
  }
  env.world.spawn = pos;
  chat(env, `Set world spawn point to (${pos.join(', ')})`);
  return 1;
}

export function clearspawnpoint(cmd: Cmd): number {
  const { tokens, ctx, env } = cmd;
  if (tokens[2]) throw syntax(`clearspawnpoint: unexpected argument "${tokens[2].text}"`);
  let targets: Entity[];
  if (tokens[1]) targets = players(tokens[1].text, cmd);
  else if (ctx.executor && isPlayer(ctx.executor)) targets = [ctx.executor];
  else throw failed('clearspawnpoint: no player given and the executor is not a player');
  if (!targets.length) {
    trace(env, ctx, `clearspawnpoint ${tokens[1]?.text}: no player matches`, 'no_targets');
    return 0;
  }
  for (const p of targets) {
    p.spawn = null;
    chat(env, `Cleared spawn point for ${p.name ?? label(p)}`);
    change(env, label(p), 'spawn point cleared');
  }
  return targets.length;
}

/** `playsound` has no audio: it checks the arguments and records which players would hear the sound. */
export function playsound(cmd: Cmd): number {
  const { tokens, ctx, env } = cmd;
  const sound = tokens[1]?.text;
  if (!sound) throw syntax('Usage: playsound <sound> [player] [position] [volume] [pitch] [minimumVolume]');
  let i = 2;
  let targets: Entity[];
  if (tokens[i] && !isCoordToken(tokens[i])) targets = players(tokens[i++].text, cmd);
  else if (ctx.executor && isPlayer(ctx.executor)) targets = [ctx.executor];
  else throw failed('playsound: no player given and the executor is not a player');
  let pos: Vec3 | null = null;
  if (tokens[i] && isCoordToken(tokens[i]) && isCoordToken(tokens[i + 1]) && isCoordToken(tokens[i + 2])) {
    const r = readCoords(tokens, i, ctx);
    pos = r.pos;
    i = r.next;
  }
  const volume = tokens[i] ? num(tokens[i++].text, 'volume', 0, 3.4028235e38) : 1;
  const pitch = tokens[i] ? num(tokens[i++].text, 'pitch', 0, 256) : 1;
  const minVolume = tokens[i] ? num(tokens[i++].text, 'minimumVolume', 0, 1) : 0;
  if (tokens[i]) throw syntax(`playsound: unexpected argument "${tokens[i].text}"`);
  if (!targets.length) {
    trace(env, ctx, 'playsound: no player matches', 'no_targets');
    return 0;
  }
  for (const p of targets) {
    change(env, label(p), `hears ${sound} (volume ${volume}, pitch ${pitch}${minVolume ? `, minimum ${minVolume}` : ''})${pos ? ` at ${fmt(pos)}` : ''}`);
    feedback(env, `Played sound '${sound}' to ${shownName(p)}`);
  }
  trace(env, ctx, 'playsound: sounds are not played; the command is only recorded', 'unimplemented');
  return targets.length;
}

/** `tell` (also `msg` and `w`): a private message, shown the way the game shows whispers. */
export function tell(cmd: Cmd): number {
  const { src, tokens, ctx, env } = cmd;
  if (!tokens[2]) throw syntax('Usage: tell <player> <message>');
  const message = src.slice(tokens[2].start);
  const targets = players(tokens[1].text, cmd);
  if (!targets.length) {
    trace(env, ctx, `tell ${tokens[1].text}: no player matches`, 'no_targets');
    return 0;
  }
  const sender = ctx.executor ? (ctx.executor.name ?? label(ctx.executor)) : env.source === 'block' ? '!' : '@';
  for (const p of targets) {
    const name = p.name ?? label(p);
    chat(env, `<${sender}> \u00a7o${sender} whispers to you: ${message}\u00a7r`, name);
    if (ctx.executor && isPlayer(ctx.executor)) chat(env, `You whisper to ${name}: ${message}`, sender);
  }
  return targets.length;
}

export function testforblocks({ tokens, ctx, env }: Cmd): number {
  const a = readCoords(tokens, 1, ctx);
  const b = readCoords(tokens, a.next, ctx);
  const d = readCoords(tokens, b.next, ctx);
  const mode = tokens[d.next]?.text ?? 'all';
  if (mode !== 'all' && mode !== 'masked') throw syntax('testforblocks: expected all or masked');
  if (tokens[d.next + 1]) throw syntax(`testforblocks: unexpected argument "${tokens[d.next + 1].text}"`);
  const src3 = box(floorVec(a.pos), floorVec(b.pos));
  checkVolume(src3.volume);
  const dst = floorVec(d.pos);
  const dim = ctxDim(ctx);
  let compared = 0;
  for (let x = src3.min[0]; x <= src3.max[0]; x++) {
    for (let y = src3.min[1]; y <= src3.max[1]; y++) {
      for (let z = src3.min[2]; z <= src3.max[2]; z++) {
        const p: Vec3 = [x, y, z];
        const s = env.world.getBlockData(p, dim);
        if (mode === 'masked' && s.id === 'minecraft:air') continue;
        const q = p.map((v, k) => v - src3.min[k] + dst[k]) as Vec3;
        if (!sameBlock(s, env.world.getBlockData(q, dim))) throw failed('Source and destination regions do not match');
        compared++;
      }
    }
  }
  feedback(env, `${compared} blocks compared`);
  return Math.max(1, compared);
}

export const alwaysday = daylock;

export function toggledownfall({ tokens, env }: Cmd): number {
  if (tokens[1]) throw syntax(`toggledownfall: unexpected argument "${tokens[1].text}"`);
  const w = env.world;
  w.weather = w.weather === 'clear' ? 'rain' : 'clear';
  w.weatherTicks = 0;
  chat(env, 'Toggled downfall');
  return 1;
}

export function me({ src, tokens, ctx, env }: Cmd): number {
  if (!tokens[1]) throw syntax('Usage: me <message>');
  const text = expandSelectors(src.slice(tokens[1].start), ctx, env.world);
  env.emit({ type: 'chat', kind: 'plain', tick: env.tick, line: env.line, sender: null, text: `* ${ctx.executor ? (ctx.executor.name ?? label(ctx.executor)) : env.source === 'block' ? '!' : '@'} ${text}` });
  return 1;
}


/** JSON the way the game prints querytarget: four spaces per level and a space on both sides of the colon. */
function gameJson(v: unknown, indent = 0): string {
  const pad = (n: number) => ' '.repeat(n);
  if (Array.isArray(v)) return `[\n${v.map((x) => pad(indent + 4) + gameJson(x, indent + 4)).join(',\n')}\n${pad(indent)}]`;
  if (v && typeof v === 'object') return `{\n${Object.entries(v).map(([k, x]) => `${pad(indent + 4)}${JSON.stringify(k)} : ${gameJson(x, indent + 4)}`).join(',\n')}\n${pad(indent)}}`;
  return JSON.stringify(v);
}

/** A stable UUID-shaped text for an entity (the real ids are random). */
function uuidOf(id: number): string {
  let h = 0x9e3779b9 ^ id;
  const hex = Array.from({ length: 4 }, () => {
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
    h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
    h ^= h >>> 15;
    return (h >>> 0).toString(16).padStart(8, '0');
  }).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export function querytarget({ tokens, ctx, env }: Cmd): number {
  if (!tokens[1]) throw syntax('Usage: querytarget <target>');
  if (tokens[2]) throw syntax(`querytarget: unexpected argument "${tokens[2].text}"`);
  // Verified in game: only the "magic commands" page may run it; command blocks and the chat are refused.
  if (env.source === 'block') throw new CommandError('failed', 'Command permission level error: querytarget. Command blocks cannot run it');
  const found = resolveTargets(tokens[1].text, ctx, env.world);
  if (!found.length) {
    trace(env, ctx, `querytarget ${tokens[1].text}: no targets`, 'no_targets');
    return 0;
  }
  // A player's y is that of the eyes: 7.620009899139404 for one standing at 6 (probe pack 03, T09).
  const data = found.map((e) => ({ dimension: 0, id: e.id - 4294967296, position: { x: e.pos[0], y: e.type === 'minecraft:player' ? Math.fround(e.pos[1] + 1.62001) : e.pos[1], z: e.pos[2] }, uniqueId: uuidOf(e.id), yRot: e.rot[0] }));
  chat(env, `Target data:${gameJson(data)}`);
  return found.length;
}
function spreadCoord(text: string | undefined, base: number, what: string): number {
  if (text === undefined) throw syntax(`spreadplayers: missing ${what}`);
  if (text.startsWith('~')) return base + (text.length > 1 ? num(text.slice(1), what, -3e7, 3e7) : 0);
  const n = num(text, what, -3e7, 3e7);
  return /[.eE]/.test(text) ? n : n + 0.5;
}

const LIQUID = /^minecraft:(flowing_)?(water|lava)$/;
const LAYOUTS = 100;

/** Entities have no gravity here, so the fall after spreadplayers is one jump at the tick the ground is reached, unless something moved the entity before. */
function land(env: Env, e: Entity): void {
  const from = e.pos;
  const ground = groundUnder(env.world, from, e.dim ?? 'overworld');
  if (ground === null || ground >= from[1]) return;
  let ticks = 0;
  for (let y = from[1], v = 0; y > ground; ticks++) y -= v = (v + 0.08) * 0.98;
  env.world.builds.push({
    tick: env.tick + ticks,
    run: () => {
      if (e.pos === from && e.vehicle === undefined) e.pos = [from[0], ground, from[2]];
    },
  });
}

/**
 * Places the victims in block columns of the square around (x, z), one block above the cell over the highest solid block (leaves and
 * carpet do not count), and lets them fall to the ground from there (probe pack 11b, B). The distance is kept before the spots go to the
 * middle of their block, so two victims can end up a little closer (probe pack 11, C07). Water is no place to stand (C03), and when not
 * everyone fits nobody moves (C08).
 */
export function spreadplayers({ tokens, ctx, env }: Cmd): number {
  const cx = spreadCoord(tokens[1]?.text, ctx.pos[0], 'x');
  const cz = spreadCoord(tokens[2]?.text, ctx.pos[2], 'z');
  const spread = num(tokens[3]?.text, 'spread distance', 0, 3e7);
  const range = num(tokens[4]?.text, 'max range', 0, 3e7);
  if (range < spread + 1) throw failed(`The number you have entered (${range.toFixed(2)}) is too small, it must be at least ${(spread + 1).toFixed(2)}`);
  if (!tokens[5]) throw syntax('Usage: spreadplayers <x> <z> <spreadDistance> <maxRange> <victim>');
  if (tokens[6]) throw syntax(`spreadplayers: unexpected argument "${tokens[6].text}"`);
  const victims = resolveTargets(tokens[5].text, ctx, env.world);
  if (!victims.length) {
    trace(env, ctx, `spreadplayers ${tokens[5].text}: no targets`, 'no_targets');
    return 0;
  }
  const w = env.world;
  const spots: [number, number][] = [];
  /** The height the game puts a victim at in the column, in the dimension the victim is in, or null when a liquid is on top. */
  const topY = (x: number, z: number, v: Entity): number | null => {
    const fallback = v.pos[1];
    for (let y = w.region.max[1]; y >= w.region.min[1]; y--) {
      let id: string;
      try {
        id = w.getBlock([Math.floor(x), y, Math.floor(z)], v.dim ?? 'overworld');
      } catch {
        return fallback;
      }
      if (id !== AIR && LIQUID.test(id)) return null;
      if (isGround(id)) return y + 2;
    }
    return fallback;
  };
  const randomSpot = (): [number, number] => [cx + (w.random() * 2 - 1) * range, cz + (w.random() * 2 - 1) * range];
  const layout = (): boolean => {
    spots.length = 0;
    for (const v of victims) {
      let placed = false;
      for (let attempt = 0; attempt < 50 && !placed; attempt++) {
        const spot = randomSpot();
        placed = spots.every((s) => Math.hypot(s[0] - spot[0], s[1] - spot[1]) >= spread) && topY(spot[0], spot[1], v) !== null;
        if (placed) spots.push(spot);
      }
      if (!placed) return false;
    }
    return true;
  };
  let fits = false;
  for (let n = 0; n < LAYOUTS && !fits; n++) fits = layout();
  const around = `${Math.floor(cx).toFixed(2)},${Math.floor(cz).toFixed(2)}`;
  if (!fits) {
    // The game ends with the smallest distance of its last try, a different number every time (probe pack 11, C03 and C08).
    const last = victims.map(randomSpot);
    // A loop: the pairs of some hundred victims are too many for the arguments of one Math.min call.
    let least = range;
    for (let i = 0; i < last.length; i++) {
      for (let k = i + 1; k < last.length; k++) least = Math.min(least, Math.hypot(last[i][0] - last[k][0], last[i][1] - last[k][1]));
    }
    throw failed(`Could not spread ${victims.length} players around ${around} (too many players for space - try using spread of at most ${least.toFixed(2)})`);
  }
  victims.forEach((v, i) => {
    const [x, z] = spots[i];
    v.pos = [Math.floor(x) + 0.5, topY(x, z, v)!, Math.floor(z) + 0.5];
    change(env, label(v), `spread to ${fmt(v.pos)}`);
    land(env, v);
  });
  feedback(env, `Successfully spread ${victims.length} players around ${around}`);
  return victims.length;
}