/**
 * Local solver for the official client's `GetMCPCheckNum` challenge.
 *
 * The first argument is a hex-encoded, rotor-encrypted, zlib-compressed Python 2.7
 * module. After the rotor/zlib/reverse steps its marshal stream is a custom format:
 * code objects use tag `M`, and strings use RC4-encrypted tags `b`/`m` (`b` strings
 * are also stored in the marshal string-ref table). The module carries the two
 * per-challenge salts used by its own `CalcCheckNum(body) = md5(salt1 + body + salt2)`.
 *
 * The answer shape is `[valM, sign, bool, [], "", "", 3, h3]`. The exact bytecode of the
 * live module was recovered from the Windows client:
 *
 *   valM = CalcCheckNum(smallSalt + "0")
 *   tmps = [((ord(c) * 2 + 5) ^ 255) for c in valM]
 *   tmps += [engine, osname, patch, sys.platform, RUNTIME_PLATFORM, 12, localPlayerId]
 *   h3   = CalcCheckNum("".join(map(str, tmps)))
 *   sign = CalcCheckNum(valM[16:] + "False[]3" + h3 + valM[:16])
 *
 * `setting.is_nolauncher() and not record.is_pccocos()` produced `false` on the
 * official Windows client, which is the boolean used here by default.
 */
import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';

const RC4_KEY = Buffer.from('8d06e8c8b7d7b7284651ae04', 'hex');

const ROTOR_KEY = Buffer.concat([
  Buffer.from('j2h56ogodh3sk'.repeat(4), 'latin1'),
  Buffer.from(('=dziaq;' + 'j2h56ogodh3sk' + '|`o=5v7!"-276').repeat(5), 'latin1'),
  Buffer.from('$@', 'latin1'),
  Buffer.from('=dziaq;'.repeat(7), 'latin1'),
  Buffer.from('|`o=5v7!"-276'.repeat(2), 'latin1'),
  Buffer.from('&]`', 'latin1'),
]);

const MARSHAL_NULL = Symbol('mcp-marshal-null');
const MARSHAL_STOP_ITERATION = Symbol('mcp-marshal-stop-iteration');
const MARSHAL_ELLIPSIS = Symbol('mcp-marshal-ellipsis');

function s16(value: number): number {
  const v = value & 0xffff;
  return v >= 0x8000 ? v - 0x10000 : v;
}

function cDiv(a: number, b: number): number {
  return Math.trunc(a / b);
}

function cMod(a: number, b: number): number {
  return a - cDiv(a, b) * b;
}

function rotorSetKey(key: Buffer): number[] {
  let k1 = 995;
  let k2 = 576;
  let k3 = 767;
  let k4 = 671;
  let k5 = 463;
  for (const byte of key) {
    const ki = byte & 0xff;
    k1 = ((((k1 << 3) | (k1 >> 13)) + ki) & 0xffff) >>> 0;
    k2 = ((((k2 << 3) | (k2 >> 13)) ^ ki) & 0xffff) >>> 0;
    k3 = ((((k3 << 3) | (k3 >> 13)) - ki) & 0xffff) >>> 0;
    k4 = ((ki - ((k4 << 3) | (k4 >> 13))) & 0xffff) >>> 0;
    k5 = ((((k5 << 3) | (k5 >> 13)) ^ (~ki)) & 0xffff) >>> 0;
  }
  return [s16(k1), s16(k2 | 1), s16(k3), s16(k4), s16(k5)];
}

/** CPython's classic `rotor` module, defaulting to six rotors. */
class RotorCipher {
  private readonly key: number[];
  private readonly rotors: number;
  private seed: number[] = [0, 0, 0];
  private positions: number[] = [];
  private advances: number[] = [];
  private eRotor: number[][] = [];
  private dRotor: number[][] = [];

  constructor(key: Buffer, rotors = 6) {
    this.key = rotorSetKey(key);
    this.rotors = rotors;
  }

  encrypt(data: Buffer): Buffer {
    this.init();
    const out = Buffer.allocUnsafe(data.length);
    for (let i = 0; i < data.length; i += 1) out[i] = this.eChar(data[i]);
    return out;
  }

  decrypt(data: Buffer): Buffer {
    this.init();
    const out = Buffer.allocUnsafe(data.length);
    for (let i = 0; i < data.length; i += 1) out[i] = this.dChar(data[i]);
    return out;
  }

  private init(): void {
    this.seed = this.key.slice(0, 3);
    this.positions = new Array<number>(this.rotors).fill(1);
    this.advances = new Array<number>(this.rotors).fill(1);
    this.eRotor = [];
    this.dRotor = [];
    for (let i = 0; i < this.rotors; i += 1) {
      const e = new Array<number>(256);
      const d = new Array<number>(256);
      for (let j = 0; j < 256; j += 1) {
        e[j] = j;
        d[j] = j;
      }
      this.eRotor.push(e);
      this.dRotor.push(d);
    }
    for (let i = 0; i < this.rotors; i += 1) {
      this.positions[i] = this.rRand(256);
      this.advances[i] = 1 + 2 * this.rRand(128);
      this.permuteRotor(this.eRotor[i], this.dRotor[i]);
    }
  }

  private rRandom(): number {
    let [x, y, z] = this.seed;
    x = 171 * cMod(x, 177) - 2 * cDiv(x, 177);
    y = 172 * cMod(y, 176) - 35 * cDiv(y, 176);
    z = 170 * cMod(z, 178) - 63 * cDiv(z, 178);
    if (x < 0) x += 30269;
    if (y < 0) y += 30307;
    if (z < 0) z += 30323;
    this.seed = [x, y, z];
    const term = x / 30269.0 + y / 30307.0 + z / 30323.0;
    let value = term - Math.floor(term);
    if (value >= 1.0) value = 0.0;
    return value;
  }

  private rRand(limit: number): number {
    return Math.trunc(this.rRandom() * limit) % limit;
  }

  private permuteRotor(e: number[], d: number[]): void {
    let i = 256;
    while (i >= 2) {
      const q = this.rRand(i);
      i -= 1;
      const j = e[q];
      e[q] = e[i];
      e[i] = j;
      d[j] = i;
    }
    d[e[0]] = 0;
  }

  private advance(): void {
    for (let i = 0; i < this.rotors; i += 1) {
      const temp = this.positions[i] + this.advances[i];
      this.positions[i] = temp & 0xff;
      if (temp >= 256 && i < this.rotors - 1) {
        this.positions[i + 1] = (1 + this.positions[i + 1]) & 0xff;
      }
    }
  }

  private eChar(p: number): number {
    let tp = p;
    for (let i = 0; i < this.rotors; i += 1) {
      tp = this.eRotor[i][(this.positions[i] ^ tp) & 0xff];
    }
    this.advance();
    return tp;
  }

  private dChar(c: number): number {
    let tc = c;
    for (let i = this.rotors - 1; i >= 0; i -= 1) {
      tc = (this.positions[i] ^ this.dRotor[i][tc]) & 0xff;
    }
    this.advance();
    return tc;
  }
}

function rc4(data: Buffer, key: Buffer): Buffer {
  const s = new Uint8Array(256);
  for (let i = 0; i < 256; i += 1) s[i] = i;
  let j = 0;
  for (let i = 0; i < 256; i += 1) {
    j = (j + s[i] + key[i % key.length]) & 0xff;
    const t = s[i];
    s[i] = s[j];
    s[j] = t;
  }
  const out = Buffer.allocUnsafe(data.length);
  let i = 0;
  j = 0;
  for (let p = 0; p < data.length; p += 1) {
    i = (i + 1) & 0xff;
    j = (j + s[i]) & 0xff;
    const t = s[i];
    s[i] = s[j];
    s[j] = t;
    out[p] = data[p] ^ s[(s[i] + s[j]) & 0xff];
  }
  return out;
}

const reverseMcpData = (data: Buffer): Buffer => {
  const out = Buffer.allocUnsafe(data.length);
  for (let i = 0; i < data.length; i += 1) {
    const src = data.length - 1 - i;
    out[i] = src < 130 ? data[src] & 156 : data[src];
  }
  return out;
};

interface McpCode {
  kind: 'code';
  argcount: number;
  nlocals: number;
  stacksize: number;
  flags: number;
  firstlineno: number;
  extra: number;
  lnotab: unknown;
  cellvars: unknown;
  varnames: unknown;
  consts: unknown;
  name: unknown;
  freevars: unknown;
  names: unknown;
  code: unknown;
  filename: unknown;
}

type MarshalDict = Map<unknown, unknown>;

function isCode(value: unknown): value is McpCode {
  return !!value && typeof value === 'object' && (value as { kind?: unknown }).kind === 'code';
}

function text(value: unknown): string | null {
  return Buffer.isBuffer(value) ? value.toString('latin1') : null;
}

class McpMarshalReader {
  private pos = 0;
  private readonly refs: unknown[] = [];
  private readonly data: Buffer;

  constructor(data: Buffer) {
    this.data = data;
  }

  readTop(): unknown {
    return this.readObject(0);
  }

  private readObject(depth: number): unknown {
    if (depth > 200) throw new Error('MCP marshal nesting is too deep');
    const tag = this.readU8();
    switch (tag) {
      case 0x4d: { // 'M' — custom code object, field order matches the live client.
        const argcount = this.readI32();
        const lnotab = this.readObject(depth + 1);
        const cellvars = this.readObject(depth + 1);
        const firstlineno = this.readI32();
        const varnames = this.readObject(depth + 1);
        const consts = this.readObject(depth + 1);
        const name = this.readObject(depth + 1);
        const stacksize = this.readI32();
        const freevars = this.readObject(depth + 1);
        const names = this.readObject(depth + 1);
        const code = this.readObject(depth + 1);
        const flags = this.readI32();
        const filename = this.readObject(depth + 1);
        const nlocals = this.readI32();
        const extra = this.readI32();
        const out: McpCode = {
          kind: 'code', argcount, nlocals, stacksize, flags, firstlineno, extra,
          lnotab, cellvars, varnames, consts, name, freevars, names, code, filename,
        };
        return out;
      }
      case 0x62: // 'b' — RC4 string, interned in the marshal ref table
      case 0x6d: { // 'm' — RC4 string, not placed in the ref table
        const raw = this.readBytes(this.readI32());
        const value = rc4(raw, RC4_KEY);
        if (tag === 0x62) this.refs.push(value);
        return value;
      }
      case 0x73: // 's' — plain bytes
      case 0x75: // 'u' — UTF-8 bytes (kept as bytes; callers only need names/salts)
        return this.readBytes(this.readI32());
      case 0x74: { // 't' — interned bytes
        const value = this.readBytes(this.readI32());
        this.refs.push(value);
        return value;
      }
      case 0x52: { // 'R' — string reference
        const index = this.readI32();
        if (index < 0 || index >= this.refs.length) throw new Error(`MCP marshal bad string ref ${index}`);
        return this.refs[index];
      }
      case 0x4e: return null; // 'N'
      case 0x54: return true; // 'T'
      case 0x46: return false; // 'F'
      case 0x53: return MARSHAL_STOP_ITERATION; // 'S'
      case 0x2e: return MARSHAL_ELLIPSIS; // '.'
      case 0x30: return MARSHAL_NULL; // '0'
      case 0x69: return this.readI32(); // 'i'
      case 0x49: return this.readI64(); // 'I'
      case 0x6c: return this.readLong(); // 'l'
      case 0x66: { // 'f'
        const n = this.readU8();
        return Number.parseFloat(this.readBytes(n).toString('ascii'));
      }
      case 0x67: return this.readF64(); // 'g'
      case 0x78: { // 'x' old complex string
        const n = this.readU8();
        return this.readBytes(n).toString('ascii');
      }
      case 0x79: return [this.readF64(), this.readF64()]; // 'y'
      case 0x28: { // '(' tuple
        const n = this.readCount();
        const out: unknown[] = [];
        for (let i = 0; i < n; i += 1) out.push(this.readObject(depth + 1));
        return out;
      }
      case 0x5b: { // '[' list
        const n = this.readCount();
        const out: unknown[] = [];
        for (let i = 0; i < n; i += 1) out.push(this.readObject(depth + 1));
        return out;
      }
      case 0x7b: { // '{' dict
        const out: MarshalDict = new Map();
        for (;;) {
          const key = this.readObject(depth + 1);
          if (key === MARSHAL_NULL) break;
          out.set(key, this.readObject(depth + 1));
        }
        return out;
      }
      case 0x3c: // '<' set
      case 0x3e: { // '>' frozenset
        const n = this.readCount();
        const out: unknown[] = [];
        for (let i = 0; i < n; i += 1) out.push(this.readObject(depth + 1));
        return out;
      }
      default:
        throw new Error(`MCP marshal unknown tag 0x${tag.toString(16)} at ${this.pos - 1}`);
    }
  }

  private readCount(): number {
    const n = this.readI32();
    if (n < 0 || n > this.data.length) throw new Error(`MCP marshal invalid length ${n}`);
    return n;
  }

  private readBytes(n: number): Buffer {
    if (n < 0 || this.pos + n > this.data.length) throw new Error('MCP marshal truncated data');
    const out = this.data.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }

  private readU8(): number {
    if (this.pos >= this.data.length) throw new Error('MCP marshal truncated data');
    const v = this.data[this.pos];
    this.pos += 1;
    return v;
  }

  private readU16(): number {
    const v = this.data.readUInt16LE(this.pos);
    this.pos += 2;
    return v;
  }

  private readI32(): number {
    const v = this.data.readInt32LE(this.pos);
    this.pos += 4;
    return v;
  }

  private readI64(): bigint {
    const v = this.data.readBigInt64LE(this.pos);
    this.pos += 8;
    return v;
  }

  private readF64(): number {
    const v = this.data.readDoubleLE(this.pos);
    this.pos += 8;
    return v;
  }

  private readLong(): bigint {
    let n = this.readI32();
    let sign = 1n;
    if (n < 0) {
      sign = -1n;
      n = -n;
    }
    let value = 0n;
    for (let i = 0; i < n; i += 1) {
      const w1 = this.readU16();
      const w2 = this.readU16();
      value |= BigInt(w1 | (w2 << 15)) << BigInt(15 * i);
    }
    return sign * value;
  }
}

function findCode(value: unknown, name: string, depth = 0): McpCode | null {
  if (depth > 200) return null;
  if (isCode(value)) {
    if (text(value.name) === name) return value;
    return findCode(value.consts, name, depth + 1);
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findCode(item, name, depth + 1);
      if (found) return found;
    }
    return null;
  }
  if (value instanceof Map) {
    for (const [key, item] of value) {
      const found = findCode(key, name, depth + 1) ?? findCode(item, name, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

export interface McpModuleInfo {
  /** The two dynamic constants of the module's `CalcCheckNum`. */
  salt1: Buffer;
  salt2: Buffer;
}

/** Decrypts the first `GetMCPCheckNum` argument and returns its dynamic MD5 salts. */
export function extractMcpModuleInfo(firstHex: string): McpModuleInfo {
  const hex = firstHex.trim();
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) throw new Error('MCP challenge is not hex');
  const encrypted = Buffer.from(hex, 'hex');
  const rotorPlain = new RotorCipher(ROTOR_KEY).decrypt(encrypted);
  const inflated = inflateSync(rotorPlain);
  const marshaled = reverseMcpData(inflated);
  if (marshaled[0] === 0x6f) throw new Error('MCP module is marked absent');
  const top = new McpMarshalReader(marshaled).readTop();
  const calc = findCode(top, 'CalcCheckNum');
  if (!calc || !Array.isArray(calc.consts) || calc.consts.length < 4) {
    throw new Error('MCP module does not contain CalcCheckNum');
  }
  const salt1 = calc.consts[2];
  const salt2 = calc.consts[3];
  if (!Buffer.isBuffer(salt1) || !Buffer.isBuffer(salt2)) {
    throw new Error('MCP module CalcCheckNum salts are not strings');
  }
  return { salt1, salt2 };
}

export interface McpCheckNumEnvironment {
  engineVersion: string;
  /** Already-normalized value from the record/get_os_name branch. */
  osName: string;
  patchVersion: string;
  sysPlatform: string;
  runtimePlatform: string | number;
  checkVersion: number;
  localPlayerId: string;
  noLauncher: boolean;
  pccocos: boolean;
  /** The value `GetStaticCheckNumClient` appends to the small salt (0 on the official client). */
  staticClientValue: string;
}

/**
 * Values observed in the official Windows client after the 2026-12-22 evening update
 * (`FileVersion 1.21.130.0`, engine `3.10.31.303787`, patch `3.10.32.303812`).
 * The earlier build reported engine `3.10.25.303109` / patch `3.10.27.303432`; a client
 * update can change both, so re-read them before assuming the answer is current.
 */
export const OFFICIAL_WINDOWS_MCP_ENVIRONMENT: Readonly<McpCheckNumEnvironment> = Object.freeze({
  engineVersion: '3.10.31.303787',
  osName: 'windows',
  patchVersion: '3.10.32.303812',
  sysPlatform: 'win32',
  runtimePlatform: 0,
  checkVersion: 3,
  localPlayerId: '-1',
  noLauncher: true,
  pccocos: true,
  staticClientValue: '0',
});

const calcCheckNum = (salt1: Buffer, body: Buffer | string, salt2: Buffer): string => {
  const hash = createHash('md5');
  hash.update(salt1);
  hash.update(typeof body === 'string' ? Buffer.from(body, 'latin1') : body);
  hash.update(salt2);
  return hash.digest('hex');
};

/** Computes the `SetMCPCheckNum` list for one challenge. */
export function computeCheckNumAnswer(
  smallSalt: string,
  module: McpModuleInfo,
  environment: McpCheckNumEnvironment = OFFICIAL_WINDOWS_MCP_ENVIRONMENT,
): unknown[] {
  const valM = calcCheckNum(
    module.salt1,
    Buffer.from(smallSalt + environment.staticClientValue, 'latin1'),
    module.salt2,
  );

  // The official opcode that looked like BINARY_AND in the recovered disassembly performs
  // XOR at runtime: (ord(c) * 2 + 5) ^ 255. This was proven by replacing ord with len and
  // observing 248 for every character.
  let tmps = '';
  for (let i = 0; i < valM.length; i += 1) {
    tmps += String(((valM.charCodeAt(i) * 2 + 5) ^ 255) >>> 0);
  }
  tmps += environment.engineVersion;
  tmps += environment.osName;
  tmps += environment.patchVersion || environment.engineVersion;
  tmps += environment.sysPlatform;
  tmps += String(environment.runtimePlatform);
  tmps += '12';
  tmps += String(environment.localPlayerId);

  const h3 = calcCheckNum(module.salt1, tmps, module.salt2);
  const flag = environment.noLauncher && !environment.pccocos;
  const params = [
    flag ? 'True' : 'False',
    '[]',
    '',
    '',
    String(environment.checkVersion),
    h3,
  ];
  const sign = calcCheckNum(
    module.salt1,
    `${valM.slice(16)}${params.join('')}${valM.slice(0, 16)}`,
    module.salt2,
  );
  return [valM, sign, flag, [], '', '', environment.checkVersion, h3];
}

/** Decrypts the challenge and computes its answer in one call. */
export function computeCheckNumAnswerFromChallenge(
  firstHex: string,
  smallSalt: string,
  environment: McpCheckNumEnvironment = OFFICIAL_WINDOWS_MCP_ENVIRONMENT,
): unknown[] {
  return computeCheckNumAnswer(smallSalt, extractMcpModuleInfo(firstHex), environment);
}

/** Exposed for the captured-vector regression tests. */
export const mcpInternals = {
  rc4,
  reverseMcpData,
  RotorCipher,
  ROTOR_KEY,
  RC4_KEY,
} as const;
