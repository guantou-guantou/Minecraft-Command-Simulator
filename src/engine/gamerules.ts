export type GameRuleValue = boolean | number;

const BOOL_DEFAULTS: Record<string, boolean> = {
  commandblockoutput: true, dodaylightcycle: true, doentitydrops: true, dofiretick: true, recipesunlock: true,
  dolimitedcrafting: false, domobloot: true, domobspawning: true, dotiledrops: true, doweathercycle: true,
  drowningdamage: true, falldamage: true, firedamage: true, keepinventory: false, mobgriefing: true, pvp: true,
  showcoordinates: false, locatorbar: true, showdaysplayed: false, naturalregeneration: true, tntexplodes: true,
  sendcommandfeedback: true, doinsomnia: true, commandblocksenabled: true, doimmediaterespawn: false,
  showdeathmessages: true, showtags: true, freezedamage: true, respawnblocksexplode: true, showbordereffect: true,
  showrecipemessages: true, projectilescanbreakblocks: true, tntexplosiondropdecay: false,
};

const INT_DEFAULTS: Record<string, number> = {
  maxcommandchainlength: 65535, randomtickspeed: 1, functioncommandlimit: 10000, spawnradius: 10, playerssleepingpercentage: 100,
};

export const GAMERULE_DEFAULTS: Record<string, GameRuleValue> = { ...BOOL_DEFAULTS, ...INT_DEFAULTS };

/** `/gamerule` without a rule: the names as the game writes them, in its order. The chat cuts the line after 600 characters (probe pack 10). */
const LISTED = [
  'commandBlockOutput', 'doDayLightCycle', 'doEntityDrops', 'doFireTick', 'recipesUnlock', 'doLimitedCrafting', 'doMobLoot', 'doMobSpawning',
  'doTileDrops', 'doWeatherCycle', 'drowningDamage', 'fallDamage', 'fireDamage', 'keepInventory', 'mobGriefing', 'pvp', 'showCoordinates',
  'locatorBar', 'showDaysPlayed', 'naturalRegeneration', 'tntExplodes', 'sendCommandFeedback', 'maxCommandChainLength', 'doInsomnia',
  'commandBlocksEnabled', 'randomTickSpeed', 'doImmediateRespawn',
];
const LIST_MAX = 600;

export function listGamerules(rules: Record<string, GameRuleValue>): string {
  const seen = new Set(LISTED.map((n) => n.toLowerCase()));
  const all = [...LISTED, ...Object.keys(GAMERULE_DEFAULTS).filter((n) => !seen.has(n))];
  const text = all.map((n) => `${n} = ${rules[n.toLowerCase()]}`).join(', ');
  return text.length > LIST_MAX ? `${text.slice(0, LIST_MAX)}...` : text;
}

export const isIntRule = (name: string) => name in INT_DEFAULTS;

/** Rules whose value changes how the simulator behaves; every other rule is stored and reported only. */
export const ENFORCED_RULES = ['commandblocksenabled', 'maxcommandchainlength', 'sendcommandfeedback'];
