'use strict';

/**
 * Import bridge: keeps the NetEase credentials and the session key in the main process and runs
 * the importer as a child process (`dist-importer/importer/cli.js gui`).
 *
 * The renderer never sees a password: it sends credentials once, we store them with safeStorage,
 * and a run only needs the structure file and the target coordinates.
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const yaml = require('js-yaml');

/** Where the bundled CLI lives: in the repo during development, under dist-importer in the app. */
const cliPath = (appRoot) => path.join(appRoot, 'dist-importer', 'importer', 'cli.js');

const settingsFile = (userData) => path.join(userData, 'importer-settings.json');
const sessionFile = (userData) => path.join(userData, 'importer-session.bin');
const oldKeyFile = (userData) => path.join(userData, 'importer-key.pem');
const keyFile = (userData) => path.join(userData, 'importer-key.bin');
const deviceFile = (userData) => path.join(userData, 'importer-device.bin');
const linkKeyFile = (userData) => path.join(userData, 'importer-link-key.bin');
/** Same name the child uses (src/importer/state.ts): the risk-control cooldown is one file both sides see. */
const riskFile = (userData) => path.join(userData, 'importer-risk-blocked');
const RISK_COOLDOWN_MS = () => Number(process.env.NC_RISK_COOLDOWN_MS ?? 30 * 60 * 1000);
/** Bump when the risk text the user has to accept changes: everyone is asked again. */
const CONSENT_VERSION = 3;

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

const writeJson = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
};

const yamlDefined = (value) => value !== undefined && value !== null;
const yamlText = (value, field, trim = true) => {
  if (typeof value !== 'string' && typeof value !== 'number') throw new Error(`YAML 的 ${field} 必须是字符串`);
  const text = String(value);
  return trim ? text.trim() : text;
};
const YAML_LOGIN_FIELDS = ['login', 'loginKind', 'account', 'password', 'mobile', 'code', 'smsCode'];
const yamlFirst = (...values) => values.find((value) => yamlDefined(value));

/**
 * Turns a parsed YAML object into the same fields the importer panel edits.
 * Relative structure paths are resolved against the YAML file's directory.
 */
const normalizeImporterYaml = (raw, yamlFile = 'importer.yaml') => {
  if (!yamlDefined(raw)) raw = {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('YAML 顶层必须是对象');
  const server = raw.server && typeof raw.server === 'object' && !Array.isArray(raw.server) ? raw.server : {};
  const imported = raw.import && typeof raw.import === 'object' && !Array.isArray(raw.import) ? raw.import : {};
  // Accounts and passwords do not belong in a file that gets kept or passed on; the panel reuses the saved login.
  const loginField = YAML_LOGIN_FIELDS.find((name) => yamlDefined(raw[name]));
  if (loginField) throw new Error(`YAML 不支持登录信息，请删除 ${loginField}，在面板里登录`);
  const out = {};

  const sceneRaw = yamlFirst(raw.scene, server.scene);
  let scene;
  if (yamlDefined(sceneRaw)) {
    const value = String(sceneRaw).trim().toLowerCase();
    if (['rental', 'server', '租赁服'].includes(value)) scene = 'rental';
    else if (['lobby', 'room', '联机大厅'].includes(value)) scene = 'lobby';
    else throw new Error('YAML 的 scene 只能是 rental 或 lobby');
  }

  const numberRaw = yamlFirst(raw.serverNumber, raw.server_number, raw.number, server.number);
  const roomRaw = yamlFirst(raw.roomId, raw.room_id, server.roomId);
  const serverIdRaw = yamlFirst(raw.serverId, raw.server_id, server.id);
  const serverPasswordRaw = yamlFirst(raw.serverPassword, raw.roomPassword, server.password);

  if (!scene) {
    if (yamlDefined(roomRaw)) scene = 'lobby';
    else if (yamlDefined(numberRaw)) {
      const digits = String(numberRaw).trim();
      if (/^\d{15,20}$/.test(digits)) scene = 'lobby';
      else if (/^\d{4,8}$/.test(digits)) scene = 'rental';
    }
  }
  if (scene) out.scene = scene;

  const numberValue = scene === 'lobby' ? yamlFirst(roomRaw, numberRaw) : yamlFirst(numberRaw, roomRaw);
  if (yamlDefined(numberValue)) out.serverNumber = yamlText(numberValue, 'serverNumber');
  if (yamlDefined(serverIdRaw)) out.serverId = yamlText(serverIdRaw, 'serverId');
  if (yamlDefined(serverPasswordRaw)) out.serverPassword = yamlText(serverPasswordRaw, 'serverPassword', false);

  const fileRaw = yamlFirst(raw.file, raw.structureFile, raw.structure, imported.file);
  if (yamlDefined(fileRaw)) {
    let file = yamlText(fileRaw, 'file');
    if (file && !path.isAbsolute(file)) file = path.resolve(path.dirname(yamlFile), file);
    out.file = file;
  }

  const atRaw = yamlFirst(raw.at, raw.position, raw.pasteAt, imported.at);
  if (yamlDefined(atRaw)) {
    let values = atRaw;
    if (atRaw && typeof atRaw === 'object' && !Array.isArray(atRaw)) values = [atRaw.x, atRaw.y, atRaw.z];
    if (!Array.isArray(values) || values.length !== 3) throw new Error('YAML 的 at 必须是 [x, y, z]');
    const at = values.map((value) => (yamlDefined(value) && String(value).trim() !== '' ? Number(value) : NaN));
    if (at.some((value) => !Number.isFinite(value))) throw new Error('YAML 的 at 坐标必须是数字');
    out.at = at;
  }

  const signModeRaw = yamlFirst(raw.signMode, raw.sign_mode, imported.signMode);
  if (yamlDefined(signModeRaw)) {
    const value = String(signModeRaw).trim().toLowerCase();
    if (!['skip', 'write', 'verify'].includes(value)) throw new Error('YAML 的 signMode 只能是 skip、write 或 verify');
    out.signMode = value;
  }

  const withTermRaw = yamlFirst(raw.withTerm, raw.with_term, raw.terminal, raw.keepTerminal);
  if (yamlDefined(withTermRaw)) {
    if (typeof withTermRaw === 'boolean') out.withTerm = withTermRaw;
    else if (typeof withTermRaw === 'string' && /^(true|false)$/i.test(withTermRaw.trim())) out.withTerm = /^true$/i.test(withTermRaw.trim());
    else throw new Error('YAML 的 withTerm 必须是 true 或 false');
  }

  if (!Object.keys(out).length) throw new Error('YAML 里没有可用的导入器字段');
  return out;
};

// Numbers stay text: a 19-digit room id does not fit a JavaScript number and would silently become another room.
const YAML_SCHEMA = yaml.FAILSAFE_SCHEMA.extend({ implicit: [yaml.types.null, yaml.types.bool] });

const parseImporterYaml = (text, yamlFile) => {
  const loaded = yaml.load(String(text), { schema: YAML_SCHEMA });
  return normalizeImporterYaml(loaded, yamlFile);
};

const loadImporterYaml = (file) => {
  const config = parseImporterYaml(fs.readFileSync(file, 'utf8'), file);
  if (config.file) {
    if (!fs.existsSync(config.file)) throw new Error(`结构文件不存在：${config.file}`);
    if (!fs.statSync(config.file).isFile()) throw new Error(`结构文件不是普通文件：${config.file}`);
  }
  return { path: file, name: path.basename(file), config };
};

/** The credential blob is encrypted when the OS can do it; otherwise we refuse to store it. */
const saveCredentials = ({ userData, crypto: crypt }, payload) => {
  if (!crypt || !crypt.isAvailable()) throw new Error('这台机器上无法加密存储凭据（safeStorage 不可用）');
  const allowed = ['account', 'password', 'mobile'];
  const clean = {};
  for (const k of allowed) if (typeof payload?.[k] === 'string' && payload[k]) clean[k] = payload[k];
  if (!Object.keys(clean).length) throw new Error('没有可保存的凭据');
  const file = settingsFile(userData);
  const settings = readJson(file) || {};
  // merge: saving the typed phone number must not drop a saved account and password (and the other way round)
  const before = loadCredentials({ userData, crypto: crypt }) || {};
  settings.credentials = crypt.encrypt(JSON.stringify({ ...before, ...clean })).toString('base64');
  settings.savedAt = new Date().toISOString();
  writeJson(file, settings);
  return { saved: true };
};

const loadCredentials = ({ userData, crypto: crypt }) => {
  const settings = readJson(settingsFile(userData));
  if (!settings?.credentials) return null;
  try {
    return JSON.parse(crypt.decrypt(Buffer.from(settings.credentials, 'base64')));
  } catch {
    return null;
  }
};

const clearCredentials = ({ userData }) => {
  const file = settingsFile(userData);
  const settings = readJson(file) || {};
  delete settings.credentials;
  delete settings.savedAt;
  writeJson(file, settings);
  return { saved: false };
};

/** 登录态（uid + token）加密存盘：下次启动直接复用，不必再要密码或验证码。 */
const saveSession = ({ userData, crypto: crypt }, session) => {
  if (!crypt || !crypt.isAvailable()) return { saved: false };
  const payload = {
    uid: String(session.uid),
    token: String(session.token),
    displayName: String(session.displayName || ''),
    // mpay 会话（不是游戏 token）：游戏 token 过期时用它静默续期，不必再走短信
    ...(session.sdkuid ? { sdkuid: String(session.sdkuid) } : {}),
    ...(session.mpayToken ? { mpayToken: String(session.mpayToken) } : {}),
    savedAt: new Date().toISOString(),
  };
  fs.writeFileSync(sessionFile(userData), crypt.encrypt(JSON.stringify(payload)), { mode: 0o600 });
  return { saved: true };
};

const loadSession = ({ userData, crypto: crypt }) => {
  if (!crypt || !crypt.isAvailable()) return null;
  try {
    const raw = fs.readFileSync(sessionFile(userData));
    const s = JSON.parse(crypt.decrypt(raw));
    if (!s?.uid || !s?.token) return null;
    // 一小时以上的 user-token 基本都失效了；但如果还有 mpay 会话，子进程可以静默续期，不能直接丢掉。
    const age = Date.now() - Date.parse(String(s.savedAt || 0));
    if (!Number.isFinite(age) || (age > 60 * 60 * 1000 && !(s.sdkuid && s.mpayToken))) return null;
    return s;
  } catch {
    return null;
  }
};

const clearSession = ({ userData }) => {
  try {
    fs.unlinkSync(sessionFile(userData));
  } catch {
    /* 没有就算了 */
  }
  return { saved: false };
};

/** Secrets that belong to the install (session key, device) are kept encrypted like the credentials; a missing safeStorage means nothing is written. */
const saveBlob = (file, crypt, text) => {
  if (!crypt || !crypt.isAvailable()) throw new Error('这台机器上无法加密存储（safeStorage 不可用）');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, crypt.encrypt(text), { mode: 0o600 });
};
const loadBlob = (file, crypt) => {
  if (!crypt || !crypt.isAvailable()) return null;
  try {
    return crypt.decrypt(fs.readFileSync(file));
  } catch {
    return null;
  }
};

const saveDevice = ({ userData, crypto: crypt }, device) => {
  saveBlob(deviceFile(userData), crypt, JSON.stringify(device));
  return { saved: true };
};
const loadDevice = ({ userData, crypto: crypt }) => {
  const text = loadBlob(deviceFile(userData), crypt);
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
};

/** The session key (PEM). An older plaintext `importer-key.pem` is moved into the encrypted file and deleted. */
const loadKeyPem = ({ userData, crypto: crypt }) => {
  const kept = loadBlob(keyFile(userData), crypt);
  if (kept) return kept;
  try {
    const old = fs.readFileSync(oldKeyFile(userData), 'utf8');
    if (old.includes('PRIVATE KEY') && crypt?.isAvailable()) {
      saveBlob(keyFile(userData), crypt, old);
      fs.unlinkSync(oldKeyFile(userData));
      return old;
    }
  } catch {
    /* 没有旧文件 */
  }
  return null;
};
const saveKeyPem = ({ userData, crypto: crypt }, pem) => {
  saveBlob(keyFile(userData), crypt, pem);
  return { saved: true };
};

/**
 * The private key of the link handshake is not shipped: the user gets it themselves and imports it once. It is kept
 * encrypted and handed to the child through its environment. What can be imported (the key is checked before it is kept):
 *   - a PEM file, or the base64 of the DER (PKCS#1 or PKCS#8);
 *   - a Go source file that holds it as a string constant, such as ncbuilder's `internal/naccount/link.go`
 *     (`const linkServerPriv = "..." + "..."`): the quoted pieces of the constant are joined.
 */
const extractLinkKey = (text) => {
  const raw = String(text || '');
  if (raw.includes('BEGIN')) return raw.trim();
  const goConst = /(?:const|var)\s+\w*[Pp]riv\w*\s*=\s*((?:"[A-Za-z0-9+/=\s]*"\s*(?:\+\s*)?)+)/.exec(raw);
  if (goConst) return [...goConst[1].matchAll(/"([^"]*)"/g)].map((m) => m[1]).join('').replace(/\s+/g, '');
  return raw.replace(/\s+/g, '');
};
const parseLinkKey = (text) => {
  const key = extractLinkKey(text);
  if (key.length < 100) throw new Error('没有在这个文件里找到密钥（太短，或不是 PEM / base64 / 带 linkServerPriv 常量的 Go 源码）');
  const { createPrivateKey } = require('node:crypto');
  try {
    if (key.includes('BEGIN')) return { key, parsed: createPrivateKey(key) };
    const der = Buffer.from(key, 'base64');
    for (const type of ['pkcs1', 'pkcs8']) {
      try {
        return { key, parsed: createPrivateKey({ key: der, format: 'der', type }) };
      } catch {
        /* try the other encoding */
      }
    }
  } catch {
    /* fall through */
  }
  throw new Error('找到的内容不是一把有效的 RSA 私钥');
};
const saveLinkKey = ({ userData, crypto: crypt }, text) => {
  const { key, parsed } = parseLinkKey(text);
  if (parsed.asymmetricKeyType !== 'rsa') throw new Error('密钥不是 RSA 密钥');
  saveBlob(linkKeyFile(userData), crypt, key);
  return { saved: true };
};
const loadLinkKey = ({ userData, crypto: crypt }) => loadBlob(linkKeyFile(userData), crypt);

const riskRemainingMs = ({ userData }, now = Date.now()) => {
  try {
    return Math.max(0, RISK_COOLDOWN_MS() - (now - fs.statSync(riskFile(userData)).mtimeMs));
  } catch {
    return 0;
  }
};
const clearRisk = ({ userData }) => {
  fs.rmSync(riskFile(userData), { force: true });
  return { riskRemainingMs: 0 };
};

/** 面板默认关闭；打开前要接受风险说明，说明改过（版本号变了）要重新接受。 */
const settingsOf = (ctx) => readJson(settingsFile(ctx.userData)) || {};
const setEnabled = (ctx, enabled) => {
  const settings = settingsOf(ctx);
  settings.enabled = Boolean(enabled);
  writeJson(settingsFile(ctx.userData), settings);
  return { enabled: settings.enabled };
};
const acceptConsent = (ctx) => {
  const settings = settingsOf(ctx);
  settings.consent = { version: CONSENT_VERSION, at: new Date().toISOString() };
  writeJson(settingsFile(ctx.userData), settings);
  return { consented: true };
};
const hasConsent = (ctx) => settingsOf(ctx).consent?.version === CONSENT_VERSION;
const requireConsent = (ctx) => {
  if (!hasConsent(ctx)) throw new Error('还没有接受风险说明（在导入面板里阅读并确认后才能使用）');
};

const status = (ctx) => {
  const { appRoot, userData, crypto: crypt } = ctx;
  const cli = cliPath(appRoot);
  const creds = crypt?.isAvailable() ? loadCredentials({ userData, crypto: crypt }) : null;
  const session = loadSession({ userData, crypto: crypt });
  return {
    cli,
    cliExists: fs.existsSync(cli),
    canEncrypt: Boolean(crypt?.isAvailable()),
    credentials: creds ? { account: creds.account || '', mobile: creds.mobile || '', hasPassword: Boolean(creds.password) } : null,
    // 有 session 就表示"已经登录过"，界面不必再要密码/验证码
    session: session ? { uid: session.uid, displayName: session.displayName, savedAt: session.savedAt } : null,
    keyReady: fs.existsSync(keyFile(userData)) || fs.existsSync(oldKeyFile(userData)),
    deviceReady: fs.existsSync(deviceFile(userData)),
    linkKeyReady: fs.existsSync(linkKeyFile(userData)),
    enabled: Boolean(settingsOf(ctx).enabled),
    consented: hasConsent(ctx),
    consentVersion: CONSENT_VERSION,
    riskRemainingMs: riskRemainingMs(ctx),
  };
};

/**
 * Runs one import. `onEvent` receives every JSON line the child writes; the child reads its
 * config from stdin, so the password never shows up in the process list.
 */
const run = ({ appRoot, userData, crypto: crypt, env, execPath, onEvent, onExit, command = 'gui' }) => {
  const cli = cliPath(appRoot);
  if (!fs.existsSync(cli)) throw new Error(`导入器还没构建：${cli}（先跑 npm run importer:build）`);
  const child = spawn(execPath, [cli, command], {
    // Electron's own binary can act as plain node, which keeps the app self-contained.
    env: { ...env, ELECTRON_RUN_AS_NODE: '1', NC_STATE_DIR: userData, ...(loadLinkKey({ userData, crypto: crypt }) ? { NC_LINK_PRIVATE_KEY: loadLinkKey({ userData, crypto: crypt }) } : {}) },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let buffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      try {
        onEvent(JSON.parse(line));
      } catch {
        onEvent({ type: 'log', level: 'info', message: line.slice(0, 500) });
      }
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    for (const line of String(chunk).split('\n')) if (line.trim()) onEvent({ type: 'log', level: 'info', message: line.trim().slice(0, 500) });
  });
  child.on('error', (err) => onEvent({ type: 'error', kind: 'internal', message: err.message }));
  child.on('close', (code) => {
    if (buffer.trim()) {
      try {
        onEvent(JSON.parse(buffer));
      } catch {
        onEvent({ type: 'log', level: 'info', message: buffer.trim().slice(0, 500) });
      }
    }
    onExit(code);
  });
  return child;
};

/**
 * The config the child expects.
 * `server.number` is the 8-digit rental code players see; `server.id` is the internal server_id
 * (optional — the child looks it up when it is missing). `password` is the rental server password.
 * `at` is the world position the structure is pasted at.
 */
const buildConfig = ({ key, device, login, serverNumber, serverId, serverPassword, roomId, roomPassword, file, at, signMode, displayName, terminal }) => ({
  login,
  server: roomId !== undefined ? {
    kind: 'lobby',
    roomId,
    ...(roomPassword ? { password: String(roomPassword) } : {}),
  } : {
    number: String(serverNumber),
    ...(serverId ? { id: String(serverId) } : {}),
    ...(serverPassword ? { password: String(serverPassword) } : {}),
  },
  ...(file ? { import: { file, at, ...(signMode !== undefined ? { signMode } : {}) } } : {}),
  ...(terminal ? { terminal: true } : {}),
  ...(key ? { key } : {}),
  ...(device ? { device } : {}),
  ...(displayName ? { displayName } : {}),
});

/** Why a preview ended without a plan. `lines` is what the child printed last: V8 says there when it ran out of memory. */
const previewFailure = (lines) => lines.some((l) => /heap out of memory|Allocation failed/i.test(l))
  ? '结构太大，检查时内存不够。请把结构拆成几个较小的文件，再分别导入'
  : `检查中途退出，没有结果${lines.length ? `：${lines[lines.length - 1]}` : ''}`;

/** 跑一个短命的子命令（目前只有 `sms`），事件同样按 JSON 行回。 */
const runCommand = (options) => run({ ...options, command: options.command || 'sms' });

module.exports = { cliPath, keyFile, extractLinkKey, saveLinkKey, loadLinkKey, saveDevice, loadDevice, loadKeyPem, saveKeyPem, riskRemainingMs, clearRisk, setEnabled, acceptConsent, hasConsent, requireConsent, CONSENT_VERSION, status, saveCredentials, loadCredentials, clearCredentials, saveSession, loadSession, clearSession, run, runCommand, previewFailure, buildConfig, normalizeImporterYaml, parseImporterYaml, loadImporterYaml };
