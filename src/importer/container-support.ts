/**
 * Container capabilities shared by planning and the NetEase workbench.
 *
 * Stack-request container ids are measured against the rental server
 * (2026-12-16, protocol 898), not copied from a newer Bedrock enum:
 *   chest / trapped chest / hopper / dispenser / dropper -> 7,
 *   barrel -> 59, shulker box -> 31.
 * UI window types are different again (hopper 8, dispenser 6, dropper 7, chest/barrel/shulker 0).
 */
import { SHULKER_BOX_IDS } from '../language/items.ts';

const SHULKERS = new Set<string>(SHULKER_BOX_IDS);
const CONSOLE_NBT = new Set<string>([
  'minecraft:chest',
  'minecraft:trapped_chest',
  'minecraft:barrel',
  'minecraft:hopper',
  'minecraft:dispenser',
  'minecraft:dropper',
  ...SHULKER_BOX_IDS,
]);
const SHULKER_EXTRA_NBT = new Set(['facing']);
const NO_EXTRA_NBT = new Set<string>();

/** Blocks whose NBT items can be rebuilt by the fixed console workbench. */
export function isConsoleNbtContainer(blockId: string): boolean {
  return CONSOLE_NBT.has(blockId);
}

export function isShulkerBox(blockId: string): boolean {
  return SHULKERS.has(blockId);
}

/** A shulker box item cannot be put inside another shulker box (vanilla server rule). */
export function nestedContainerProblem(parentBlockId: string, childBlockId: string): string | null {
  return isShulkerBox(parentBlockId) && isShulkerBox(childBlockId) ? 'shulker box cannot contain another shulker box' : null;
}

/** Extra block-entity fields accepted in a BDX container record. */
export function containerExtraNbtFields(blockId: string): ReadonlySet<string> {
  return isShulkerBox(blockId) ? SHULKER_EXTRA_NBT : NO_EXTRA_NBT;
}

/** ItemStackRequest container id for an open block container, or undefined when not measured. */
export function stackContainerForBlock(blockId: string): number | undefined {
  if (blockId === 'minecraft:chest' || blockId === 'minecraft:trapped_chest' || blockId === 'minecraft:hopper'
    || blockId === 'minecraft:dispenser' || blockId === 'minecraft:dropper') return 7;
  if (blockId === 'minecraft:barrel') return 59;
  if (isShulkerBox(blockId)) return 31;
  return undefined;
}
