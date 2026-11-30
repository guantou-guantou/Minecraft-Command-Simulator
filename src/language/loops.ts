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
  /** Lowest and highest corner of the ring, and the cell of the first refresher (C). */
  min: Vec3;
  max: Vec3;
  c: Vec3;
  ringName: string;
  cName: string;
}

export function loopGeometry(chain: Chain, id: number): LoopGeometry | null {
  const info = chain.loops?.[id];
  if (!info || info.first < 0 || info.c < 0 || !chain.positioned) return null;
  const cells = chain.nodes.slice(info.first, info.first + info.size).map((n) => n.pos);
  const c = chain.nodes[info.c]?.pos;
  if (!c || cells.length !== info.size || cells.some((p) => !p)) return null;
  const all = cells as Vec3[];
  const min = [0, 1, 2].map((i) => Math.min(...all.map((p) => p[i]))) as Vec3;
  const max = [0, 1, 2].map((i) => Math.max(...all.map((p) => p[i]))) as Vec3;
  return { info, min, max, c, ringName: `${info.name}_ring`, cName: `${info.name}_c` };
}

/**
 * The commands to run once after the blocks of a loop are built: they save the two structures that the refresher blocks load
 * (the ring with a structure_void in the cell of C, so that C does not overwrite itself, and C alone).
 */
export function loopSetup(chain: Chain): string[] {
  const out: string[] = [];
  for (const id of Object.keys(chain.loops ?? {}).map(Number).sort((a, b) => a - b)) {
    const g = loopGeometry(chain, id);
    if (!g) continue;
    const at = (p: Vec3) => p.join(' ');
    out.push(
      `structure save ${g.cName} ${at(g.c)} ${at(g.c)} false disk true`,
      `setblock ${at(g.c)} structure_void`,
      `structure save ${g.ringName} ${at(g.min)} ${at(g.max)} false disk true`,
      `structure load ${g.cName} ${at(g.c)}`,
    );
  }
  return out;
}