import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_LAYOUT, MIN, clamp, maxBottom, maxInspector, maxScene, maxSide, sanitize } from '../src/ui/layout.ts';

test('clamp keeps values in range and survives max < min', () => {
  assert.equal(clamp(5, 10, 100), 10);
  assert.equal(clamp(500, 10, 100), 100);
  assert.equal(clamp(50, 10, 100), 50);
  assert.equal(clamp(50, 10, 3), 10);
});

test('sanitize fills defaults and rejects junk', () => {
  assert.deepEqual(sanitize(null), DEFAULT_LAYOUT);
  assert.deepEqual(sanitize('x'), DEFAULT_LAYOUT);
  assert.deepEqual(sanitize({ version: 2, side: 300, inspector: 'no', bottom: NaN, bottomOpen: 'yes' }), { ...DEFAULT_LAYOUT, side: 300 });
  assert.equal(sanitize({ version: 2, side: 5 }).side, MIN.side);
  assert.equal(sanitize({ version: 2, sideOpen: false }).sideOpen, false);
  assert.equal(sanitize({ version: 2, preset: 'debug' }).preset, 'debug');
  assert.equal(sanitize({ version: 2, preset: 'nope' }).preset, 'write');
  assert.equal(sanitize({ version: 2, scene: 5 }).scene, MIN.scene);
});

test('a layout saved by the old four-column version gives the defaults', () => {
  assert.deepEqual(sanitize({ c1: 520, c2: 360, term: 220, drawer: 440 }), DEFAULT_LAYOUT);
});

test('limits leave room for the centre, the activity bar and the splitters', () => {
  const l = DEFAULT_LAYOUT;
  assert.equal(maxSide(1400, l), 1400 - 48 - (280 + 6) - 12 - 320);
  assert.equal(maxSide(1400, { ...l, inspectorOpen: false }), 1400 - 48 - 12 - 320);
  assert.equal(maxInspector(1400, l), 1400 - 48 - (360 + 6) - 12 - 320);
  assert.equal(maxBottom(900), 900 - 160 - 6);
  assert.equal(maxScene(1000), 1000 - 320 - 6);
});
