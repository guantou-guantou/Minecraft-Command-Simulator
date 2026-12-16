import type { BlockStates, Vec3 } from '../language/types.ts';

/** One stack that has to be present in a container after the console workbench has run. */
export interface ConsoleItemSpec {
  slot: number;
  id: string;
  count: number;
  data: number;
  /** `display.Name` from the source item; when set, an anvil adds the name. */
  customName?: string;
  /** `tag.ench` mapped to command names and levels; generated with `/enchant`. */
  enchantments?: Record<string, number>;
  /** `tag.Trim`: generated with a smithing table. */
  trim?: { material: string; pattern: string };
}

/** A whole container rebuilt in a temporary chest and cloned into the imported world. */
export interface ConsoleContainerTask {
  pos: Vec3;
  block: { id: string; states: BlockStates };
  items: ConsoleItemSpec[];
}

export interface ConsoleContainerResult {
  ok: boolean;
  detail: string;
}
