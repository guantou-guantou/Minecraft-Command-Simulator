import type { BlockStates, Vec3 } from '../language/types.ts';
import type { Nbt } from '../nbt/nbt.ts';

/** One stack that has to be present in a container after the console workbench has run. */
export interface ConsoleBannerSpec {
  patterns: { pattern: string; color: number }[];
  type: number;
}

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
  /** Banner patterns; the base color is `data`. Built by a temporary placed banner. */
  banner?: ConsoleBannerSpec;
  /** Player-head owner NBT (`SkullOwner`). Built as a temporary placed head. */
  skullOwner?: Nbt;
  /**
   * A nested container item: place this container block in a temporary spot, fill it with
   * `items`, pick it with creative +DATA, and move the resulting item into this slot. The
   * block's items may themselves contain nested container specs.
   */
  nested?: NestedContainerSpec;
}

/** A container item's block plus its recursive contents. */
export interface NestedContainerSpec {
  block: { id: string; states: BlockStates };
  items: ConsoleItemSpec[];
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
