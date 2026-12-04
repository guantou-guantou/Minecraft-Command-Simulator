import { brotliCompressSync, brotliDecompressSync, constants, gunzipSync } from 'node:zlib';
import { bdxToCells, buildBdx, parseBdx, templateCells, type BdxCell } from '../../src/bdx/bdx.ts';
import { entityCommandCells } from '../../src/bdx/entity-commands.ts';
import { cellsToMcsim, type ToMcsimResult } from '../../src/convert/to-mcsim.ts';
import { extent } from '../../src/engine/extent.ts';
import { SceneExportError, exportScene, exportSceneBlocks } from '../../src/engine/scene-export.ts';
import { AIR } from '../../src/engine/world.ts';
import type { SavedEntity } from '../../src/engine/structure.ts';
import type { Vec3 } from '../../src/language/types.ts';
import { exportMcstructure, importMcstructure } from '../../src/nbt/mcstructure.ts';
import { functionWarning } from '../../src/export.ts';
import { physicalLine, programOf } from './service.ts';

/** Structure files <-> scripts: the same conversions as the Structures panel of the app, on bytes. */

/** Tells a .bdx from a .mcstructure and unpacks a .bdx (`BD@` = brotli, `BDZ` = gzip). */
export function decodeStructureFile(bytes: Uint8Array): { kind: 'bdx' | 'mcstructure'; content: Uint8Array } {
  const head = Buffer.from(bytes.subarray(0, 3)).toString('latin1');
  if (head === 'BD@') return { kind: 'bdx', content: brotliDecompressSync(bytes.subarray(3)) };
  if (head === 'BDZ') return { kind: 'bdx', content: gunzipSync(bytes.subarray(3)) };
  return { kind: 'mcstructure', content: bytes };
}

/** A BDX file: the `BD@` header and the brotli-compressed content (quality 6, like PhoenixBuilder). */
const bdxFile = (content: Uint8Array): Uint8Array =>
  Buffer.concat([Buffer.from('BD@'), brotliCompressSync(content, { params: { [constants.BROTLI_PARAM_QUALITY]: 6 } })]);

export type Failure = { ok: false; error: string; /** 0-based physical line of the script the problem is on. */ line?: number };

export interface ImportOptions {
  name: string;
  offset?: Vec3;
  fills?: boolean;
  entities?: boolean;
}

export type ImportResult = ({ ok: true; text: string; notes: string[]; stats: ToMcsimResult['stats'] } | Failure);

/** A .mcstructure or .bdx file as the text of a script. */
export function structureToScript(bytes: Uint8Array, o: ImportOptions): ImportResult {
  try {
    const file = decodeStructureFile(bytes);
    let cells: BdxCell[];
    let entities: SavedEntity[] = [];
    let warnings: string[] = [];
    if (file.kind === 'bdx') {
      const r = bdxToCells(parseBdx(file.content));
      cells = r.cells;
      warnings = r.warnings;
    } else {
      const template = importMcstructure(file.content);
      cells = templateCells(template);
      entities = template.entities;
    }
    const r = cellsToMcsim(cells, entities, { offset: o.offset ?? [0, 0, 0], fills: o.fills ?? true, entities: o.entities ?? true, source: o.name, warnings });
    return { ok: true, text: r.text, notes: r.notes, stats: r.stats };
  } catch (e) {
    return { ok: false, error: `Cannot read ${o.name}: ${(e as Error).message}` };
  }
}

export interface ExportInfo {
  ok: true;
  bytes: Uint8Array;
  /** The lowest corner of the scene in script coordinates: where to stand when importing it in the game. */
  origin: Vec3;
  notes: string[];
  warning?: string;
}

const chainCommands = (text: string) => programOf(text).chains.flatMap((c) => c.nodes.map((n) => n.command));

function guard(text: string): Failure | { warning?: string } {
  const program = programOf(text);
  if (program.diagnostics.length) return { ok: false, error: `The script has ${program.diagnostics.length} error(s); fix them first (see Problems).` };
  const warn = functionWarning(program, chainCommands(text));
  return warn.defined.length ? { warning: `The script defines ${warn.defined.length} function(s) (${warn.defined.join(', ')}); the exported scene does not contain them.` } : {};
}

const failure = (text: string, e: unknown): Failure => {
  if (!(e instanceof SceneExportError)) throw e;
  return { ok: false, error: e.message, ...(e.line ? { line: physicalLine(text, e.line) } : {}) };
};

/** The starting scene of the script (blocks, placed chains, entities) as a .mcstructure file. */
export function sceneToMcstructure(text: string): (ExportInfo & { size: Vec3; blocks: number; entities: number }) | Failure {
  const g = guard(text);
  if ('ok' in g) return g;
  try {
    const r = exportScene(programOf(text));
    return {
      ok: true, bytes: exportMcstructure(r.template), origin: r.template.origin, size: r.template.size, warning: g.warning,
      blocks: r.template.blocks.filter((b) => b.id !== AIR).length, entities: r.template.entities.length,
      notes: r.placed.map((p) => `chain ${p.chain} at ${p.pos.join(', ')}`),
    };
  } catch (e) {
    return failure(text, e);
  }
}

export interface BdxOptions {
  /** Turn entities into a chain of command blocks, because BDX cannot hold entities. */
  entityCommands?: boolean;
  /** The last block of that chain clears the helper area. */
  selfDestruct?: boolean;
}

/** The starting scene as a .bdx file (blocks only, entities optionally as a command block chain). */
export function sceneToBdx(text: string, o: BdxOptions = {}): (ExportInfo & { blocks: number; commandBlocks: number; blockEntities: number }) | Failure {
  const g = guard(text);
  if ('ok' in g) return g;
  try {
    const r = exportSceneBlocks(programOf(text));
    const notes = r.placed.map((p) => `chain ${p.chain} at ${p.pos.join(', ')}`);
    const live = r.entities.filter((e) => e.type !== 'minecraft:player');
    let cells: BdxCell[] = r.cells;
    if ((o.entityCommands ?? true) && live.length) {
      const maxZ = Math.max(0, extent(cells.map((c) => c.pos[2]))[1], extent(live.map((e) => Math.floor(e.pos[2])))[1]);
      const h = entityCommandCells(live, { start: [0, 0, maxZ + 2], selfDestruct: o.selfDestruct ?? true });
      cells = [...cells, ...h.cells];
      notes.push(`${h.stats.entities} entity(ies) became ${h.stats.commandBlocks} command block(s)`, ...h.notes);
    } else if (live.length) notes.push(`${live.length} entity(ies) were left out (BDX cannot hold entities)`);
    const { content, stats } = buildBdx(cells);
    return { ok: true, bytes: bdxFile(content), origin: r.origin, notes, warning: g.warning, blocks: stats.blocks, commandBlocks: stats.commandBlocks, blockEntities: stats.blockEntities };
  } catch (e) {
    return failure(text, e);
  }
}
