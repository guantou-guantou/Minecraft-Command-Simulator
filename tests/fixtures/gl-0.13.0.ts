/**
 * The renderer of 0.13.0 (src/render/gl.ts) and its sorting (src/render/mesh.ts), copied word for word, for tests/render-gl.test.ts to
 * compare the current one with. Do not keep it in step with the product: what it draws is what the product has to draw.
 */
import type { Vec3 } from '../../src/language/types.ts';
import { toGl } from '../../src/resources/mat4.ts';
import type { Batch } from '../../src/render/mesh.ts';
import { eyeOf, viewProjection, type Orbit } from '../../src/render/camera.ts';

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

/** A small WebGL2 renderer: textured triangles (nearest filtering, alpha cut-out, flat light) and coloured lines. */
export class GlView {
  gl: WebGL2RenderingContext;
  tri: WebGLProgram;
  line: WebGLProgram;
  buf: WebGLBuffer;
  buf2: WebGLBuffer;
  /** The vertex buffers of the batches drawn so far: a batch that is kept between frames (a chunk of the scene) is uploaded once. */
  private gpu = new Map<Batch, { pos: WebGLBuffer; uv: WebGLBuffer; count: number }>();
  textures = new Map<string, WebGLTexture>();
  missing: WebGLTexture;

  constructor(canvas: HTMLCanvasElement) {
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
      for (const b of pass === 1 ? sortFarToNear(todo, eyeOf(camera)) : todo) {
        const t = b.tint ?? [1, 1, 1];
        gl.uniform4f(tint, t[0], t[1], t[2], b.alpha ?? 1);
        gl.bindTexture(gl.TEXTURE_2D, this.textures.get(b.texture) ?? this.missing);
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
    gl.deleteProgram(this.tri);
    gl.deleteProgram(this.line);
  }
}

/**
 * The blended triangles of several batches in one list ordered far to near from `eye`, cut into runs that share a texture and
 * tint, so blending looks right where translucent faces overlap. With more than `max` triangles the order is left as it is.
 */
export function sortFarToNear(batches: Batch[], eye: Vec3, max = 30000): Batch[] {
  const total = batches.reduce((n, b) => n + b.positions.length / 9, 0);
  if (total > max) return batches;
  const tris: { b: Batch; i: number; d: number }[] = [];
  for (const b of batches) {
    for (let i = 0; i < b.positions.length / 9; i++) {
      const o = i * 9;
      const cx = (b.positions[o] + b.positions[o + 3] + b.positions[o + 6]) / 3 - eye[0];
      const cy = (b.positions[o + 1] + b.positions[o + 4] + b.positions[o + 7]) / 3 - eye[1];
      const cz = (b.positions[o + 2] + b.positions[o + 5] + b.positions[o + 8]) / 3 - eye[2];
      tris.push({ b, i, d: cx * cx + cy * cy + cz * cz });
    }
  }
  tris.sort((p, q) => q.d - p.d);
  const out: Batch[] = [];
  let src: Batch | null = null;
  let cur: Batch | null = null;
  for (const t of tris) {
    if (!cur || src !== t.b) {
      cur = { texture: t.b.texture, positions: [], uvs: [], tint: t.b.tint, alpha: t.b.alpha, overlay: t.b.overlay };
      src = t.b;
      out.push(cur);
    }
    cur.positions.push(...t.b.positions.slice(t.i * 9, t.i * 9 + 9));
    cur.uvs.push(...t.b.uvs.slice(t.i * 6, t.i * 6 + 6));
  }
  return out;
}
