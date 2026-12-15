import type { SavedEntity } from '../engine/structure.ts';
import type { BdxCell } from './bdx.ts';
import { entityCommandCells } from './entity-commands.ts';

export interface BdxEntityOptions {
  entityCommands?: boolean;
  selfDestruct?: boolean;
}

/** Keep the original import anchor. The button can have a negative X offset. */
export function prepareBdxCells(cells: BdxCell[], entities: SavedEntity[], options: BdxEntityOptions = {}) {
  const live = entities.filter(e => e.type !== 'minecraft:player');
  if (!live.length || options.entityCommands === false) return { cells, omitted: live.length };
  let maxZ = 0;
  for (const c of cells) maxZ = Math.max(maxZ, c.pos[2]);
  for (const e of live) maxZ = Math.max(maxZ, Math.floor(e.pos[2]));
  const helper = entityCommandCells(live, { start: [0, 0, maxZ + 2], selfDestruct: options.selfDestruct ?? true });
  return { cells: [...cells, ...helper.cells], helper, omitted: 0 };
}
