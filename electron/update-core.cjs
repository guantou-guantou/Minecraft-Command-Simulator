'use strict';

const { createPublicKey, verify } = require('node:crypto');

/**
 * The public keys that may sign an update (base64 of the SPKI form of an Ed25519 key): the one in use and the spare one.
 * Without a key nothing is ever checked or installed. See docs/自动更新计划.md.
 */
const PUBLIC_KEYS = [
  'MCowBQYDK2VwAyEAeeeq8a0Bt8Z3UIXQYVXsvOFWYUbC9qdRhQsoqKx/p5Y=', // in use
  'MCowBQYDK2VwAyEAVIjTRBpdy76qOmmnZaSYiNDZ9L2f/u9znyTrOk2Xs4s=', // spare
];

const REPO = 'guantou-guantou/Minecraft-Command-Simulator';
/** Where updates come from, in the order they are tried. `server` is the folder on our own server, with a slash at the end, or null. */
const SOURCES = {
  server: 'https://mccs.0427.com/updates/',
  releases: `https://github.com/${REPO}/releases`,
  api: `https://api.github.com/repos/${REPO}/releases?per_page=30`,
};

const APP = 'mc-command-sim';
/** Signed together with the text, so that a signature made for anything else is worth nothing here. */
const CONTEXT = 'mccs-update-v1\n';
const MAX_ENVELOPE = 64 * 1024;
const MAX_SETUP = 1024 * 1024 * 1024;

/** [major, minor, patch] of a plain release version, else null: no `v`, no suffix, no leading zeros. */
function parseVersion(text) {
  const m = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/.exec(typeof text === 'string' ? text : '');
  return m && [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** Below 0 when `a` is older than `b`. Both must be release versions. */
function compareVersions(a, b) {
  const x = parseVersion(a), y = parseVersion(b);
  if (!x || !y) throw new Error('Not a release version');
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

const setupName = (version) => `MC.Command.Simulator.Setup.${version}.exe`;

const signedBytes = (manifestText) => Buffer.from(CONTEXT + manifestText, 'utf8');

const publicKey = (base64) => createPublicKey({ key: Buffer.from(base64, 'base64'), format: 'der', type: 'spki' });

/** The parts of a manifest the program uses; throws when one is missing or odd. */
function checkManifest(data) {
  const bad = (what) => new Error(`The update information is not valid (${what})`);
  if (!data || typeof data !== 'object' || data.format !== 1) throw bad('format');
  if (data.app !== APP) throw bad('app');
  if (!parseVersion(data.version)) throw bad('version');
  if (typeof data.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(data.date)) throw bad('date');
  const s = data.setup;
  if (!s || typeof s !== 'object') throw bad('setup');
  if (s.name !== setupName(data.version)) throw bad('file name');
  if (!Number.isSafeInteger(s.size) || s.size <= 0 || s.size > MAX_SETUP) throw bad('size');
  if (typeof s.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(s.sha256)) throw bad('sha256');
  const note = (v) => (typeof v === 'string' ? v.trim().slice(0, 500) : '');
  return {
    version: data.version, date: data.date,
    notes: { zh: note(data.notes?.zh), en: note(data.notes?.en) },
    setup: { name: s.name, size: s.size, sha256: s.sha256 },
  };
}

/** The manifest inside the text of an `update.json`. The signature is checked before anything in the manifest is read. */
function readEnvelope(text, keys) {
  if (typeof text !== 'string' || text.length > MAX_ENVELOPE) throw new Error('The update information is too long');
  let e;
  try {
    e = JSON.parse(text);
  } catch {
    throw new Error('The update information is not JSON');
  }
  if (!e || e.format !== 1 || typeof e.manifest !== 'string' || typeof e.signature !== 'string') throw new Error('The update information is not valid (envelope)');
  const signature = Buffer.from(e.signature, 'base64');
  if (!keys.some((k) => verify(null, signedBytes(e.manifest), publicKey(k), signature))) throw new Error('The signature of the update information is wrong');
  return checkManifest(JSON.parse(e.manifest));
}

/** Which kind of copy is running. `none` never looks for updates; everything that is not surely installed is only told about them. */
function installKind({ platform, packaged, env, execPath, exists }) {
  if (platform !== 'win32' || !packaged) return 'none';
  if (env.PORTABLE_EXECUTABLE_FILE) return 'portable';
  const folder = execPath.replace(/[\\/][^\\/]*$/, '');
  return exists(`${folder}\\Uninstall MC Command Simulator.exe`) ? 'installed' : 'zip';
}

/** The newest desktop release of GitHub's list that carries an `update.json`. The Android releases of the same repository (`Android-v…`) are not ours. */
function newestRelease(list) {
  const found = (Array.isArray(list) ? list : []).flatMap((r) => {
    const version = typeof r?.tag_name === 'string' && r.tag_name.startsWith('v') ? r.tag_name.slice(1) : '';
    const has = Array.isArray(r?.assets) && r.assets.some((a) => a?.name === 'update.json');
    return !r?.draft && !r?.prerelease && has && parseVersion(version) ? [version] : [];
  });
  return found.sort(compareVersions).at(-1) ?? null;
}

const releaseFile = (sources, version, name) => `${sources.releases}/download/v${version}/${name}`;
/** The page a person can download from by hand. */
const releasePage = (sources, version) => `${sources.releases}/tag/v${version}`;

/** The addresses of the installer, best first. They are built here: the manifest never names one. */
const setupUrls = (sources, manifest) => [
  ...(sources.server ? [sources.server + manifest.setup.name] : []),
  releaseFile(sources, manifest.version, manifest.setup.name),
];

/** Silent, starts the program again afterwards. The installer finds the old folder and install mode in the registry. */
const INSTALLER_ARGS = ['--updated', '/S', '--force-run'];

module.exports = {
  PUBLIC_KEYS, SOURCES, APP, INSTALLER_ARGS, MAX_ENVELOPE,
  parseVersion, compareVersions, setupName, signedBytes, checkManifest, readEnvelope, installKind, newestRelease, releaseFile, releasePage, setupUrls,
};
