import type { Vec3 } from '../language/types.ts';
import type { Bone, Cube, Geometry } from '../resources/geometry.ts';

/**
 * Entity models the game builds in code, so the resource pack names them (`geometry.boat`) without defining them. Written here from the
 * model of the game (a boat is five boards and its hull plate, without the paddles; a chest boat adds a chest); the texture layout is the boat
 * texture of the pack. Checked by eye against the textures only.
 */
type FaceUvs = NonNullable<Exclude<Cube['uv'], [number, number]>>;
const f = (u: number, v: number, w: number, h: number, rotate?: 1 | 2): FaceUvs[keyof FaceUvs] => ({ uv: [u, v], size: [w, h], ...(rotate ? { rotate } : {}) });
const cube = (origin: Vec3, size: Vec3, uv: Cube['uv']): Cube => ({ origin, size, inflate: 0, mirror: false, uv, pivot: null, rotation: null });
const bone = (name: string, cubes: Cube[], pivot: Vec3 = [0, 0, 0], rotation: Vec3 = [0, 0, 0]): Bone => ({
  name, parent: null, pivot, rotation, bindRotation: [0, 0, 0], mirror: false, cubes, locators: {},
});

/** The hull: x across, z along the boat (the bow is -z), y up in pixels; the boat sits 3 pixels above its origin. */
function hull(): Bone[] {
  // A board of the game is a box of (length, height, 2) pixels at (u, v): the big faces are its front and back regions (u + 2, v + 2).
  const board = (u: number, v: number, length: number): FaceUvs => ({
    east: f(u + 2, v + 2, length, 6), west: f(u + 2, v + 2, length, 6),
    north: f(u, v + 2, 2, 6), south: f(u, v + 2, 2, 6),
    up: f(u + 2, v, length, 2), down: f(u + length + 2, v, length, 2),
  });
  return [
    bone('bottom', [cube([-8, 3, -14], [16, 3, 28], {
      up: f(3, 3, 28, 16, 1), down: f(34, 3, 28, 16, 1),
      east: f(3, 0, 28, 3), west: f(3, 0, 28, 3), north: f(0, 3, 3, 16), south: f(31, 3, 3, 16),
    })]),
    bone('right', [cube([8, 3, -14], [2, 6, 28], board(0, 35, 28))]),
    bone('left', [cube([-10, 3, -14], [2, 6, 28], board(0, 43, 28))]),
    bone('front', [cube([-8, 3, -16], [16, 6, 2], {
      north: f(2, 29, 16, 6), south: f(2, 29, 16, 6), east: f(0, 29, 2, 6), west: f(0, 29, 2, 6), up: f(2, 27, 16, 2), down: f(18, 27, 16, 2),
    })]),
    bone('back', [cube([-9, 3, 14], [18, 6, 2], {
      north: f(2, 21, 18, 6), south: f(2, 21, 18, 6), east: f(0, 21, 2, 6), west: f(0, 21, 2, 6), up: f(2, 19, 18, 2), down: f(20, 19, 18, 2),
    })]),
  ];
}

const BOAT: Geometry = { id: 'geometry.boat', textureWidth: 128, textureHeight: 64, bones: hull() };
const CHEST_BOAT: Geometry = {
  id: 'geometry.chest_boat', textureWidth: 128, textureHeight: 128,
  bones: [
    ...hull(),
    bone('chest_base', [cube([-6, 3, 2], [12, 8, 12], [0, 76])]),
    bone('chest_lid', [cube([-6, 11, 2], [12, 4, 12], [0, 59])]),
    bone('chest_knob', [cube([-1, 9, 1], [2, 4, 1], [0, 59])]),
  ],
};

const BUILTIN: Record<string, Geometry> = { 'geometry.boat': BOAT, 'geometry.chest_boat': CHEST_BOAT };

/** The model the game has in code under this geometry identifier, or undefined. */
export const builtinGeometry = (id: string): Geometry | undefined => BUILTIN[id];
