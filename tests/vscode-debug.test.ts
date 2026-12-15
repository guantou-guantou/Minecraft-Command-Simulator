import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DebugSession } from '../vscode/src/debug.ts';

const SRC = [
  'A = ent(type=player, pos=(0.5, 4.0, 0.5), name=A)',
  '/scoreboard objectives add n dummy',
  'chain a at (0, 0, 0):',
  '    /say one',
  '    /execute as @a \\',
  '        run say two',
  '    /say three',
  '',
].join('\n');

function start(src = SRC, launch: Record<string, unknown> = {}) {
  const msgs: any[] = [];
  const s = new DebugSession((m) => msgs.push(m), () => {}, () => src);
  let seq = 1;
  const req = (command: string, args: Record<string, unknown> = {}) => {
    const before = msgs.length;
    s.handle({ seq: seq++, type: 'request', command, arguments: args });
    return msgs.slice(before);
  };
  const response = (out: any[]) => out.find((m) => m.type === 'response');
  const events = (out: any[], name: string) => out.filter((m) => m.type === 'event' && m.event === name);
  const log = () => msgs.filter((m) => m.event === 'output').map((m) => m.body.output.trimEnd());
  req('initialize');
  const l = req('launch', { program: '/p/s.mcsim', ...launch });
  return { req, response, events, log, msgs, launch: l };
}

const frameLine = (req: ReturnType<typeof start>['req'], response: ReturnType<typeof start>['response']) => response(req('stackTrace', { threadId: 1 })).body.stackFrames[0]?.line;

test('breakpoints are verified on command-block lines and move to the first line of a continued command', () => {
  const d = start();
  const r = d.response(d.req('setBreakpoints', { source: { path: '/p/s.mcsim' }, breakpoints: [{ line: 4 }, { line: 6 }, { line: 3 }, { line: 7 }] }));
  assert.deepEqual(r.body.breakpoints.map((b: any) => [b.verified, b.line]), [[true, 4], [true, 5], [false, 3], [true, 7]]);
  assert.match(r.body.breakpoints[2].message, /No command block/);
});

test('continue stops before the command of a breakpoint runs, then runs to the end', () => {
  const d = start();
  d.req('setBreakpoints', { source: { path: '/p/s.mcsim' }, breakpoints: [{ line: 5 }, { line: 7 }] });
  const first = d.req('configurationDone');
  const stop = d.events(first, 'stopped')[0];
  assert.equal(stop.body.reason, 'breakpoint');
  assert.equal(frameLine(d.req, d.response), 5);
  assert.ok(d.log().some((l) => l.includes('one')));
  assert.ok(!d.log().some((l) => l.includes('two')));
  const second = d.req('continue', { threadId: 1 });
  assert.equal(d.events(second, 'stopped')[0].body.reason, 'breakpoint');
  assert.equal(frameLine(d.req, d.response), 7);
  assert.ok(d.log().some((l) => l.includes('two')));
  const third = d.req('continue', { threadId: 1 });
  assert.equal(d.events(third, 'terminated').length, 1);
  assert.ok(d.log().some((l) => l.includes('three')));
});

test('without breakpoints it stops at the first block, and next walks the blocks in order', () => {
  const d = start();
  const first = d.req('configurationDone');
  assert.equal(d.events(first, 'stopped')[0].body.reason, 'entry');
  const lines = [frameLine(d.req, d.response)];
  for (let i = 0; i < 3; i++) {
    const out = d.req('next', { threadId: 1 });
    assert.equal(d.events(out, 'stopped')[0].body.reason, 'step');
    lines.push(frameLine(d.req, d.response));
  }
  assert.deepEqual(lines, [2, 4, 5, 7]);
  assert.equal(d.events(d.req('next', { threadId: 1 }), 'terminated').length, 1);
});

test('stopOnEntry false with no breakpoint just runs, and the frame names the block', () => {
  const d = start(SRC, { stopOnEntry: false });
  assert.equal(d.events(d.req('configurationDone'), 'terminated').length, 1);
  const e = start(SRC, { stopOnEntry: true });
  e.req('configurationDone');
  const frame = e.response(e.req('stackTrace', { threadId: 1 })).body.stackFrames[0];
  assert.match(frame.name, /^main\[1\] \/scoreboard objectives/);
  assert.equal(frame.source.path, '/p/s.mcsim');
});

test('variables show the last step, the world, scores and entities', () => {
  const d = start();
  d.req('configurationDone');
  d.req('next', { threadId: 1 });
  const scopes = d.response(d.req('scopes', { frameId: 1 })).body.scopes;
  const vars = (name: string) => d.response(d.req('variables', { variablesReference: scopes.find((s: any) => s.name === name).variablesReference })).body.variables;
  assert.deepEqual(vars('Last step').find((v: any) => v.name === 'command').value, '/scoreboard objectives add n dummy');
  assert.equal(vars('Last step').find((v: any) => v.name === 'result').value, 'ok');
  assert.equal(vars('World').find((v: any) => v.name === 'tick').value, '0');
  assert.deepEqual(vars('Scoreboard').map((v: any) => v.name), ['n']);
  const player = vars('Entities').find((v: any) => v.name === 'A');
  assert.equal(player.value, 'player');
  const detail = d.response(d.req('variables', { variablesReference: player.variablesReference })).body.variables;
  assert.equal(detail.find((v: any) => v.name === 'position').value, '(0.5, 4, 0.5)');
});

test('the console runs commands in the paused world, and watches only read scores', () => {
  const d = start();
  d.req('configurationDone');
  d.req('next', { threadId: 1 });
  const ran = d.response(d.req('evaluate', { expression: '/scoreboard players set A n 5', context: 'repl', frameId: 1 }));
  assert.equal(ran.body.result, 'ok');
  assert.equal(d.response(d.req('evaluate', { expression: 'score A n', context: 'watch' })).body.result, '5');
  const refused = d.response(d.req('evaluate', { expression: '/say hi', context: 'watch' }));
  assert.equal(refused.success, false);
  assert.equal(d.response(d.req('evaluate', { expression: '/nosuchcommand', context: 'repl' })).body.result, 'failed');
  assert.equal(d.response(d.req('evaluate', { expression: 'score A zz', context: 'hover' })).success, false);
});

test('launch refuses a broken script, an unknown chain and a bad tick count', () => {
  const broken = start('chain a at (0, 0, 0):\n    ???\n');
  assert.equal(broken.response(broken.launch).success, false);
  assert.ok(broken.log().some((l) => /^line \d+: /.test(l)));
  const chain = start(SRC, { chains: ['zzz'] });
  assert.match(chain.response(chain.launch).message, /No such chain: zzz/);
  assert.equal(start(SRC, { ticks: 0 }).response(start(SRC, { ticks: 0 }).launch).success, false);
});

test('a repeat chain runs for the given number of ticks', () => {
  const src = 'chain r at (0, 0, 0):\n    cb(mode=rep, power=always_on)\n    /say tick\n';
  const d = start(src, { ticks: 3, stopOnEntry: false });
  assert.equal(d.events(d.req('configurationDone'), 'terminated').length, 1);
  assert.equal(d.log().filter((l) => l.includes('[chat/say]')).length, 3);
});

test('log lines carry no path: a source and line on the event make them links', () => {
  const d = start(SRC, { stopOnEntry: false });
  d.req('configurationDone');
  assert.ok(d.log().every((l) => !l.includes('/p/s.mcsim')));
  const traced = d.msgs.filter((m) => m.event === 'output' && m.body.line);
  assert.ok(traced.length > 0);
  assert.ok(traced.every((m) => m.body.source.path === '/p/s.mcsim'));
  const exec = traced.find((m) => /as @a/.test(m.body.output))!;
  assert.equal(exec.body.line, 5);
  assert.match(exec.body.output, /^t0 line 5: /);
});

test('initial continue checks the very first command before executing it', () => {
  const d = start();
  d.req('setBreakpoints', {source:{path:'/p/s.mcsim'},breakpoints:[{line:2}]});
  assert.equal(d.events(d.req('configurationDone'),'stopped')[0].body.reason,'breakpoint');
  assert.equal(frameLine(d.req,d.response),2);
  assert.equal(d.events(d.req('continue'),'terminated').length,1);
});
