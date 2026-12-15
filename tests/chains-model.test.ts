import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/language/parser.ts';
import { Simulation } from '../src/engine/simulation.ts';
import { AXIS_VIEWS } from '../src/plugins/particles/project.ts';
import { HOME_VIEW, blockFaces, collectBlocks, linksOf } from '../src/plugins/chains/model.ts';
import { chainBatches, numberBatches, pickBlockAt } from '../src/plugins/chains/scene3d.ts';
import { eyeOf, tanHalfFov, toScreen, type Orbit } from '../src/render/camera.ts';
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

const orbitOf = (view: { yaw: number; pitch: number }, target: [number, number, number], distance: number): Orbit => ({ target, yaw: view.yaw + Math.PI, pitch: -view.pitch, distance });

test('a click finds the nearest block along the ray', () => {
  const blocks = collectBlocks(sim('chain a(pos=(0, 0, 0)):\n    /say a\nchain b(pos=(0, 0, 3)):\n    /say b\n'));
  const cam = orbitOf({ ...HOME_VIEW, ...AXIS_VIEWS.front }, [0.5, 0.5, 2], 12);
  const th = tanHalfFov(400, 300, 4, 1);
  const at = (p: [number, number, number]) => toScreen(cam, th, 400, 300, p);
  const a = at([0.5, 0.5, 0.5]);
  const b = at([0.5, 0.5, 3.5]);
  assert.equal(blocks[pickBlockAt(blocks, cam, th, 400, 300, a.x, a.y)!].pos.join(','), '0,0,0', 'the near block hides the far one behind it');
  const far = at([0.5, 0.5, 3.5]);
  assert.equal(far.x === b.x, true);
  assert.equal(pickBlockAt(blocks, cam, th, 400, 300, 2, 2), null);
  const side = orbitOf({ ...HOME_VIEW, ...AXIS_VIEWS.left }, [0.5, 0.5, 2], 12);
  const s3 = toScreen(side, th, 400, 300, [0.5, 0.5, 3.5]);
  assert.equal(blocks[pickBlockAt(blocks, side, th, 400, 300, s3.x, s3.y)!].pos.join(','), '0,0,3', 'from the side the second block is separate');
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
test('each of the six straight views looks from the side of the face it shows', () => {
  const eye = (v: keyof typeof AXIS_VIEWS) => eyeOf(orbitOf({ ...HOME_VIEW, ...AXIS_VIEWS[v] }, [0, 0, 0], 1)).map((x) => Math.round(x * 1e6) / 1e6 + 0);
  assert.deepEqual(eye('front'), [0, 0, -1]);
  assert.deepEqual(eye('back'), [0, 0, 1]);
  assert.deepEqual(eye('left'), [1, 0, 0]);
  assert.deepEqual(eye('right'), [-1, 0, 0]);
  assert.deepEqual(eye('top'), [0, 1, 0]);
  assert.deepEqual(eye('bottom'), [0, -1, 0]);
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
  const spread = (cam: number) => {
    const o = orbitOf(HOME_VIEW, [0.5, 0.5, 0.5], 2 * cam);
    const th = tanHalfFov(400, 300, cam, 1);
    const size = (p: [number, number, number], q: [number, number, number]) => Math.hypot(toScreen(o, th, 400, 300, p).x - toScreen(o, th, 400, 300, q).x, toScreen(o, th, 400, 300, p).y - toScreen(o, th, 400, 300, q).y);
    return size([0, 0, 0], [1, 0, 0]) / size([0, 1, 1], [1, 1, 1]);
  };
  assert.ok(Math.abs(spread(16) - 1) <= Math.abs(spread(4) - 1) + 1e-9);
});

test('the 3D scene: six textured faces per block, outlines for links, ran, step and the depth-tested selection', () => {
  const blocks = collectBlocks(sim('chain a(pos=(0, 0, 0)):\n    /say a\n    cb(mode=cha)\n    /say b\n'));
  const plain = chainBatches(blocks, { links: null, ran: null, selected: null, step: null });
  assert.equal([...plain.values()].reduce((n, b) => n + b.positions.length / 9, 0), 2 * 6 * 2, 'two blocks, six faces, two triangles each');
  assert.ok([...plain.keys()].every((k) => k.startsWith('cb:')));
  const rich = chainBatches(blocks, { links: linksOf(blocks), ran: new Set([blocks[0].key]), selected: {key:blocks[1].key, eye:[10,10,10]}, step: blocks[0].key });
  const tris = (k: string) => rich.get(k)!.positions.length / 9;
  assert.deepEqual([tris('solid:#59e07a'), tris('solid:#ffd34a'), tris('solid:#4aa3ff')], [8, 6 * 8, 6 * 8], 'the link outlines only the front face; ran and step outline every face');
  const white = [...rich.values()].find((b) => b.texture === 'solid:#ffffff')!;
  assert.ok(!white.overlay);
  assert.equal(white.positions.length / 9, 3 * 8, 'only the three faces toward the camera have strips');
});

test('number labels appear only for blocks that are big enough on screen, in front of the block', () => {
  const blocks = collectBlocks(sim('chain a(pos=(0, 0, 0)):\n    /say a\n'));
  const order = new Map([[blocks[0].key, 3]]);
  const near = orbitOf(HOME_VIEW, [0.5, 0.5, 0.5], 6);
  const th = tanHalfFov(400, 300, 4, 1);
  const out = numberBatches(blocks, order, near, th, 400, 300);
  const q = out.get('num:3|||o')!;
  assert.equal(q.overlay, true);
  assert.equal(q.positions.length, 18);
  const centre = [0, 1, 2].map((i) => (q.positions[i] + q.positions[9 + i]) / 2);
  const toCam = Math.hypot(...eyeOf(near).map((v, i) => v - 0.5));
  const toLabel = Math.hypot(...eyeOf(near).map((v, i) => v - centre[i]));
  assert.ok(toLabel < toCam, 'the label is between the block and the camera');
  assert.equal(numberBatches(blocks, order, orbitOf(HOME_VIEW, [0.5, 0.5, 0.5], 600), th, 400, 300).size, 0, 'a tiny block gets no number');
  const two = collectBlocks(sim('chain a(pos=(0, 0, 0)):\n    /say a\nchain b(pos=(0, 0, 1)):\n    /say b\n'));
  const front = orbitOf({ ...HOME_VIEW, ...AXIS_VIEWS.front }, [0.5, 0.5, 1], 6);
  const both = new Map(two.map((b, i) => [b.key, i + 1]));
  assert.deepEqual([...numberBatches(two, both, front, th, 400, 300).keys()], ['num:1|||o'], 'seen from the front the block behind the other one gets no number');
});

test('outlines can be drawn without the cubes, to lie on blocks that something else draws', () => {
  const blocks = collectBlocks(sim('chain a(pos=(0, 0, 0)):\n    /say a\n'));
  const out = chainBatches(blocks, { links: null, ran: new Set([blocks[0].key]), selected: null, step: null, cubes: false });
  assert.deepEqual([...out.keys()], ['solid:#ffd34a']);
});
