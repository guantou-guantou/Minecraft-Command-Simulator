import assert from 'node:assert/strict';
import test from 'node:test';
import { arrowKeys } from '../src/ui/arrowKeys.ts';

function fake(n: number, activeAt: number) {
  const clicked: number[] = [];
  const focused: number[] = [];
  const buttons = Array.from({ length: n }, (_, i) => ({ focus: () => focused.push(i), click: () => clicked.push(i) }));
  (globalThis as { document?: unknown }).document = { activeElement: buttons[activeAt] };
  const container = { querySelectorAll: () => buttons };
  let prevented = false;
  const press = (handler: ReturnType<typeof arrowKeys>, key: string) => handler({ key, currentTarget: container, preventDefault: () => { prevented = true; } } as never);
  return { press, clicked, focused, prevented: () => prevented };
}

test('right and left move along the row and wrap; tabs are pressed as well', () => {
  const f = fake(4, 3);
  f.press(arrowKeys(false, true), 'ArrowRight');
  assert.deepEqual([f.focused, f.clicked], [[0], [0]]);
  const g = fake(4, 0);
  g.press(arrowKeys(false, false), 'ArrowLeft');
  assert.deepEqual([g.focused, g.clicked], [[3], []]);
});

test('vertical bars use up and down, and other keys are left alone', () => {
  const f = fake(3, 1);
  f.press(arrowKeys(true, false), 'ArrowDown');
  assert.deepEqual(f.focused, [2]);
  const g = fake(3, 1);
  g.press(arrowKeys(true, false), 'ArrowRight');
  assert.deepEqual(g.focused, []);
  assert.equal(g.prevented(), false);
  const h = fake(3, 1);
  h.press(arrowKeys(false, true), 'End');
  assert.deepEqual([h.focused, h.clicked], [[2], [2]]);
});
