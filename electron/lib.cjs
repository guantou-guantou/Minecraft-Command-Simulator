const path = require('node:path');

const EXT = /\.(mcsim|txt)$/i;

/** Returns the first command line argument that names a script file (.mcsim or .txt), resolved against cwd. */
function pickFileArg(argv, cwd) {
  for (const arg of argv.slice(1)) {
    if (typeof arg === 'string' && !arg.startsWith('-') && EXT.test(arg)) return path.resolve(cwd, arg);
  }
  return null;
}

/** Puts `file` at the front of the recent list without duplicates (Windows paths compare case-insensitively). */
function addRecent(list, file, max = RECENT_MAX) {
  return [file, ...list.filter((f) => f.toLowerCase() !== file.toLowerCase())].slice(0, max);
}

/** How many recent files are kept. */
const RECENT_MAX = 3;

/** True when `file` lies inside one of the temporary folders `dirs` (such files are not worth remembering). Windows paths compare case-insensitively. */
function isTemporary(file, dirs) {
  const norm = (p) => String(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const f = norm(file);
  return dirs.some((d) => d && f.startsWith(`${norm(d)}/`));
}

function windowTitle(name, dirty) {
  if (!name) return 'MC Command Simulator';
  return `${dirty ? '* ' : ''}${name} - MC Command Simulator`;
}

/** Writes through a temporary file next to the target so a crash never leaves a half written script. */
function atomicWrite(fs, file, content) {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, content, 'utf8');
    try {
      fs.renameSync(tmp, file);
    } catch {
      fs.writeFileSync(file, content, 'utf8');
      fs.rmSync(tmp, { force: true });
    }
  } catch (e) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* nothing left to clean */
    }
    throw e;
  }
}

/** Drops a UTF-8 BOM and turns CRLF/CR into LF; the original line ending is returned so saving can restore it. */
function decodeText(raw) {
  const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  return { content: text.replace(/\r\n?/g, '\n'), eol: /\r\n/.test(text) ? 'crlf' : 'lf' };
}

function encodeText(content, eol) {
  return eol === 'crlf' ? content.replace(/\r?\n/g, '\r\n') : content.replace(/\r\n/g, '\n');
}

/**
 * Turns a saved window state into BrowserWindow options. The position is only kept when the window would still
 * be visible on one of the work areas (a monitor may have been unplugged since).
 */
function windowOptions(saved, workAreas, min = { width: 900, height: 600 }, fallback = { width: 1400, height: 900 }) {
  const num = (v) => typeof v === 'number' && Number.isFinite(v);
  if (!saved || !num(saved.width) || !num(saved.height)) return { ...fallback, maximized: false };
  const maxW = Math.max(...workAreas.map((a) => a.width), min.width);
  const maxH = Math.max(...workAreas.map((a) => a.height), min.height);
  const width = Math.min(maxW, Math.max(min.width, Math.round(saved.width)));
  const height = Math.min(maxH, Math.max(min.height, Math.round(saved.height)));
  const out = { width, height, maximized: saved.maximized === true };
  if (num(saved.x) && num(saved.y)) {
    const visible = workAreas.some((a) => {
      const w = Math.min(saved.x + width, a.x + a.width) - Math.max(saved.x, a.x);
      const h = Math.min(saved.y + height, a.y + a.height) - Math.max(saved.y, a.y);
      return w >= 100 && h >= 50;
    });
    if (visible) {
      out.x = Math.round(saved.x);
      out.y = Math.round(saved.y);
    }
  }
  return out;
}

/** A BDX file: the \BD@\ header and the brotli-compressed content (quality 6, like PhoenixBuilder). */
function bdxFile(content) {
  const zlib = require('node:zlib');
  const packed = zlib.brotliCompressSync(Buffer.from(content), { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 6 } });
  return Buffer.concat([Buffer.from('BD@'), packed]);
}

/** Tells a .bdx from a .mcstructure and unpacks a .bdx (\BD@\ = brotli, \BDZ\ = gzip) to its content. */
function decodeStructureFile(buf) {
  const zlib = require('node:zlib');
  const head = Buffer.from(buf).subarray(0, 3).toString('latin1');
  if (head === 'BD@') return { kind: 'bdx', content: zlib.brotliDecompressSync(Buffer.from(buf).subarray(3)) };
  if (head === 'BDZ') return { kind: 'bdx', content: zlib.gunzipSync(Buffer.from(buf).subarray(3)) };
  return { kind: 'mcstructure', content: Buffer.from(buf) };
}

const mb = (n) => (typeof n === 'number' && Number.isFinite(n) ? `${Math.round(n / 1048576)} MB` : 'unknown');

/**
 * The text of "Export diagnostics": versions, system, memory, where the program runs from, the graphics status and the latest
 * problems. It holds no script text, no API keys, no environment variable values and no settings.
 */
function diagnosticsText(i) {
  const gpu = i.gpuStatus && typeof i.gpuStatus === 'object' ? Object.entries(i.gpuStatus).map(([k, v]) => `  ${k}: ${v}`) : ['  unknown'];
  const devices = (i.gpuDevices || []).map((d) => `  vendor ${d.vendorId} device ${d.deviceId} driver ${d.driverVersion || 'unknown'}${d.active ? ' (active)' : ''}`);
  const problems = (i.problems || []).map((p) => `  ${p.time} [${p.kind}] ${String(p.text).slice(0, 300)}`);
  return [
    'MC Command Simulator diagnostics',
    `Created: ${i.created}`,
    '',
    `Program: ${i.appVersion} (${i.packaged ? 'packaged' : 'development'})`,
    `Electron ${i.electron}, Chromium ${i.chrome}, Node ${i.node}, V8 ${i.v8}`,
    `System: ${i.platform} ${i.arch}, release ${i.osRelease}, language ${i.locale}`,
    `Memory: total ${mb(i.totalMem)}, free ${mb(i.freeMem)}, this program ${mb(i.rss)}`,
    '',
    `Program file: ${i.execPath}`,
    `App folder: ${i.appPath}`,
    `Started from a portable launcher: ${i.portable ? 'yes' : 'no'}${i.portableDir ? ` (folder ${i.portableDir})` : ''}`,
    `Temp folder: ${i.tmpDir}`,
    `User data folder: ${i.userData}`,
    `ELECTRON_RUN_AS_NODE is set in this process: ${i.runAsNode ? 'yes' : 'no'}`,
    '',
    'Graphics status:',
    ...gpu,
    ...(devices.length ? ['Graphics devices:', ...devices] : []),
    '',
    `Latest problems (${problems.length}):`,
    ...(problems.length ? problems : ['  none']),
    '',
  ].join('\n');
}

const PACK_FILES = ['manifest.json', 'blocks.json', 'textures/terrain_texture.json'];

/** Parses JSON that may have comments and trailing commas (resource packs use both). */
function lenientJson(text) {
  let out = '';
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < text.length;) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? text.length : end + 2;
    } else {
      out += c;
      i++;
    }
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

/**
 * Checks that `dir` is a Bedrock resource pack the renderer can use: manifest.json with a "resources" module, blocks.json and
 * textures/terrain_texture.json. Returns { ok: true, name, version, minEngine } or { ok: false, error }.
 */
function validatePack(fs, dir) {
  if (typeof dir !== 'string' || !dir) return { ok: false, error: 'No folder chosen' };
  let stat;
  try {
    stat = fs.statSync(dir);
  } catch {
    return { ok: false, error: `The folder does not exist: ${dir}` };
  }
  if (!stat.isDirectory()) return { ok: false, error: `Not a folder: ${dir}` };
  const missing = PACK_FILES.filter((f) => !fs.existsSync(path.join(dir, f)));
  if (missing.length) return { ok: false, error: `Not a Bedrock resource pack: missing ${missing.join(', ')}` };
  let manifest;
  try {
    manifest = lenientJson(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  } catch (e) {
    return { ok: false, error: `manifest.json cannot be read: ${e.message}` };
  }
  const modules = Array.isArray(manifest && manifest.modules) ? manifest.modules : [];
  if (!modules.some((m) => m && m.type === 'resources')) return { ok: false, error: 'manifest.json has no "resources" module (is this a behaviour pack?)' };
  const h = manifest.header || {};
  const ver = (v) => (Array.isArray(v) ? v.join('.') : '');
  return { ok: true, name: String(h.name || path.basename(dir)), version: ver(h.version), minEngine: ver(h.min_engine_version) };
}

/** The absolute path of `rel` inside the pack `root`, or null when it would leave the pack (`..`, absolute paths). */
function packPath(root, rel) {
  if (typeof root !== 'string' || typeof rel !== 'string' || !rel || path.isAbsolute(rel) || rel.includes('\0')) return null;
  const base = path.resolve(root);
  const full = path.resolve(base, rel);
  return full.startsWith(base + path.sep) ? full : null;
}

module.exports = { RECENT_MAX, isTemporary, validatePack, packPath, lenientJson, diagnosticsText, decodeStructureFile, bdxFile, pickFileArg, addRecent, windowTitle, atomicWrite, decodeText, encodeText, windowOptions };