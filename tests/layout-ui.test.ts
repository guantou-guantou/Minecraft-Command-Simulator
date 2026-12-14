import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_LAYOUT, MIN, clamp, maxBottom, maxInspector, maxSide, paneState, panesAt, sanitize, togglePane } from '../src/ui/layout.ts';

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
  assert.equal(sanitize({ version: 2, panes: 'ab' }).panes, 'ab');
  assert.equal(sanitize({ version: 2, panes: 'x' }).panes, 'a');
  assert.equal(sanitize({ version: 2, share: 5 }).share, 0.9);
  assert.equal(sanitize({ version: 2, share: 'x' }).share, 0.5);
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

test('layouts saved by the earlier slider and presets map to the nearest of the three states', () => {
  assert.deepEqual([sanitize({ version: 2, split: 0 }).panes, sanitize({ version: 2, split: 0.4 }).panes, sanitize({ version: 2, split: 1 }).panes], ['a', 'ab', 'b']);
  assert.equal(sanitize({ version: 2, split: 0.4 }).share, 0.4);
  assert.deepEqual([sanitize({ version: 2, preset: 'write' }).panes, sanitize({ version: 2, preset: 'debug' }).panes, sanitize({ version: 2, preset: 'scene' }).panes], ['a', 'ab', 'b']);
});

test('clicking a button adds or removes its pane but never hides the last one', () => {
  assert.equal(togglePane('a', 'b'), 'ab');
  assert.equal(togglePane('ab', 'b'), 'a');
  assert.equal(togglePane('ab', 'a'), 'b');
  assert.equal(togglePane('b', 'a'), 'ab');
  assert.equal(togglePane('a', 'a'), 'a');
  assert.equal(togglePane('b', 'b'), 'b');
});

test('dragging over the control picks the left, both or right state by thirds', () => {
  assert.deepEqual([0, 0.2, 0.5, 0.8, 1].map(panesAt), ['a', 'a', 'ab', 'b', 'b']);
});

test('a wide centre shows what was chosen, keeping each pane at least MIN_PANE wide', () => {
  assert.deepEqual(paneState('a', 0.5, 1000), { editor: true, scene: false, share: 0 });
  assert.deepEqual(paneState('b', 0.5, 1000), { editor: false, scene: true, share: 1 });
  const both = paneState('ab', 0.5, 1000);
  assert.equal(both.editor && both.scene, true);
  assert.ok(paneState('ab', 0.95, 1000).share <= 1 - 300 / 994 + 1e-9);
});

test('a centre too narrow for two panes shows the editor when both are chosen', () => {
  assert.deepEqual(paneState('ab', 0.5, 500), { editor: true, scene: false, share: 0 });
  assert.deepEqual(paneState('b', 0.5, 500), { editor: false, scene: true, share: 1 });
});
