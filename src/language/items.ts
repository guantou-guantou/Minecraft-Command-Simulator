import type { Nbt } from '../nbt/nbt.ts';

export interface Item {
  /** Preserved stack metadata for structure round trips. */
  rawNbt?: Nbt;
  id: string;
  count: number;
  data: number;
  components: Record<string, unknown>;
}

export type Inventory = Record<string, Item>;

export const MAX_ITEM_COUNT = 32767;

/**
 * The data value the game works with. `replaceitem` and `hasitem` take any number, and one outside 0 to 32767 acts as 0 (typed in the
 * game with negative numbers, 32768 and 65541, 2026-12-24). It does not wrap around: 65541 is 0, not 5.
 */
export const itemData = (n: number) => (n >= 0 && n <= 32767 ? n : 0);

export function maxStack(id: string): number {
  const n = id.replace(/^minecraft:/, '');
  if (
    /_(sword|pickaxe|axe|shovel|hoe|helmet|chestplate|leggings|boots|boat|minecart|potion)$/.test(n) ||
    n.startsWith('music_disc_') ||
    ['bow', 'crossbow', 'shield', 'elytra', 'fishing_rod', 'flint_and_steel', 'shears', 'trident', 'mace', 'saddle', 'cake', 'potion', 'minecart'].includes(n)
  ) return 1;
  if (n !== 'bucket' && n.endsWith('_bucket')) return 1;
  if (['ender_pearl', 'snowball', 'egg', 'bucket', 'banner', 'honey_bottle'].includes(n) || /_sign$/.test(n)) return 16;
  return 64;
}

const SLOTS: Record<string, { size: number; playerOnly: boolean }> = {
  'slot.weapon.mainhand': { size: 1, playerOnly: false },
  'slot.weapon.offhand': { size: 1, playerOnly: false },
  'slot.armor.head': { size: 1, playerOnly: false },
  'slot.armor.chest': { size: 1, playerOnly: false },
  'slot.armor.legs': { size: 1, playerOnly: false },
  'slot.armor.feet': { size: 1, playerOnly: false },
  'slot.armor.body': { size: 1, playerOnly: false },
  'slot.hotbar': { size: 9, playerOnly: true },
  'slot.inventory': { size: 27, playerOnly: true },
  'slot.enderchest': { size: 27, playerOnly: true },
};
const KNOWN_UNSUPPORTED = ['slot.saddle', 'slot.armor', 'slot.chest', 'slot.equippable'];

export interface SlotProblem {
  status: 'syntax_error' | 'unimplemented' | 'failed';
  message: string;
  /** The highest index of the slot type, when the index is out of range. */
  last?: number;
}

export function slotProblem(slot: string, index: number, isPlayer: boolean): SlotProblem | null {
  const s = SLOTS[slot];
  if (!s) {
    return KNOWN_UNSUPPORTED.includes(slot)
      ? { status: 'unimplemented', message: `Slot type ${slot} is not simulated yet` }
      : { status: 'syntax_error', message: `Unknown slot type "${slot}"` };
  }
  if (s.playerOnly && !isPlayer) return { status: 'failed', message: `Only players have ${slot} slots` };
  if (!Number.isInteger(index) || index < 0 || index >= s.size) {
    return { status: 'failed', message: `${slot} slot index must be between 0 and ${s.size - 1}, got ${index}`, last: s.size - 1 };
  }
  return null;
}

export const SLOT_NAMES = (): string[] => Object.keys(SLOTS);
export const slotSize = (slot: string): number | undefined => SLOTS[slot]?.size;

export const slotKey = (slot: string, index: number) => `${slot}:${index}`;

export function entitySlotKey(isPlayer: boolean, selected: number, slot: string, index: number): string {
  return isPlayer && slot === 'slot.weapon.mainhand' ? slotKey('slot.hotbar', selected) : slotKey(slot, index);
}

export const GIVE_ORDER: string[] = [
  ...Array.from({ length: 9 }, (_, i) => slotKey('slot.hotbar', i)),
  ...Array.from({ length: 27 }, (_, i) => slotKey('slot.inventory', i)),
];
export const CLEAR_ORDER: string[] = [
  ...GIVE_ORDER,
  ...['head', 'chest', 'legs', 'feet'].map((p) => slotKey(`slot.armor.${p}`, 0)),
  slotKey('slot.weapon.offhand', 0),
];

export const COLORED_SHULKER_BOX_IDS = [
  'minecraft:white_shulker_box',
  'minecraft:orange_shulker_box',
  'minecraft:magenta_shulker_box',
  'minecraft:light_blue_shulker_box',
  'minecraft:yellow_shulker_box',
  'minecraft:lime_shulker_box',
  'minecraft:pink_shulker_box',
  'minecraft:gray_shulker_box',
  'minecraft:light_gray_shulker_box',
  'minecraft:cyan_shulker_box',
  'minecraft:purple_shulker_box',
  'minecraft:blue_shulker_box',
  'minecraft:brown_shulker_box',
  'minecraft:green_shulker_box',
  'minecraft:red_shulker_box',
  'minecraft:black_shulker_box',
] as const;

export const SHULKER_BOX_IDS = [
  'minecraft:shulker_box',
  'minecraft:undyed_shulker_box',
  ...COLORED_SHULKER_BOX_IDS,
] as const;

export const CONTAINER_SIZE: Record<string, number> = {
  'minecraft:chest': 27,
  'minecraft:trapped_chest': 27,
  'minecraft:barrel': 27,
  ...Object.fromEntries(SHULKER_BOX_IDS.map((id) => [id, 27])),
  'minecraft:dispenser': 9,
  'minecraft:dropper': 9,
  'minecraft:hopper': 5,
};

export function containerProblem(blockId: string, index: number): string | null {
  const size = CONTAINER_SIZE[blockId];
  if (size === undefined) return `${blockId} is not a known container`;
  if (!Number.isInteger(index) || index < 0 || index >= size) return `slot.container index must be between 0 and ${size - 1} for ${blockId}, got ${index}`;
  return null;
}

/** JSON with the keys of every object in sorted order, so two components written in a different order compare equal. */
const stable = (v: unknown): string =>
  JSON.stringify(v, (_, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([p], [q]) => (p < q ? -1 : p > q ? 1 : 0))) : x));

// A cloned stack may hold opaque NBT (including bigint). Ignore the stack size and slot.
function extraData(item: Item) {
  if (item.rawNbt?.t !== 'compound') return '';
  const { Count, Slot, ...rest } = item.rawNbt.v;
  return JSON.stringify(rest, (_, value) => typeof value === 'bigint' ? value.toString() : value);
}

export const sameItemKind = (a: Item, b: Item) => a.id === b.id && a.data === b.data &&
  stable(a.components) === stable(b.components) && (a.rawNbt === b.rawNbt || extraData(a) === extraData(b));

export const fmtItem = (i: Item) => `${i.count}x ${i.id.replace(/^minecraft:/, '')}${i.data ? `:${i.data}` : ''}`;
