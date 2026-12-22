/** Reads zip archives (.zip, .mcpack): stored and deflated entries, which is what packs use. */

export interface ZipEntry { path: string; size: number; read(): Promise<Blob> }

const bad = (what: string) => new Error(`Damaged zip archive: ${what} / 压缩包损坏`);
const view = async (b: Blob) => new DataView(await b.arrayBuffer());

/** The files of the archive. Nothing is unpacked until an entry is read. */
export async function openZip(zip: Blob): Promise<ZipEntry[]> {
  // The directory is found through a record at the very end, which a comment of up to 65535 bytes may follow.
  const tailAt = Math.max(0, zip.size - 65557);
  const tail = await view(zip.slice(tailAt));
  let end = tail.byteLength - 22;
  while (end >= 0 && tail.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('Not a zip archive / 不是有效的压缩包');
  const count = tail.getUint16(end + 10, true), size = tail.getUint32(end + 12, true), start = tail.getUint32(end + 16, true);
  if (count === 0xffff || start === 0xffffffff) throw new Error('Zip64 archives are not supported / 不支持 Zip64 压缩包');
  if (start + size > zip.size) throw bad('directory');
  const dir = await view(zip.slice(start, start + size));
  const names = new TextDecoder();
  const out: ZipEntry[] = [];
  for (let i = 0, at = 0; i < count; i++) {
    if (at + 46 > dir.byteLength || dir.getUint32(at, true) !== 0x02014b50) throw bad('directory');
    const flags = dir.getUint16(at + 8, true), method = dir.getUint16(at + 10, true);
    const packed = dir.getUint32(at + 20, true), full = dir.getUint32(at + 24, true), local = dir.getUint32(at + 42, true);
    const nameLength = dir.getUint16(at + 28, true);
    const path = names.decode(new Uint8Array(dir.buffer, at + 46, nameLength)).replace(/\\/g, '/');
    at += 46 + nameLength + dir.getUint16(at + 30, true) + dir.getUint16(at + 32, true);
    if (path.endsWith('/')) continue;
    out.push({
      path, size: full,
      async read() {
        if (flags & 1) throw new Error(`Encrypted: ${path} / 压缩包已加密`);
        const head = await view(zip.slice(local, local + 30));
        if (head.byteLength < 30 || head.getUint32(0, true) !== 0x04034b50) throw bad(path);
        const from = local + 30 + head.getUint16(26, true) + head.getUint16(28, true);
        const data = zip.slice(from, from + packed);
        if (method === 0) return data;
        if (method !== 8) throw new Error(`Unsupported compression in ${path} / 不支持的压缩方式`);
        // Stops at the announced size, so a small file cannot unpack without end.
        const parts: Uint8Array<ArrayBuffer>[] = [];
        let got = 0;
        const reader = data.stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
        for (;;) {
          const { done, value } = await reader.read().catch(() => { throw bad(path); });
          if (done) break;
          got += value.length;
          if (got > full) { void reader.cancel().catch(() => {}); throw bad(path); }
          parts.push(value as Uint8Array<ArrayBuffer>);
        }
        if (got !== full) throw bad(path);
        return new Blob(parts);
      },
    });
  }
  return out;
}
