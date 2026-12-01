/** Our own 16 x 16 command block textures (pixel art, not the game's): one set per kind, drawn in code. */
export type Rgb = [number, number, number];
export type Tex = Rgb[][];
export type Kind = 'impulse' | 'chain' | 'repeat';
export interface Palette {
  base: Rgb;
  light: Rgb;
  dark: Rgb;
}

export const KINDS: Record<Kind, Palette> = {
  impulse: { base: [214, 126, 44], light: [240, 170, 92], dark: [138, 74, 22] },
  chain: { base: [78, 160, 98], light: [120, 204, 140], dark: [38, 98, 56] },
  repeat: { base: [128, 92, 190], light: [172, 138, 230], dark: [78, 52, 134] },
};
export const KIND_OF_MODE = { imp: 'impulse', cha: 'chain', rep: 'repeat' } as const;
const WHITE: Rgb = [250, 250, 250];

const blank = (c: Rgb): Tex => Array.from({ length: 16 }, () => Array.from({ length: 16 }, () => [...c] as Rgb));
const hash = (x: number, y: number) => ((x * 73856093) ^ (y * 19349663)) >>> 0;
function speckle(t: Tex, p: Palette): void {
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const h = hash(x, y) % 11;
      t[y][x] = h === 0 ? p.light : h === 1 ? p.dark : p.base;
    }
  }
}
function border(t: Tex, c: Rgb): void {
  for (let i = 0; i < 16; i++) t[0][i] = t[15][i] = t[i][0] = t[i][15] = c;
}

/** The arrow pointing up (toward the front): white with a dark outline; a conditional block gets a hollow one. */
export function side(p: Palette, conditional = false): Tex {
  const t = blank(p.base);
  speckle(t, p);
  const arrow = new Set<string>();
  for (let y = 2; y <= 7; y++) for (let x = 8 - (y - 1); x <= 7 + (y - 1); x++) arrow.add(`${x},${y}`);
  for (let y = 8; y <= 13; y++) for (let x = 6; x <= 9; x++) arrow.add(`${x},${y}`);
  const edge = new Set<string>();
  for (const key of arrow) {
    const [x, y] = key.split(',').map(Number);
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) if (!arrow.has(`${x + dx},${y + dy}`)) edge.add(`${x + dx},${y + dy}`);
  }
  for (const key of edge) {
    const [x, y] = key.split(',').map(Number);
    if (x >= 1 && x <= 14 && y >= 1 && y <= 14) t[y][x] = p.dark;
  }
  for (const key of arrow) {
    const [x, y] = key.split(',').map(Number);
    const inner = conditional && arrow.has(`${x + 1},${y}`) && arrow.has(`${x - 1},${y}`) && arrow.has(`${x},${y + 1}`) && arrow.has(`${x},${y - 1}`);
    t[y][x] = inner ? p.dark : WHITE;
  }
  border(t, p.dark);
  return t;
}

/** The face the signal leaves (the front, as in the game): the plain face with one small round dot in the middle. */
export function front(p: Palette): Tex {
  const t = blank(p.base);
  speckle(t, p);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const d = Math.hypot(x - 7.5, y - 7.5);
      if (d <= 3.1) t[y][x] = WHITE;
      else if (d <= 4.3) t[y][x] = p.dark;
    }
  }
  border(t, p.dark);
  return t;
}

/** The face the signal enters (the back): one big square frame. */
export function back(p: Palette): Tex {
  const t = blank(p.base);
  speckle(t, p);
  for (let y = 2; y <= 13; y++) for (let x = 2; x <= 13; x++) t[y][x] = WHITE;
  for (let y = 4; y <= 11; y++) for (let x = 4; x <= 11; x++) t[y][x] = p.dark;
  border(t, p.dark);
  return t;
}

export interface BlockTextures {
  front: Tex;
  back: Tex;
  side: Tex;
}

export function commandBlockTextures(kind: Kind, conditional = false): BlockTextures {
  const p = KINDS[kind];
  return { front: front(p), back: back(p), side: side(p, conditional) };
}