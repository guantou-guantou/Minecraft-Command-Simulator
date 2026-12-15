import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PackData, type PackReader } from '../src/resources/pack.ts';
import { World } from '../src/engine/world.ts';
import { ChunkedScene } from '../src/render/chunks.ts';
import { sceneBatches } from '../src/render/scene.ts';
import { batchBounds, pickBlockRay } from '../src/render/pick.ts';
import { boxFrame, type Batches } from '../src/render/mesh.ts';

const MINI = path.join(import.meta.dirname, 'fixtures', 'mini-pack');
const reader: PackReader = {
  list: async (d) => (fs.existsSync(path.join(MINI, d)) ? fs.readdirSync(path.join(MINI, d)) : []),
  text: async (p) => (fs.existsSync(path.join(MINI, p)) ? fs.readFileSync(path.join(MINI, p), 'utf8') : null),
  base64: async () => null,
};
const tris = (bs: { positions: number[] }[]) => bs.reduce((n, b) => n + b.positions.length / 9, 0);

test('every block write bumps the world version, setting air too', () => {
  const w = new World(null);
  const v = w.version;
  w.setBlock([0, 0, 0], 'minecraft:stone');
  w.setBlock([0, 0, 0], 'minecraft:air');
  assert.equal(w.version, v + 2);
});

test('chunks: only the changed chunk and its neighbours are meshed again, the others keep their batch objects', async () => {
  const pack = await PackData.load(reader);
  const w = new World(null);
  for (const x of [-48, 0, 48]) w.setBlock([x, 0, 0], 'minecraft:stone');
  const scene = new ChunkedScene();
  let st = scene.update(w, pack);
  assert.deepEqual([st.chunks, st.rebuilt, st.drawn, tris(scene.batches)], [3, 3, 3, 36]);
  const before = new Set(scene.batches);
  assert.equal(scene.update(w, pack), st, 'nothing changed: the same result');
  w.setBlock([48, 1, 0], 'minecraft:stone');
  st = scene.update(w, pack);
  assert.equal(st.rebuilt, 1, 'only the chunk of the new block (the others are far away)');
  assert.ok(scene.batches.filter((b) => before.has(b)).length >= 2, 'the untouched chunks keep their batches');
  w.setBlock([15, 0, 0], 'minecraft:stone');
  assert.equal(scene.update(w, pack).rebuilt, 1);
  w.setBlock([0, 0, 0], 'minecraft:air');
  assert.equal(scene.update(w, pack).blocks, 4);
});

test('a block next to a chunk border hides the face of its neighbour in the other chunk', async () => {
  const pack = await PackData.load(reader);
  const w = new World(null);
  w.setBlock([15, 0, 0], 'minecraft:stone');
  w.setBlock([16, 0, 0], 'minecraft:stone');
  const scene = new ChunkedScene();
  scene.update(w, pack);
  assert.equal(tris(scene.batches), 20);
  w.setBlock([16, 0, 0], 'minecraft:air');
  scene.update(w, pack);
  assert.equal(tris(scene.batches), 12, 'removing it brings the face of the first block back');
});

test('the chunked scene draws what the plain scene draws, and a limit leaves whole chunks out', async () => {
  const pack = await PackData.load(reader);
  const w = new World(null);
  for (let x = 0; x < 40; x += 3) w.setBlock([x, 0, 0], 'minecraft:stone');
  const plain: Batches = new Map();
  sceneBatches(w, pack, {}, plain);
  const scene = new ChunkedScene();
  scene.update(w, pack);
  assert.equal(tris(scene.batches), tris([...plain.values()]));
  const limited = new ChunkedScene();
  const st = limited.update(w, pack, 5);
  assert.ok(st.skipped > 0 && st.drawn < w.blocks.size);
});

test('picking: the first block along the ray, through the boxes of its shape; air and gaps are passed', () => {
  const w = new World(null);
  w.setBlock([0, 0, 5], 'minecraft:stone');
  w.setBlock([0, 0, 8], 'minecraft:stone');
  const hit = pickBlockRay(w, [0.5, 0.5, 0.5], [0, 0, 1])!;
  assert.deepEqual([hit.pos, Math.round(hit.t * 1e6) / 1e6, hit.block.id], [[0, 0, 5], 4.5, 'minecraft:stone']);
  assert.equal(pickBlockRay(w, [3.5, 0.5, 0.5], [0, 0, 1]), null);
  assert.equal(pickBlockRay(w, [0.5, 0.5, 0.5], [0, 0, -1]), null, 'behind the camera');
  assert.equal(pickBlockRay(w, [0.5, 0.5, 0.5], [0, 0, 1], 3), null, 'beyond the maximum distance');
  w.setBlock([2, 0, 0], 'minecraft:oak_slab', { 'minecraft:vertical_half': 'bottom' });
  assert.equal(pickBlockRay(w, [2.5, 0.75, -3], [0, 0, 1]), null, 'a ray above a bottom slab goes over it');
  assert.equal(pickBlockRay(w, [2.5, 0.25, -3], [0, 0, 1])!.hi[1], 0.5, 'and one below hits it; the box is the slab, not the cell');
  assert.deepEqual(pickBlockRay(w, [5.5, 0.5, 0.5], [-1, 0, 0])!.pos, [2, 0, 0], 'rays along other axes; the slab is hit from the side');
  const diag = pickBlockRay(w, [-2.5, -2.5, 2.5], [1, 1, 1].map((v) => v / Math.sqrt(3)) as [number, number, number]);
  assert.deepEqual(diag!.pos, [0, 0, 5], 'a diagonal ray');
  assert.equal(pickBlockRay(w, [-2.5, -2.5, 2.5], [1, 0.2, 1].map((v) => v / Math.hypot(1, 0.2, 1)) as [number, number, number]), null, 'a diagonal ray that misses everything');
});

test('batch bounds and the selection frame', () => {
  const out: Batches = new Map();
  boxFrame(out, [1, 2, 3], [2, 4, 6], 'solid:#ffffff', [10,10,10]);
  const b = batchBounds(out)!;
  assert.ok(b.lo.every((v, i) => Math.abs(v - [1, 2, 3][i]) < 0.01) && b.hi.every((v, i) => Math.abs(v - [2, 4, 6][i]) < 0.01));
  assert.ok(![...out.values()][0].overlay);
  assert.equal([...out.values()][0].positions.length / 9, 3 * 4 * 2);
  assert.equal(batchBounds(new Map()), null);
});

test('blended triangles are sorted far to near and cut into runs of one texture', async () => {
  const { sortFarToNear } = await import('../src/render/mesh.ts');
  const tri = (z: number) => [0, 0, z, 1, 0, z, 0, 1, z];
  const a = { texture: 'a', positions: [...tri(1), ...tri(5)], uvs: new Array(12).fill(0), alpha: 0.5 };
  const b = { texture: 'b', positions: [...tri(3)], uvs: new Array(6).fill(0), alpha: 0.5 };
  const runs = sortFarToNear([a, b], [0, 0, 0]);
  assert.deepEqual(runs.map((r) => [r.texture, r.positions[2]]), [['a', 5], ['b', 3], ['a', 1]]);
  assert.equal(sortFarToNear([a, b], [0, 0, 0], 2)[0], a, 'too many triangles: left alone');
});

test('the view frustum keeps what is in front and drops what is behind or far to the side', async () => {
  const { frustumPlanes, viewProjection, boxInFrustum } = await import('../src/render/camera.ts');
  const cam = { target: [0, 0, 0] as [number, number, number], yaw: 0, pitch: 0, distance: 10 };
  const planes = frustumPlanes(viewProjection(cam, Math.tan(Math.PI / 8), 4 / 3));
  const box = (x: number, y: number, z: number) => boxInFrustum(planes, [x, y, z], [x + 1, y + 1, z + 1]);
  assert.equal(box(0, 0, 0), true, 'the target');
  assert.equal(box(0, 0, 30), false, 'behind the camera (it is at +z, looking towards -z)');
  assert.equal(box(0, 0, -400), true, 'far ahead, inside the far plane');
  assert.equal(box(0, 0, -2000), false, 'beyond the far plane');
  assert.equal(box(200, 0, 0), false, 'far to the side');
  assert.equal(box(0, 200, 0), false, 'far above');
});

test('the chunked scene can leave out chunks that are outside the view', async () => {
  const pack = await PackData.load(reader);
  const { frustumPlanes, viewProjection } = await import('../src/render/camera.ts');
  const w = new World(null);
  w.setBlock([0, 0, 0], 'minecraft:stone');
  w.setBlock([48, 0, 0], 'minecraft:stone');
  const scene = new ChunkedScene();
  scene.update(w, pack);
  const planes = frustumPlanes(viewProjection({ target: [0.5, 0.5, 0.5], yaw: 0, pitch: 0, distance: 6 }, Math.tan(Math.PI / 8), 4 / 3));
  assert.deepEqual([scene.batches.length, scene.visibleBatches(planes).length], [2, 1]);
});

test('selection follows the eye without drawing the back of a hollow or translucent box', () => {
  for (const axis of [0,1,2]) for (const sign of [-1,1]) {
    const out:Batches = new Map();
    const eye:[number,number,number] = [0.5,0.5,0.5];
    eye[axis] += sign*5;
    boxFrame(out,[0,0,0],[1,1,1],'solid:#ffffff',eye);
    const [frame] = out.values();
    assert.ok(!frame.overlay);
    assert.equal(frame.positions.length/9,8);
    frame.positions.forEach((x,i)=>{
      if (i%3===axis) assert.ok(sign>0 ? x>1 : x<0);
      else assert.ok(x>=0 && x<=1);
    });
  }
});
