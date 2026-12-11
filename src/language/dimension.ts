/**
 * Dimensions. Bedrock has `overworld`, `nether` and `the_end`; NetEase adds 18 more, `dm3` to `dm20`: they have the
 * terrain of the overworld, but their respawn points, portals and the like work differently, and they can only be
 * entered with `execute in <name> run tp ...`. Pure: no engine or UI imports.
 */
export type Dimension = 'overworld' | 'nether' | 'the_end' | `dm${number}`;

export const NETEASE_DIMENSIONS: Dimension[] = Array.from({ length: 18 }, (_, i) => `dm${i + 3}` as Dimension);
export const DIMENSIONS: Dimension[] = ['overworld', 'nether', 'the_end', ...NETEASE_DIMENSIONS];

const KNOWN = new Set<string>(DIMENSIONS);

/** The dimension a name stands for (`nether`, `dm5`, ...), or null when it is none. */
export const parseDimension = (name: string): Dimension | null => (KNOWN.has(name) ? (name as Dimension) : null);

export const DIMENSION_LIST_TEXT = 'overworld, nether, the_end or dm3 to dm20';

/** `coordinate_scale`: `execute in` moves a position by the ratio of the old to the new scale. Only the nether differs. */
export const coordinateScale = (d: Dimension): number => (d === 'nether' ? 8 : 1);
