import { ENCHANT_DATA, enchantById } from '../engine/enchant-data.ts';
import type { Item, Inventory } from '../language/items.ts';
import { byte, compound, list, short, string, type Nbt } from './nbt.ts';

const numberOf = (n: Nbt | undefined) => typeof n?.v === 'number' ? n.v : 0;
const BASIC = new Set(['Slot', 'Name', 'Count', 'Damage', 'WasPickedUp']);

function enchantments(tag?: Nbt): Record<string, number> {
  const out: Record<string, number> = {};
  const ench = tag?.t === 'compound' ? tag.v.ench : undefined;
  if (ench?.t === 'list') for (const e of ench.v) {
    if (e.t !== 'compound') continue;
    const id = numberOf(e.v.id);
    out[enchantById(id) ?? `id:${id}`] = numberOf(e.v.lvl);
  }
  return out;
}

export function itemFrom(c: Nbt): Item | null {
  if (c.t !== 'compound' || c.v.Name?.t !== 'string' || !c.v.Name.v || numberOf(c.v.Count) <= 0) return null;
  const ench = enchantments(c.v.tag);
  const components = Object.keys(ench).length ? { 'minecraft:enchantments': ench } : {};
  const item: Item = { id: c.v.Name.v, count: numberOf(c.v.Count), data: numberOf(c.v.Damage), components };
  // Keep opaque data with this stack, not its slot. A replacement must not inherit the old tags.
  if (Object.keys(c.v).some(k => !BASIC.has(k)) || numberOf(c.v.WasPickedUp)) item.rawNbt = c;
  return item;
}

export function containerItems(items: Nbt): Inventory {
  const inventory: Inventory = {};
  if (items.t === 'list') for (const entry of items.v) {
    const item = itemFrom(entry);
    if (entry.t === 'compound' && item) {
      const slot = entry.v.Slot;
      if (slot && typeof slot.v === 'number') inventory[`slot.container:${slot.v}`] = item;
    }
  }
  return inventory;
}

export function itemNbt(item: Item, slot?: number): Nbt {
  const raw = item.rawNbt?.t === 'compound' ? item.rawNbt.v : undefined;
  const v: Record<string, Nbt> = { ...(raw ?? { WasPickedUp: byte(0) }), Count: byte(item.count), Name: string(item.id) };
  if (!raw || raw.Damage || item.data) v.Damage = short(item.data);
  if (slot !== undefined) v.Slot = byte(slot);
  else delete v.Slot;
  const ench = (item.components['minecraft:enchantments'] ?? {}) as Record<string, number>;
  const previous = enchantments(v.tag);
  if (Object.keys(ench).length !== Object.keys(previous).length || Object.keys(ench).some(k => previous[k] !== ench[k])) {
    const tag = v.tag?.t === 'compound' ? { ...v.tag.v } : {};
    const entries = Object.entries(ench).flatMap(([name, lvl]) => {
      const id = ENCHANT_DATA[name]?.id ?? (/^id:\d+$/.test(name) ? Number(name.slice(3)) : undefined);
      return id === undefined ? [] : [compound({ id: short(id), lvl: short(lvl) })];
    });
    if (entries.length) tag.ench = list(10, entries);
    else delete tag.ench;
    if (Object.keys(tag).length) v.tag = compound(tag);
    else delete v.tag;
  }
  return compound(v);
}
