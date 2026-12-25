import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, isAbsolute } from 'node:path';

/**
 * Makes the files of a release that prove where it comes from (docs/自动更新计划.md):
 *
 *   node scripts/release-sign.ts keygen <key file>              a new key; prints the public half for electron/update-core.cjs
 *   node scripts/release-sign.ts sign --key <key file> --zh <text> --en <text> [--dir release/<version>]
 *                                                               SHA256SUMS.txt and the signed update.json
 *
 * The key file is encrypted with a password and must stay outside the repository.
 */
const root = join(import.meta.dirname, '..');

export interface Manifest {
  format: 1; app: string; version: string; date: string; notes: { zh: string; en: string };
  setup: { name: string; size: number; sha256: string };
}
const core = createRequire(import.meta.url)('../electron/update-core.cjs') as {
  PUBLIC_KEYS: string[]; APP: string; parseVersion(v: string): number[] | null; setupName(v: string): string;
  signedBytes(text: string): Buffer; readEnvelope(text: string, keys: string[]): { version: string };
};

export const publicText = (key: KeyObject): string => (key.type === 'public' ? key : createPublicKey(key)).export({ format: 'der', type: 'spki' }).toString('base64');

/** The text of update.json; read back once, so that a file the program would refuse is never written. */
export function signManifest(manifest: Manifest, key: KeyObject): string {
  const text = JSON.stringify(manifest);
  const envelope = `${JSON.stringify({ format: 1, manifest: text, signature: sign(null, core.signedBytes(text), key).toString('base64') }, null, 1)}\n`;
  core.readEnvelope(envelope, [publicText(key)]);
  return envelope;
}

export async function sha256(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/** The three files of a version in `dir`, under the names GitHub gives them (dots for blanks). */
export function releaseFiles(dir: string, version: string): { name: string; file: string }[] {
  const wanted = [`MC.Command.Simulator-${version}-win.zip`, `MC.Command.Simulator.${version}.exe`, core.setupName(version)];
  const there = new Map<string, string>();
  for (const name of readdirSync(dir)) {
    const dotted = name.replaceAll(' ', '.');
    if (there.has(dotted)) throw new Error(`${dir} has ${dotted} twice (with blanks and with dots)`);
    there.set(dotted, join(dir, name));
  }
  const missing = wanted.filter((n) => !there.has(n));
  if (missing.length) throw new Error(`Missing in ${dir}: ${missing.join(', ')}`);
  return wanted.map((name) => ({ name, file: there.get(name)! }));
}

export async function signRelease(o: { dir: string; version: string; date: string; notes: { zh: string; en: string }; key: KeyObject; known: string[] }): Promise<string[]> {
  if (!core.parseVersion(o.version)) throw new Error(`${o.version} is not a release version`);
  if (!o.notes.zh.trim() || !o.notes.en.trim()) throw new Error('Both notes are needed: --zh and --en');
  if (o.known.length && !o.known.includes(publicText(o.key))) throw new Error('This key is not one of the keys in electron/update-core.cjs: no program would accept the update');
  const files = [];
  for (const f of releaseFiles(o.dir, o.version)) files.push({ ...f, sha256: await sha256(f.file) });
  const setup = files.find((f) => f.name === core.setupName(o.version))!;
  const envelope = signManifest({
    format: 1, app: core.APP, version: o.version, date: o.date, notes: { zh: o.notes.zh.trim(), en: o.notes.en.trim() },
    setup: { name: setup.name, size: statSync(setup.file).size, sha256: setup.sha256 },
  }, o.key);
  writeFileSync(join(o.dir, 'SHA256SUMS.txt'), files.map((f) => `${f.sha256}  ${f.name}\n`).join(''));
  writeFileSync(join(o.dir, 'update.json'), envelope);
  return files.map((f) => `${f.sha256}  ${f.name}`);
}

/** Whether `file` lies in `folder`, also through a link. */
export function isInside(folder: string, file: string): boolean {
  let real = dirname(resolve(file)), rest = '';
  while (!existsSync(real)) [real, rest] = [dirname(real), join(real.slice(dirname(real).length), rest)];
  const r = relative(realpathSync(folder), join(realpathSync(real), rest));
  return !r.startsWith('..') && !isAbsolute(r);
}

export function makeKey(file: string, password: string): string {
  if (isInside(root, file)) throw new Error('Keep the key outside the repository');
  if (password.length < 12) throw new Error('The password needs at least 12 characters');
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  mkdirSync(dirname(resolve(file)), { recursive: true });
  // 'wx': an existing key is never overwritten
  writeFileSync(file, privateKey.export({ format: 'pem', type: 'pkcs8', cipher: 'aes-256-cbc', passphrase: password }), { flag: 'wx', mode: 0o600 });
  return publicText(publicKey);
}

export const openKey = (file: string, password: string): KeyObject => createPrivateKey({ key: readFileSync(file), passphrase: password });

/** Asks without showing what is typed. */
function askPassword(question: string): Promise<string> {
  const input = process.stdin;
  if (!input.isTTY) throw new Error('Run this in a terminal: it asks for the password of the key');
  process.stdout.write(question);
  input.setRawMode(true);
  input.setEncoding('utf8');
  input.resume();
  return new Promise((done, stop) => {
    let text = '';
    const end = () => {
      input.setRawMode(false);
      input.pause();
      input.off('data', read);
      process.stdout.write('\n');
    };
    const read = (chunk: string) => {
      for (const c of chunk) {
        if (c === '\r' || c === '\n') return end(), done(text);
        if (c === '\u0003') return end(), stop(new Error('Stopped'));
        if (c === '\u007f' || c === '\b') text = text.slice(0, -1);
        else if (c >= ' ') text += c;
      }
    };
    input.on('data', read);
  });
}

async function main(args: string[]): Promise<void> {
  const option = (name: string) => {
    const i = args.indexOf(`--${name}`);
    return i < 0 ? undefined : args[i + 1];
  };
  if (args[0] === 'keygen' && args[1]) {
    if (isInside(root, args[1])) throw new Error('Keep the key outside the repository');
    if (existsSync(args[1])) throw new Error(`${args[1]} exists already`);
    const password = await askPassword('Password for the new key (at least 12 characters): ');
    if ((await askPassword('Again: ')) !== password) throw new Error('The two passwords differ');
    console.log(`Public key (for PUBLIC_KEYS in electron/update-core.cjs):\n${makeKey(args[1], password)}\n\nThe private key is in ${args[1]}. Keep a copy somewhere else; never put it on the server or on GitHub.`);
  } else if (args[0] === 'sign' && option('key')) {
    const version = (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string }).version;
    const dir = resolve(option('dir') ?? join(root, 'release', version));
    const now = new Date();
    const date = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
    releaseFiles(dir, version); // before asking for the password
    const key = openKey(option('key')!, await askPassword('Password of the key: '));
    const lines = await signRelease({ dir, version, date, notes: { zh: option('zh') ?? '', en: option('en') ?? '' }, key, known: core.PUBLIC_KEYS });
    console.log(`${lines.join('\n')}\n\nWritten to ${dir}: SHA256SUMS.txt, update.json (version ${version}, ${date})`);
    if (!core.PUBLIC_KEYS.length) console.log('Note: electron/update-core.cjs has no public key yet, so no program accepts this update.');
  } else {
    console.error('Usage:\n  node scripts/release-sign.ts keygen <key file>\n  node scripts/release-sign.ts sign --key <key file> --zh <text> --en <text> [--dir <folder>]');
    process.exitCode = 2;
  }
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  });
}
