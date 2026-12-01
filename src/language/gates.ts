import type { Diagnostic } from './types.ts';
import type { Turn } from './loops.ts';

/** One logical line of the script: its comment-free text and how far it is indented. */
export interface Entry {
  line: number;
  text: string;
  indent: number;
  /** Set on the header of a chain with if:/run: parts: its first block defaults to a repeating, always-on one. */
  gate?: boolean;
  /** Marks the first command of a run: part: its block is the one that is switched between impulse and chain mode (the number counts the levels). */
  toggle?: number;
  /** Set on the first block of a while: loop (the one that sets the counter): the number of the loop. */
  loopInit?: number;
  /** Set on every block of the ring of a while: loop: its place in the ring and the turn it takes (relative to the direction the chain goes in). */
  ring?: { id: number; index: number; size: number; turn: Turn; name: string; objective: string };
}

const HEADER = /^chain\s+\w+.*:$/;
const LABEL = /^(if|run)\s*:$/;
const WHILE = /^while\s+.+:$/;
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const OBJECTIVE = /^[A-Za-z_][A-Za-z0-9_.+-]*$/;
const HOLDER = /^(?:[A-Za-z_][A-Za-z0-9_]*|@[aeprsn](?:\[[^\]\s]*\])?)$/;

type Item = { kind: 'line'; e: Entry } | { kind: 'if' | 'run' | 'while'; e: Entry; items: Item[] };

function build(list: Entry[], from: number, base: number): [Item[], number] {
  const items: Item[] = [];
  let k = from;
  while (k < list.length && list[k].indent > base) {
    const e = list[k];
    const m = LABEL.exec(e.text);
    if (m || WHILE.test(e.text)) {
      const [children, next] = build(list, k + 1, e.indent);
      items.push({ kind: m ? (m[1] as 'if' | 'run') : 'while', e, items: children });
      k = next;
    } else {
      items.push({ kind: 'line', e });
      k++;
    }
  }
  return [items, k];
}

/**
 * Chains can contain `if:` and `run:` parts, the "break chain" of command blocks: a detector (`if:`) that, when its last
 * command succeeds, switches the first block of the `run:` part from an impulse block (which a chain cannot trigger) to a
 * chain block, so the run blocks run once. The run part ends with a command that switches that block back. The switched
 * block keeps its own command (it is the first command of `run:`); it is an always-active impulse block, which is what
 * keeps it running once it is a chain block. A `run:` may end with another `if:`/`run:` pair (several levels) or with a `while:` loop
 * (its ring is closed, so the block that switches the first run block back comes before the loop).
 *
 * The `if:` is one command block (its cb lines and one command); commands may come before it, and then the `if:` block is an
 * ordinary chain block behind them instead of the repeating, always-on first block.
 *
 * This expands such a chain into one ordinary chain with generated commands. The coordinates are filled in later
 * (<<set:chain:level:block>>), once the positions are known.
 */export function expandGates(entries: Entry[]): { entries: Entry[]; diagnostics: Diagnostic[] } {
  const out: Entry[] = [];
  const diagnostics: Diagnostic[] = [];
  const diag = (line: number, message: string) => diagnostics.push({ line, message });
  const loopNames = new Set<string>();
  let i = 0;
  while (i < entries.length) {
    const e = entries[i];
    if (e.indent > 0 && HEADER.test(e.text)) {
      diag(e.line, 'A chain header cannot be indented: command block chains cannot be nested (write the chain at the start of the line)');
      i++;
      continue;
    }
    if (!(e.indent === 0 && HEADER.test(e.text))) {
      out.push(e);
      i++;
      continue;
    }
    let j = i + 1;
    while (j < entries.length && entries[j].indent > 0) j++;
    const body = entries.slice(i + 1, j);
    i = j;
    if (!body.some((b) => LABEL.test(b.text) || WHILE.test(b.text))) {
      out.push(e);
      for (const b of body) {
        if (HEADER.test(b.text)) diag(b.line, 'A chain header cannot be indented: command block chains cannot be nested (write the chain at the start of the line)');
        else out.push(b);
      }
      continue;
    }
    expand(e, body, out, diag, loopNames);
  }
  return { entries: out, diagnostics };
}

function expand(header: Entry, body: Entry[], out: Entry[], diag: (line: number, message: string) => void, loopNames: Set<string>): void {
  const name = /^chain\s+(\w+)/.exec(header.text)![1];
  const [top] = build(body, 0, 0);
  if (top.some((it) => it.kind === 'while')) {
    expandWhile(header, name, top, out, diag, loopNames);
    return;
  }
  const at = top.findIndex((it) => it.kind !== 'line');
  const front = at < 0 ? top : top.slice(0, at);
  if (at < 0 || top.length !== at + 2 || top[at].kind !== 'if' || top[at + 1].kind !== 'run') {
    diag(header.line, `chain ${name}: a chain with if:/run: must contain exactly one if: followed by one run: (commands may come before the if:, none after the run:)`);
    return;
  }
  const ifPart = top[at] as Exclude<Item, { kind: 'line' }>;
  const runPart = top[at + 1] as Exclude<Item, { kind: 'line' }>;
  const lines = (items: Item[], what: string): Entry[] | null => {
    const bad = items.find((it) => it.kind !== 'line');
    if (bad) {
      diag(bad.e.line, `${what} cannot contain ${bad.kind}:`);
      return null;
    }
    return items.map((it) => it.e);
  };
  const E = (text: string, line: number, indent = 4): Entry => ({ line, text, indent });
  const isCb = (x: Entry) => /^cb\s*\(/.test(x.text);
  /** An if: is one command block: its cb(...) lines and exactly one command. */
  const single = (list: Entry[], label: Entry): boolean => {
    const commands = list.filter((x) => !isCb(x));
    if (!commands.length) {
      diag(label.line, 'if: needs a command');
      return false;
    }
    if (commands.length > 1) {
      diag(commands[1].line, 'if: is one command block and takes one command; put the other commands before the if: or in run:');
      return false;
    }
    return true;
  };
  let count = 0;
  const level = (ifLabel: Entry, runLabel: Entry, runItems: Item[]): boolean => {
    const k = ++count;
    const last = runItems[runItems.length - 1];
    const prev = runItems[runItems.length - 2];
    const nested = last?.kind === 'run' && prev?.kind === 'if' ? ([prev, last] as const) : null;
    const loop = last?.kind === 'while' ? last : null;
    const commands = lines(nested ? runItems.slice(0, -2) : loop ? runItems.slice(0, -1) : runItems, 'run:');
    if (!commands) return false;
    const first = commands.findIndex((x) => !/^cb\s*\(/.test(x.text));
    if (first < 0) {
      diag(runLabel.line, 'run: needs at least one command');
      return false;
    }
    out.push(E('cb(conditional=true)', ifLabel.line), E(`/setblock <<set:${name}:${k}:chain_command_block>>`, ifLabel.line));
    commands.forEach((c, i) => out.push(i === first ? { ...c, toggle: k } : c));
    out.push(E(`/setblock <<set:${name}:${k}:command_block>>`, runLabel.line));
    if (loop) {
      const made = whileEntries(name, loop, diag, loopNames);
      if (!made) return false;
      out.push(...made);
      return true;
    }
    if (!nested) return true;
    const nestedIf = lines(nested[0].items, 'if:');
    if (!nestedIf || !single(nestedIf, nested[0].e)) return false;
    out.push(...nestedIf);
    return level(nested[0].e, nested[1].e, nested[1].items);
  };
  const ifItems = lines(ifPart.items, 'if:');
  if (!ifItems || !single(ifItems, ifPart.e)) return;
  const start = out.length;
  out.push({ ...header, gate: !front.some((f) => !isCb(f.e)) }, ...front.map((f) => f.e), ...ifItems);
  if (!level(ifPart.e, runPart.e, runPart.items)) out.length = start;
}

/**
 * `while <name> <objective> <|<= <number>:` or `while <name> <objective> <|<= <name> <objective>:` with indented commands (the score holder first and the objective second, as in the scoreboard commands): a
 * self-closing ring (the "auto-closing chain"). It becomes ordinary blocks of the chain: a block that sets the counter to 1, then
 * a ring of chain blocks (business commands, counter +1, padding, and a refresher as the last block) that reloads itself with
 * one structure load of the whole ring, the refresher included (the block that is running may be overwritten without breaking the chain),
 * while the condition holds, so the commands run the written number of times in one tick. The ring is 2 blocks
 * wide to the right of the direction the chain goes in; every block of it is a chain block without delay. Only the refresher is guarded by the score (checked after every round, so a loop always runs at least one round).
 */
function expandWhile(header: Entry, chain: string, top: Item[], out: Entry[], diag: (line: number, message: string) => void, loopNames: Set<string>): void {
  const at = top.findIndex((it) => it.kind === 'while');
  const w = top[at] as Exclude<Item, { kind: 'line' }>;
  const where = w.e.line;
  if (top.slice(0, at).some((it) => it.kind !== 'line')) return void diag(top.slice(0, at).find((it) => it.kind !== 'line')!.e.line, `chain ${chain}: while: cannot be combined with if:/run: or another while: in one chain`);
  if (at !== top.length - 1) return void diag(top[at + 1].e.line, `chain ${chain}: while: must be the last part of the chain: the ring closes on itself, nothing can follow it`);
  const made = whileEntries(chain, w, diag, loopNames);
  if (!made) return;
  out.push(header, ...top.slice(0, at).map((it) => it.e), ...made);
}

/** The blocks of one while: loop (the block that sets the counter, then the ring), or null after reporting what is wrong with it. */
function whileEntries(chain: string, w: Exclude<Item, { kind: 'line' }>, diag: (line: number, message: string) => void, loopNames: Set<string>): Entry[] | null {
  const where = w.e.line;
  const bail = (line: number, message: string): null => {
    diag(line, message);
    return null;
  };
  const parts = w.e.text.replace(/\s*:$/, '').split(/\s+/).slice(1);
  const op = parts[2];
  const fixed = parts.length === 4;
  if (!(parts.length === 4 || parts.length === 5) || (op !== '<' && op !== '<=')) return bail(where, 'while: write `while <name> <objective> <|<= <number>:` or `while <name> <objective> <|<= <name or selector> <objective>:` (the score holder first, then the objective, as in the scoreboard commands)');
  const [name, objective] = parts;
  if (!OBJECTIVE.test(objective)) return bail(where, `while: "${objective}" is not a valid scoreboard objective name`);
  if (!NAME.test(name)) return bail(where, `while: "${name}" is not a valid loop name (letters, digits and _, not starting with a digit): it is the score holder and the name of the saved structures`);
  if (loopNames.has(name)) return bail(where, `while: the loop name "${name}" is already used by another loop`);
  if (fixed && !/^-?\d+$/.test(parts[3])) return bail(where, `while: "${parts[3]}" is not a whole number`);
  if (!fixed && (!HOLDER.test(parts[3]) || !OBJECTIVE.test(parts[4]))) return bail(where, `while: "${parts[3]} ${parts[4]}" is not a name or selector followed by a scoreboard objective`);
  const bad = w.items.find((it) => it.kind !== 'line' || !it.e.text.startsWith('/'));
  if (bad) return bail(bad.e.line, /^cb\s*\(/.test(bad.e.text) ? 'while: cb(...) is not allowed inside the loop: the ring blocks are chain blocks without delay (put cb(...) before the while: to set the block that starts it)' : 'while: the body holds commands only (every line starts with /)');
  const commands = w.items.map((it) => it.e);
  if (!commands.length) return bail(where, 'while: needs at least one command');
  loopNames.add(name);
  const id = loopNames.size;
  const count = commands.length;
  const length = Math.max(2, Math.ceil((count + 2) / 2));
  const size = 2 * length;
  const guard = fixed
    ? `execute if score ${name} ${objective} matches ..${Number(parts[3]) - (op === '<' ? 1 : 0)} run `
    : `execute if score ${name} ${objective} ${op} ${parts[3]} ${parts[4]} run `;
  const E = (text: string, line: number, extra: Partial<Entry> = {}): Entry => ({ line, text, indent: 4, ...extra });
  const ring = (index: number): NonNullable<Entry['ring']> => ({
    id, index, size, name, objective,
    turn: index < length - 1 ? 'forward' : index === length - 1 ? 'right' : index < size - 1 ? 'back' : 'left',
  });
  const made: Entry[] = [E(`/scoreboard players set ${name} ${objective} 1`, where, { loopInit: id })];
  for (let i = 0; i < size; i++) {
    const text =
      i < count ? commands[i].text
      : i === count ? `/scoreboard players add ${name} ${objective} 1`
      : i === size - 1 ? `/${guard}structure load ${name}_ring <<loop:${chain}:${id}:min>>`
      : 'pass';
    made.push(E(text, i < count ? commands[i].line : where, { ring: ring(i) }));
  }
  return made;
}