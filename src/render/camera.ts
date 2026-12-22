import type { Vec3 } from '../language/types.ts';
import type { Mat4 } from '../resources/mat4.ts';

/** An orbit camera: it looks at `target` from `distance` blocks away; yaw turns around y, pitch tilts (positive looks down). */
export interface Orbit {
  target: Vec3;
  yaw: number;
  pitch: number;
  distance: number;
}

export const eyeOf = (o: Orbit): Vec3 => [
  o.target[0] + o.distance * Math.cos(o.pitch) * Math.sin(o.yaw),
  o.target[1] + o.distance * Math.sin(o.pitch),
  o.target[2] + o.distance * Math.cos(o.pitch) * Math.cos(o.yaw),
];

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: Vec3): Vec3 => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** The screen's right and up directions in the world, and the direction the camera looks (all unit vectors; fine at pitch +-90 degrees). */
export function cameraAxes(o: Orbit): { right: Vec3; up: Vec3; forward: Vec3 } {
  const forward = norm(sub(o.target, eyeOf(o)));
  const right: Vec3 = [Math.cos(o.yaw), 0, -Math.sin(o.yaw)];
  return { right, up: cross(right, forward), forward };
}

/** World to camera space (row-major), the camera looking down -z. */
export function viewMatrix(o: Orbit): Mat4 {
  const eye = eyeOf(o);
  const { right: r, up: u, forward: f } = cameraAxes(o);
  return [r[0], r[1], r[2], -dot(r, eye), u[0], u[1], u[2], -dot(u, eye), -f[0], -f[1], -f[2], dot(f, eye), 0, 0, 0, 1];
}

/** Perspective projection (row-major, OpenGL clip space). */
export function perspective(fovY: number, aspect: number, near: number, far: number): Mat4 {
  const t = 1 / Math.tan(fovY / 2);
  return [t / aspect, 0, 0, 0, 0, t, 0, 0, 0, 0, (far + near) / (near - far), (2 * far * near) / (near - far), 0, 0, -1, 0];
}

/** Dragging by (dx, dy) pixels: right turns the scene right, up tilts it up (as in the canvas previews). */
export const dragOrbit = (o: Orbit, dx: number, dy: number): Orbit => ({ ...o, yaw: o.yaw - dx * 0.01, pitch: Math.max(-1.55, Math.min(1.55, o.pitch + dy * 0.01)) });
/** Two fingers: `ratio` above 1 means they moved apart, which brings the camera nearer. */
export const pinchOrbit = (o: Orbit, ratio: number): Orbit => ({ ...o, distance: Math.min(200, Math.max(0.5, o.distance / ratio)) });
export const zoomOrbit = (o: Orbit, deltaY: number): Orbit => ({ ...o, distance: Math.min(200, Math.max(0.5, o.distance * (deltaY < 0 ? 1 / 1.1 : 1.1))) });

/** Moves the target in the screen plane by (dx, dy) pixels of a canvas `height` pixels high (the field of view is 45 degrees). */
export function panOrbit(o: Orbit, dx: number, dy: number, height: number): Orbit {
  const f = norm(sub(o.target, eyeOf(o)));
  const r = norm(cross(f, [0, 1, 0]));
  const u = cross(r, f);
  const k = (2 * o.distance * Math.tan(Math.PI / 8)) / Math.max(1, height);
  return { ...o, target: [0, 1, 2].map((i) => o.target[i] - (r[i] * dx - u[i] * dy) * k) as Vec3 };
}

/** tan(fov / 2) of the vertical field of view for a canvas `w` by `h`, a perspective strength (how many radii away the camera is) and a zoom: the same picture size as the old 2D view (0.42 of the shorter side per radius at the target). */
export const tanHalfFov = (w: number, h: number, camFactor: number, zoom: number) => h / (0.84 * Math.min(w, h) * camFactor * zoom);

/** Pixels (x, y from the top left) to a ray from the eye through that pixel. */
export function rayThrough(o: Orbit, tanHalf: number, w: number, h: number, px: number, py: number): { origin: Vec3; dir: Vec3 } {
  const { right, up, forward } = cameraAxes(o);
  const nx = ((2 * px) / w - 1) * tanHalf * (w / h);
  const ny = (1 - (2 * py) / h) * tanHalf;
  return { origin: eyeOf(o), dir: norm([0, 1, 2].map((i) => forward[i] + right[i] * nx + up[i] * ny) as Vec3) };
}

/** The distance along the ray to the box lo..hi, or null when it misses (slab method). */
export function rayBox(origin: Vec3, dir: Vec3, lo: Vec3, hi: Vec3): number | null {
  let t0 = 0;
  let t1 = Infinity;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(dir[i]) < 1e-12) {
      if (origin[i] < lo[i] || origin[i] > hi[i]) return null;
      continue;
    }
    let a = (lo[i] - origin[i]) / dir[i];
    let b = (hi[i] - origin[i]) / dir[i];
    if (a > b) [a, b] = [b, a];
    t0 = Math.max(t0, a);
    t1 = Math.min(t1, b);
    if (t0 > t1) return null;
  }
  return t0;
}

/** Screen position (pixels) and depth (distance along the view direction) of a world point. */
export function toScreen(o: Orbit, tanHalf: number, w: number, h: number, p: Vec3): { x: number; y: number; depth: number } {
  const { right, up, forward } = cameraAxes(o);
  const d = sub(p, eyeOf(o));
  const depth = dot(d, forward);
  const k = depth > 1e-9 ? 1 / (depth * tanHalf) : 0;
  return { x: w / 2 + (dot(d, right) * k * h) / 2, y: h / 2 - (dot(d, up) * k * h) / 2, depth };
}

/** The projection times the view (row-major, OpenGL clip space) of an orbit camera. */
export function viewProjection(o: Orbit, tanHalf: number, aspect: number): Mat4 {
  const n = 4;
  const proj = perspective(2 * Math.atan(tanHalf), aspect, 0.05, Math.max(500, o.distance * 4));
  const v = viewMatrix(o);
  const out = new Array<number>(16).fill(0);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) for (let k = 0; k < n; k++) out[i * 4 + j] += proj[i * 4 + k] * v[k * 4 + j];
  return out;
}

/** The six planes (a, b, c, d: a point is inside when a x + b y + c z + d >= 0) of the view frustum of a view-projection matrix. */
export function frustumPlanes(m: Mat4): number[][] {
  const row = (i: number) => [m[i * 4], m[i * 4 + 1], m[i * 4 + 2], m[i * 4 + 3]];
  const [r0, r1, r2, r3] = [row(0), row(1), row(2), row(3)];
  return [0, 1, 2].flatMap((i) => [r3.map((v, k) => v + [r0, r1, r2][i][k]), r3.map((v, k) => v - [r0, r1, r2][i][k])]);
}

/** False only when the box lies completely outside one plane. */
export function boxInFrustum(planes: number[][], lo: Vec3, hi: Vec3): boolean {
  return planes.every(([a, b, c, d]) => a * (a > 0 ? hi[0] : lo[0]) + b * (b > 0 ? hi[1] : lo[1]) + c * (c > 0 ? hi[2] : lo[2]) + d >= 0);
}
