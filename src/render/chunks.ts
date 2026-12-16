import type { World } from '../engine/world.ts';
import type { PackData } from '../resources/pack.ts';
import type { Batch, Batches } from './mesh.ts';
import type { Vec3 } from '../language/types.ts';
import { boxInFrustum } from './camera.ts';
import { shulkerFacing } from './blockModels.ts';
import { sceneBatches } from './scene.ts';

export const CHUNK = 16;

interface Chunk {
  sig: number;
  keys: string[];
  batches: Batch[];
  drawn: number;
  untextured: Map<string, number>;
  lo: Vec3;
  hi: Vec3;
}

export interface ChunkStats {
  blocks: number;
  drawn: number;
  untextured: Map<string, number>;
  /** Chunks meshed again by the last update, and how many there are. */
  rebuilt: number;
  chunks: number;
  /** Blocks left out because of the limit. */
  skipped: number;
}

const hash = (s: string): number => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
};
const chunkKey = (cx: number, cy: number, cz: number) => `${cx},${cy},${cz}`;

/**
 * The scene cut into chunks of 16 blocks. Each update finds the chunks whose blocks changed (by a hash of their blocks) and
 * meshes only those and their neighbours (a face on the edge depends on the block next to it); the other chunks keep their
 * batches, so a renderer can keep their vertex buffers.
 */
export class ChunkedScene {
  private chunks = new Map<string, Chunk>();
  private version = -1;
  private world: World | null = null;
  private pack: PackData | null = null;
  batches: Batch[] = [];
  stats: ChunkStats = { blocks: 0, drawn: 0, untextured: new Map(), rebuilt: 0, chunks: 0, skipped: 0 };

  /** The batches of the chunks that are at least partly inside the view frustum (planes from `frustumPlanes`). */
  visibleBatches(planes: number[][]): Batch[] {
    return [...this.chunks.values()].filter((c) => boxInFrustum(planes, c.lo, c.hi)).flatMap((c) => c.batches);
  }

  update(world: World, pack: PackData, limit = Infinity): ChunkStats {
    if (this.world === world && this.pack === pack && this.version === world.version) return this.stats;
    if (this.world !== world || this.pack !== pack) this.chunks.clear();
    this.world = world;
    this.pack = pack;
    this.version = world.version;

    const fresh = new Map<string, { sig: number; keys: string[] }>();
    for (const [key, b] of world.blocks) {
      const [x, y, z] = key.split(',').map(Number);
      const ck = chunkKey(Math.floor(x / CHUNK), Math.floor(y / CHUNK), Math.floor(z / CHUNK));
      let c = fresh.get(ck);
      if (!c) fresh.set(ck, (c = { sig: 0, keys: [] }));
      c.keys.push(key);
      const states = Object.keys(b.states).length ? JSON.stringify(b.states) : '';
      const facing = b.id.endsWith('shulker_box') ? shulkerFacing(b) : '';
      c.sig = (c.sig + hash(`${key}|${b.id}|${states}|${facing}`)) >>> 0;
    }
    const dirty = new Set<string>();
    const mark = (ck: string) => {
      const [cx, cy, cz] = ck.split(',').map(Number);
      for (const [dx, dy, dz] of [[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) dirty.add(chunkKey(cx + dx, cy + dy, cz + dz));
    };
    for (const [ck, c] of fresh) if (this.chunks.get(ck)?.sig !== c.sig) mark(ck);
    for (const ck of this.chunks.keys()) if (!fresh.has(ck)) mark(ck);

    let rebuilt = 0;
    let drawnTotal = 0;
    let skipped = 0;
    const next = new Map<string, Chunk>();
    for (const [ck, c] of fresh) {
      const old = this.chunks.get(ck);
      if (old && !dirty.has(ck)) {
        next.set(ck, old);
      } else if (drawnTotal + c.keys.length <= limit || drawnTotal === 0) {
        const out: Batches = new Map();
        const st = sceneBatches(world, pack, { keys: c.keys }, out);
        const [cx, cy, cz] = ck.split(',').map(Number);
        next.set(ck, { sig: c.sig, keys: c.keys, batches: [...out.values()], drawn: st.drawn, untextured: st.untextured, lo: [cx * CHUNK, cy * CHUNK, cz * CHUNK], hi: [(cx + 1) * CHUNK, (cy + 1) * CHUNK, (cz + 1) * CHUNK] });
        rebuilt++;
      } else {
        skipped += c.keys.length;
        continue;
      }
      drawnTotal += next.get(ck)!.drawn;
    }
    this.chunks = next;
    const untextured = new Map<string, number>();
    for (const c of next.values()) for (const [id, n] of c.untextured) untextured.set(id, (untextured.get(id) ?? 0) + n);
    this.batches = [...next.values()].flatMap((c) => c.batches);
    this.stats = { blocks: world.blocks.size, drawn: drawnTotal, untextured, rebuilt, chunks: next.size, skipped };
    return this.stats;
  }
}
