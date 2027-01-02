import { toGl } from '../resources/mat4.ts';
import { orderBlended, type Batch } from './mesh.ts';
import { eyeOf, viewProjection, type Orbit } from './camera.ts';

const TRI_VS = `#version 300 es
uniform mat4 uMvp;
in vec3 aPos;
in vec2 aUv;
out vec2 vUv;
out vec3 vPos;
void main() { vUv = aUv; vPos = aPos; gl_Position = uMvp * vec4(aPos, 1.0); }`;
const TRI_FS = `#version 300 es
precision mediump float;
uniform sampler2D uTex;
uniform vec4 uTint;
in vec2 vUv;
in vec3 vPos;
out vec4 color;
void main() {
  vec4 c = texture(uTex, vUv) * uTint;
  if (c.a < 0.1) discard;
  vec3 n = normalize(cross(dFdx(vPos), dFdy(vPos)));
  float light = 0.55 + 0.45 * abs(dot(n, normalize(vec3(0.3, 0.8, 0.5))));
  color = vec4(c.rgb * light, c.a);
}`;
const LINE_VS = `#version 300 es
uniform mat4 uMvp;
in vec3 aPos;
in vec3 aColor;
out vec3 vColor;
void main() { vColor = aColor; gl_Position = uMvp * vec4(aPos, 1.0); }`;
const LINE_FS = `#version 300 es
precision mediump float;
in vec3 vColor;
out vec4 color;
void main() { color = vec4(vColor, 1.0); }`;

/** Coloured line segments: two points per segment, one rgb colour per point (0..1). */
export interface Lines {
  positions: number[];
  colors: number[];
}

function program(gl: WebGL2RenderingContext, vs: string, fs: string): WebGLProgram {
  const p = gl.createProgram()!;
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]] as const) {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`Shader: ${gl.getShaderInfoLog(s)}`);
    gl.attachShader(p, s);
  }
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`Program: ${gl.getProgramInfoLog(p)}`);
  return p;
}

/**
 * How sorted see-through faces reach the GPU. true: all runs of a frame one after another in two buffers that stay. false: two new
 * buffers for every run in every frame, as up to 0.13.0. The picture is the same; false is the way back should a driver dislike the other.
 */
export const SHARED_BLEND = true;

/** A small WebGL2 renderer: textured triangles (nearest filtering, alpha cut-out, flat light) and coloured lines. */
export class GlView {
  gl: WebGL2RenderingContext;
  tri: WebGLProgram;
  line: WebGLProgram;
  buf: WebGLBuffer;
  buf2: WebGLBuffer;
  /** The vertex buffers of the batches drawn so far: a batch that is kept between frames (a chunk of the scene) is uploaded once. */
  private gpu = new Map<Batch, { pos: WebGLBuffer; uv: WebGLBuffer; count: number }>();
  /** See SHARED_BLEND. May change between two frames. */
  sharedBlend: boolean;
  /** The sorted see-through faces of one frame, and the arrays they are collected in. Made when there are any for the first time. */
  private blend: { pos: WebGLBuffer; uv: WebGLBuffer; positions: Float32Array; uvs: Float32Array } | null = null;
  textures = new Map<string, WebGLTexture>();
  missing: WebGLTexture;

  constructor(canvas: HTMLCanvasElement, options: { sharedBlend?: boolean } = {}) {
    this.sharedBlend = options.sharedBlend ?? SHARED_BLEND;
    const gl = canvas.getContext('webgl2', { antialias: true });
    if (!gl) throw new Error('WebGL2 is not available');
    this.gl = gl;
    this.tri = program(gl, TRI_VS, TRI_FS);
    this.line = program(gl, LINE_VS, LINE_FS);
    this.buf = gl.createBuffer()!;
    this.buf2 = gl.createBuffer()!;
    const checker = new Uint8Array([248, 0, 248, 255, 0, 0, 0, 255, 0, 0, 0, 255, 248, 0, 248, 255]);
    this.missing = this.upload(2, 2, checker);
  }

  private upload(w: number, h: number, pixels: Uint8Array | TexImageSource): WebGLTexture {
    const gl = this.gl;
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    if (pixels instanceof Uint8Array) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  /** Keeps an image under `key`; batches whose texture has no image are drawn with the magenta-black "missing" checker. */
  setTexture(key: string, image: ImageBitmap | HTMLCanvasElement): void {
    const old = this.textures.get(key);
    if (old) this.gl.deleteTexture(old);
    this.textures.set(key, this.upload(image.width, image.height, image));
  }

  hasTexture(key: string): boolean {
    return this.textures.has(key);
  }

  private attrib(prog: WebGLProgram, name: string, buf: WebGLBuffer, data: number[], size: number): void {
    const gl = this.gl;
    const loc = gl.getAttribLocation(prog, name);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
  }

  private bind(prog: WebGLProgram, name: string, buf: WebGLBuffer, size: number): void {
    const gl = this.gl;
    const loc = gl.getAttribLocation(prog, name);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
  }

  private buffersOf(b: Batch): { pos: WebGLBuffer; uv: WebGLBuffer; count: number } {
    const gl = this.gl;
    let g = this.gpu.get(b);
    const count = b.positions.length / 3;
    if (!g) this.gpu.set(b, (g = { pos: gl.createBuffer()!, uv: gl.createBuffer()!, count: -1 }));
    if (g.count !== count) {
      gl.bindBuffer(gl.ARRAY_BUFFER, g.pos);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(b.positions), gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, g.uv);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(b.uvs), gl.STATIC_DRAW);
      g.count = count;
    }
    return g;
  }

  /** Writes all runs into the shared buffers, in their order, and points the attributes at them. Everything is written anew in every frame. */
  private uploadRuns(runs: Batch[]): void {
    const gl = this.gl;
    const vertices = runs.reduce((n, b) => n + b.positions.length / 3, 0);
    if (!vertices) return;
    const s = (this.blend ??= { pos: gl.createBuffer()!, uv: gl.createBuffer()!, positions: new Float32Array(0), uvs: new Float32Array(0) });
    if (s.positions.length < vertices * 3) {
      // Room for half as much again. The limit of the sorting keeps both together under 3 MB.
      const room = Math.ceil(vertices * 1.5);
      s.positions = new Float32Array(room * 3);
      s.uvs = new Float32Array(room * 2);
    }
    let first = 0;
    for (const b of runs) {
      s.positions.set(b.positions, first * 3);
      s.uvs.set(b.uvs, first * 2);
      const end = first + b.positions.length / 3;
      // Do not expose UVs from the previous frame if a run is incomplete.
      if (b.uvs.length < (end - first) * 2) s.uvs.fill(0, first * 2 + b.uvs.length, end * 2);
      first = end;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, s.pos);
    gl.bufferData(gl.ARRAY_BUFFER, s.positions, gl.STREAM_DRAW, 0, vertices * 3);
    gl.bindBuffer(gl.ARRAY_BUFFER, s.uv);
    gl.bufferData(gl.ARRAY_BUFFER, s.uvs, gl.STREAM_DRAW, 0, vertices * 2);
    this.bind(this.tri, 'aPos', s.pos, 3);
    this.bind(this.tri, 'aUv', s.uv, 2);
  }

  /** `tanHalf` is tan(fov / 2) of the vertical field of view (the default is 45 degrees). */
  draw(camera: Orbit, batches: Iterable<Batch>, lines: Lines, background: [number, number, number] = [0.08, 0.08, 0.08], tanHalf = Math.tan(Math.PI / 8)): void {
    const gl = this.gl;
    const c = gl.canvas as HTMLCanvasElement;
    gl.viewport(0, 0, c.width, c.height);
    gl.clearColor(...background, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    const mvp = toGl(viewProjection(camera, tanHalf, c.width / Math.max(1, c.height)));

    gl.useProgram(this.line);
    gl.uniformMatrix4fv(gl.getUniformLocation(this.line, 'uMvp'), false, mvp);
    if (lines.positions.length) {
      this.attrib(this.line, 'aPos', this.buf, lines.positions, 3);
      this.attrib(this.line, 'aColor', this.buf2, lines.colors, 3);
      gl.drawArrays(gl.LINES, 0, lines.positions.length / 3);
    }

    gl.useProgram(this.tri);
    gl.uniformMatrix4fv(gl.getUniformLocation(this.tri, 'uMvp'), false, mvp);
    gl.uniform1i(gl.getUniformLocation(this.tri, 'uTex'), 0);
    gl.activeTexture(gl.TEXTURE0);
    const tint = gl.getUniformLocation(this.tri, 'uTint');
    const all = [...batches].filter((b) => b.positions.length);
    const used = new Set<Batch>();
    for (const pass of [0, 1, 2]) {
      gl.depthMask(pass === 0);
      if (pass === 2) gl.disable(gl.DEPTH_TEST);
      if (pass >= 1) {
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      }
      const todo = all.filter((b) => (b.overlay ? 2 : b.alpha !== undefined && b.alpha < 1 ? 1 : 0) === pass);
      const order = pass === 1 ? orderBlended(todo, eyeOf(camera)) : { sorted: false, batches: todo };
      // Only sorted runs are new in every frame; all other batches are kept, and so are their own buffers.
      const shared = order.sorted && this.sharedBlend;
      if (shared) this.uploadRuns(order.batches);
      let first = 0;
      for (const b of order.batches) {
        const t = b.tint ?? [1, 1, 1];
        gl.uniform4f(tint, t[0], t[1], t[2], b.alpha ?? 1);
        gl.bindTexture(gl.TEXTURE_2D, this.textures.get(b.texture) ?? this.missing);
        if (shared) {
          const count = b.positions.length / 3;
          gl.drawArrays(gl.TRIANGLES, first, count);
          first += count;
          continue;
        }
        const g = this.buffersOf(b);
        used.add(b);
        this.bind(this.tri, 'aPos', g.pos, 3);
        this.bind(this.tri, 'aUv', g.uv, 2);
        gl.drawArrays(gl.TRIANGLES, 0, g.count);
      }
    }
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    for (const [b, g] of this.gpu) {
      if (used.has(b)) continue;
      gl.deleteBuffer(g.pos);
      gl.deleteBuffer(g.uv);
      this.gpu.delete(b);
    }
  }

  dispose(): void {
    const gl = this.gl;
    for (const t of this.textures.values()) gl.deleteTexture(t);
    gl.deleteTexture(this.missing);
    gl.deleteBuffer(this.buf);
    gl.deleteBuffer(this.buf2);
    for (const g of this.gpu.values()) {
      gl.deleteBuffer(g.pos);
      gl.deleteBuffer(g.uv);
    }
    this.gpu.clear();
    if (this.blend) {
      gl.deleteBuffer(this.blend.pos);
      gl.deleteBuffer(this.blend.uv);
      this.blend = null;
    }
    gl.deleteProgram(this.tri);
    gl.deleteProgram(this.line);
  }
}

/** Grid lines on the plane y = `y` around (cx, cz), and the x, y, z axes from `origin` (red, green, blue). */
export function gridAndAxes(cx: number, y: number, cz: number, origin: [number, number, number], half = 4): Lines {
  const positions: number[] = [];
  const colors: number[] = [];
  const seg = (a: number[], b: number[], col: number[]) => { positions.push(...a, ...b); colors.push(...col, ...col); };
  const g = [0.18, 0.18, 0.18];
  for (let i = -half; i <= half; i++) {
    seg([cx + i, y, cz - half], [cx + i, y, cz + half], g);
    seg([cx - half, y, cz + i], [cx + half, y, cz + i], g);
  }
  const L = 1.5;
  seg(origin, [origin[0] + L, origin[1], origin[2]], [0.9, 0.33, 0.33]);
  seg(origin, [origin[0], origin[1] + L, origin[2]], [0.33, 0.85, 0.33]);
  seg(origin, [origin[0], origin[1], origin[2] + L], [0.4, 0.6, 1]);
  return { positions, colors };
}
