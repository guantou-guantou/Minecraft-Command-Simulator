import { unquote, type Token } from '../language/parser.ts';
import { trace } from './args.ts';
import { inRange } from './range.ts';
import { isSingleSelector, resolveTargets } from './selector.ts';
import { CommandError, feedback, label, type Ctx, type Env } from './types.ts';
import type { World } from './world.ts';

const syntax = (m: string) => new CommandError('syntax_error', m);
const note = (env: Env, ctx: Ctx, message: string) => trace(env, ctx, message, 'executed');

export function holders(text: string, ctx: Ctx, world: World): string[] {
  if (text.startsWith('@')) return resolveTargets(text, ctx, world).map((e) => `e:${e.id}`);
  const name = unquote(text);
  const player = world.entities.find((e) => e.type === 'minecraft:player' && e.name === name);
  return [player ? `e:${player.id}` : `n:${name}`];
}

const MIN = -2147483648;
const MAX = 2147483647;
const fits = (n: number) => n >= MIN && n <= MAX;

/** Every holder the scoreboard knows: whoever has a score in any objective. */
const tracked = (world: World) => [...new Set([...world.scores.values()].flatMap((m) => [...m.keys()]))];

/** The holders a command writes to. `*` is every tracked holder, also those without a score in this objective (probe pack 02, C07). */
const written = (text: string, ctx: Ctx, world: World): string[] => (text === '*' ? tracked(world) : holders(text, ctx, world));

/** The holders a command reads from: like holders(), but * is every holder that has a score in the given objective. */
function wild(text: string, scores: Map<string, number>, ctx: Ctx, world: World): string[] {
  return text === '*' ? [...scores.keys()] : holders(text, ctx, world);
}

export function holderName(world: World, key: string): string {
  if (key.startsWith('n:')) return key.slice(2);
  const e = world.entities.find((x) => `e:${x.id}` === key);
  return e ? label(e) : key;
}

/** How the game names a holder in its feedback: players and fake players by name, other entities by their number. */
function shownHolder(world: World, key: string): string {
  if (key.startsWith('n:')) return key.slice(2);
  const e = world.entities.find((x) => `e:${x.id}` === key);
  return e?.type === 'minecraft:player' && e.name ? e.name : `${Number(key.slice(2)) - 4294967296}`;
}

function byCodePoint(a: string, b: string): number {
  const [x, y] = [[...a], [...b]];
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i].codePointAt(0)! - y[i].codePointAt(0)!;
  return x.length - y.length;
}

function objective(world: World, name: Token | undefined): Map<string, number> {
  if (!name) throw syntax('Missing objective name');
  const o = world.scores.get(name.text);
  if (!o) throw new CommandError('failed', `Objective "${name.text}" does not exist`);
  return o;
}

function int(tok: Token | undefined, what: string): number {
  if (!tok || !/^-?\d+$/.test(tok.text)) throw syntax(`${what} must be an integer`);
  if (!fits(Number(tok.text))) throw syntax(`'${tok.text}' is not a valid number`);
  return Number(tok.text);
}

export function scoreCondition(
  tokens: Token[], i: number, ctx: Ctx, env: Env,
): { matched: boolean; desc: string; next: number } {
  const target = tokens[i];
  if (!target) throw syntax('score: missing target');
  const single = (text: string) => {
    if (!isSingleSelector(text)) throw new CommandError('failed', `score condition: ${text} may match several entities, so the game lets the condition fail (if and unless); add c=1 or use @s`);
  };
  single(target.text);
  const scores = objective(env.world, tokens[i + 1]);
  const op = tokens[i + 2]?.text;
  const hs = wild(target.text, scores, ctx, env.world);
  if (hs.length > 1) throw new CommandError('failed', 'score condition expects a single target');
  const left = hs.length ? scores.get(hs[0]) : undefined;
  if (op === 'matches') {
    const range = tokens[i + 3]?.text;
    if (!range) throw syntax('score matches: missing range');
    const beyond = range.match(/-?\d+/g)?.find((n) => !fits(Number(n)));
    if (beyond) throw syntax(`'${beyond}' is not a valid number`);
    return { matched: left !== undefined && inRange(left, range), desc: `score ${target.text} ${tokens[i + 1].text} = ${left ?? 'unset'} matches ${range}`, next: i + 4 };
  }
  if (!op || !['<', '<=', '=', '>=', '>'].includes(op)) throw syntax('score: expected matches or a comparison operator');
  if (!tokens[i + 3]) throw syntax('score: missing source');
  single(tokens[i + 3].text);
  const otherScores = objective(env.world, tokens[i + 4]);
  const oh = wild(tokens[i + 3].text, otherScores, ctx, env.world);
  if (oh.length > 1) throw new CommandError('failed', 'score condition expects a single source');
  const right = oh.length ? otherScores.get(oh[0]) : undefined;
  const matched =
    left !== undefined && right !== undefined &&
    { '<': left < right, '<=': left <= right, '=': left === right, '>=': left >= right, '>': left > right }[op]!;
  return { matched, desc: `score ${left ?? 'unset'} ${op} ${right ?? 'unset'}`, next: i + 5 };
}

function change(env: Env, key: string, obj: string, before: number | undefined, after: number | undefined): void {
  env.emit({
    type: 'change', tick: env.tick, line: env.line, target: holderName(env.world, key),
    what: `score ${obj}: ${before ?? 'unset'} -> ${after ?? 'unset'}`,
  });
}

export function scoreboard(tokens: Token[], ctx: Ctx, env: Env): number {
  const [, group, action] = tokens;
  const world = env.world;
  if (group?.text === 'objectives') {
    const name = tokens[3];
    if (action?.text === 'add') {
      if (!name) throw syntax('Usage: scoreboard objectives add <name> dummy [displayName]');
      if (tokens[4]?.text !== 'dummy') throw syntax('Only the dummy criteria is supported');
      if (world.scores.has(name.text)) throw new CommandError('failed', `Objective "${name.text}" already exists`);
      world.scores.set(name.text, new Map());
      const display = tokens.slice(5).map((t) => unquote(t.text)).join(' ');
      if (display) world.objectiveNames.set(name.text, display);
      feedback(env, `Added new objective '${name.text}' successfully`);
      return 1;
    }
    if (action?.text === 'remove') {
      objective(world, name);
      world.scores.delete(name.text);
      world.objectiveNames.delete(name.text);
      for (const slot of Object.keys(world.scoreDisplay)) if (world.scoreDisplay[slot]?.objective === name.text) delete world.scoreDisplay[slot];
      feedback(env, `Removed objective '${name.text}' successfully`);
      return 1;
    }
    if (action?.text === 'list') {
      // The game sorts them by name (by code point, probe pack 02, C20).
      const names = [...world.scores.keys()].sort((x, y) => byCodePoint(x, y));
      if (!names.length) {
        note(env, ctx, 'There are no objectives');
        return 0;
      }
      feedback(env, `\u00a7aShowing ${names.length} objective(s) on scoreboard`);
      for (const n of names) feedback(env, `- ${n}: displays as '${world.objectiveNames.get(n) ?? n}' and is type 'dummy'`);
      return names.length;
    }
    if (action?.text === 'setdisplay') {
      if (!['list', 'sidebar', 'belowname'].includes(name?.text ?? '')) throw syntax('Usage: scoreboard objectives setdisplay <list|sidebar|belowname> [objective] [ascending|descending]');
      const order = tokens[5]?.text ?? 'descending';
      if (order !== 'ascending' && order !== 'descending') throw syntax(`setdisplay: order must be ascending or descending, got "${order}"`);
      if (tokens[6]) throw syntax(`setdisplay: unexpected argument "${tokens[6].text}"`);
      if (!tokens[4]) delete world.scoreDisplay[name.text];
      else {
        objective(world, tokens[4]);
        world.scoreDisplay[name.text] = { objective: tokens[4].text, order };
      }
      return 1;
    }
    throw new CommandError('unimplemented', `scoreboard objectives ${action?.text ?? ''} is not implemented yet`);
  }
  if (group?.text !== 'players') throw new CommandError('unimplemented', `scoreboard ${group?.text ?? ''} is not implemented yet`);
  const a = action?.text;
  const target = tokens[3];
  if (a === 'list') {
    const keys = target ? written(target.text, ctx, world) : tracked(world);
    if (!keys.length) {
      trace(env, ctx, `scoreboard: no targets for ${target?.text}`, 'no_targets');
      return 0;
    }
    for (const k of keys) {
      // Seen once with two objectives: the one created later (and later in the alphabet) came first (probe pack 02, C19).
      const own = [...world.scores].filter(([, m]) => m.has(k)).reverse();
      if (!own.length) {
        note(env, ctx, `Player ${shownHolder(world, k)} has no scores recorded`);
        continue;
      }
      feedback(env, `\u00a7aShowing ${own.length} tracked objective(s) for ${shownHolder(world, k)}:`);
      for (const [n, m] of own) feedback(env, `- ${world.objectiveNames.get(n) ?? n}: ${m.get(k)} (${n})`);
    }
    return keys.length;
  }
  if (!a || !target) throw syntax('Usage: scoreboard players <action> <target> ...');
  if (a === 'test') {
    const scores = objective(world, tokens[4]);
    const bound = (t: Token | undefined, d: number) => (!t || t.text === '*' ? d : int(t, 'range bound'));
    if (!tokens[5]) throw syntax('Usage: scoreboard players test <target> <objective> <min|*> [max|*]');
    const lo = bound(tokens[5], MIN);
    const hi = bound(tokens[6], MAX);
    const hs = wild(target.text, scores, ctx, world);
    // Several targets are tested one by one (probe pack 02, C15).
    let passed = 0;
    let failure = `No targets matched ${target.text}`;
    for (const h of hs) {
      const v = scores.get(h);
      if (v === undefined) failure = `Player ${shownHolder(world, h)} has no score in ${tokens[4].text}`;
      else if (v < lo || v > hi) failure = `Score ${v} is not in the range ${lo}..${hi}`;
      else {
        passed++;
        feedback(env, `Score ${v} is in range ${lo} to ${hi}`);
      }
    }
    if (!passed) throw new CommandError('failed', failure);
    return passed;
  }
  if (a === 'random') {
    const scores = objective(world, tokens[4]);
    const lo = int(tokens[5], 'min');
    const hi = int(tokens[6], 'max');
    // Equal bounds fail as well (probe pack 02, C10).
    if (lo >= hi) throw new CommandError('failed', `scoreboard players random: min ${lo} is not less than max ${hi}`);
    const hs = written(target.text, ctx, world);
    if (!hs.length) {
      trace(env, ctx, `scoreboard: no targets for ${target.text}`, 'no_targets');
      return 0;
    }
    for (const h of hs) {
      const old = scores.get(h);
      const next = lo + Math.floor(world.random() * (hi - lo + 1));
      scores.set(h, next);
      change(env, h, tokens[4].text, old, next);
      // The receipt of set (probe pack 09, A04; seen with one target).
      feedback(env, `Set [${tokens[4].text}] for ${shownHolder(world, h)} to ${next}`);
    }
    return hs.length;
  }

  if (a === 'reset') {
    const names = tokens[4] ? [objective(world, tokens[4])] : [...world.scores.values()];
    const objNames = tokens[4] ? [tokens[4].text] : [...world.scores.keys()];
    const hs = target.text === '*' ? [...new Set(names.flatMap((m) => [...m.keys()]))] : holders(target.text, ctx, world);
    let n = 0;
    for (const h of hs) {
      let had = false;
      names.forEach((m, k) => {
        if (!m.has(h)) return;
        change(env, h, objNames[k], m.get(h), undefined);
        m.delete(h);
        had = true;
        n++;
      });
      // One line per target, also without an objective (probe pack 09, A05 and A07).
      if (had) feedback(env, tokens[4] ? `Reset score ${tokens[4].text} for player ${shownHolder(world, h)}` : `Reset scores for player ${shownHolder(world, h)}`);
    }
    if (hs.length && !n) throw new CommandError('failed', hs.length === 1 ? `Player ${shownHolder(world, hs[0])} has no scores recorded` : 'None of the targets has a score to reset');
    return n;
  }
  if (a === 'set' || a === 'add' || a === 'remove') {
    const scores = objective(world, tokens[4]);
    const value = int(tokens[5], 'score value');
    const hs = written(target.text, ctx, world);
    if (!hs.length) {
      env.emit({ type: 'trace', tick: env.tick, line: env.line, branch: null, status: 'no_targets', message: `scoreboard: no targets for ${target.text}` });
      return 0;
    }
    const done: string[] = [];
    for (const h of hs) {
      const old = scores.get(h);
      const next = a === 'set' ? value : (old ?? 0) + (a === 'add' ? value : -value);
      // The game leaves such a score alone and says nothing: no output, not even an error (probe pack 02, A01-A12, A20, C01).
      if (!fits(next)) {
        trace(env, ctx, `${holderName(world, h)}: ${old ?? 0} ${a === 'add' ? '+' : '-'} ${value} is outside ${MIN}..${MAX}, so the score did not change (the game prints nothing)`, 'failed');
        continue;
      }
      scores.set(h, next);
      change(env, h, tokens[4].text, old, next);
      done.push(h);
    }
    if (!done.length) return 0;
    const obj = tokens[4].text;
    const one = hs.length === 1;
    const who = one ? shownHolder(world, done[0]) : `${done.length} entities`;
    if (a === 'set') feedback(env, `Set [${obj}] for ${who} to ${value}`);
    else feedback(env, `${a === 'add' ? 'Added' : 'Removed'} ${value} ${a === 'add' ? 'to' : 'from'} [${obj}] for ${who}${one ? ` (now ${scores.get(done[0])})` : ''}`);
    return done.length;
  }
  if (a === 'operation') {
    const scores = objective(world, tokens[4]);
    const op = tokens[5]?.text;
    if (!tokens[6]) throw syntax('Usage: scoreboard players operation <target> <obj> <op> <source> <obj>');
    const srcScores = objective(world, tokens[7]);
    const targets = written(target.text, ctx, world);
    const found = wild(tokens[6].text, srcScores, ctx, world);
    if (!targets.length || !found.length) return 0;
    // Several sources are applied one after another (probe pack 02, C08).
    const sources = found.flatMap((h): [string, number][] => (srcScores.has(h) ? [[h, srcScores.get(h)!]] : []));
    if (!sources.length) throw new CommandError('failed', 'No matching objects found');
    for (const h of targets) {
      for (const [from, s] of sources) {
        const old = scores.get(h);
        const t = old ?? 0;
        let r: number;
        switch (op) {
          case '+=': r = t + s; break;
          case '-=': r = t - s; break;
          case '*=': r = t * s; break;
          // Rounds towards zero, the remainder has the sign of the target; a zero source changes nothing but succeeds (B09-B15).
          case '/=': r = s === 0 ? t : Math.trunc(t / s); break;
          case '%=': r = s === 0 ? t : t % s; break;
          case '=': case '><': r = s; break;
          case '<': r = Math.min(t, s); break;
          case '>': r = Math.max(t, s); break;
          default: throw syntax(`Unknown operation "${op ?? ''}"`);
        }
        // Unlike add and remove this is an error; what was done before it stays (B01-B08, C08).
        if (!fits(r)) throw new CommandError('failed', 'Operation would cause an integer overflow');
        r += 0; // no negative zero
        change(env, h, tokens[4].text, old, r);
        scores.set(h, r);
        if (op === '><') {
          change(env, from, tokens[7].text, s, t);
          srcScores.set(from, t);
        }
      }
    }
    feedback(env, targets.length === 1 ? `Set [${tokens[4].text}] for ${shownHolder(world, targets[0])} to ${scores.get(targets[0])}` : `Updated [${tokens[4].text}] for ${targets.length} entities`);
    return targets.length;
  }
  throw new CommandError('unimplemented', `scoreboard players ${a} is not implemented yet`);
}
