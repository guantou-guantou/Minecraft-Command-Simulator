import { DIMENSION_LIST_TEXT, parseDimension, type Dimension } from './dimension.ts';
import {
  DEFAULT_REGION,
  DIRS,
  DIR_ID,
  DIR_VEC,
  type BlockStates,
  type CbMode,
  type CbPower,
  type Chain,
  type CommandBlockSpec,
  type Dir,
  type Program,
  type WorldDecl,
  type Vec3,
} from './types.ts';

import { parseSnbt } from '../nbt/snbt.ts';
import { logicalLines, stripComment } from './lines.ts';
import { extractFunctions } from './functions.ts';
import { expandGates, type Entry } from './gates.ts';
import { loopGeometry, turnDir } from './loops.ts';
import { extractTests } from './testdsl.ts';
import { TIME_NAMES } from '../engine/clock.ts';
import { MAX_ITEM_COUNT, containerProblem, entitySlotKey, maxStack, slotKey, slotProblem, type Item } from './items.ts';

const IDENT = /^[A-Za-z_]\w*$/;
const MODES: CbMode[] = ['imp', 'cha', 'rep'];
const POWERS: CbPower[] = ['needs_redstone', 'always_on'];
type Rot = [number, number];

export interface Token {
  text: string;
  start: number;
}

export { stripComment };

export function normalizeId(id: string): string {
  return id.includes(':') ? id : `minecraft:${id}`;
}

export function unquote(s: string): string {
  return s.length >= 2 && s.startsWith('"') && s.endsWith('"') ? s.slice(1, -1) : s;
}

export function splitTop(s: string, isSep: (c: string) => boolean): Token[] {
  const out: Token[] = [];
  let depth = 0;
  let quoted = false;
  let start = -1;
  for (let i = 0; i <= s.length; i++) {
    const c = i < s.length ? s[i] : '';
    if (i === s.length || (!quoted && depth === 0 && isSep(c))) {
      if (start >= 0) out.push({ text: s.slice(start, i), start });
      start = -1;
      continue;
    }
    if (start < 0) start = i;
    if (c === '"') quoted = !quoted;
    else if (!quoted) {
      if ('([{'.includes(c)) depth++;
      else if (')]}'.includes(c)) depth = Math.max(0, depth - 1);
    }
  }
  return out;
}

/** Short names accepted for scene arguments. */
export const ARG_ALIASES: Record<string, string> = { pos: 'position', rot: 'rotation', comp: 'components' };

export function parseArgs(s: string): Record<string, string> {
  const args: Record<string, string> = {};
  for (const item of splitTop(s, (c) => c === ',')) {
    const eq = item.text.indexOf('=');
    if (eq < 0) throw new Error(`Expected key=value, got "${item.text.trim()}"`);
    const written = item.text.slice(0, eq).trim();
    if (!IDENT.test(written)) throw new Error(`Invalid argument name "${written}"`);
    const key = ARG_ALIASES[written] ?? written;
    if (key in args) throw new Error(key === written ? `Duplicate argument "${key}"` : `Argument "${key}" is given twice (as "${written}" and in full)`);
    args[key] = unquote(item.text.slice(eq + 1).trim());
  }
  return args;
}

export function parseStates(text: string): BlockStates {
  const t = text.trim();
  const m = /^\[(.*)\]$/s.exec(t);
  if (!m) throw new Error(`Expected block states like ["name"=value], got "${t}"`);
  const out: BlockStates = {};
  for (const item of splitTop(m[1], (c) => c === ',')) {
    const eq = item.text.indexOf('=');
    if (eq < 0) throw new Error(`Expected "name"=value in block states, got "${item.text.trim()}"`);
    const key = unquote(item.text.slice(0, eq).trim());
    if (!key) throw new Error('Empty block state name');
    if (key in out) throw new Error(`Duplicate block state "${key}"`);
    const raw = item.text.slice(eq + 1).trim();
    if (raw === 'true' || raw === 'false') out[key] = raw === 'true';
    else if (/^-?\d+$/.test(raw)) out[key] = Number(raw);
    else if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) out[key] = raw.slice(1, -1);
    else throw new Error(`Block state "${key}" needs true, false, an integer or a "quoted string"`);
  }
  return out;
}

function parseList(text: string, what: string): string[] {
  const m = /^\[(.*)\]$/s.exec(text.trim());
  if (!m) throw new Error(`${what} must be a list like ["a", "b"]`);
  return splitTop(m[1], (c) => c === ',').map((t) => unquote(t.text.trim()));
}

function parseTuple(text: string, n?: number): number[] | null {
  const m = /^\((.*)\)$/.exec(text.trim());
  if (!m) return null;
  const parts = splitTop(m[1], (c) => c === ',').map((p) => p.text.trim());
  const nums = parts.map(Number);
  if ((n !== undefined && parts.length !== n) || parts.some((p, i) => p === '' || !Number.isFinite(nums[i]))) {
    throw new Error(`Expected ${n ?? 'a list of'} comma-separated numbers in parentheses, got "${text.trim()}"`);
  }
  return nums;
}

/** The written texts of the numbers in `(a, b, c)`, so `1` and `1.0` can be told apart. */
function tupleParts(text: string): string[] | null {
  const m = /^\((.*)\)$/.exec(text.trim());
  return m ? splitTop(m[1], (c) => c === ',').map((p) => p.text.trim()) : null;
}

function checkRot(r: number[], text: string): Rot {
  if (r[1] < -90 || r[1] > 90) throw new Error(`Pitch (xrot) must be between -90 and 90, got ${r[1]} in "${text.trim()}"`);
  return [r[0], r[1]];
}

interface Scope {
  vars: Map<string, Vec3>;
  /** How each coordinate of a position variable was written. */
  texts: Map<string, string[]>;
  rots: Map<string, Rot>;
  handles: Set<string>;
}

function resolveVec(text: string, s: Scope): Vec3 {
  const t = parseTuple(text, 3);
  if (t) return t as Vec3;
  const name = text.trim();
  const v = s.vars.get(name);
  if (!v) throw new Error(s.rots.has(name) ? `"${name}" is a rotation, expected a position` : `Unknown position variable "${name}"`);
  return [...v];
}

/** Position of an entity: like in the game, an x or z written without a decimal point is the centre of that block. */
function resolveEntityPos(text: string, s: Scope): Vec3 {
  const pos = resolveVec(text, s);
  const parts = tupleParts(text) ?? s.texts.get(text.trim()) ?? [];
  return pos.map((v, i) => (i !== 1 && parts[i] !== undefined && !parts[i].includes('.') ? v + 0.5 : v)) as Vec3;
}

const VAR_REF = /\$\{\s*([A-Za-z_]\w*)(?:\.(x|y|z|yrot|xrot))?\s*\}/g;
const PARTS: Record<string, number> = { x: 0, y: 1, z: 2, yrot: 0, xrot: 1 };

export function expandVars(command: string, vars: Map<string, Vec3>, rots: Map<string, Rot>, texts: Map<string, string[]> = new Map()): string {
  return command.replace(VAR_REF, (ref, name: string, part?: string) => {
    const v: number[] | undefined = vars.get(name) ?? rots.get(name);
    if (!v) throw new Error(`Unknown variable "${name}" in ${ref}`);
    const raw = vars.has(name) ? texts.get(name) : undefined;
    if (!part) return (raw ?? v).join(' ');
    const isPos = v.length === 3;
    if (isPos !== ['x', 'y', 'z'].includes(part)) {
      throw new Error(`${ref}: ".${part}" does not apply to a ${isPos ? 'position (use .x .y .z)' : 'rotation (use .yrot .xrot)'}`);
    }
    return raw?.[PARTS[part]] ?? String(v[PARTS[part]]);
  });
}

function resolveRot(text: string, s: Scope): Rot {
  const call = /^rot\s*(\(.*\))$/.exec(text.trim());
  const t = parseTuple(call ? call[1] : text, 2);
  if (t) return checkRot(t, text);
  const name = text.trim();
  const r = s.rots.get(name);
  if (!r) throw new Error(s.vars.has(name) ? `"${name}" is a position, expected a rotation` : `Unknown rotation variable "${name}"`);
  return [...r];
}

function parseDir(text: string, what: string): Dir {
  if (!DIRS.includes(text as Dir)) throw new Error(`${what}: facing must be one of ${DIRS.join(', ')}`);
  return text as Dir;
}

function intArg(text: string, what: string): number {
  if (!/^-?\d+$/.test(text.trim()) || !Number.isSafeInteger(Number(text))) throw new Error(`${what} must be an integer, got "${text}"`);
  return Number(text);
}

function required(args: Record<string, string>, key: string, what: string): string {
  if (!(key in args)) throw new Error(`${what} requires ${key}=...`);
  return args[key];
}

/** `dm=nether`, `dm=dm5`: the dimension of a declaration (undefined = the overworld). */
function readDm(args: Record<string, string>, what: string): Dimension | undefined {
  if (args.dm === undefined) return undefined;
  const dim = parseDimension(args.dm.trim());
  if (!dim) throw new Error(`${what}: dm must be ${DIMENSION_LIST_TEXT}, got "${args.dm}"`);
  return dim === 'overworld' ? undefined : dim;
}

function checkKeys(args: Record<string, string>, allowed: string[], what: string): void {
  for (const k of Object.keys(args)) {
    if (!allowed.includes(k)) throw new Error(`${what}: unknown argument "${k}"`);
  }
}

function parseCb(args: Record<string, string>): { spec: Partial<CommandBlockSpec>; facing: Dir | null } {
  if ('type' in args) throw new Error('cb(type=...) is not supported; use mode=imp|cha|rep');
  checkKeys(args, ['mode', 'conditional', 'power', 'delay', 'first_tick', 'facing'], 'cb');
  const spec: Partial<CommandBlockSpec> = {};
  if ('mode' in args) {
    if (!MODES.includes(args.mode as CbMode)) throw new Error(`cb: mode must be one of ${MODES.join(', ')}`);
    spec.mode = args.mode as CbMode;
  }
  if ('conditional' in args) {
    if (args.conditional !== 'true' && args.conditional !== 'false') throw new Error('cb: conditional must be true or false');
    spec.conditional = args.conditional === 'true';
  }
  if ('power' in args) {
    if (!POWERS.includes(args.power as CbPower)) throw new Error(`cb: power must be one of ${POWERS.join(', ')}`);
    spec.power = args.power as CbPower;
  }
  if ('first_tick' in args) {
    if (args.first_tick !== 'true' && args.first_tick !== 'false') throw new Error('cb: first_tick must be true or false');
    spec.firstTick = args.first_tick === 'true';
  }
  if ('delay' in args) {
    const d = Number(args.delay);
    if (!/^\d+$/.test(args.delay) || !Number.isSafeInteger(d)) throw new Error('cb: delay must be a non-negative integer');
    spec.delay = d;
  }
  return { spec, facing: 'facing' in args ? parseDir(args.facing, 'cb') : null };
}

const key3 = (p: Vec3) => p.join(',');
const inRegion = (p: Vec3, r: { min: Vec3; max: Vec3 }) => p.every((v, i) => v >= r.min[i] && v <= r.max[i]);

/** The first fill(...) that covers each command block of the chains, by cell. Small fills look up their cells, large ones are compared with the blocks. */
function fillsUnderChains(prog: Program, cell: (pos: Vec3, dm?: string) => string): Map<string, Program['fills'][number]> {
  const nodes = new Map<string, { pos: Vec3; dm: string }>();
  for (const c of prog.chains) for (const n of c.nodes) if (n.pos) nodes.set(cell(n.pos, c.dm), { pos: n.pos, dm: c.dm ?? 'overworld' });
  const out = new Map<string, Program['fills'][number]>();
  if (!nodes.size) return out;
  // Numbers rule out nearly every cell without making its text key.
  const hash = (x: number, y: number, z: number) => Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791);
  const hashes = new Set([...nodes.values()].map((n) => hash(...n.pos)));
  for (const f of prog.fills) {
    const { from, to } = f;
    const hit = (k: string) => { if (!out.has(k)) out.set(k, f); };
    // Past the safe integers x++ can stay at the same number for ever, so such a fill is only compared.
    const countable = [...from, ...to].every(Number.isSafeInteger);
    if (countable && (to[0] - from[0] + 1) * (to[1] - from[1] + 1) * (to[2] - from[2] + 1) <= nodes.size) {
      for (let x = from[0]; x <= to[0]; x++) for (let y = from[1]; y <= to[1]; y++) for (let z = from[2]; z <= to[2]; z++) {
        if (!hashes.has(hash(x, y, z))) continue;
        const k = cell([x, y, z], f.dm);
        if (nodes.has(k)) hit(k);
      }
    } else for (const [k, n] of nodes) if (n.dm === (f.dm ?? 'overworld') && n.pos.every((v, i) => v >= from[i] && v <= to[i])) hit(k);
  }
  return out;
}

function validateLayout(prog: Program, diag: (line: number, message: string) => void): void {
  const region = prog.region ?? DEFAULT_REGION;
  const taken = new Map<string, string>();
  const cell = (pos: Vec3, dm = 'overworld') => dm + '|' + key3(pos);
  const covering = fillsUnderChains(prog, cell);
  for (const b of prog.blocks) {
    if (!inRegion(b.position, region)) diag(b.line, `block(...) at (${b.position.join(', ')}) is outside the simulated region`);
    taken.set(cell(b.position, b.dm), `block(...) declared on line ${b.line}`);
  }
  for (const f of prog.fills) {
    if (!inRegion(f.from, region) || !inRegion(f.to, region)) diag(f.line, `fill(...) from (${f.from.join(', ')}) to (${f.to.join(', ')}) is outside the simulated region`);
  }
  for (const c of prog.chains) {
    for (const n of c.nodes) {
      if (!n.pos) continue;
      const fill = covering.get(cell(n.pos, c.dm));
      if (fill) diag(n.line, `Command block at (${n.pos.join(', ')}) is inside the fill(...) on line ${fill.line}`);
      if (!inRegion(n.pos, region)) diag(n.line, `Command block at (${n.pos.join(', ')}) is outside the simulated region`);
      const other = taken.get(cell(n.pos, c.dm));
      if (other) diag(n.line, `Command block at (${n.pos.join(', ')}) overlaps ${other}`);
      else taken.set(cell(n.pos, c.dm), `a command block of chain "${c.name}" (line ${n.line})`);
    }
  }
}

/** Fills in the <<set:chain:level:block>> coordinates that chains with if:/run: parts leave for later, once every position is known. */
function resolvePlaceholders(prog: Program, diag: (line: number, message: string) => void): void {
  for (const c of prog.chains) {
    for (const n of c.nodes) {
      if (!n.command.includes('<<')) continue;
      n.command = n.command.replace(/<<loop:(\w+):(\d+):(min)>>/g, (all, chain: string, id: string) => {
        const ref = prog.chains.find((x) => x.name === chain);
        const g = ref && loopGeometry(ref, Number(id));
        if (!g) {
          diag(n.line, `cannot place ${all}`);
          return all;
        }
        return g.min.join(' ');
      });
      n.command = n.command.replace(/<<set:(\w+):(\d+):(\w+)>>/g, (all, name: string, level: string, block: string) => {
        const ref = prog.chains.find((x) => x.name === name);
        const node = ref?.toggles?.[Number(level)] !== undefined ? ref.nodes[ref.toggles[Number(level)]] : undefined;
        if (!node?.pos || !n.pos) {
          diag(n.line, `cannot place ${all}`);
          return all;
        }
        const at = n.pos;
        const rel = (k: number) => (at![k] === node.pos![k] ? '~' : `~${node.pos![k] - at![k]}`);
        return `${rel(0)} ${rel(1)} ${rel(2)} ${block} ["facing_direction"=${DIR_ID[node.facing]}]`;
      });
    }
  }
}

export function parse(input: string, fileBoundaries?: ReadonlySet<number>): Program {
  const fx = extractFunctions(input);
  const extracted = extractTests(fx.source);
  const source = extracted.source;
  const scope: Scope = { vars: new Map(), texts: new Map(), rots: new Map(), handles: new Set() };
  const { vars, rots, handles } = scope;
  const prog: Program = { entities: [], blocks: [], fills: [], items: [], region: null, world: null, chains: [], diagnostics: [...fx.diagnostics, ...extracted.diagnostics], tests: extracted.tests, functions: fx.functions };
  const itemSlots = new Map<string, number>();
  let current: Chain | null = null;
  /** The last chain ...: header; indented commands belong to it. */
  let headerChain: Chain | null = null;
  let pending: { spec: Partial<CommandBlockSpec>; facing: Dir | null; line: number; owner: 'header' | 'main' } | null = null;
  let lineIndented = false;
  const physical = source.split('\n');
  const hinted = new Set<string>();

  /** Unindented commands run in one implicit chain called main; indented ones belong to the last chain header. */
  const chainFor = (owner: 'header' | 'main'): Chain => {
    if (owner === 'header' && headerChain) return headerChain;
    let m = prog.chains.find((c) => c.name === 'main');
    if (!m) {
      m = { name: 'main', line: 0, position: [0, 0, 0], positioned: false, facing: 'east', rotation: [0, 0], nodes: [] };
      prog.chains.push(m);
    }
    return m;
  };
  const ownerOf = (): 'header' | 'main' => (lineIndented && headerChain ? 'header' : 'main');

  const diag = (line: number, message: string) => prog.diagnostics.push({ line, message });
  const flushPending = () => {
    if (pending) diag(pending.line, 'cb(...) is not followed by a command');
    pending = null;
  };
  const claim = (name: string) => {
    if (handles.has(name) || vars.has(name) || rots.has(name)) throw new Error(`"${name}" is already defined`);
  };

  const declareEntity = (line: number, argText: string, handle: string | null) => {
    const args = parseArgs(argText);
    checkKeys(args, ['type', 'position', 'name', 'rotation', 'tags', 'selected', 'dm'], 'ent');
    if (handle) claim(handle);
    const type = normalizeId(required(args, 'type', 'ent'));
    const selected = args.selected !== undefined ? intArg(args.selected, 'ent: selected') : 0;
    if (selected < 0 || selected > 8) throw new Error('ent: selected must be a hotbar slot from 0 to 8');
    if (args.selected !== undefined && type !== 'minecraft:player') throw new Error('ent: selected only applies to players');
    const entityDm = readDm(args, 'ent');
    prog.entities.push({
      line,
      ...(entityDm ? { dm: entityDm } : {}),
      handle,
      type,
      position: resolveEntityPos(required(args, 'position', 'ent'), scope),
      name: args.name ?? null,
      rotation: args.rotation ? resolveRot(args.rotation, scope) : [0, 0],
      tags: args.tags ? parseList(args.tags, 'ent: tags') : [],
      selected,
    });
    if (handle) handles.add(handle);
  };

  const entries: Entry[] = [];
  for (const logical of logicalLines(source)) {
    const text = stripComment(logical.text).trim();
    if (text) entries.push({ line: logical.line, text, indent: (/^\s*/.exec(physical[logical.physical] ?? '') ?? [''])[0].length });
  }
  const gx = expandGates(entries);
  prog.diagnostics.push(...gx.diagnostics);
  const gateChains = new Set<Chain>();
  /** The direction the chain goes in where a while: loop starts, by chain and loop number: the ring turns relative to it. */
  const loopDirs = new Map<string, Dir>();

  gx.entries.forEach((entry) => {
    const line = entry.line;
    const text = entry.text;
    // A project boundary also terminates gate indentation and extracted functions/tests.
    if (fileBoundaries?.has(line)) {
      flushPending();
      headerChain = null;
      current = null;
      return;
    }
    lineIndented = entry.indent > 0;
    try {
      if (text.startsWith('/') || text === 'pass') {
        let command = text === 'pass' ? '' : text.slice(1).trim();
        if (text !== 'pass' && !command) throw new Error('Empty command');
        try {
          if (command) command = expandVars(command, vars, rots, scope.texts);
        } catch (e) {
          pending = null;
          throw e;
        }
        const owner = ownerOf();
        if (pending && pending.owner !== owner) flushPending();
        current = chainFor(owner);
        if (owner === 'main' && headerChain && headerChain.nodes.length === 0 && !hinted.has(headerChain.name)) {
          hinted.add(headerChain.name);
          diag(line, `this command is not indented, so it is not part of chain "${headerChain.name}" (it runs in main); indent it to put it in the chain`);
        }
        const prev: Chain['nodes'][number] | undefined = current.nodes[current.nodes.length - 1];
        const first = !prev;
        const gate = first && gateChains.has(current);
        const mode: CbMode = pending?.spec.mode ?? (first ? (gate ? 'rep' : 'imp') : 'cha');
        const toggle = entry.toggle;
        const cb: CommandBlockSpec = {
          mode,
          conditional: false,
          power: mode === 'cha' || (gate && mode === 'rep') ? 'always_on' : 'needs_redstone',
          delay: 0,
          ...pending?.spec,
          ...(toggle !== undefined ? { mode: 'imp' as CbMode, power: 'always_on' as CbPower } : {}),
        };
        let facing: Dir = pending?.facing ?? prev?.facing ?? current.facing;
        if (entry.ring) facing = turnDir(loopDirs.get(`${current.name}:${entry.ring.id}`) ?? facing, entry.ring.turn);
        const pos: Vec3 | null = !current.positioned
          ? null
          : prev?.pos
            ? (prev.pos.map((v, i) => v + DIR_VEC[prev.facing][i]) as Vec3)
            : [...current.position];
        pending = null;
        if (!first && cb.mode !== 'cha' && toggle === undefined) diag(line, 'Only the first block of a chain can use mode=imp or mode=rep');
        current.nodes.push({ line, command, cb, facing, pos });
        if (toggle !== undefined) (current.toggles ??= {})[toggle] = current.nodes.length - 1;
        if (entry.loopInit !== undefined) loopDirs.set(`${current.name}:${entry.loopInit}`, facing);
        if (entry.ring) {
          const info = ((current.loops ??= {})[entry.ring.id] ??= { name: entry.ring.name, objective: entry.ring.objective, first: -1, size: entry.ring.size });
          if (entry.ring.index === 0) {
            info.first = current.nodes.length - 1;
            if (!current.positioned) diag(line, 'while: needs a chain with a position (pos=...): the ring reloads itself with structure load at fixed coordinates');
          }
        }
        return;
      }

      const header = /^chain\s+(\w+)(?:\s+at\s+(.+?)|\s*\((.*)\))?\s*:$/.exec(text);
      if (header) {
        flushPending();
        const name = header[1];
        if (!IDENT.test(name)) throw new Error(`Invalid chain name "${name}"`);
        if (prog.chains.some((c) => c.name === name)) throw new Error(`Duplicate chain "${name}"`);
        let position: Vec3 | null = header[2] ? resolveVec(header[2], scope) : null;
        let facing: Dir = 'east';
        let rotation: Rot = [0, 0];
        let chainDm: Dimension | undefined;
        if (header[3] !== undefined) {
          const args = parseArgs(header[3]);
          checkKeys(args, ['position', 'facing', 'rotation', 'dm'], 'chain');
          chainDm = readDm(args, 'chain');
          if (args.position) position = resolveVec(args.position, scope);
          if (args.facing) {
            if (!args.position) throw new Error('chain: facing requires position=...');
            facing = parseDir(args.facing, 'chain');
          }
          if (args.rotation) rotation = resolveRot(args.rotation, scope);
        }
        current = {
          name, line, ...(chainDm ? { dm: chainDm } : {}), position: position ? (position.map(Math.floor) as Vec3) : [0, 0, 0],
          positioned: !!position, facing, rotation, nodes: [],
        };
        prog.chains.push(current);
        if (entry.gate) gateChains.add(current);
        headerChain = current;
        return;
      }

      const entAssign = /^([A-Za-z_]\w*)\s*=\s*ent\s*\((.*)\)$/.exec(text);
      if (entAssign) {
        declareEntity(line, entAssign[2], entAssign[1]);
        return;
      }

      const assign = /^([A-Za-z_]\w*)\s*=\s*(.+)$/.exec(text);
      if (assign) {
        const name = assign[1];
        if (handles.has(name)) throw new Error(`"${name}" is already an entity handle`);
        const value = assign[2].trim();
        const rotCall = /^rot\s*(\(.*\))$/.exec(value);
        const v = parseTuple(rotCall ? rotCall[1] : value, rotCall ? 2 : undefined);
        if (!v) throw new Error('Expected a position (x, y, z) or a rotation rot(yrot, xrot)');
        if (v.length === 3) {
          vars.set(name, v as Vec3);
          scope.texts.set(name, tupleParts(value) ?? []);
          rots.delete(name);
        } else if (v.length === 2) {
          rots.set(name, checkRot(v, value));
          vars.delete(name);
          scope.texts.delete(name);
        } else throw new Error('Expected 3 numbers for a position or 2 numbers for a rotation');
        return;
      }

      const call = /^([A-Za-z_]\w*)\s*\((.*)\)$/.exec(text);
      if (call) {
        const args = parseArgs(call[2]);
        switch (call[1]) {
          case 'ent':
            declareEntity(line, call[2], null);
            return;
          case 'block': {
            checkKeys(args, ['type', 'position', 'states', 'nbt', 'dm'], 'block');
            const entityNbt = args.nbt !== undefined ? parseSnbt(args.nbt) : undefined;
            if (entityNbt && entityNbt.t !== 'compound') throw new Error('block: nbt must be a compound like {id:\"Sign\"}');
            const blockDm = readDm(args, 'block');
            prog.blocks.push({
              line,
              ...(blockDm ? { dm: blockDm } : {}),
              type: normalizeId(required(args, 'type', 'block')),
              position: resolveVec(required(args, 'position', 'block'), scope).map(Math.floor) as Vec3,
              states: args.states ? parseStates(args.states) : {},
              ...(entityNbt ? { entityNbt } : {}),
            });
            return;
          }
          case 'fill': {
            checkKeys(args, ['type', 'from', 'to', 'states', 'dm'], 'fill');
            const a = resolveVec(required(args, 'from', 'fill'), scope).map(Math.floor) as Vec3;
            const b = resolveVec(required(args, 'to', 'fill'), scope).map(Math.floor) as Vec3;
            const fillDm = readDm(args, 'fill');
            prog.fills.push({
              line,
              ...(fillDm ? { dm: fillDm } : {}),
              type: normalizeId(required(args, 'type', 'fill')),
              from: a.map((v, i) => Math.min(v, b[i])) as Vec3,
              to: a.map((v, i) => Math.max(v, b[i])) as Vec3,
              states: args.states ? parseStates(args.states) : {},
            });
            return;
          }
          case 'item': {
            checkKeys(args, ['target', 'slot', 'index', 'type', 'count', 'data', 'components', 'dm'], 'item');
            const tgt = required(args, 'target', 'item').trim();
            const slot = required(args, 'slot', 'item');
            const index = args.index !== undefined ? intArg(args.index, 'item: index') : 0;
            const id = normalizeId(required(args, 'type', 'item'));
            const count = args.count !== undefined ? intArg(args.count, 'item: count') : 1;
            const data = args.data !== undefined ? intArg(args.data, 'item: data') : 0;
            if (count < 1 || count > MAX_ITEM_COUNT) throw new Error(`item: count must be between 1 and ${MAX_ITEM_COUNT}`);
            if (count > maxStack(id)) throw new Error(`item: ${id} stacks to at most ${maxStack(id)}`);
            if (data < 0) throw new Error('item: data cannot be negative');
            let components: Record<string, unknown> = {};
            if (args.components) {
              try {
                components = JSON.parse(args.components);
              } catch (e) {
                throw new Error(`item: components is not valid JSON (${(e as Error).message})`);
              }
              if (!components || typeof components !== 'object' || Array.isArray(components)) {
                throw new Error('item: components must be a JSON object');
              }
            }
            const ent = handles.has(tgt) ? prog.entities.find((e) => e.handle === tgt) : undefined;
            let target: { handle: string } | { pos: Vec3; dm?: Dimension };
            let dup: string;
            if (ent) {
              const isPlayer = ent.type === 'minecraft:player';
              const problem = slotProblem(slot, index, isPlayer);
              if (problem) throw new Error(`item: ${problem.message}`);
              dup = `h:${tgt}/${entitySlotKey(isPlayer, ent.selected, slot, index)}`;
              target = { handle: tgt };
            } else {
              let pos: Vec3;
              try {
                pos = resolveVec(tgt, scope).map(Math.floor) as Vec3;
              } catch {
                throw new Error(`item: unknown target "${tgt}" (expected an entity handle or a block position)`);
              }
              if (slot !== 'slot.container') throw new Error('item: blocks only have slot.container slots');
              const itemDm = readDm(args, 'item');
              dup = `b:${itemDm ?? ''}:${pos.join(',')}/${slotKey(slot, index)}`;
              target = { pos, ...(itemDm ? { dm: itemDm } : {}) };
            }
            const prev = itemSlots.get(dup);
            if (prev !== undefined) throw new Error(`item: that slot was already filled on line ${prev}`);
            itemSlots.set(dup, line);
            const item: Item = { id, count, data, components };
            prog.items.push({ line, target, slot, index, item });
            return;
          }
          case 'region': {
            checkKeys(args, ['from', 'to'], 'region');
            const a = resolveVec(required(args, 'from', 'region'), scope);
            const b = resolveVec(required(args, 'to', 'region'), scope);
            prog.region = {
              min: a.map((v, i) => Math.floor(Math.min(v, b[i]))) as Vec3,
              max: a.map((v, i) => Math.floor(Math.max(v, b[i]))) as Vec3,
            };
            return;
          }
          case 'world': {
            checkKeys(args, ['time', 'weather', 'difficulty', 'spawn', 'seed'], 'world');
            if (prog.world) throw new Error('world(...) is declared twice');
            const w: WorldDecl = { line };
            if ('time' in args) {
              const t = args.time;
              const v = t in TIME_NAMES ? TIME_NAMES[t] : /^\d+$/.test(t) ? Number(t) : NaN;
              if (!Number.isFinite(v)) throw new Error(`world: time must be a tick count or one of ${Object.keys(TIME_NAMES).join(', ')}, got "${t}"`);
              w.time = v % 24000;
            }
            if ('weather' in args) {
              if (!['clear', 'rain', 'thunder'].includes(args.weather)) throw new Error(`world: weather must be clear, rain or thunder, got "${args.weather}"`);
              w.weather = args.weather as WorldDecl['weather'];
            }
            if ('difficulty' in args) {
              if (!['peaceful', 'easy', 'normal', 'hard'].includes(args.difficulty)) throw new Error(`world: difficulty must be peaceful, easy, normal or hard, got "${args.difficulty}"`);
              w.difficulty = args.difficulty as WorldDecl['difficulty'];
            }
            if ('seed' in args) {
              if (!/^-?\d+$/.test(args.seed)) throw new Error(`world: seed must be an integer, got "${args.seed}"`);
              w.seed = Number(args.seed) | 0;
            }
            if ('spawn' in args) w.spawn = resolveVec(args.spawn, scope).map(Math.floor) as Vec3;
            prog.world = w;
            return;
          }
          case 'cb':
            flushPending();
            pending = { ...parseCb(args), line, owner: ownerOf() };
            return;
          default:
            throw new Error(`Unknown declaration "${call[1]}(...)"`);
        }
      }
      throw new Error(`Unrecognized line: ${text}`);
    } catch (e) {
      diag(line, (e as Error).message);
    }
  });
  flushPending();
  resolvePlaceholders(prog, diag);
  validateLayout(prog, diag);
  const blockAt = new Map<string, Program['blocks'][number]>();
  if (prog.items.length) for (const b of prog.blocks) if (!blockAt.has(key3(b.position))) blockAt.set(key3(b.position), b);
  for (const it of prog.items) {
    if (!('pos' in it.target)) continue;
    const pos = key3(it.target.pos);
    const b = blockAt.get(pos);
    const problem = b ? containerProblem(b.type, it.index) : `no block(...) is declared at (${pos})`;
    if (problem) diag(it.line, `item: ${problem}`);
  }
  prog.diagnostics.sort((a, b) => a.line - b.line);
  return prog;
}
