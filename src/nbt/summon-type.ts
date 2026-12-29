/**
 * The type to write in `/summon` for an entity type found in a structure or in the world. The game saves villagers as
 * `minecraft:villager_v2` but only summons them as `villager` (probe pack 11b, C). A `minecraft:` prefix stays as it is.
 * Every other type is returned unchanged.
 */
export const summonType = (type: string): string => type.replace(/^(minecraft:)?villager_v2$/, '$1villager');
