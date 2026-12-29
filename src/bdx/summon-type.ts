/**
 * The name that `summon` takes for an entity type. The game saves villagers as villager_v2, but only summons them by
 * the old name (probe pack 11b, C). Every command that summons saved entities goes through here.
 */
export const summonType = (type: string): string => type.replace(/^(minecraft:)?villager_v2$/, '$1villager');
