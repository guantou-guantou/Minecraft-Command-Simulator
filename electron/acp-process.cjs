'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');

const MAX_LINE = 32 * 1024 * 1024;

/** Splits a command line into words; double or single quotes keep spaces together. */
function splitArgs(text) {
  const out = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(String(text || '')))) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

const quote = (a) => (/[\s"&|<>^()%!]/.test(a) || a === '' ? `"${a.replace(/"/g, '\\"')}"` : a);

/** How to start `command` on this platform: .cmd and .bat files (npx, npm and the like) need cmd.exe. */
function spawnPlan(command, args, platform = process.platform) {
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(command)) {
    return { file: 'cmd.exe', args: ['/d', '/s', '/c', `"${[command, ...args].map(quote).join(' ')}"`], verbatim: true };
  }
  return { file: command, args, verbatim: false };
}

/** The value of a registry variable from `reg query` output, or '' when there is none. */
function parseRegValue(output) {
  const m = /\bPath\s+REG_(?:EXPAND_)?SZ\s+(.*)$/im.exec(String(output));
  return m ? m[1].trim() : '';
}

/** Expands %NAME% the way Windows does, using `env` (case-insensitive). */
function expandVars(text, env) {
  const lower = Object.fromEntries(Object.entries(env).map(([k, v]) => [k.toLowerCase(), v]));
  return text.replace(/%([^%]+)%/g, (all, name) => lower[name.toLowerCase()] ?? all);
}

/**
 * The PATH a program started now would get: the one this process has, plus the folders of the current user and machine PATH in the registry
 * that it lacks. A program that was started before an installer added its folder (an npm global folder, say) keeps the old PATH otherwise.
 */
function mergePath(processPath, registryPaths, env = process.env) {
  const seen = new Set();
  const out = [];
  for (const raw of [processPath, ...registryPaths].flatMap((p) => String(p || '').split(';'))) {
    const dir = expandVars(raw.trim().replace(/^"(.*)"$/, '$1'), env);
    if (!dir) continue;
    const key = dir.replace(/[\\/]+$/, '').toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(dir);
  }
  return out.join(';');
}

function readRegistryPaths() {
  const read = (key) => {
    try {
      return parseRegValue(execFileSync('reg', ['query', key, '/v', 'Path'], { encoding: 'utf8', windowsHide: true, timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }));
    } catch {
      return '';
    }
  };
  return [read('HKCU\\Environment'), read('HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment')];
}
/** On Windows a bare command like `npx` is a .cmd file somewhere on PATH; finds it the way cmd.exe would. Returns null when there is none. */
function findOnPath(command, env = process.env, exists = fs.existsSync, platform = process.platform) {
  if (platform !== 'win32') return command;
  const exts = (env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  const hasExt = /\.[A-Za-z0-9]+$/.test(command);
  const dirs = /[\\/]/.test(command) ? [''] : (env.PATH || env.Path || '').split(';').map((d) => d.trim().replace(/^"(.*)"$/, '$1')).filter(Boolean);
  for (const dir of dirs) {
    const base = dir ? path.win32.join(dir, command) : command;
    for (const candidate of hasExt ? [base] : exts.map((e) => base + e.toLowerCase())) if (exists(candidate)) return candidate;
  }
  return null;
}

/**
 * Starts an agent and talks to it in the ACP stdio framing: one JSON message per line on stdin and stdout.
 * `handlers`: onMessage(obj), onLog(text) for stderr and unreadable output, onExit({ code, signal, error }).
 * Returns { send(obj), kill(), pid }.
 */
function startAgent({ command, args = [], cwd, env = {} }, handlers) {
  if (!command || typeof command !== 'string') throw new Error('The agent command is empty');
  const inherited = { ...process.env };
  delete inherited.ELECTRON_RUN_AS_NODE;
  const childEnv = { ...inherited, ...env };
  if (process.platform === 'win32') {
    const key = Object.keys(childEnv).find((k) => k.toLowerCase() === 'path') ?? 'Path';
    childEnv[key] = mergePath(childEnv[key], readRegistryPaths(), childEnv);
  }
  let child = null;
  let exited = false;
  let buffer = '';
  let why = '';
  const tail = [];
  const note = (text) => {
    for (const l of String(text).split(/\r?\n/)) if (l.trim()) tail.push(l.trim().slice(0, 300));
    while (tail.length > 20) tail.shift();
  };
  const describe = (e) => {
    const base = e.error ?? (e.signal ? `The agent was stopped (${e.signal})` : `The agent stopped (exit code ${e.code})`);
    return tail.length ? `${base}: ${tail.slice(-4).join(' | ')}` : base;
  };

  const resolved = findOnPath(command, childEnv);
  if (!resolved) {
    const error = `Cannot find the command "${command}"`;
    queueMicrotask(() => handlers.onExit({ code: null, signal: null, error }));
    return { pid: undefined, send() { throw new Error(error); }, kill() {} };
  }

  const launch = (cmd) => {
    const plan = spawnPlan(cmd, args);
    const c = spawn(plan.file, plan.args, { cwd, env: childEnv, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, windowsVerbatimArguments: plan.verbatim });
    c.stdout.setEncoding('utf8');
    c.stderr.setEncoding('utf8');
    c.stdout.on('data', (chunk) => {
      buffer += chunk;
      let i;
      while ((i = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, i).trim();
        buffer = buffer.slice(i + 1);
        if (!line) continue;
        try {
          handlers.onMessage(JSON.parse(line));
        } catch {
          note(line);
          handlers.onLog?.(`(not a protocol message) ${line.slice(0, 300)}`);
        }
      }
      if (buffer.length > MAX_LINE) {
        buffer = '';
        handlers.onLog?.('A message from the agent was too long and was dropped');
      }
    });
    c.stderr.on('data', (t) => {
      note(t);
      handlers.onLog?.(t);
    });
    c.stdin.on('error', () => {});
    c.on('error', (e) => {
      if (exited) return;
      exited = true;
      why = describe({ error: e.code === 'ENOENT' ? `Cannot find the command "${command}"` : e.message });
      handlers.onExit({ code: null, signal: null, error: why });
    });
    c.on('close', (code, signal) => {
      if (exited || c !== child) return;
      exited = true;
      why = describe({ code, signal });
      handlers.onExit({ code, signal, error: why });
    });
    return c;
  };
  child = launch(resolved);

  return {
    get pid() {
      return child?.pid;
    },
    send(obj) {
      if (exited || !child?.stdin.writable) throw new Error(why || 'The agent is not running');
      child.stdin.write(`${JSON.stringify(obj)}\n`);
    },
    kill() {
      if (exited) return;
      try {
        child.stdin.end();
      } catch {
        // already closed
      }
      if (process.platform === 'win32' && child.pid) {
        spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true }).on('error', () => child.kill());
      } else child.kill();
    },
  };
}

module.exports = { startAgent, splitArgs, spawnPlan, findOnPath, mergePath, parseRegValue };