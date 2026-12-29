import { splitTop, unquote, type Token } from '../language/parser.ts';
import type { Vec3 } from '../language/types.ts';
import {
  anchoredOrigin, box, checkVolume, eyeHeight, floorVec, fmt, isCoordToken, lookRot, matchBlock, readAngle, readBlock,
  emptied, outsideWorld, placedBlock, switched, readCoords, sameBlock, syntax, trace, unchanged,
} from './args.ts';
import { isBlocked } from './collision.ts';
import { clampPitch, clampTpPitch, wrapYaw } from './geometry.ts';
import { KNOWN_COMMANDS } from './known-commands.ts';
import { scoreCondition } from './scoreboard.ts';
import { expandSelectors, resolveTargets } from './selector.ts';
import { coordinateScale, DIMENSION_LIST_TEXT, parseDimension } from '../language/dimension.ts';
import { CommandError, ctxDim, feedback, label, refuse, shownName, type Ctx, type Entity, type Env } from './types.ts';
import type { World } from './world.ts';

import { AIR, COMMAND_BLOCK_MODE, fmtBlock } from './world.ts';

export function executeCommand(src: string, ctx: Ctx, env: Env): number {
  const tokens = splitTop(src, (c) => /\s/.test(c));
  if (!tokens.length) throw syntax('Empty command');
  const name = tokens[0].text.toLowerCase();
  const spec = env.commands.get(name);
  if (spec) return spec.run({ src, tokens, ctx, env });
  // Command blocks may not run it (probe pack 11, D28 and D30).
  if (name === 'place' && env.source === 'block') throw new CommandError('failed', 'Command permission level error: place. Command blocks cannot run it');
  if (KNOWN_COMMANDS.has(name)) throw new CommandError('unimplemented', `/${name} is a Bedrock command that is not implemented yet`);
  throw syntax(`Unknown command: /${name}`);
}

export function execute({ src, tokens, ctx, env }: { src: string; tokens: Token[]; ctx: Ctx; env: Env }): number {
  env.failedTest = undefined;
  const n = executeFrom(src, tokens, 1, { ...ctx, viaExecute: true }, env);
  // Typed in the chat, a condition that does not hold prints an error (probe packs 03 and 09). A command block only keeps it as its last output.
  if (!n && env.failedTest && env.source !== 'block') {
    env.emit({ type: 'chat', kind: 'error', tick: env.tick, line: env.line, sender: null, text: `Execute subcommand ${env.failedTest} test failed.` });
  }
  env.failedTest = undefined;
  return n;
}

function branch(
  src: string, tokens: Token[], i: number, ctx: Ctx, env: Env, ents: Entity[], head: string,
  make: (e: Entity) => Ctx, desc?: (e: Entity) => string,
): number {
  trace(env, ctx, `${head} -> ${ents.length} match(es)`, ents.length ? null : 'no_targets');
  let n = 0;
  for (const e of ents) {
    const c = make(e);
    if (desc) trace(env, c, desc(e));
    n += executeFrom(src, tokens, i, c, env);
  }
  return n;
}

function allCells(a: Vec3, b: Vec3): Vec3[] {
  const { min, max } = box(a, b);
  const out: Vec3[] = [];
  for (let x = min[0]; x <= max[0]; x++) for (let y = min[1]; y <= max[1]; y++) for (let z = min[2]; z <= max[2]; z++) out.push([x, y, z]);
  return out;
}

function executeFrom(src: string, tokens: Token[], i: number, ctx: Ctx, env: Env): number {
  const sub = tokens[i]?.text;
  if (!sub) throw syntax('execute: expected a subcommand');
  const need = (k: number, what: string) => {
    const t = tokens[k]?.text;
    if (!t) throw syntax(`execute ${sub}: missing ${what}`);
    return t;
  };
  switch (sub) {
    case 'run': {
      const next = tokens[i + 1];
      if (!next) throw syntax('execute run: missing command');
      env.leaf?.();
      return executeCommand(src.slice(next.start).replace(/^\/\s*/, ''), ctx, env);
    }
    case 'as':
    case 'at': {
      const sel = need(i + 1, 'target');
      return branch(
        src, tokens, i + 2, ctx, env, resolveTargets(sel, ctx, env.world), `${sub} ${sel}`,
        (e) => (sub === 'as' ? { ...ctx, executor: e } : { ...ctx, pos: [...e.pos], rot: [...e.rot], dim: e.dim }),
        sub === 'at' ? (e) => `at ${label(e)}: position ${fmt(e.pos)}, rotation ${fmt(e.rot)}` : undefined,
      );
    }
    case 'in': {
      const name = need(i + 1, 'dimension');
      const dim = parseDimension(name);
      if (!dim) throw syntax(`execute in: dimension must be ${DIMENSION_LIST_TEXT}, got "${name}"`);
      const k = coordinateScale(ctxDim(ctx)) / coordinateScale(dim);
      const pos: Vec3 = [ctx.pos[0] * k, ctx.pos[1], ctx.pos[2] * k];
      trace(env, ctx, `execute in ${dim}: position ${fmt(ctx.pos)} becomes ${fmt(pos)} (x and z times ${k})`);
      return executeFrom(src, tokens, i + 2, { ...ctx, pos, dim }, env);
    }
    case 'positioned': {
      if (tokens[i + 1]?.text === 'as') {
        const sel = need(i + 2, 'target');
        return branch(
          src, tokens, i + 3, ctx, env, resolveTargets(sel, ctx, env.world), `positioned as ${sel}`,
          (e) => ({ ...ctx, pos: [...e.pos], anchor: 'feet' }), (e) => `positioned as ${label(e)}: position ${fmt(e.pos)}`,
        );
      }
      const { pos, next } = readCoords(tokens, i + 1, ctx);
      trace(env, ctx, `positioned ${fmt(pos)}`);
      // The eye height is in the new position now, it does not count again (probe pack 03, A18 and A19).
      return executeFrom(src, tokens, next, { ...ctx, pos, anchor: 'feet' }, env);
    }
    case 'rotated': {
      if (tokens[i + 1]?.text === 'as') {
        const sel = need(i + 2, 'target');
        return branch(
          src, tokens, i + 3, ctx, env, resolveTargets(sel, ctx, env.world), `rotated as ${sel}`,
          (e) => ({ ...ctx, rot: [...e.rot] }), (e) => `rotated as ${label(e)}: rotation ${fmt(e.rot)}`,
        );
      }
      const rot: [number, number] = [wrapYaw(readAngle(tokens[i + 1], ctx.rot[0])), clampPitch(readAngle(tokens[i + 2], ctx.rot[1]))];
      trace(env, ctx, `rotated ${fmt(rot)}`);
      return executeFrom(src, tokens, i + 3, { ...ctx, rot }, env);
    }
    case 'facing': {
      if (tokens[i + 1]?.text === 'entity') {
        const sel = need(i + 2, 'target');
        const anchor = need(i + 3, 'anchor (eyes or feet)');
        if (anchor !== 'eyes' && anchor !== 'feet') throw syntax(`execute facing entity: anchor must be eyes or feet, got "${anchor}"`);
        // An `anchored eyes` before it is ignored and gone afterwards (probe pack 03, B17).
        const from = ctx.pos;
        const point = (e: Entity): Vec3 => [e.pos[0], e.pos[1] + (anchor === 'eyes' ? eyeHeight(e.type) : 0), e.pos[2]];
        return branch(
          src, tokens, i + 4, ctx, env, resolveTargets(sel, ctx, env.world), `facing entity ${sel} ${anchor}`,
          (e) => ({ ...ctx, rot: lookRot(from, point(e)), anchor: 'feet' }),
          (e) => `facing ${label(e)} (${anchor}): rotation ${fmt(lookRot(from, point(e)))}`,
        );
      }
      const { pos, next } = readCoords(tokens, i + 1, ctx);
      const rot = lookRot(anchoredOrigin(ctx), pos);
      trace(env, ctx, `facing ${fmt(pos)}: rotation ${fmt(rot)}`);
      return executeFrom(src, tokens, next, { ...ctx, rot }, env);
    }
    case 'align': {
      const axes = need(i + 1, 'axes');
      if (!/^[xyz]{1,3}$/.test(axes) || new Set(axes).size !== axes.length) throw syntax(`execute align: invalid axes "${axes}"`);
      const pos = ctx.pos.map((v, k) => ('xyz'[k] && axes.includes('xyz'[k]) ? Math.floor(v) : v)) as Vec3;
      trace(env, ctx, `align ${axes} -> ${fmt(pos)}`);
      return executeFrom(src, tokens, i + 2, { ...ctx, pos }, env);
    }
    case 'anchored': {
      const a = need(i + 1, 'anchor (eyes or feet)');
      if (a !== 'eyes' && a !== 'feet') throw syntax(`execute anchored: expected eyes or feet, got "${a}"`);
      trace(env, ctx, `anchored ${a}`);
      return executeFrom(src, tokens, i + 2, { ...ctx, anchor: a }, env);
    }
    case 'if':
    case 'unless': {
      const kind = tokens[i + 1]?.text;
      let matched: boolean;
      let desc: string;
      let next: number;
      if (kind === 'block') {
        const read = readCoords(tokens, i + 2, ctx);
        const p = floorVec(read.pos);
        const wanted = readBlock(tokens, read.next);
        next = wanted.next;
        try {
          const actual = env.world.getBlockData(p, ctxDim(ctx));
          const m = matchBlock(actual, wanted.block);
          matched = m.ok;
          desc = `block ${fmt(p)} is ${fmtBlock(actual)}, expected ${fmtBlock(wanted.block)}${m.note}`;
        } catch (e) {
          if (!(e instanceof CommandError)) throw e;
          trace(env, ctx, `${sub} block ${fmt(p)}: ${e.message} -> condition not met`, 'condition_false');
          return 0;
        }
      } else if (kind === 'blocks') {
        const a = readCoords(tokens, i + 2, ctx);
        const b = readCoords(tokens, a.next, ctx);
        const d = readCoords(tokens, b.next, ctx);
        const mode = tokens[d.next]?.text;
        if (mode !== 'all' && mode !== 'masked') throw syntax('execute blocks: expected all or masked');
        next = d.next + 1;
        const src3 = box(floorVec(a.pos), floorVec(b.pos));
        checkVolume(src3.volume);
        const dst0 = floorVec(d.pos);
        try {
          matched = allCells(src3.min, src3.max).every((p) => {
            const s = env.world.getBlockData(p, ctxDim(ctx));
            if (mode === 'masked' && s.id === AIR) return true;
            return sameBlock(s, env.world.getBlockData(p.map((v, k) => v - src3.min[k] + dst0[k]) as Vec3, ctxDim(ctx)));
          });
          desc = `blocks ${fmt(src3.min)}..${fmt(src3.max)} vs ${fmt(dst0)} (${mode}) ${matched ? 'are identical' : 'differ'}`;
        } catch (e) {
          if (!(e instanceof CommandError)) throw e;
          trace(env, ctx, `${sub} blocks: ${e.message} -> condition not met`, 'condition_false');
          return 0;
        }
      } else if (kind === 'entity') {
        const sel = need(i + 2, 'target');
        const n = resolveTargets(sel, ctx, env.world).length;
        matched = n > 0;
        desc = `entity ${sel} -> ${n} match(es)`;
        next = i + 3;
      } else if (kind === 'score') {
        ({ matched, desc, next } = scoreCondition(tokens, i + 2, ctx, env));
      } else {
        throw new CommandError('unimplemented', `execute ${sub} ${kind ?? ''} is not implemented yet`);
      }
      const pass = matched === (sub === 'if');
      trace(env, ctx, `${sub} ${desc} -> ${pass ? 'passed' : 'condition not met'}`, pass ? null : 'condition_false');
      if (!pass) {
        env.failedTest = `${sub} ${kind}`;
        return 0;
      }
      return tokens[next] ? executeFrom(src, tokens, next, ctx, env) : 1;
    }
    default:
      throw new CommandError('unimplemented', `execute ${sub} is not implemented yet`);
  }
}

export function say({ src, tokens, ctx, env }: { src: string; tokens: Token[]; ctx: Ctx; env: Env }): number {
  if (!tokens[1]) throw syntax('say: missing message');
  const raw = src.slice(tokens[1].start);
  const text = expandSelectors(raw, ctx, env.world);
  env.emit({ type: 'chat', kind: 'say', tick: env.tick, line: env.line, sender: ctx.executor ? (ctx.executor.name ?? label(ctx.executor)) : env.source === 'block' ? (ctx.viaExecute ? '' : '!') : null, text });
  return 1;
}

export function tag({ tokens, ctx, env }: { tokens: Token[]; ctx: Ctx; env: Env }): number {
  const [, target, action, rawName] = tokens;
  const name = rawName && { ...rawName, text: unquote(rawName.text) };
  if (target && action?.text === 'list' && !name) {
    const listed = resolveTargets(target.text, ctx, env.world);
    if (!listed.length) {
      trace(env, ctx, `tag ${target.text}: no targets`, 'no_targets');
      return 0;
    }
    for (const e of listed) trace(env, ctx, `tag: ${label(e)} has tags [${[...e.tags].join(', ')}]`, null);
    return listed.length;
  }
  if (!target || !action || !name) throw syntax('Usage: tag <targets> add|remove <name> | tag <targets> list');
  if (action.text !== 'add' && action.text !== 'remove') throw syntax(`tag: expected add or remove, got "${action.text}"`);
  const ents = resolveTargets(target.text, ctx, env.world);
  if (!ents.length) {
    trace(env, ctx, `tag ${target.text}: no targets`, 'no_targets');
    return 0;
  }
  const done: Entity[] = [];
  for (const e of ents) {
    const has = e.tags.has(name.text);
    if (action.text === 'add' ? has : !has) {
      trace(env, ctx, `${label(e)} ${has ? 'already has' : 'does not have'} tag ${name.text}`, 'failed');
      continue;
    }
    if (action.text === 'add') e.tags.add(name.text);
    else e.tags.delete(name.text);
    env.emit({ type: 'change', tick: env.tick, line: env.line, target: label(e), what: `${action.text === 'add' ? 'added' : 'removed'} tag ${name.text}` });
    done.push(e);
  }
  const who = done.length === 1 ? shownName(done[0]) : `${done.length} entities`;
  if (done.length) feedback(env, action.text === 'add' ? `Added tag '${name.text}' to ${who}` : `Removed tag '${name.text}' from ${who}`);
  return done.length;
}

/** Texts of the game; the Chinese ones are in src/ui/gameText.ts (probe pack 03). */
const NO_TARGETS = 'No targets matched selector';
const TOO_MANY = 'Too many targets matched selector';

/** Riders stay on their ride when it is teleported (probe pack 11, D01 and D02). */
function carryRiders(world: World, ride: Entity, seen = new Set<Entity>([ride])): void {
  for (const r of world.entities) {
    if (r.vehicle !== ride.id || seen.has(r)) continue;
    seen.add(r);
    r.pos = [...ride.pos];
    r.dim = ride.dim;
    carryRiders(world, r, seen);
  }
}

export function tp({ tokens, ctx, env }: { tokens: Token[]; ctx: Ctx; env: Env }): number {
  const needExecutor = () => {
    if (!ctx.executor) throw new CommandError('failed', NO_TARGETS);
    return [ctx.executor];
  };
  if (!tokens[1]) throw syntax('Usage: tp [victim] <x y z | destination> [yRot] [xRot]');
  let victims: Entity[];
  let at = 1;
  let dest: Token | undefined;
  if (isCoordToken(tokens[1])) victims = needExecutor();
  else if (!tokens[2]) {
    victims = needExecutor();
    dest = tokens[1];
  } else {
    victims = resolveTargets(tokens[1].text, ctx, env.world);
    at = 2;
    if (!isCoordToken(tokens[2])) dest = tokens[2];
  }

  let pos: Vec3 | null = null;
  let yaw: Token | undefined;
  let pitch: Token | undefined;
  let look: Vec3 | null = null;
  let checkTok: Token | undefined;
  let to: { pos: Vec3; rot: [number, number]; name: string } | null = null;
  if (dest) {
    const ds = resolveTargets(dest.text, ctx, env.world);
    if (ds.length > 1) throw new CommandError('failed', TOO_MANY);
    if (!ds.length) throw new CommandError('failed', NO_TARGETS);
    // The yaw comes along, the pitch becomes 0 (probe pack 03, B21 and D13).
    to = { pos: [...ds[0].pos], rot: [ds[0].rot[0], 0], name: shownName(ds[0]) };
    checkTok = tokens[dest === tokens[1] ? 2 : 3];
  } else {
    const read = readCoords(tokens, at, ctx);
    pos = read.pos;
    let k = read.next;
    if (tokens[k]?.text === 'facing') {
      k++;
      if (!tokens[k]) throw syntax('tp facing: expected a position or an entity');
      if (isCoordToken(tokens[k])) {
        const r = readCoords(tokens, k, ctx);
        look = r.pos;
        k = r.next;
      } else {
        const fs = resolveTargets(tokens[k].text, ctx, env.world);
        if (fs.length > 1) throw new CommandError('failed', TOO_MANY);
        if (!fs.length) throw new CommandError('failed', NO_TARGETS);
        look = [...fs[0].pos];
        k++;
      }
    } else if (tokens[k] && tokens[k].text !== 'true' && tokens[k].text !== 'false') {
      yaw = tokens[k++];
      if (tokens[k] && tokens[k].text !== 'true' && tokens[k].text !== 'false') pitch = tokens[k++];
    }
    checkTok = tokens[k];
  }
  if (checkTok && checkTok.text !== 'true' && checkTok.text !== 'false') throw syntax(`tp: checkForBlocks must be true or false, got "${checkTok.text}"`);
  const checkBlocks = checkTok?.text === 'true';
  if (!victims.length) throw new CommandError('failed', NO_TARGETS);
  // Read before anyone moves, so that a wrong rotation leaves everything in place.
  const newYaw = yaw && wrapYaw(readAngle(yaw, ctx.rot[0]));
  // A yaw without a pitch means `~` for the pitch: that of the execution, not of the victim (probe pack 03, B03 and the chat part).
  const newPitch = yaw && clampTpPitch(pitch ? readAngle(pitch, ctx.rot[1]) : ctx.rot[1]);
  const where = to ? to.name : pos!.map((v) => v.toFixed(2)).join(', ');
  const moved: Entity[] = [];
  for (const v of victims) {
    const oldPos = fmt(v.pos);
    const oldRot = fmt(v.rot);
    if (checkBlocks) {
      const dp = to ? to.pos : pos!;
      const blocked = isBlocked(env.world, v.type, dp, ctxDim(ctx));
      if (blocked) {
        trace(env, ctx, `tp: ${label(v)} was not teleported, the destination is blocked`, 'failed');
        continue;
      }
    }
    const oldDim = v.dim;
    v.dim = ctxDim(ctx);
    if (to) {
      v.pos = [...to.pos];
      v.rot = [...to.rot];
    } else {
      v.pos = [...pos!];
      if (newYaw !== undefined) v.rot[0] = newYaw;
      if (newPitch !== undefined) v.rot[1] = newPitch;
      if (look) {
        const [y, p] = lookRot(v.pos, look);
        v.rot = [y, clampTpPitch(p)];
      }
    }
    moved.push(v);
    carryRiders(env.world, v);
    env.emit({
      type: 'change', tick: env.tick, line: env.line, target: label(v),
      what: `moved ${oldPos} -> ${fmt(v.pos)}, rotation ${oldRot} -> ${fmt(v.rot)}${oldDim !== v.dim ? `; dimension ${oldDim} -> ${v.dim}` : ''}`,
    });
  }
  if (!moved.length) throw new CommandError('failed', `Unable to teleport ${victims.map(shownName).join(', ')} to ${(to ? to.pos : pos!).map((v) => v.toFixed(2)).join(', ')} because the area isn't clear of blocks`);
  for (const v of moved) if (v.type === 'minecraft:player') env.emit({ type: 'chat', kind: 'system', tick: env.tick, line: env.line, sender: null, to: shownName(v), text: `You have been teleported to ${where}` });
  feedback(env, `Teleported ${moved.map(shownName).join(', ')} to ${where}`);
  return moved.length;
}

export function setblock({ tokens, ctx, env }: { tokens: Token[]; ctx: Ctx; env: Env }): number {
  const read = readCoords(tokens, 1, ctx);
  const p = floorVec(read.pos);
  const { block: written, next } = readBlock(tokens, read.next);
  const block = placedBlock(written);
  const mode = tokens[next]?.text ?? 'replace';
  if (!['replace', 'destroy', 'keep'].includes(mode)) throw syntax(`setblock: unknown mode "${mode}"`);
  const dim = ctxDim(ctx);
  const refused = "The block couldn't be placed";
  if (outsideWorld(p)) return refuse(env, refused);
  const old = env.world.getBlockData(p, dim);
  // destroy breaks the block first, so the same block counts as placed, even air on air (the drops are not simulated).
  if ((unchanged(old, block) && mode !== 'destroy') || (mode === 'keep' && old.id !== AIR)) {
    const empty = mode === 'replace' ? emptied(old) : null;
    if (empty) {
      env.world.setBlockData(p, empty, dim);
      env.emit({ type: 'change', tick: env.tick, line: env.line, target: `block ${fmt(p)}`, what: 'the same container was placed: its items are gone' });
    }
    return refuse(env, refused);
  }
  env.world.setBlockData(p, mode === 'destroy' ? block : switched(old, block), dim);
  env.emit({ type: 'change', tick: env.tick, line: env.line, target: `block ${fmt(p)}`, what: `${fmtBlock(old)} -> ${fmtBlock(block)}` });
  // The game shows this only for a command typed in the chat, not for a command block (probe pack 05).
  if (env.source !== 'block') feedback(env, 'Block placed');
  return 1;
}
