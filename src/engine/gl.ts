/** Thin WebGL2 layer: program cache, pooled render targets, fullscreen passes. */

export type Format = 'half' | 'byte' | 'mask';

export interface Tex {
  readonly tex: WebGLTexture;
  readonly fbo: WebGLFramebuffer | null;
  readonly w: number;
  readonly h: number;
  readonly format: Format;
}

export type UniformValue = number | boolean | readonly number[] | Tex;
export type Uniforms = Record<string, UniformValue>;

const VERTEX = `#version 300 es
out vec2 uv;
void main(){
  vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
  uv=p;
  gl_Position=vec4(p*2.-1.,0.,1.);
}`;

interface Program { program: WebGLProgram; uniforms: Map<string, WebGLActiveInfo & { location: WebGLUniformLocation }> }

export class GpuMemoryError extends Error {
  constructor() { super('The graphics processor ran out of memory.'); }
}

export class Gpu {
  readonly maxSize: number;
  readonly hasFloatTargets: boolean;
  private programs = new Map<string, Program>();
  private free: Tex[] = [];
  private used = new Set<Tex>();
  private vao: WebGLVertexArrayObject;

  constructor(readonly gl: WebGL2RenderingContext) {
    this.hasFloatTargets = !!(gl.getExtension('EXT_color_buffer_float') ?? gl.getExtension('EXT_color_buffer_half_float'));
    this.maxSize = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE) as number, gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number);
    this.vao = gl.createVertexArray()!;
    // Rows are stored top first everywhere, so v=0 is the top of the photo.
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
  }

  private create(w: number, h: number, format: Format): Tex {
    const { gl } = this;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    const internal = format === 'half' && this.hasFloatTargets ? gl.RGBA16F : format === 'mask' ? gl.R8 : gl.RGBA8;
    while (gl.getError() !== gl.NO_ERROR) { /* clear stale errors */ }
    gl.texStorage2D(gl.TEXTURE_2D, 1, internal, w, h);
    if (gl.getError() === gl.OUT_OF_MEMORY) { gl.deleteTexture(tex); throw new GpuMemoryError(); }
    this.clampLinear();
    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE && !gl.isContextLost()) {
      gl.deleteFramebuffer(fbo);
      gl.deleteTexture(tex);
      throw new GpuMemoryError();
    }
    return { tex, fbo, w, h, format };
  }

  private clampLinear(): void {
    const { gl } = this;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  /** Takes a render target from the pool. */
  target(w: number, h: number, format: Format = 'half'): Tex {
    const i = this.free.findIndex((t) => t.w === w && t.h === h && t.format === format);
    const t = i >= 0 ? this.free.splice(i, 1)[0]! : this.create(w, h, format);
    this.used.add(t);
    return t;
  }

  /** Returns a target to the pool. Textures from elsewhere are ignored. */
  release(t: Tex | null | undefined): void {
    if (t && this.used.delete(t)) this.free.push(t);
  }

  /** Frees pooled memory, keeping targets still in use. */
  trim(keep = 0): void {
    while (this.free.length > keep) this.destroy(this.free.shift()!);
  }

  destroy(t: Tex): void {
    this.gl.deleteFramebuffer(t.fbo);
    this.gl.deleteTexture(t.tex);
    this.used.delete(t);
  }

  get pooled(): number { return this.free.length; }
  get inUse(): number { return this.used.size; }

  upload(source: TexImageSource | { w: number; h: number; data: Uint8ClampedArray | Uint8Array }, format: 'byte' | 'mask' = 'byte', mipmaps = false): Tex {
    const { gl } = this;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    this.clampLinear();
    while (gl.getError() !== gl.NO_ERROR) { /* clear stale errors */ }
    let w: number, h: number;
    if ('data' in source && 'w' in source) {
      ({ w, h } = source);
      const bytes = new Uint8Array(source.data.buffer, source.data.byteOffset, source.data.byteLength);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      if (format === 'mask') gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, w, h, 0, gl.RED, gl.UNSIGNED_BYTE, bytes);
      else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
    } else {
      const el = source as HTMLCanvasElement;
      ({ width: w, height: h } = el);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, el);
    }
    if (mipmaps) {
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    }
    if (gl.getError() === gl.OUT_OF_MEMORY) { gl.deleteTexture(tex); throw new GpuMemoryError(); }
    return { tex, fbo: null, w, h, format };
  }

  /** Updates whole rows of a texture created by `upload`. */
  updateRows(t: Tex, y: number, rows: number, data: Uint8ClampedArray | Uint8Array, mipmaps = false): void {
    const { gl } = this;
    const channels = t.format === 'mask' ? 1 : 4;
    const stride = t.w * channels;
    const view = new Uint8Array(data.buffer, data.byteOffset + y * stride, rows * stride);
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, y, t.w, rows, channels === 1 ? gl.RED : gl.RGBA, gl.UNSIGNED_BYTE, view);
    if (mipmaps) gl.generateMipmap(gl.TEXTURE_2D);
  }

  private compile(fragment: string): Program {
    const { gl } = this;
    const program = gl.createProgram()!;
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) {
        throw new Error(`Shader failed to compile: ${gl.getShaderInfoLog(shader)}`);
      }
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
      throw new Error(`Shader failed to link: ${gl.getProgramInfoLog(program)}`);
    }
    const uniforms: Program['uniforms'] = new Map();
    const count = (gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) as number | null) ?? 0;
    for (let i = 0; i < count; i++) {
      const info = gl.getActiveUniform(program, i)!;
      const name = info.name.replace('[0]', '');
      uniforms.set(name, { name, size: info.size, type: info.type, location: gl.getUniformLocation(program, info.name)! });
    }
    return { program, uniforms };
  }

  /** Runs a fragment shader over `target`, or over the canvas when null. */
  draw(fragment: string, uniforms: Uniforms, target: Tex | null): void {
    const { gl } = this;
    let p = this.programs.get(fragment);
    if (!p) this.programs.set(fragment, (p = this.compile(fragment)));
    gl.useProgram(p.program);
    let unit = 0;
    for (const [name, info] of p.uniforms) {
      const v = uniforms[name];
      if (v === undefined) throw new Error(`Missing uniform ${name}`);
      if (typeof v === 'object' && 'tex' in v) {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, v.tex);
        gl.uniform1i(info.location, unit++);
        continue;
      }
      const list = typeof v === 'object' ? v : [Number(v)];
      switch (info.type) {
        case gl.FLOAT: gl.uniform1fv(info.location, list); break;
        case gl.FLOAT_VEC2: gl.uniform2fv(info.location, list); break;
        case gl.FLOAT_VEC3: gl.uniform3fv(info.location, list); break;
        case gl.FLOAT_VEC4: gl.uniform4fv(info.location, list); break;
        // Row-major input; transposed on upload.
        case gl.FLOAT_MAT3: gl.uniformMatrix3fv(info.location, true, list); break;
        case gl.INT_VEC2: gl.uniform2iv(info.location, list); break;
        default: gl.uniform1iv(info.location, list);
      }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fbo : null);
    if (target) gl.viewport(0, 0, target.w, target.h);
    else gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.activeTexture(gl.TEXTURE0);
  }

  /** Reads 8-bit RGBA rows from a 'byte' target, top row first. */
  read(t: Tex, y = 0, rows = t.h): Uint8ClampedArray<ArrayBuffer> {
    const { gl } = this;
    const out = new Uint8ClampedArray(t.w * rows * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
    gl.readPixels(0, y, t.w, rows, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(out.buffer));
    return out;
  }
}
