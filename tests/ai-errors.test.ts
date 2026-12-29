import { test } from 'node:test';
import assert from 'node:assert/strict';
import { explainError } from '../src/ai/errors.ts';
import { buildRequest } from '../src/ai/messages.ts';

test('errors of the service get a plain sentence and keep the original message', () => {
  assert.equal(explainError('HTTP 401: Authentication Fails', 'zh'), 'API key 不对或已失效。请在设置里重新填写。\nHTTP 401: Authentication Fails');
  assert.match(explainError('HTTP 400: The supported API model names are a, b, but you passed none.', 'zh'), /^服务商不接受.*模型名。\nHTTP 400/);
  assert.match(explainError('HTTP 503', 'en'), /^The service has a problem/);
  assert.match(explainError('Cannot reach api.example.com: ENOTFOUND', 'zh'), /^连不上服务商。.*\nCannot reach/);
  assert.match(explainError('Connection lost: other side closed', 'zh'), /^连接中断/);
  assert.match(explainError('No answer for 60 seconds', 'zh'), /^服务商太久没有回应/);
  assert.equal(explainError('Bad request', 'zh'), 'Bad request');
});

test('an answer that broke off during the reasoning is not sent back as an empty message', () => {
  const r = buildRequest([{ role: 'user', content: 'a' }, { role: 'assistant', content: '', thought: 'hm' }], { role: 'user', content: 'b' }, { language: 'zh' });
  assert.deepEqual(r.map((m) => m.role), ['system', 'user', 'user']);
  assert.ok(!r.some((m) => m.content.includes('hm')));
});
