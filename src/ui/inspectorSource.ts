import type { Entity } from '../engine/types.ts';
import type { BlockData } from '../engine/types.ts';
import type { Dimension } from '../language/dimension.ts';
import type { Program } from '../language/types.ts';

const bare = (id: string) => id.replace(/^minecraft:/, '');
const dmOf = (d: Dimension | undefined): Dimension => d ?? 'overworld';

/** The line an entity was declared on, when it can be told for sure: a declared name (`a = ent(...)`) of the same type. */
export function sourceOfEntity(program: Program, e: Entity): number | null {
  if (!e.handle) return null;
  const d = program.entities.find((x) => x.handle === e.handle && bare(x.type) === bare(e.type) && dmOf(x.dm) === e.dim);
  return d && d.line > 0 ? d.line : null;
}

/**
 * Where a block in the world comes from in the script, or null when that cannot be told for sure:
 * a command block whose chain line still holds the same command, or a block/fill declaration that still covers the cell
 * with the same block type. A block that commands moved or changed gets no jump.
 */
export function sourceOfBlock(program: Program, b: BlockData, dm: Dimension, cell: string): { line: number; kind: 'chain' | 'decl' } | null {
  if (b.cb && b.cb.line > 0 && program.chains.some((c) => c.nodes.some((n) => n.line === b.cb!.line && n.command === b.cb!.command))) return { line: b.cb.line, kind: 'chain' };
  const [x, y, z] = cell.split(',').map(Number);
  const decl = program.blocks.find((d) => dmOf(d.dm) === dm && d.position[0] === x && d.position[1] === y && d.position[2] === z && bare(d.type) === bare(b.id));
  if (decl && decl.line > 0) return { line: decl.line, kind: 'decl' };
  const fill = program.fills.find((f) => {
    if (dmOf(f.dm) !== dm || bare(f.type) !== bare(b.id)) return false;
    const lo = [0, 1, 2].map((i) => Math.min(f.from[i], f.to[i]));
    const hi = [0, 1, 2].map((i) => Math.max(f.from[i], f.to[i]));
    return [x, y, z].every((v, i) => v >= lo[i] && v <= hi[i]);
  });
  return fill && fill.line > 0 ? { line: fill.line, kind: 'decl' } : null;
}
