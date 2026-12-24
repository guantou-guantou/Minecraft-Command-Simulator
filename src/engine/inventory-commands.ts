import { MAX_ITEM_COUNT, containerProblem, fmtItem, itemData, maxStack, slotKey, slotProblem, type Item } from '../language/items.ts';
import { normalizeId, type Token } from '../language/parser.ts';
import type { Vec3 } from '../language/types.ts';
import { floorVec, fmt, readCoords, syntax, tooBig, tooSmall, trace } from './args.ts';
import { clearFrom, giveTo, isPlayer, keyFor, type SlotChange } from './inventory.ts';
import type { Cmd } from './registry.ts';
import { resolveTargets } from './selector.ts';
import { CommandError, ctxDim, feedback, label, refuse, shownName, type Ctx, type Env } from './types.ts';

/** The highest data value `give` takes; `replaceitem` does not check it. */
const MAX_DATA = 32767;
const failed = (m: string) => new CommandError('failed', m);
const short = (i: Item | null) => (i ? fmtItem(i) : 'empty');

function intTok(tok: Token | undefined, what: string, fallback: number): number {
  if (!tok) return fallback;
  if (!/^-?\d+$/.test(tok.text) || !Number.isSafeInteger(Number(tok.text))) throw syntax(`${what} must be an integer, got "${tok.text}"`);
  return Number(tok.text);
}

function itemId(tok: Token | undefined): string {
  if (!tok) throw syntax('Missing item name');
  const id = normalizeId(tok.text);
  if (id === 'minecraft:air') throw failed('air is not an item');
  return id;
}

function parseComponents(src: string, tok: Token | undefined): Record<string, unknown> {
  if (!tok) return {};
  let json: unknown;
  try {
    json = JSON.parse(src.slice(tok.start));
  } catch (e) {
    throw syntax(`components is not valid JSON (${(e as Error).message})`);
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw syntax('components must be a JSON object');
  return json as Record<string, unknown>;
}

function players(ctx: Ctx, env: Env, text: string | undefined, what: string) {
  const found = text ? resolveTargets(text, ctx, env.world).filter(isPlayer) : ctx.executor && isPlayer(ctx.executor) ? [ctx.executor] : null;
  if (!found) throw failed(`${what} without a target needs an executing player`);
  return found;
}

const itemName = (id: string) => id.replace(/^minecraft:/, '').split('_').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');

function report(env: Env, who: string, changes: SlotChange[]): void {
  env.emit({
    type: 'change', tick: env.tick, line: env.line, target: who,
    what: changes.map((c) => `${c.key} ${short(c.before)} -> ${short(c.after)}`).join('; '),
  });
}

export function give({ src, tokens, ctx, env }: Cmd): number {
  if (!tokens[2]) throw syntax('Usage: give <player> <item> [amount] [data] [components]');
  const id = normalizeId(tokens[2].text);
  const count = intTok(tokens[3], 'amount', 1);
  const data = intTok(tokens[4], 'data', 0);
  if (count < 1 || count > MAX_ITEM_COUNT) throw failed(`amount must be between 1 and ${MAX_ITEM_COUNT}`);
  if (data < 0) return refuse(env, tooSmall(data, 0));
  if (data > MAX_DATA) return refuse(env, tooBig(data, MAX_DATA));
  // 1 to 5 are refused and 6 is the arrow of night vision (probe pack 07); 1 to 5 probably stand for the potions without an effect.
  if (id === 'minecraft:arrow' && data >= 1 && data <= 5) throw syntax('There is no arrow with that data value');
  const item: Item = { id, count, data, components: parseComponents(src, tokens[5]) };
  const targets = players(ctx, env, tokens[1].text, 'give');
  if (!targets.length) {
    trace(env, ctx, `give ${tokens[1].text}: no player matches`, 'no_targets');
    return 0;
  }
  const shown = itemName(id);
  for (const p of targets) {
    const name = p.name ?? label(p);
    if (id !== 'minecraft:air') {
      const { leftover, changes } = giveTo(p, item);
      if (changes.length) report(env, label(p), changes);
      if (leftover > 0) {
        // Creative players lose the rest, for others it falls to the ground (probe packs 07 and 09).
        if (p.gamemode === 'creative') trace(env, ctx, `${label(p)}: inventory full, ${leftover} item(s) are lost`);
        else trace(env, ctx, `${label(p)}: inventory full, ${leftover} item(s) would drop as an item entity (not simulated)`, 'unimplemented');
      }
    }
    env.emit({ type: 'chat', kind: 'system', tick: env.tick, line: env.line, sender: null, to: name, text: `You were given ${count} ${shown}` });
    feedback(env, `Gave ${count} ${shown} to ${name}`);
  }
  return targets.length;
}

export function clear({ tokens, ctx, env }: Cmd): number {
  const targets = players(ctx, env, tokens[1]?.text, 'clear');
  const id = tokens[2] ? itemId(tokens[2]) : null;
  const data = intTok(tokens[3], 'data', -1);
  const max = intTok(tokens[4], 'maxCount', -1);
  if (!targets.length) {
    trace(env, ctx, `clear ${tokens[1].text}: no player matches`, 'no_targets');
    return 0;
  }
  let cleared = 0;
  for (const p of targets) {
    const { found, removed, changes } = clearFrom(p, id, data, max);
    if (changes.length) report(env, label(p), changes);
    if (!found) continue;
    cleared++;
    feedback(env, max === 0 ? `${shownName(p)} has ${found} items that match the criteria` : `Cleared the inventory of ${shownName(p)}, removing ${removed} items`);
  }
  if (!cleared) return refuse(env, `Could not clear the inventory of ${targets.map(shownName).join(', ')}, no items to remove`);
  return cleared;
}

export function replaceitem({ src, tokens, ctx, env }: Cmd): number {
  const kind = tokens[1]?.text;
  if (kind !== 'entity' && kind !== 'block') throw syntax('Usage: replaceitem entity|block ...');
  let i = 2;
  let ents: ReturnType<typeof resolveTargets> = [];
  let blockPos: Vec3 | null = null;
  if (kind === 'entity') {
    if (!tokens[i]) throw syntax('replaceitem entity: missing target');
    ents = resolveTargets(tokens[i++].text, ctx, env.world);
  } else {
    const r = readCoords(tokens, i, ctx);
    blockPos = floorVec(r.pos);
    i = r.next;
  }
  const slot = tokens[i++]?.text;
  if (!slot) throw syntax('replaceitem: missing slot type');
  const index = intTok(tokens[i++], 'slot id', NaN);
  if (Number.isNaN(index)) throw syntax('replaceitem: missing slot id');
  let mode = 'destroy';
  if (tokens[i] && (tokens[i].text === 'destroy' || tokens[i].text === 'keep')) mode = tokens[i++].text;
  const idTok = tokens[i++];
  if (!idTok) throw syntax('replaceitem: missing item name');
  const id = normalizeId(idTok.text);
  const count = intTok(tokens[i++], 'amount', 1);
  const data = intTok(tokens[i++], 'data', 0);
  const clearSlot = id === 'minecraft:air';
  if (!clearSlot) {
    if (count < 1) return refuse(env, tooSmall(count, 1));
    if (count > 64) return refuse(env, tooBig(count, 64));
  }
  // More than the item stacks to is cut down silently; the message still shows the number that was written (probe pack 07, C12).
  const item: Item = { id, count: Math.min(count, maxStack(id)), data: itemData(data), components: parseComponents(src, tokens[i]) };
  const withItem = `with ${count} * ${itemName(id)}`;
  const occupied = `Could not replace ${slot} slot ${index} ${withItem}`;

  if (blockPos) {
    if (slot !== 'slot.container') throw failed('blocks only have slot.container slots');
    const large = largeChest(env, blockPos, ctxDim(ctx));
    let inChest = index;
    if (large && index >= 0 && index < 54) {
      blockPos = large[index < 27 ? 0 : 1];
      inChest = index % 27;
    }
    const block = env.world.getBlockData(blockPos, ctxDim(ctx));
    const problem = FURNACES.has(block.id) ? (index >= 0 && index < 3 ? null : `${block.id} has slots 0 to 2, got ${index}`) : containerProblem(block.id, inChest);
    if (problem) throw failed(problem);
    const key = slotKey(slot, inChest);
    const old = block.items?.[key] ?? null;
    if (mode === 'keep' && old) {
      return refuse(env, occupied);
    }
    const items = { ...block.items };
    if (clearSlot) delete items[key];
    else items[key] = item;
    env.world.setBlockData(blockPos, { ...block, items }, ctxDim(ctx));
    env.emit({ type: 'change', tick: env.tick, line: env.line, target: `block ${fmt(blockPos)}`, what: `${key} ${short(old)} -> ${short(clearSlot ? null : item)}` });
    feedback(env, `Replaced ${slot} slot ${index} ${withItem}`);
    return 1;
  }

  if (!ents.length) {
    trace(env, ctx, 'replaceitem: no targets', 'no_targets');
    return 0;
  }
  let n = 0;
  let refused = '';
  for (const e of ents) {
    const problem = slotProblem(slot, index, isPlayer(e));
    if (problem) {
      if (problem.status !== 'failed') throw new CommandError(problem.status, problem.message);
      refused = problem.last === undefined ? problem.message : `Could not replace slot ${index}, must be a value between 0 and ${problem.last}.`;
      trace(env, ctx, `${label(e)}: ${problem.message}`, 'failed');
      continue;
    }
    const key = keyFor(e, slot, index);
    const old = e.items[key] ?? null;
    if (mode === 'keep' && old) {
      refused = occupied;
      trace(env, ctx, `${label(e)}: ${key} is not empty`, 'failed');
      continue;
    }
    if (clearSlot) delete e.items[key];
    else e.items[key] = structuredClone(item);
    report(env, label(e), [{ key, before: old, after: clearSlot ? null : item }]);
    feedback(env, `Replaced ${slot} slot ${index} of ${shownName(e)} ${withItem}`);
    n++;
  }
  return n || refuse(env, refused);
}

/** Three slots: ingredient, fuel, result. Only the furnace itself is checked (probe pack 07, D13 and D14). */
const FURNACES = new Set(['furnace', 'lit_furnace', 'blast_furnace', 'lit_blast_furnace', 'smoker', 'lit_smoker'].map((id) => `minecraft:${id}`));

/**
 * A large chest is one container of 54 slots, whichever half the command names: 0 to 26 are in the chest that was placed first, 27 to 53
 * in the other one. A new chest joins a single chest next to it, so of three in a row the first two placed belong together (probe packs
 * 07 to 09). That they must stand side by side with the same front is assumed. Null for a single chest.
 */
function largeChest(env: Env, pos: Vec3, dim: ReturnType<typeof ctxDim>): [Vec3, Vec3] | null {
  const at = (p: Vec3) => (env.world.inRegion(p) ? env.world.getBlockData(p, dim) : null);
  const self = at(pos);
  if (!self || !/^minecraft:(trapped_)?chest$/.test(self.id)) return null;
  const front = (b: typeof self) => b.states['minecraft:cardinal_direction'] ?? 'south';
  const axis = front(self) === 'east' || front(self) === 'west' ? 2 : 0;
  const step = (n: number): Vec3 => pos.map((v, k) => (k === axis ? v + n : v)) as Vec3;
  const row: { n: number; age: number }[] = [];
  const add = (n: number) => {
    const b = at(step(n));
    if (!b || b.id !== self.id || front(b) !== front(self)) return false;
    row.push({ n, age: env.world.chestAge(step(n), dim) ?? 0 });
    return true;
  };
  for (let n = 0; add(n); n++);
  for (let n = -1; add(n); n--);
  // Replays the placing: each chest takes a neighbour that is still single.
  const partner = new Map<number, number>();
  const placed = new Set<number>();
  for (const { n } of row.sort((a, b) => a.age - b.age)) {
    const free = [n - 1, n + 1].find((m) => placed.has(m) && !partner.has(m));
    placed.add(n);
    if (free === undefined) continue;
    partner.set(n, free).set(free, n);
  }
  const other = partner.get(0);
  if (other === undefined) return null;
  return row.findIndex((r) => r.n === 0) < row.findIndex((r) => r.n === other) ? [pos, step(other)] : [step(other), pos];
}
