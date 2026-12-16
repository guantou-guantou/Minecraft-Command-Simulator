import type { Vec3 } from '../language/types.ts';
import type { BlockStates } from '../language/types.ts';
import type { FaceName } from '../resources/geometry.ts';

/** A box inside one block cell, in 0..1 cell coordinates. */
export interface Box {
  lo: Vec3;
  hi: Vec3;
  /** Hopper parts select the rim, interior or exterior from the pack. */
  topTexture?: FaceName;
}

export type Shape =
  | { kind: 'none' }
  | { kind: 'cube'; opaque: boolean; tint?: Tint; alpha?: number }
  | { kind: 'boxes'; boxes: Box[]; tint?: Tint; alpha?: number; /** Liquids: the colour applies to every face, not only the top. */ tintAll?: boolean; /** Panes and bars: the thin faces use the edge texture, the wide ones the face texture. */ edge?: boolean }
  | { kind: 'cross'; tint?: Tint };

export type Tint = [number, number, number];

/** Looks up the block at a neighbouring cell (null for air or outside the world). */
export type Neighbour = (dx: number, dy: number, dz: number) => { id: string; states: BlockStates } | null;

const px = (a: number, b: number, c: number, d: number, e: number, f: number): Box => ({ lo: [a / 16, b / 16, c / 16], hi: [d / 16, e / 16, f / 16] });
const bare = (id: string) => id.replace(/^minecraft:/, '');
const st = (s: BlockStates, ...keys: string[]) => keys.map((k) => s[k]).find((v) => v !== undefined);

/** Directions as Bedrock numbers them in `weirdo_direction` and `direction`: 0 east, 1 west, 2 south, 3 north. */
const DIR4: Vec3[] = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]];
/** `minecraft:cardinal_direction` values. */
const CARDINAL: Record<string, Vec3> = { east: [1, 0, 0], west: [-1, 0, 0], south: [0, 0, 1], north: [0, 0, -1] };

const GRASS: Tint = [0.57, 0.74, 0.35];
const FOLIAGE: Tint = [0.47, 0.68, 0.19];
const WATER: Tint = [0.25, 0.45, 0.9];

/** Blocks a neighbour face can be hidden behind: full cubes you cannot see through. */
const SEE_THROUGH = /(glass|leaves|^ice$|slime|honey|barrier|^air$|water|lava|portal|^light|^structure_void|^allow|^deny|^border|sapling|flower|tulip|orchid|allium|bluet|dandelion|poppy|cornflower|lily|fern|grass$|^tall_|deadbush|mushroom$|^vine|torch|rail|^web$|^fire|^soul_fire|^bamboo$|^sugar_cane|^reeds|^kelp|seagrass|lantern|chain|^iron_bars|_pane$|^carpet|_carpet)/;

/** Blocks drawn blended after the opaque ones, back to front. */
const TRANSLUCENT = /glass|^ice$|frosted_ice|slime|honey_block/;
const CLEAR = 0.999;

/** The blend alpha a block is drawn with when it is held or displayed as an item (glass, ice, slime and honey are see-through, with the alpha of their texture), or undefined for an opaque one. */
export const translucentAlpha = (id: string): number | undefined => (TRANSLUCENT.test(bare(id)) ? CLEAR : undefined);

const CROSS = /^(short_grass|tall_grass|fern|large_fern|deadbush|yellow_flower|red_flower|brown_mushroom|red_mushroom|[a-z_]*sapling|[a-z_]*tulip|allium|azure_bluet|blue_orchid|cornflower|dandelion|poppy|oxeye_daisy|lily_of_the_valley|wither_rose|torchflower|pink_petals|reeds|sugar_cane|web)$/;

const sameFamily = (n: { id: string } | null, test: RegExp) => !!n && test.test(bare(n.id));
const solid = (n: { id: string } | null) => !!n && !SEE_THROUGH.test(bare(n.id)) && !/(_slab|_stairs|_door|trapdoor|_wall|_fence|button|pressure_plate|snow_layer|chest|bed$|sign|skull|head)/.test(bare(n.id)) || (!!n && /_double_slab$/.test(bare(n.id)));

/** The arms of a post (fence, wall, pane): which of east, north, south, west connect, from the neighbours. */
function connections(near: Neighbour, same: RegExp): boolean[] {
  return ([[1, 0], [0, -1], [0, 1], [-1, 0]] as const).map(([dx, dz]) => {
    const n = near(dx, 0, dz);
    return sameFamily(n, same) || solid(n);
  });
}

const isTrue = (v: unknown) => v === true || v === 1;
const cw = (d: Vec3): Vec3 => [-d[2], 0, d[0]];
const ccw = (d: Vec3): Vec3 => [d[2], 0, -d[0]];
const same = (a: Vec3, b: Vec3) => a[0] === b[0] && a[2] === b[2];
const neg = (d: Vec3): Vec3 => [-d[0], 0, -d[2]];

/** The part of a cell on the side(s) the vectors point to: each x or z component of +1 or -1 keeps one half of that axis. */
function half(y0: number, y1: number, ...vs: Vec3[]): Box {
  const r = [[0, 16], [y0, y1], [0, 16]];
  for (const v of vs) for (const i of [0, 2]) if (v[i] !== 0) r[i] = v[i] > 0 ? [8, 16] : [0, 8];
  return px(r[0][0], r[1][0], r[2][0], r[0][1], r[1][1], r[2][1]);
}

/**
 * Stairs: a slab and one or two upper parts. The shape (straight, inner or outer corner) comes from the stairs next to it, as
 * in the Java edition (the game joins stairs the same way; Bedrock's own `minecraft:corner` state is not used). The direction
 * numbers (0 east, 1 west, 2 south, 3 north = the side of the tall part) are NOT verified in game.
 */
function stairBoxes(states: BlockStates, near: Neighbour): Box[] {
  const up = isTrue(st(states, 'upside_down_bit'));
  const d = DIR4[Number(st(states, 'weirdo_direction') ?? 0) & 3];
  const stair = (n: ReturnType<Neighbour>) => (n && /_stairs$/.test(bare(n.id)) && isTrue(st(n.states, 'upside_down_bit')) === up ? DIR4[Number(st(n.states, 'weirdo_direction') ?? 0) & 3] : null);
  const at = (v: Vec3) => stair(near(v[0], 0, v[2]));
  const canTake = (v: Vec3) => {
    const n = at(v);
    return !n || !same(n, d);
  };
  let shape: 'straight' | 'outer_left' | 'outer_right' | 'inner_left' | 'inner_right' = 'straight';
  const front = at(d);
  if (front && front[0] * d[0] + front[2] * d[2] === 0 && canTake(neg(front))) shape = same(front, ccw(d)) ? 'outer_left' : 'outer_right';
  else {
    const back = at(neg(d));
    if (back && back[0] * d[0] + back[2] * d[2] === 0 && canTake(back)) shape = same(back, ccw(d)) ? 'inner_left' : 'inner_right';
  }
  const [y0, y1] = up ? [0, 8] : [8, 16];
  const side = shape.endsWith('left') ? ccw(d) : cw(d);
  const upper = shape === 'straight' ? [half(y0, y1, d)] : shape.startsWith('outer') ? [half(y0, y1, d, side)] : [half(y0, y1, d), half(y0, y1, neg(d), side)];
  return [up ? px(0, 8, 0, 16, 16, 16) : px(0, 0, 0, 16, 8, 16), ...upper];
}

export function shapeOf(id: string, states: BlockStates, near: Neighbour): Shape {
  const name = bare(id);
  if (name === 'hopper') {
    const facing = Number(states.facing_direction);
    const spout = facing === 2 ? px(6, 4, 0, 10, 8, 4)
      : facing === 3 ? px(6, 4, 12, 10, 8, 16)
      : facing === 4 ? px(0, 4, 6, 4, 8, 10)
      : facing === 5 ? px(12, 4, 6, 16, 8, 10)
      : px(6, 0, 6, 10, 4, 10);
    const part = (box: Box, topTexture: FaceName): Box => ({ ...box, topTexture });
    return { kind: 'boxes', boxes: [
      part(px(0, 10, 0, 16, 11, 16), 'down'), // basin floor
      part(px(0, 11, 0, 16, 16, 2), 'up'), part(px(0, 11, 14, 16, 16, 16), 'up'),
      part(px(0, 11, 2, 2, 16, 14), 'up'), part(px(14, 11, 2, 16, 16, 14), 'up'),
      part(px(4, 4, 4, 12, 10, 12), 'north'), part(spout, 'north'),
    ] };
  }
  if (name === 'air' || name === 'cave_air' || name === 'void_air' || name === 'structure_void' || name === 'light_block' || /^light_block_/.test(name) || name === 'barrier' || name === 'allow' || name === 'deny' || name === 'border_block') return { kind: 'none' };
  if (name === 'water' || name === 'flowing_water' || name === 'lava' || name === 'flowing_lava') {
    const depth = Number(st(states, 'liquid_depth') ?? 0);
    const h = depth >= 8 ? 1 : depth === 0 ? 14 / 16 : (8 - depth) / 9;
    const above = near(0, 1, 0);
    return { kind: 'boxes', boxes: [{ lo: [0, 0, 0], hi: [1, above && /water|lava/.test(bare(above.id)) ? 1 : h, 1] }], tint: name.includes('water') ? WATER : undefined, alpha: name.includes('water') ? 0.7 : undefined, tintAll: true };
  }
  if (CROSS.test(name)) return { kind: 'cross', tint: /grass|fern|sugar_cane|reeds/.test(name) ? GRASS : undefined };
  if (/_double_slab$/.test(name)) return { kind: 'cube', opaque: true };
  if (/_slab$/.test(name)) {
    const top = st(states, 'minecraft:vertical_half') === 'top';
    return { kind: 'boxes', boxes: [top ? px(0, 8, 0, 16, 16, 16) : px(0, 0, 0, 16, 8, 16)] };
  }
  if (/_stairs$/.test(name)) return { kind: 'boxes', boxes: stairBoxes(states, near) };
  if (/_carpet$/.test(name) || name === 'carpet' || name === 'moss_carpet') return { kind: 'boxes', boxes: [px(0, 0, 0, 16, 1, 16)] };
  if (/_pressure_plate$/.test(name)) return { kind: 'boxes', boxes: [px(1, 0, 1, 15, 1, 15)] };
  if (name === 'snow_layer') return { kind: 'boxes', boxes: [px(0, 0, 0, 16, (Number(st(states, 'height') ?? 0) + 1) * 2, 16)] };
  if (/torch$/.test(name) && !/redstone_torch_unlit/.test(name)) return { kind: 'boxes', boxes: [px(7, 0, 7, 9, 10, 9)] };
  if (/_fence$/.test(name) || name === 'fence') {
    const [e, n, s, w] = connections(near, /_fence$|^fence$|_fence_gate$/);
    const boxes = [px(6, 0, 6, 10, 16, 10)];
    for (const [on, a] of [[e, [10, 16, 7, 9]], [w, [0, 6, 7, 9]], [n, [7, 9, 0, 6]], [s, [7, 9, 10, 16]]] as const) {
      if (on) for (const [y0, y1] of [[6, 9], [12, 15]]) boxes.push(px(a[0], y0, a[2], a[1], y1, a[3]));
    }
    return { kind: 'boxes', boxes };
  }
  if (/_pane$/.test(name) || name === 'iron_bars' || /_bars$/.test(name)) {
    const alpha = TRANSLUCENT.test(name) ? CLEAR : undefined;
    const [e, n, s, w] = connections(near, /_pane$|^iron_bars$|_bars$/);
    if (e && w && !n && !s) return { kind: 'boxes', boxes: [px(0, 0, 7, 16, 16, 9)], alpha, edge: true };
    if (n && s && !e && !w) return { kind: 'boxes', boxes: [px(7, 0, 0, 9, 16, 16)], alpha, edge: true };
    const boxes = [px(7, 0, 7, 9, 16, 9)];
    if (e) boxes.push(px(9, 0, 7, 16, 16, 9));
    if (w) boxes.push(px(0, 0, 7, 7, 16, 9));
    if (n) boxes.push(px(7, 0, 0, 9, 16, 7));
    if (s) boxes.push(px(7, 0, 9, 9, 16, 16));
    return { kind: 'boxes', boxes, alpha, edge: true };
  }
  if (/_wall$/.test(name)) {
    const [e, n, s, w] = connections(near, /_wall$|_fence_gate$/);
    const tall = sameFamily(near(0, 1, 0), /_wall$/);
    const h = tall ? 16 : 14;
    const boxes: Box[] = [];
    if (e) boxes.push(px(11, 0, 5, 16, h, 11));
    if (w) boxes.push(px(0, 0, 5, 5, h, 11));
    if (n) boxes.push(px(5, 0, 0, 11, h, 5));
    if (s) boxes.push(px(5, 0, 11, 11, h, 16));
    const straight = (e && w && !n && !s) || (n && s && !e && !w);
    if (!straight || tall) boxes.push(px(4, 0, 4, 12, 16, 12));
    return { kind: 'boxes', boxes };
  }
  if (/_trapdoor$/.test(name) || name === 'trapdoor') {
    const open = st(states, 'open_bit') === true || st(states, 'open_bit') === 1;
    const up = st(states, 'upside_down_bit') === true || st(states, 'upside_down_bit') === 1;
    if (!open) return { kind: 'boxes', boxes: [up ? px(0, 13, 0, 16, 16, 16) : px(0, 0, 0, 16, 3, 16)] };
    const d = DIR4[Number(st(states, 'direction') ?? 0) & 3];
    return { kind: 'boxes', boxes: [d[0] > 0 ? px(13, 0, 0, 16, 16, 16) : d[0] < 0 ? px(0, 0, 0, 3, 16, 16) : d[2] > 0 ? px(0, 0, 13, 16, 16, 16) : px(0, 0, 0, 16, 16, 3)] };
  }
  if (/(^|_)chest$/.test(name) && !/minecart/.test(name)) return { kind: 'boxes', boxes: [px(1, 0, 1, 15, 14, 15)] };
  if (name === 'bed') {
    const d = [[0, 1], [-1, 0], [0, -1], [1, 0]][Number(st(states, 'direction') ?? 0) & 3];
    const sign = isTrue(st(states, 'head_piece_bit')) ? 1 : -1;
    const ex = d[0] * sign;
    const ez = d[1] * sign;
    const xs = ez !== 0 ? [[0, 3], [13, 16]] : [ex > 0 ? [13, 16] : [0, 3]];
    const zs = ex !== 0 ? [[0, 3], [13, 16]] : [ez > 0 ? [13, 16] : [0, 3]];
    return { kind: 'boxes', boxes: [px(0, 3, 0, 16, 9, 16), ...xs.flatMap((x) => zs.map((z) => px(x[0], 0, z[0], x[1], 3, z[1])))] };
  }
  if (/_standing_sign$/.test(name) || name === 'standing_sign') {
    const dir = Number(st(states, 'ground_sign_direction') ?? 0);
    const alongX = ((dir + 2) >> 2) % 2 === 0;
    return { kind: 'boxes', boxes: [alongX ? px(0, 8, 7, 16, 16, 9) : px(7, 8, 0, 9, 16, 16), px(7, 0, 7, 9, 8, 9)] };
  }
  if (/_wall_sign$/.test(name) || name === 'wall_sign') {
    const f = Number(st(states, 'facing_direction') ?? 2);
    return { kind: 'boxes', boxes: [f === 2 ? px(0, 4, 14, 16, 12, 16) : f === 3 ? px(0, 4, 0, 16, 12, 2) : f === 4 ? px(14, 4, 0, 16, 12, 16) : px(0, 4, 0, 2, 12, 16)] };
  }
  if (/_door$/.test(name) || name === 'wooden_door') {
    const d = CARDINAL[String(st(states, 'minecraft:cardinal_direction') ?? 'north')] ?? CARDINAL.north;
    const open = st(states, 'open_bit') === true || st(states, 'open_bit') === 1;
    const hinge = st(states, 'door_hinge_bit') === true || st(states, 'door_hinge_bit') === 1;
    const side = open ? (hinge ? [d[2], 0, -d[0]] : [-d[2], 0, d[0]]) : d;
    return { kind: 'boxes', boxes: [side[0] > 0 ? px(13, 0, 0, 16, 16, 16) : side[0] < 0 ? px(0, 0, 0, 3, 16, 16) : side[2] > 0 ? px(0, 0, 13, 16, 16, 16) : px(0, 0, 0, 16, 16, 3)] };
  }
  if (/leaves$/.test(name)) return { kind: 'cube', opaque: false, tint: FOLIAGE };
  return { kind: 'cube', opaque: !SEE_THROUGH.test(name), alpha: TRANSLUCENT.test(name) ? CLEAR : undefined };
}

export const GRASS_TOP = GRASS;

/**
 * The textures of a block with a front face (a chest): the pack's blocks.json gives the front as `south`; this turns it to
 * the side the block faces, and the opposite one gets the pack's `north` texture.
 */
export function orientFront(f: Record<FaceName, string>, facing: FaceName): Record<FaceName, string> {
  const opposite: Record<FaceName, FaceName> = { down: 'up', up: 'down', north: 'south', south: 'north', west: 'east', east: 'west' };
  const out = { ...f, north: f.east, south: f.east, east: f.east, west: f.west };
  out[facing] = f.south;
  out[opposite[facing]] = f.north;
  return out;
}

/** For a command block: which of the six faces shows the pack's `north` (front), `south` (back), and the sides, given facing_direction (0 down, 1 up, 2 north, 3 south, 4 west, 5 east). */
export function orientFaces(facing: number, f: Record<FaceName, string>): Record<FaceName, string> {
  const front: FaceName = (['down', 'up', 'north', 'south', 'west', 'east'] as FaceName[])[facing] ?? 'north';
  const back: Record<FaceName, FaceName> = { down: 'up', up: 'down', north: 'south', south: 'north', west: 'east', east: 'west' };
  const out = { ...f };
  const side = f.east;
  for (const k of Object.keys(out) as FaceName[]) out[k] = side;
  out[front] = f.north;
  out[back[front]] = f.south;
  const rest = (['up', 'down'] as FaceName[]).filter((k) => k !== front && k !== back[front]);
  for (const k of rest) out[k] = f.up;
  return out;
}
