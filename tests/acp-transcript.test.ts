import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { applyUpdate, emptyTurn } from '../src/acp/transcript.ts';
import { parseChat, serializeChat } from '../src/ai/messages.ts';

const { findOnPath, mergePath, parseRegValue } = createRequire(import.meta.url)('../electron/acp-process.cjs') as { findOnPath(c: string, env: Record<string, string>, exists: (p: string) => boolean, platform: string): string | null; mergePath(p: string, reg: string[], env?: Record<string, string>): string; parseRegValue(o: string): string };

test('updates build up a turn: text, thought, tool calls merged by id, and the plan', () => {
  const updates = [
    { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'hmm ' } },
    { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'ok' } },
    { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hello ' } },
    { sessionUpdate: 'tool_call', toolCallId: 'a', title: 'Read file', kind: 'read', status: 'pending' },
    { sessionUpdate: 'tool_call_update', toolCallId: 'a', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'found it' } }] },
    { sessionUpdate: 'tool_call_update', toolCallId: 'missing', status: 'completed' },
    { sessionUpdate: 'tool_call', toolCallId: 'b', title: 'Edit', kind: 'edit', status: 'in_progress', content: [{ type: 'diff', path: '/x/s.mcsim', newText: '' }] },
    { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'world' } },
    { sessionUpdate: 'agent_message_chunk', content: { type: 'image', data: '...' } },
    { sessionUpdate: 'plan', entries: [{ content: 'one', priority: 'high', status: 'pending' }] },
    { sessionUpdate: 'something_new' },
  ];
  const turn = updates.reduce(applyUpdate, emptyTurn());
  assert.equal(turn.text, 'Hello world[image]');
  assert.equal(turn.thought, 'hmm ok');
  assert.deepEqual(turn.tools, [
    { id: 'a', title: 'Read file', kind: 'read', status: 'completed', detail: 'found it' },
    { id: 'b', title: 'Edit', kind: 'edit', status: 'in_progress', detail: 'edit /x/s.mcsim' },
  ]);
  assert.deepEqual(turn.plan, [{ content: 'one', status: 'pending', priority: 'high' }]);
  assert.equal(emptyTurn().text, '');
});

test('thought and tool cards survive saving a conversation', () => {
  const messages = [{ role: 'assistant' as const, content: 'done', thought: 'thinking', tools: [{ id: 't', title: 'Read', kind: 'read', status: 'completed', detail: 'x' }] }];
  assert.deepEqual(parseChat(serializeChat(messages)), messages);
  assert.deepEqual(parseChat('{"version":1,"messages":[{"role":"assistant","content":"x","tools":[{"id":1}]}]}'), [{ role: 'assistant', content: 'x' }]);
});

test('on Windows a bare command is looked up on PATH with the usual extensions', () => {
  const files = new Set(['C:\\bin\\npx.cmd', 'C:\\bin\\devin.exe', 'D:\\tools\\a.bat']);
  const env = { PATH: 'C:\\x;C:\\bin;D:\\tools', PATHEXT: '.COM;.EXE;.BAT;.CMD' };
  const exists = (p: string) => files.has(p);
  assert.equal(findOnPath('npx', env, exists, 'win32'), 'C:\\bin\\npx.cmd');
  assert.equal(findOnPath('devin', env, exists, 'win32'), 'C:\\bin\\devin.exe');
  assert.equal(findOnPath('a.bat', env, exists, 'win32'), 'D:\\tools\\a.bat');
  assert.equal(findOnPath('nothing', env, exists, 'win32'), null);
  assert.equal(findOnPath('whatever', env, exists, 'linux'), 'whatever');
});

test('the PATH of an agent gets the registry folders this process was started without', () => {
  const env = { USERPROFILE: 'C:\\Users\\u' };
  assert.equal(mergePath('C:\\a;C:\\b\\', ['%USERPROFILE%\\.npm-global;"C:\\b";C:\\c', 'C:\\A'], env), 'C:\\a;C:\\b\\;C:\\Users\\u\\.npm-global;C:\\c');
  assert.equal(mergePath('', [], env), '');
  assert.equal(parseRegValue('\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_EXPAND_SZ    C:\\x;%USERPROFILE%\\y\r\n'), 'C:\\x;%USERPROFILE%\\y');
  assert.equal(parseRegValue('ERROR: The system was unable to find the specified registry key or value.'), '');
  const exists = (p: string) => p === 'C:\\q\\tool.cmd';
  assert.equal(findOnPath('tool', { PATH: '"C:\\q";C:\\z' }, exists, 'win32'), 'C:\\q\\tool.cmd');
});
