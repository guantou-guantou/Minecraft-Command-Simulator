import { buildBdx } from '../../bdx/bdx.ts';
import { entityCommandCells } from '../../bdx/entity-commands.ts';
import { extent } from '../../engine/extent.ts';
import { exportSceneBlocks } from '../../engine/scene-export.ts';
import type { Dimension } from '../../language/dimension.ts';
import type { Program, Vec3 } from '../../language/types.ts';

export const toBase64 = (b: Uint8Array) => {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
};

/**
 * The starting scene of the script (one dimension) as BDX content, the way the Structures panel's "Export whole scene as .bdx" builds it:
 * entities become a self-destructing command block chain. `origin` is where the lowest corner stands in script coordinates.
 */
export function sceneToBdx(program: Program, dim: Dimension): { content: Uint8Array; origin: Vec3; blocks: number; commands: number; entities: number } {
  const r = exportSceneBlocks(program, dim);
  const live = r.entities.filter((e) => e.type !== 'minecraft:player');
  let cells = r.cells;
  if (live.length) {
    const maxZ = Math.max(0, extent(r.cells.map((c) => c.pos[2]))[1], extent(live.map((e) => Math.floor(e.pos[2])))[1]);
    cells = [...cells, ...entityCommandCells(live, { start: [0, 0, maxZ + 2], selfDestruct: true }).cells];
  }
  const { content, stats } = buildBdx(cells);
  return { content, origin: r.origin, blocks: stats.blocks, commands: stats.commandBlocks, entities: live.length };
}
