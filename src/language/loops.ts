import type { Chain, Dir, LoopInfo, Vec3 } from './types.ts';

export type Turn = 'forward' | 'right' | 'back' | 'left';

const RIGHT: Record<Dir, Dir> = { east: 'south', south: 'west', west: 'north', north: 'east', up: 'east', down: 'east' };
const OPPOSITE: Record<Dir, Dir> = { east: 'west', west: 'east', north: 'south', south: 'north', up: 'down', down: 'up' };

/** The direction after turning from `d`: right is clockwise seen from above (east -> south), a vertical chain turns toward +x. */
export function turnDir(d: Dir, turn: Turn): Dir {
  if (turn === 'forward') return d;
  if (turn === 'back') return OPPOSITE[d];
  return turn === 'right' ? RIGHT[d] : OPPOSITE[RIGHT[d]];
}

export interface LoopGeometry {
  info: LoopInfo;
  /** Lowest and highest corner of the ring. */
  min: Vec3;
  max: Vec3;
  ringName: string;
}

export function loopGeometry(chain: Chain, id: number): LoopGeometry | null {
  const info = chain.loops?.[id];
  if (!info || info.first < 0 || !chain.positioned) return null;
  const cells = chain.nodes.slice(info.first, info.first + info.size).map((n) => n.pos);
  if (cells.length !== info.size || cells.some((p) => !p)) return null;
  const all = cells as Vec3[];
  const min = [0, 1, 2].map((i) => Math.min(...all.map((p) => p[i]))) as Vec3;
  const max = [0, 1, 2].map((i) => Math.max(...all.map((p) => p[i]))) as Vec3;
  return { info, min, max, ringName: `${info.name}_ring` };
}

/**
 * The command to run once after the blocks of a loop are built: it saves the ring as a structure. The last block of the ring
 * loads that structure over the whole ring, itself included, to refresh every block so that it can run again in the same tick.
 */
export function loopSetup(chain: Chain): string[] {
  const out: string[] = [];
  for (const id of Object.keys(chain.loops ?? {}).map(Number).sort((a, b) => a - b)) {
    const g = loopGeometry(chain, id);
    if (g) out.push(`structure save ${g.ringName} ${g.min.join(' ')} ${g.max.join(' ')} false disk true`);
  }
  return out;
}