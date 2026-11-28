import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { AcpClient, startSession, type ClientHandlers, type Msg, type Transport } from '../src/acp/client.ts';
import { currentName, matchCommands, parseCommands, parseConfigOptions, parseUsage, tokens } from '../src/acp/config.ts';

const proc = createRequire(import.meta.url)('../electron/acp-process.cjs') as {
  startAgent(o: { command: string; args?: string[]; cwd?: string; env?: Record<string, string> }, h: { onMessage(m: Msg): void; onLog?(t: string): void; onExit(e: { code: number | null; signal: string | null; error?: string }): void }): { send(m: Msg): void; kill(): void };
};

function connect() {
  const updates: Msg[] = [];
  let onMsg: (m: Msg) => void = () => {};
  let onClose: (r: string) => void = () => {};
  const agent = proc.startAgent({ command: process.execPath, args: [path.resolve('tests/fixtures/fake-acp-agent.cjs')] }, { onMessage: (m) => onMsg(m), onExit: (e) => onClose(e.error ?? 'exit') });
  const transport: Transport = { send: (m) => agent.send(m), onMessage: (cb) => (onMsg = cb), onClose: (cb) => (onClose = cb), close: () => agent.kill() };
  const handlers: ClientHandlers = { update: (_s, u) => updates.push(u), permission: async () => 'cancelled', readText: async () => '', writeText: async () => {}, closed: () => {} };
  return { client: new AcpClient(transport, handlers), updates };
}

test('the options of a session are read, ordered, changed and reported again by the agent', async () => {
  const { client, updates } = connect();
  const { sessionId, configOptions } = await startSession(client, path.resolve('.'));
  const opts = parseConfigOptions(configOptions);
  assert.deepEqual(opts.map((o) => o.id), ['model', 'effort', 'mode', 'brave']);
  assert.equal(opts.find((o) => o.id === 'brave')?.type, 'boolean');
  assert.equal(currentName(opts[0]), 'Fast model');
  const after = parseConfigOptions(await client.setConfigOption(sessionId, 'effort', 'high'));
  assert.equal(after.find((o) => o.id === 'effort')?.currentValue, 'high');
  const braver = parseConfigOptions(await client.setConfigOption(sessionId, 'brave', true));
  assert.equal(braver.find((o) => o.id === 'brave')?.currentValue, true);
  await assert.rejects(client.setConfigOption(sessionId, 'nope', 'x'), /Unknown option/);
  await client.prompt(sessionId, [{ type: 'text', text: 'cfgupdate' }]);
  const upd = updates.find((u) => u.sessionUpdate === 'config_option_update');
  assert.equal(parseConfigOptions(upd?.configOptions).find((o) => o.id === 'model')?.currentValue, 'smart');
  client.dispose();
});

test('usage and the command list arrive as updates', async () => {
  const { client, updates } = connect();
  const { sessionId } = await startSession(client, path.resolve('.'));
  await client.prompt(sessionId, [{ type: 'text', text: 'hi' }]);
  await client.prompt(sessionId, [{ type: 'text', text: 'hi' }]);
  const usage = updates.filter((u) => u.sessionUpdate === 'usage_update').map(parseUsage);
  assert.deepEqual(usage.map((u) => [u?.used, u?.size, u?.cost?.currency]), [[1000, 200000, 'USD'], [2000, 200000, 'USD']]);
  const commands = parseCommands(updates.find((u) => u.sessionUpdate === 'available_commands_update')?.availableCommands);
  assert.deepEqual(commands.map((c) => [c.name, c.hint ?? '']), [['plan', 'what to plan'], ['test', '']]);
  client.dispose();
});

test('options are read leniently: groups, unknown types, missing fields, order by category', () => {
  const raw = [
    { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'a', options: [{ value: 'a', name: 'A' }] },
    { id: 'size', name: 'Size', category: 'model_config', type: 'select', currentValue: '1m', options: [{ value: '1m', name: '1M' }] },
    { id: 'x', type: 'slider', currentValue: 1 },
    { id: 'model', category: 'model', type: 'select', currentValue: 'g1', options: [{ group: 'g', name: 'Group', options: [{ value: 'g1', name: 'One', description: 'first' }] }] },
    { name: 'no id' },
    { id: 'empty', type: 'select', currentValue: '', options: [] },
  ];
  const o = parseConfigOptions(raw);
  assert.deepEqual(o.map((x) => x.id), ['model', 'size', 'mode', 'empty']);
  assert.deepEqual(o[0].groups, [{ name: 'Group', options: [{ value: 'g1', name: 'One', description: 'first' }] }]);
  assert.equal(o[0].name, 'model');
  assert.deepEqual(parseConfigOptions(undefined), []);
});

test('usage numbers, command completion and token formatting', () => {
  assert.equal(parseUsage({ used: 5, size: 0 }), null);
  assert.equal(parseUsage({ used: 'x', size: 10 }), null);
  assert.deepEqual(parseUsage({ used: 5, size: 10, cost: { amount: 1, currency: 'credits' } }), { used: 5, size: 10, cost: { amount: 1, currency: 'credits' } });
  assert.deepEqual(parseUsage({ used: 5, size: 10, cost: { amount: 'a' } }), { used: 5, size: 10 });
  const cmds = [{ name: 'plan', description: 'p' }, { name: 'Pull', description: '' }, { name: 'test', description: 't' }];
  assert.deepEqual(matchCommands('/p', cmds).map((c) => c.name), ['plan', 'Pull']);
  assert.deepEqual(matchCommands('/', cmds).length, 3);
  assert.deepEqual(matchCommands('/plan now', cmds), []);
  assert.deepEqual(matchCommands('plan', cmds), []);
  assert.deepEqual([tokens(950), tokens(53000), tokens(200000), tokens(1200000)], ['950', '53k', '200k', '1.2M']);
});