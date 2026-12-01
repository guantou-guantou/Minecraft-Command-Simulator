import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/language/parser.ts';
import { Simulation } from '../src/engine/simulation.ts';
import { AXIS_VIEWS } from '../src/plugins/particles/project.ts';
import { HOME_VIEW, blockFaces, collectBlocks, linksOf, pickBlock, visibleFaces } from '../src/plugins/chains/model.ts';
import { commandBlockTextures } from '../src/plugins/chains/textures.ts';

const sim = (src: string) => new Simulation(parse(src));
const SRC = 'chain demo at (0, 1, 0):\n    cb(facing=down)\n    /say begin\nchain a at (0, 0, 0):\n    cb(mode=cha, power=always_on)\n    /say aaa\n    cb(mode=cha, conditional=true)\n    /say bbb\nchain z(pos=(5, 0, 0)):\n    /say z\n';

test('command blocks are collected with chain, kind, facing and the arrows between them', () => {
  const blocks = collectBlocks(sim(SRC));
  assert.deepEqual(blocks.map((b) => [b.pos.join(','), b.kind, b.facing, b.conditional, b.chain, b.index]), [
    ['0,0,0', 'chain', 'east', false, 'a', 0],
    ['1,0,0', 'chain', 'east', true, 'a', 1],
    ['5,0,0', 'impulse', 'east', false, 'z', 0],
    ['0,1,0', 'impulse', 'down', false, 'demo', 0],
  ]);
  assert.deepEqual(linksOf(blocks).map((l) => [l.from.join(','), l.to.join(','), l.kind]), [
    ['0,0,0', '1,0,0', 'trigger'],
    ['0,1,0', '0,0,0', 'trigger'],
  ]);
  const blocked = linksOf(collectBlocks(sim('chain a(pos=(0, 0, 0)):\n    /say a\nchain b(pos=(1, 0, 0)):\n    /say b\n')));
  assert.deepEqual(blocked.map((l) => l.kind), ['blocked']);
});

test('a block has six faces: front and back along the facing, the arrow on the four sides pointing forward', () => {
  const [b] = collectBlocks(sim('chain a(pos=(0, 0, 0), facing=north):\n    /say a\n'));
  const faces = blockFaces(b, 0);
  assert.deepEqual(faces.map((f) => f.role).sort(), ['back', 'front', 'side', 'side', 'side', 'side']);
  assert.deepEqual(faces.find((f) => f.role === 'front')!.normal, [0, 0, -1]);
  assert.deepEqual(faces.find((f) => f.role === 'back')!.normal, [0, 0, 1]);
  for (const f of faces.filter((x) => x.role === 'side')) {
    const [tx, ty] = f.uv.reduce((s, p) => [s[0] + p[0] / 4, s[1] + p[1] / 4], [0, 0]);
    assert.deepEqual([tx, ty], [8, 8]);
    const toFront = f.corners.map((c, i) => [c[2], f.uv[i][1]]);
    for (const [z, v] of toFront) assert.equal(z < 0.5 ? v === 0 : v === 16, true);
  }
});

test('a single block shows exactly three faces from the default view, and a click finds the nearest block', () => {
  const blocks = collectBlocks(sim('chain a(pos=(0, 0, 0)):\n    /say a\nchain b(pos=(0, 0, 3)):\n    /say b\n'));
  const one = visibleFaces([blocks[0]], [0.5, 0.5, 0.5], HOME_VIEW, 400, 360, 2);
  assert.equal(one.length, 3);
  assert.equal(new Set(one.map((d) => d.face.normal.join(','))).size, 3);
  assert.ok(one.some((d) => d.face.normal[1] === 1), 'the top is seen from the home view');
  assert.ok(!one.some((d) => d.face.normal[1] === -1), 'the bottom is not');
  const drawn = visibleFaces(blocks, [0.5, 0.5, 2], HOME_VIEW, 400, 360, 4);
  assert.equal(drawn.length, 6);
  const mid = drawn[drawn.length - 1];
  const cx = mid.pts.reduce((s, p) => s + p.x / 4, 0);
  const cy = mid.pts.reduce((s, p) => s + p.y / 4, 0);
  assert.equal(pickBlock(drawn, cx, cy), mid.face.block);
  assert.equal(pickBlock(drawn, -50, -50), null);
});

test('conditional blocks get a hollow arrow, every texture is 16 x 16', () => {
  for (const kind of ['impulse', 'chain', 'repeat'] as const) {
    const plain = commandBlockTextures(kind);
    const cond = commandBlockTextures(kind, true);
    for (const t of [plain.front, plain.back, plain.side, cond.side]) assert.deepEqual([t.length, t[0].length], [16, 16]);
    assert.notDeepEqual(plain.side, cond.side);
    assert.deepEqual(plain.front, cond.front);
  }
});
test('from each of the six straight views a single block shows only its face toward the camera', () => {
  const blocks = collectBlocks(sim('chain a(pos=(0, 0, 0)):\n    /say a\n'));
  const normals = (v: keyof typeof AXIS_VIEWS) => visibleFaces(blocks, [0.5, 0.5, 0.5], { ...HOME_VIEW, ...AXIS_VIEWS[v] }, 400, 300, 2).map((d) => d.face.normal.join(','));
  assert.deepEqual(normals('front'), ['0,0,-1']);
  assert.deepEqual(normals('back'), ['0,0,1']);
  assert.deepEqual(normals('left'), ['1,0,0']);
  assert.deepEqual(normals('right'), ['-1,0,0']);
  assert.deepEqual(normals('top'), ['0,1,0']);
  assert.deepEqual(normals('bottom'), ['0,-1,0']);
});
test('the drawing size follows the panel in steps and ignores a scroll bar that comes and goes', async () => {
  const { canvasSize, PERSPECTIVE } = await import('../src/plugins/chains/model.ts');
  let size = { w: 480, h: 360 };
  for (const avail of [420, 405, 420, 405, 418, 407, 421, 403]) {
    const next = canvasSize(size, avail);
    assert.equal(next, size === next ? size : next);
    size = next;
  }
  const settled = canvasSize({ w: 480, h: 360 }, 420);
  assert.deepEqual(settled, { w: 416, h: 312 });
  for (const avail of [420, 405, 420, 405]) assert.equal(canvasSize(settled, avail), settled);
  assert.deepEqual(canvasSize(settled, 800), { w: 800, h: 600 });
  assert.equal(canvasSize(settled, 100).w, 304);
  assert.deepEqual(PERSPECTIVE, { strong: 4, mid: 8, weak: 16 });
});

test('a weaker perspective makes the near and far faces of a cube more alike', () => {
  const blocks = collectBlocks(sim('chain a(pos=(0, 0, 0)):\n    /say a\n'));
  const spread = (cam: number) => {
    const q = visibleFaces(blocks, [0.5, 0.5, 0.5], HOME_VIEW, 400, 300, 2, cam).map((d) => d.pts);
    const widths = q.map((p) => Math.hypot(p[1].x - p[0].x, p[1].y - p[0].y) + 0.001);
    return Math.max(...widths) / Math.min(...widths);
  };
  assert.ok(spread(16) <= spread(4) + 1e-9);
});
