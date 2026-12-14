/**
 * Reads a structure file from disk into cells, the way the Structures panel does for the UI.
 *
 * BDX: `BD@` + brotli, `BDZ` + gzip, or bare content. mcstructure: NBT (little endian).
 * Node only (fs, zlib).
 */
import { readFileSync } from 'node:fs';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { bdxToCells, parseBdx, templateCells } from '../bdx/bdx.ts';
import type { BdxCell } from '../bdx/bdx.ts';
import type { SavedEntity } from '../engine/structure.ts';
import { importMcstructure } from '../nbt/mcstructure.ts';

export interface LoadedStructure {
  name: string;
  format: 'bdx' | 'mcstructure';
  cells: BdxCell[];
  entities: SavedEntity[];
  warnings: string[];
}

export function loadStructureFile(path: string): LoadedStructure {
  const bytes = new Uint8Array(readFileSync(path));
  const name = path.replace(/^.*[\\/]/, '');
  if (looksLikeBdx(bytes)) {
    const parsed = parseBdx(unwrapBdx(bytes));
    const { cells, warnings } = bdxToCells(parsed);
    return { name, format: 'bdx', cells, entities: [], warnings: [...parsed.warnings, ...warnings] };
  }
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) throw new Error('.mcworld（zip 存档）还没有实现，目前只支持 .bdx 和 .mcstructure');
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) throw new Error('.schematic / .schem（gzip 压缩的 NBT）还没有实现，目前只支持 .bdx 和 .mcstructure');
  const template = importMcstructure(bytes);
  return { name, format: 'mcstructure', cells: templateCells(template), entities: template.entities, warnings: [] };
}

export function looksLikeBdx(bytes: Uint8Array): boolean {
  return bytes.length > 3 && bytes[0] === 0x42 && bytes[1] === 0x44 && (bytes[2] === 0x40 || bytes[2] === 0x5a || bytes[2] === 0x58);
}

/** Strips the `BD@`/`BDZ` wrapper and decompresses; a bare `BDX\0` content is returned as is. */
export function unwrapBdx(bytes: Uint8Array): Uint8Array {
  if (bytes.length > 3 && bytes[0] === 0x42 && bytes[1] === 0x44 && bytes[2] === 0x40) {
    return new Uint8Array(brotliDecompressSync(bytes.subarray(3)));
  }
  if (bytes.length > 3 && bytes[0] === 0x42 && bytes[1] === 0x44 && bytes[2] === 0x5a) {
    return new Uint8Array(gunzipSync(bytes.subarray(3)));
  }
  return bytes;
}
