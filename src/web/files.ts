/** File access in a browser: a file picker for reading, a download for writing. */

/** Text as the editor wants it (LF only, no byte order mark) and the line ending to write it back with. */
export function decodeText(text: string): { content: string; eol: 'lf' | 'crlf' } {
  const t = text.replace(/^\uFEFF/, '');
  return { content: t.replace(/\r\n?/g, '\n'), eol: /\r\n/.test(t) ? 'crlf' : 'lf' };
}

export function encodeText(content: string, eol: 'lf' | 'crlf'): string {
  return eol === 'crlf' ? content.replace(/\r?\n/g, '\r\n') : content.replace(/\r\n/g, '\n');
}

/** Phones know neither .mcsim nor .mcpack and grey such files out when a picker names the types it wants, so there it names none. */
export const anyFile = () => matchMedia('(pointer: coarse)').matches;

/** Lets the user pick one file; null when the picker is closed without a choice. */
export function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    if (!anyFile()) input.accept = accept;
    input.style.display = 'none';
    const done = (f: File | null) => { input.remove(); resolve(f); };
    input.addEventListener('change', () => done(input.files?.[0] ?? null));
    input.addEventListener('cancel', () => done(null));
    document.body.append(input);
    input.click();
  });
}

/** Every file of a folder the user picks, with its path from that folder's name on; null when the picker is closed or the folder is empty. */
export function pickFolder(): Promise<{ path: string; file: File }[] | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.webkitdirectory = true;
    input.style.display = 'none';
    const done = () => {
      input.remove();
      const list = [...(input.files ?? [])].map((file) => ({ path: file.webkitRelativePath || file.name, file }));
      resolve(list.length ? list : null);
    };
    input.addEventListener('change', done);
    input.addEventListener('cancel', done);
    document.body.append(input);
    input.click();
  });
}

/** Offers the bytes as a download under the given name. Returns the name (the browser decides where the file goes). */
export function download(name: string, data: BlobPart, type = 'application/octet-stream'): string {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.style.display = 'none';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return name;
}

export const bytesOf = (b64: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

export function base64Of(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export async function gunzip(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
