/** Bedrock trim pattern names in a Trim NBT compound and their template item ids. */
export const TRIM_PATTERN_TEMPLATES: Record<string, string> = Object.fromEntries([
  'bolt',
  'coast',
  'dune',
  'eye',
  'flow',
  'host',
  'raiser',
  'rib',
  'sentry',
  'shaper',
  'silence',
  'snout',
  'spire',
  'tide',
  'vex',
  'ward',
  'wayfinder',
  'wild',
].map((pattern) => [pattern, `minecraft:${pattern}_armor_trim_smithing_template`]));

/** Bedrock trim material names in a Trim NBT compound and the smithing ingredient item ids. */
export const TRIM_MATERIAL_ITEMS: Record<string, string> = {
  amethyst: 'minecraft:amethyst_shard',
  copper: 'minecraft:copper_ingot',
  diamond: 'minecraft:diamond',
  emerald: 'minecraft:emerald',
  gold: 'minecraft:gold_ingot',
  iron: 'minecraft:iron_ingot',
  lapis: 'minecraft:lapis_lazuli',
  lapis_lazuli: 'minecraft:lapis_lazuli',
  netherite: 'minecraft:netherite_ingot',
  quartz: 'minecraft:quartz',
  redstone: 'minecraft:redstone',
  resin: 'minecraft:resin_brick',
};

export const trimTemplateItem = (pattern: string): string | undefined => TRIM_PATTERN_TEMPLATES[pattern];
export const trimMaterialItem = (material: string): string | undefined => TRIM_MATERIAL_ITEMS[material];

/**
 * The generic smithing-trim recipe network id on the NetEase 898 server, read from its
 * CraftingData packet. Keep it overridable because recipe network ids are server data.
 */
export const DEFAULT_SMITHING_TRIM_RECIPE_NET_ID = 1082;
