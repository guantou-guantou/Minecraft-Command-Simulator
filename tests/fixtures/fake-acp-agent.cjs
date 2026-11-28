'use strict';
// A scripted ACP agent for the tests. Behaviour is chosen by words in the prompt text.
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify(o) + '\n');
let nextId = 1000;
const waiting = new Map();
const ask = (method, params) => new Promise((resolve) => { const id = nextId++; waiting.set(id, resolve); send({ jsonrpc: '2.0', id, method, params }); });
const text = (t) => ({ type: 'text', text: t });
let cancelled = false;
let caps = {};
let sessionCwd = '';
const scriptPath = () => process.env.FAKE_PATH || require('node:path').join(sessionCwd, 'Untitled-1.mcsim');

async function prompt(msg) {
  const sid = msg.params.sessionId;
  const said = String(msg.params.prompt[0].text || '').split('\n\n').pop();
  const update = (u) => send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: u } });
  cancelled = false;
  if (/crash/.test(said)) process.exit(3);
  if (/garbage/.test(said)) process.stdout.write('this is not json\n');
  if (/thought/.test(said)) update({ sessionUpdate: 'agent_thought_chunk', content: text('thinking...') });
  if (/slow/.test(said)) {
    update({ sessionUpdate: 'agent_message_chunk', content: text('start ') });
    for (let i = 0; i < 100 && !cancelled; i++) await new Promise((r) => setTimeout(r, 20));
    return send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: cancelled ? 'cancelled' : 'end_turn' } });
  }
  if (/read/.test(said)) {
    update({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Read script', kind: 'read', status: 'pending' });
    const r = await ask('fs/read_text_file', { sessionId: sid, path: scriptPath(), line: 1, limit: 2 });
    update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: r.error ? 'failed' : 'completed', content: [{ type: 'content', content: text(r.error ? r.error.message : r.result.content) }] });
    update({ sessionUpdate: 'agent_message_chunk', content: text(r.error ? 'read denied' : 'read ' + JSON.stringify(r.result.content)) });
  }
  if (/other/.test(said)) {
    const r = await ask('fs/read_text_file', { sessionId: sid, path: '/etc/other.txt' });
    update({ sessionUpdate: 'agent_message_chunk', content: text(r.error ? 'other denied' : 'other read') });
  }
  if (/perm/.test(said)) {
    update({ sessionUpdate: 'tool_call', toolCallId: 't2', title: 'Do a thing', kind: 'execute', status: 'pending' });
    const r = await ask('session/request_permission', { sessionId: sid, toolCall: { toolCallId: 't2' }, options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }] });
    const o = r.result && r.result.outcome;
    update({ sessionUpdate: 'agent_message_chunk', content: text('permission ' + (o ? o.outcome + ':' + (o.optionId || '') : 'error')) });
  }
  if (/write/.test(said)) {
    const r = await ask('fs/write_text_file', { sessionId: sid, path: scriptPath(), content: '/say written\n' });
    update({ sessionUpdate: 'agent_message_chunk', content: text(r.error ? 'write rejected: ' + r.error.message : 'write ok') });
  }
  if (/terminal/.test(said)) {
    const r = await ask('terminal/create', { sessionId: sid, command: 'echo', args: ['hi'] });
    update({ sessionUpdate: 'agent_message_chunk', content: text(r.error ? 'terminal refused ' + r.error.code : 'terminal ok') });
  }
  if (/envcheck/.test(said)) update({ sessionUpdate: 'agent_message_chunk', content: text('env=' + process.env.FAKE_SECRET + ' run_as_node=' + process.env.ELECTRON_RUN_AS_NODE) });
  if (/stream/.test(said)) for (const p of ['Hel', 'lo ', 'world']) update({ sessionUpdate: 'agent_message_chunk', content: text(p) });
  if (/plan/.test(said)) update({ sessionUpdate: 'plan', entries: [{ content: 'step one', priority: 'high', status: 'pending' }] });
  send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
}

rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === undefined && waiting.has(msg.id)) { waiting.get(msg.id)(msg); waiting.delete(msg.id); return; }
  if (msg.method === 'initialize') {
    caps = msg.params.clientCapabilities || {};
    return send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: { promptCapabilities: { embeddedContext: true } }, agentInfo: { name: 'fake', version: '0' }, authMethods: process.env.FAKE_AUTH ? [{ id: 'key', name: 'API key' }] : [] , _caps: caps } });
  }
  if (msg.method === 'authenticate') return send({ jsonrpc: '2.0', id: msg.id, result: {} });
  if (msg.method === 'session/new') {
    if (process.env.FAKE_AUTH && !global.authed) { global.authed = true; return send({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'Authentication required' } }); }
    sessionCwd = msg.params.cwd;
    return send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess_1', _cwd: msg.params.cwd } });
  }
  if (msg.method === 'session/prompt') return void prompt(msg);
  if (msg.method === 'session/cancel') { cancelled = true; return; }
  if (msg.id !== undefined) send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } });
});