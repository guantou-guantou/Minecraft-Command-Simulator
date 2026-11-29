import type { Vec3 } from '../language/types.ts';

/** The smallest and largest value of a list of any length (Math.min(...list) fails for lists of some 100000 values). */
export function extent(values: readonly number[]): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of values) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return [lo, hi];
}

/** The lowest and the highest corner of a list of points of any length. */
export function extent3<T>(items: readonly T[], pick: (item: T) => readonly number[]): [Vec3, Vec3] {
  const lo: Vec3 = [Infinity, Infinity, Infinity];
  const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const item of items) {
    const p = pick(item);
    for (let i = 0; i < 3; i++) {
      if (p[i] < lo[i]) lo[i] = p[i];
      if (p[i] > hi[i]) hi[i] = p[i];
    }
  }
  return [lo, hi];
}