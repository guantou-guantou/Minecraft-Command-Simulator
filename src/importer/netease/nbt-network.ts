/** Network Little Endian NBT. Strings use unsigned lengths, integers and
 * collection lengths use signed ZigZag. File NBT stays in src/nbt. */
import { tagId, type Nbt, type TagId } from '../../nbt/nbt.ts';
import { Reader, Writer } from '../net/bytes.ts';

function payload(w: Writer, n: Nbt): void {
  switch (n.t) {
    case 'byte': w.i8(n.v); break;
    case 'short': w.u16le(n.v); break;
    case 'int': w.zigzag(n.v); break;
    case 'long': w.zigzag64(n.v); break;
    case 'float': w.f32le(n.v); break;
    case 'double': w.f64le(n.v); break;
    case 'string': w.str(n.v); break;
    case 'compound':
      for (const [key, child] of Object.entries(n.v)) {
        w.u8(tagId(child)).str(key);
        payload(w, child);
      }
      w.u8(0);
      break;
    case 'list':
      w.u8(n.of).zigzag(n.v.length);
      for (const item of n.v) {
        if (tagId(item) !== n.of) throw new Error('网络 NBT 列表元素类型不一致');
        payload(w, item);
      }
      break;
    case 'bytes':
      w.zigzag(n.v.length).bytes(Uint8Array.from(n.v));
      break;
    case 'ints':
      w.zigzag(n.v.length);
      for (const i of n.v) w.zigzag(i);
      break;
    case 'longs':
      w.zigzag(n.v.length);
      for (const i of n.v) w.zigzag64(i);
      break;
  }
}

export function writeNetworkNbt(root: Nbt, name = ''): Uint8Array {
  const w = new Writer();
  w.u8(tagId(root)).str(name);
  payload(w, root);
  return w.end();
}

function count(r: Reader): number {
  const n = r.zigzag();
  // Each element consumes at least one byte, including an empty compound.
  if (n < 0 || n > r.remaining) throw new RangeError('网络 NBT 集合长度无效');
  return n;
}

function readPayload(r: Reader, tag: number, depth: number): Nbt {
  if (depth > 128) throw new RangeError('网络 NBT 嵌套过深');
  switch (tag) {
    case 1: return { t: 'byte', v: r.i8() };
    case 2: return { t: 'short', v: (r.u16le() << 16) >> 16 };
    case 3: return { t: 'int', v: r.zigzag() };
    case 4: return { t: 'long', v: r.zigzag64() };
    case 5: return { t: 'float', v: r.f32le() };
    case 6: return { t: 'double', v: r.f64le() };
    case 7: return { t: 'bytes', v: Array.from({ length: count(r) }, () => r.i8()) };
    case 8: return { t: 'string', v: r.str() };
    case 9: {
      const of = r.u8();
      const length = count(r);
      if (of > 12 || (of === 0 && length)) throw new Error('网络 NBT 列表类型无效');
      return { t: 'list', of: of as TagId, v: Array.from({ length }, () => readPayload(r, of, depth + 1)) };
    }
    case 10: {
      const entries: [string, Nbt][] = [];
      for (let id = r.u8(); id !== 0; id = r.u8()) entries.push([r.str(), readPayload(r, id, depth + 1)]);
      return { t: 'compound', v: Object.fromEntries(entries) };
    }
    case 11: return { t: 'ints', v: Array.from({ length: count(r) }, () => r.zigzag()) };
    case 12: return { t: 'longs', v: Array.from({ length: count(r) }, () => r.zigzag64()) };
    default: throw new Error(`未知 NBT tag ${tag}`);
  }
}

export function readNetworkNbt(bytes: Uint8Array): { name: string; value: Nbt; length: number } {
  const r = new Reader(bytes);
  if (r.u8() !== 10) throw new Error('网络 NBT 根必须是 compound');
  const name = r.str();
  const value = readPayload(r, 10, 0);
  return { name, value, length: r.off };
}

export function signSides(raw: Uint8Array) {
  const { name, value, length } = readNetworkNbt(raw);
  if (length !== raw.length || value.t !== 'compound') throw new Error('告示牌 NBT 长度或类型不符');
  const side = (key: string) => {
    const node = value.v[key];
    if (node?.t !== 'compound' || node.v.Text?.t !== 'string') throw new Error(`告示牌缺少 ${key}.Text`);
    return node.v;
  };
  return { name, value, front: side('FrontText'), back: side('BackText') };
}

/** Only change the requested face fields, independent of compound key order. */
export function patchSignText(raw: Uint8Array, front: string, back: string): Uint8Array {
  const sign = signSides(raw);
  setSignText(sign, front, back);
  return writeNetworkNbt(sign.value, sign.name);
}

export function setSignText(sign: ReturnType<typeof signSides>, front: string, back: string) {
  const set = (face: Record<string, Nbt>, v: string) => {
    face.Text = { t: 'string', v };
    if (face.FilteredText?.t === 'string') face.FilteredText = { t: 'string', v };
  };
  set(sign.front, front);
  set(sign.back, back);
}

type SignSides = ReturnType<typeof signSides>;

/** Copy the text before setSignText mutates the NBT. Never put this snapshot in an event. */
export function signTextSnapshot(sign: SignSides) {
  const text = (face: Record<string, Nbt>) => {
    if (face.Text?.t !== 'string') throw new Error('告示牌缺少文字');
    return face.Text.v;
  };
  return { front: text(sign.front), back: text(sign.back) };
}

export function compareSignText(sign: SignSides, front: string, back: string, before?: ReturnType<typeof signTextSnapshot>) {
  const actual = signTextSnapshot(sign);
  if (actual.front === front && actual.back === back) return { ok: true, detail: '告示牌正反面回读一致' };

  // Keep the comparison exact. Report likely formatting differences without logging player text.
  const notes: string[] = [];
  if (actual.front === '' && actual.back === '') notes.push('双面回读均为空');
  if (actual.front === back && actual.back === front) notes.push('正反面内容对调');
  const length = (s: string) => s === '' ? '空' : Array.from(s).length + ' 字符';
  const lines = (s: string) => s.replace(/\r\n?/g, '\n');
  for (const key of ['front', 'back'] as const) {
    const label = key === 'front' ? '正面' : '背面';
    const expected = key === 'front' ? front : back;
    const read = actual[key];
    if (read === expected) continue;
    const parts = [`目标 ${length(expected)}`, `回读 ${length(read)}`];
    if (before) parts.push(read === before[key] ? '与写入前相同' : `写入前 ${length(before[key])}，内容有变化`);
    if (lines(expected) === lines(read)) parts.push('仅换行格式不同');
    else if (expected.trim() === read.trim()) parts.push('仅首尾空白不同');
    const filtered = sign[key].FilteredText;
    if (expected && filtered?.t === 'string' && filtered.v === expected) parts.push('FilteredText 与目标一致');
    notes.push(`${label}（${parts.join('，')}）`);
  }
  return { ok: false, detail: '告示牌文字不一致 · ' + notes.join(' · ') };
}

export function verifySignText(raw: Uint8Array | undefined, front: string, back: string) {
  if (!raw) return { ok: false, detail: '未收到告示牌回读' };
  try {
    return compareSignText(signSides(raw), front, back);
  } catch {
    return { ok: false, detail: '告示牌回读解析失败' };
  }
}
