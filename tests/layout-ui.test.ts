import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_LAYOUT, MIN, clamp, maxBottom, maxInspector, maxSide, paneState, sanitize, snapSplit } from '../src/ui/layout.ts';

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
  assert.equal(sanitize({ version: 2, split: 0.7 }).split, 0.7);
  assert.equal(sanitize({ version: 2, split: 9 }).split, 1);
  assert.equal(sanitize({ version: 2, split: 'x' }).split, 0);
  assert.equal(sanitize({ version: 2, preset: 'debug' }).split, 0.5);
  assert.equal(sanitize({ version: 2, preset: 'scene' }).split, 1);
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

});

test('the split slider settles on the editor alone, both, or the view alone', () => {
  assert.equal(snapSplit(0.03), 0);
  assert.equal(snapSplit(0.52), 0.5);
  assert.equal(snapSplit(0.97), 1);
  assert.equal(snapSplit(0.3), 0.3);
});

test('a wide centre shows both panes for a middle split and keeps each at least MIN_PANE wide', () => {
  assert.deepEqual(paneState(0, 1000), { editor: true, scene: false, share: 0 });
  assert.deepEqual(paneState(1, 1000), { editor: false, scene: true, share: 1 });
  const mid = paneState(0.5, 1000);
  assert.equal(mid.editor && mid.scene, true);
  const nearEnd = paneState(0.9, 1000);
  assert.equal(nearEnd.editor, true);
  assert.ok(nearEnd.share <= 1 - 300 / 994 + 1e-9);
});

test('a narrow centre shows only one pane, the one the slider is closer to', () => {
  assert.deepEqual(paneState(0.4, 500), { editor: true, scene: false, share: 0 });
  assert.deepEqual(paneState(0.6, 500), { editor: false, scene: true, share: 1 });
});
