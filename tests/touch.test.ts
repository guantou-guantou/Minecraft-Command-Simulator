import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compactLayout, DEFAULT_LAYOUT, fromCompact, sanitize, SCREENS, withEditor, type Layout, type Screen } from '../src/ui/layout.ts';
import { trackTwoFingers } from '../src/ui/twoFinger.ts';

const at = (screen: Screen, more: Partial<Layout> = {}): Layout => ({ ...DEFAULT_LAYOUT, screen, ...more });

test('a phone shows exactly one screen, whatever the stored desktop layout is', () => {
  for (const panes of ['a', 'ab', 'b'] as const) for (const screen of SCREENS) {
    const c = compactLayout(at(screen, { panes, solo: 'b' }));
    assert.deepEqual([c.sideOpen, c.bottomOpen, c.inspectorOpen], [screen === 'side', screen === 'bottom', false]);
  }
});

test('opening a panel or asking for the editor picks the screen and leaves the desktop layout alone', () => {
  for (const screen of SCREENS) {
    const l = at(screen, { panes: 'ab', share: 0.7, sideOpen: true, bottomOpen: false });
    const c = compactLayout(l);
    assert.equal(fromCompact(l, { ...c, sideOpen: true }).screen, 'side');
    assert.equal(fromCompact(l, { ...c, bottomOpen: true }).screen, 'bottom');
    assert.equal(fromCompact(l, withEditor(c)).screen, 'edit', `editor from ${screen}`);
    assert.deepEqual({ ...fromCompact(l, { ...c, bottomOpen: true }), screen }, l);
    assert.deepEqual(fromCompact(l, c), l);
  }
  const side = at('side');
  assert.equal(fromCompact(side, { ...compactLayout(side), sideOpen: false }).screen, 'edit');
  assert.equal(sanitize({ version: 2, screen: 'view' }).screen, 'view');
  assert.equal(sanitize({ version: 2, screen: 'nope' }).screen, 'edit');
});

function pad() {
  const el = new EventTarget();
  const log: unknown[] = [];
  const stop = trackTwoFingers(el, { start: () => log.push('start'), move: (r, dx, dy, x, y) => log.push([Math.round(r * 100) / 100, dx, dy, x, y]) });
  /** Sends an event and tells whether the canvas's own handlers would see it. */
  const send = (type: string, pointerId: number, clientX = 0, clientY = 0, pointerType = 'touch') => {
    let stopped = false;
    const e = Object.assign(new Event(type), { pointerId, clientX, clientY, pointerType, stopPropagation: () => { stopped = true; } });
    el.dispatchEvent(e);
    return !stopped;
  };
  return { log, send, stop };
}

test('one finger and the mouse reach the canvas; two fingers zoom and move instead', () => {
  const { log, send } = pad();
  assert.equal(send('pointerdown', 1, 100, 100), true);
  assert.equal(send('pointermove', 1, 110, 100), true);
  assert.equal(send('pointerdown', 2, 210, 100), false);
  assert.equal(send('pointermove', 2, 310, 100), false, 'apart: 100 to 200 pixels');
  assert.equal(send('pointermove', 2, 210, 100), false, 'together again');
  assert.deepEqual(log, ['start', [2, 50, 0, 210, 100], [0.5, -50, 0, 160, 100]]);
  assert.equal(send('pointerup', 1), false);
  assert.equal(send('pointermove', 2, 0, 0), false, 'the finger left over does not turn the picture');
  assert.equal(send('pointerup', 2), false);
  assert.equal(log.length, 3);
  assert.equal(send('pointerdown', 3, 0, 0), true, 'the next single finger works again');
  assert.equal(send('pointerup', 3), true);
  assert.equal(send('pointerdown', 9, 0, 0, 'mouse'), true);
});

test('a third finger changes nothing, a cancelled gesture ends, and tracking can stop', () => {
  const { log, send, stop } = pad();
  send('pointerdown', 1, 0, 0); send('pointerdown', 2, 100, 0);
  assert.equal(send('pointerdown', 3, 50, 50), false);
  assert.equal(send('pointermove', 3, 90, 90), false);
  assert.deepEqual(log, ['start']);
  send('pointercancel', 1); send('pointercancel', 2);
  assert.equal(send('pointerdown', 4), true);
  stop();
  send('pointerdown', 5);
  assert.deepEqual(log, ['start']);
});
