import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { AcpClient, RpcError, sliceLines, startSession, type ClientHandlers, type Msg, type Transport } from '../src/acp/client.ts';

const proc = createRequire(import.meta.url)('../electron/acp-process.cjs') as {
  startAgent(o: { command: string; args?: string[]; cwd?: string; env?: Record<string, string> }, h: { onMessage(m: Msg): void; onLog?(t: string): void; onExit(e: { code: number | null; signal: string | null; error?: string }): void }): { send(m: Msg): void; kill(): void };
  splitArgs(s: string): string[];
  spawnPlan(c: string, a: string[], platform?: string): { file: string; args: string[]; verbatim: boolean };
};
const FAKE = path.resolve('tests/fixtures/fake-acp-agent.cjs');
const FILE = path.resolve('script.mcsim');

function connect(overrides: Partial<ClientHandlers> = {}, env: Record<string, string> = {}, command = process.execPath, args = [FAKE]) {
  const log: { updates: Msg[]; logs: string[]; closed: string[] } = { updates: [], logs: [], closed: [] };
  let onMsg: (m: Msg) => void = () => {};
  let onClose: (r: string) => void = () => {};
  const agent = proc.startAgent({ command, args, env: { FAKE_PATH: FILE, ...env } }, {
    onMessage: (m) => onMsg(m),
    onLog: (t) => log.logs.push(t),
    onExit: (e) => onClose(e.error ?? `The agent stopped (exit code ${e.code})`),
  });
  const transport: Transport = { send: (m) => agent.send(m), onMessage: (cb) => (onMsg = cb), onClose: (cb) => (onClose = cb), close: () => agent.kill() };
  const handlers: ClientHandlers = {
    update: (_s, u) => log.updates.push(u),
    permission: async () => ({ optionId: 'yes' }),
    readText: async () => { throw new Error('denied'); },
    writeText: async () => { throw new Error('denied'); },
    log: (t) => log.logs.push(t),
    closed: (r) => log.closed.push(r),
    ...overrides,
  };
  return { client: new AcpClient(transport, handlers), log };
}
const messageText = (updates: Msg[]) => updates.filter((u) => u.sessionUpdate === 'agent_message_chunk').map((u) => u.content.text).join('');
const open = async (c: AcpClient) => (await startSession(c, path.resolve('.'))).sessionId;
const prompt = (c: AcpClient, sid: string, text: string) => c.prompt(sid, [{ type: 'text', text }]);

test('initialize, a session and a streamed answer', async () => {
  const { client, log } = connect();
  const { info, sessionId } = await startSession(client, path.resolve('.'));
  assert.deepEqual([info.name, info.embeddedContext, info.authMethods.length, sessionId], ['fake', true, 0, 'sess_1']);
  assert.equal(await prompt(client, sessionId, 'stream thought plan'), 'end_turn');
  assert.equal(messageText(log.updates), 'Hello world');
  assert.ok(log.updates.some((u) => u.sessionUpdate === 'agent_thought_chunk'));
  assert.ok(log.updates.some((u) => u.sessionUpdate === 'plan'));
  client.dispose();
});

test('permission requests are answered with the choice, or as cancelled', async () => {
  let answer: { optionId: string } | 'cancelled' = { optionId: 'yes' };
  const { client, log } = connect({ permission: async (r) => (assert.equal(r.options.length, 2), answer) });
  const sid = await open(client);
  await prompt(client, sid, 'perm');
  answer = 'cancelled';
  await prompt(client, sid, 'perm');
  assert.deepEqual(log.updates.filter((u) => u.sessionUpdate === 'agent_message_chunk').map((u) => u.content.text), ['permission selected:yes', 'permission cancelled:']);
  client.dispose();
});

test('the agent reads the open script and is refused anything else; the line window is applied', async () => {
  const { client, log } = connect({
    readText: async (p, line, limit) => {
      if (p !== FILE) throw new Error('Only the open script can be read');
      return sliceLines('one\ntwo\nthree\n', line, limit);
    },
  });
  const sid = await open(client);
  await prompt(client, sid, 'read other');
  assert.deepEqual(log.updates.filter((u) => u.sessionUpdate === 'agent_message_chunk').map((u) => u.content.text), ['read "one\\ntwo"', 'other denied']);
  assert.equal(log.updates.find((u) => u.sessionUpdate === 'tool_call_update')?.status, 'completed');
  client.dispose();
});

test('a write is taken over, or refused with the reason', async () => {
  const taken: string[] = [];
  const a = connect({ writeText: async (p, c) => void taken.push(p + '=' + c) });
  await prompt(a.client, await open(a.client), 'write');
  assert.equal(messageText(a.log.updates), 'write ok');
  assert.deepEqual(taken, [FILE + '=/say written\n']);
  a.client.dispose();
  const b = connect({ writeText: async () => { throw new RpcError('The user rejected the change', -32000); } });
  await prompt(b.client, await open(b.client), 'write');
  assert.equal(messageText(b.log.updates), 'write rejected: The user rejected the change');
  b.client.dispose();
});

test('terminals are not offered and unknown requests are answered with method not found', async () => {
  const { client, log } = connect();
  await prompt(client, await open(client), 'terminal');
  assert.equal(messageText(log.updates), 'terminal refused -32601');
  client.dispose();
});

test('cancelling ends the turn with the stop reason cancelled', async () => {
  const { client } = connect();
  const sid = await open(client);
  const turn = prompt(client, sid, 'slow');
  await new Promise((r) => setTimeout(r, 150));
  client.cancel(sid);
  assert.equal(await turn, 'cancelled');
  client.dispose();
});

test('an agent that dies fails the turn and reports why; unreadable output is only logged', async () => {
  const { client, log } = connect();
  const sid = await open(client);
  await prompt(client, sid, 'garbage');
  assert.ok(log.logs.some((l) => /not a protocol message/.test(l)));
  await assert.rejects(prompt(client, sid, 'crash'), /exit code 3/);
  assert.equal(log.closed.length, 1);
  await assert.rejects(prompt(client, sid, 'stream'), /exit code 3/);
});

test('a missing command is reported by name', async () => {
  const { client } = connect({}, {}, 'no-such-agent-command-xyz', []);
  await assert.rejects(client.initialize(), /Cannot find the command "no-such-agent-command-xyz"/);
});

test('a login is tried once when the agent asks for it', async () => {
  const { client } = connect({}, { FAKE_AUTH: '1' });
  const { sessionId, info } = await startSession(client, path.resolve('.'));
  assert.equal(sessionId, 'sess_1');
  assert.equal(info.authMethods[0].id, 'key');
  client.dispose();
});

test('sliceLines, splitArgs and the Windows plan for .cmd files', () => {
  assert.equal(sliceLines('a\nb\nc\n', 2, 1), 'b');
  assert.equal(sliceLines('a\nb\nc\n', 2), 'b\nc\n');
  assert.equal(sliceLines('a\nb\nc', 1, 2), 'a\nb');
  assert.equal(sliceLines('a\nb', undefined, undefined), 'a\nb');
  assert.deepEqual(proc.splitArgs('--acp --model "big one" \'x y\' z'), ['--acp', '--model', 'big one', 'x y', 'z']);
  assert.deepEqual(proc.splitArgs(''), []);
  assert.deepEqual(proc.spawnPlan('devin', ['acp'], 'win32'), { file: 'devin', args: ['acp'], verbatim: false });
  const plan = proc.spawnPlan('npx.cmd', ['-y', 'some pkg'], 'win32');
  assert.equal(plan.file, 'cmd.exe');
  assert.deepEqual(plan.args, ['/d', '/s', '/c', '"npx.cmd -y "some pkg""']);
  assert.equal(proc.spawnPlan('agent.cmd', [], 'linux').file, 'agent.cmd');
});

test('an environment variable given to the agent is passed on, but ELECTRON_RUN_AS_NODE is not inherited', async () => {
  const before = process.env.ELECTRON_RUN_AS_NODE;
  process.env.ELECTRON_RUN_AS_NODE = '1';
  try {
    const a = connect({}, { FAKE_SECRET: 'abc' });
    await prompt(a.client, await open(a.client), 'envcheck');
    assert.equal(messageText(a.log.updates), 'env=abc run_as_node=undefined');
    a.client.dispose();
    const b = connect({}, { FAKE_SECRET: 'abc', ELECTRON_RUN_AS_NODE: '1' });
    await prompt(b.client, await open(b.client), 'envcheck');
    assert.equal(messageText(b.log.updates), 'env=abc run_as_node=1');
    b.client.dispose();
  } finally {
    if (before === undefined) delete process.env.ELECTRON_RUN_AS_NODE;
    else process.env.ELECTRON_RUN_AS_NODE = before;
  }
});

test('an agent that quits at once is reported with its exit code and what it printed, even if it quit before the first message', async () => {
  const { client } = connect({}, {}, process.execPath, ['-e', "process.stderr.write('boom: not logged in'); process.exit(2)"]);
  await new Promise((r) => setTimeout(r, 600));
  await assert.rejects(client.initialize(), /exit code 2.*boom: not logged in/);
});
