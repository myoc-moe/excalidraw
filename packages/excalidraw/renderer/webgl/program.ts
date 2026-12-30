/** Number of floats of one quad, see the attributes of the vertex shader. */
export const FLOATS_PER_QUAD = 28;
/** Textures that one draw call can use. WebGL2 has at least 16, but each more is
 * one more branch for each pixel. */
export const TEXTURE_SLOTS = 8;

export const QUAD = {
  /** a texture with smooth edges and round corners */
  image: 0,
  /** a part of the atlas, on whole pixels when it is sharp */
  cell: 1,
  solid: 2,
  /** the outline of a frame, with the same width on screen at each zoom */
  frame: 3,
} as const;

const VERTEX = `#version 300 es
precision highp float;
layout(location = 0) in vec4 a_rect;   // center, half size
layout(location = 1) in vec4 a_turn;   // cos, sin, corner radius, opacity
layout(location = 2) in vec4 a_uv;     // from, to
layout(location = 3) in vec4 a_clip;   // frame: from, to
layout(location = 4) in vec4 a_kind;   // slot, kind, is inverted, has clip
layout(location = 5) in vec4 a_color;
layout(location = 6) in vec4 a_fade;   // slot of the picture before, start in ms or 0, whether a_color is its uv
uniform vec4 u_view;    // linear part: scene to clip space
uniform vec2 u_offset;
uniform float u_pixel;  // size of a device pixel in the scene
uniform float u_css;    // size of a CSS pixel in the scene
uniform vec2 u_time;    // now, and the length of a fade, in ms
out vec2 v_local;
out vec2 v_uv;
out vec2 v_scene;
flat out vec4 v_rect;
flat out vec4 v_turn;
flat out vec4 v_uvs;
flat out vec4 v_clip;
flat out ivec4 v_kind;
flat out vec4 v_color;
flat out vec3 v_fade;
void main() {
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
  int kind = int(a_kind.y);
  float margin = kind == 1 ? 0.0 : kind == 3 ? u_css * 2.0 : u_pixel;
  v_local = corner * (a_rect.zw + margin);
  v_uv = mix(a_uv.xy, a_uv.zw, v_local / a_rect.zw * 0.5 + 0.5);
  v_scene = a_rect.xy + vec2(
    a_turn.x * v_local.x - a_turn.y * v_local.y,
    a_turn.y * v_local.x + a_turn.x * v_local.y
  );
  v_rect = a_rect;
  v_turn = a_turn;
  v_uvs = vec4(min(a_uv.xy, a_uv.zw), max(a_uv.xy, a_uv.zw));
  v_clip = a_clip;
  v_kind = ivec4(a_kind);
  v_color = a_color;
  v_fade = vec3(
    a_fade.x,
    a_fade.y == 0.0 ? 1.0 : smoothstep(0.0, 1.0, (u_time.x - a_fade.y) / u_time.y),
    a_fade.z
  );
  gl_Position = vec4(
    u_view.x * v_scene.x + u_view.z * v_scene.y + u_offset.x,
    u_view.y * v_scene.x + u_view.w * v_scene.y + u_offset.y,
    0.0,
    1.0
  );
}`;

const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D u_textures[${TEXTURE_SLOTS}];
uniform float u_pixel;
uniform float u_css;
in vec2 v_local;
in vec2 v_uv;
in vec2 v_scene;
flat in vec4 v_rect;
flat in vec4 v_turn;
flat in vec4 v_uvs;
flat in vec4 v_clip;
flat in ivec4 v_kind;
flat in vec4 v_color;
flat in vec3 v_fade;
out vec4 color;

vec4 readTexture(int slot, vec2 uv, float bias) {
  switch (slot) {
${Array.from(
  { length: TEXTURE_SLOTS },
  (_, slot) =>
    `    case ${slot}: return texture(u_textures[${slot}], uv, bias);`,
).join("\n")}
  }
  return vec4(0.0);
}

float distanceToBox(vec2 point, vec2 halfSize, float radius) {
  vec2 d = abs(point) - halfSize + radius;
  return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - radius;
}

void main() {
  float coverage = 1.0;
  if (v_kind.y == 1) {
    color = readTexture(v_kind.x, clamp(v_uv, v_uvs.xy, v_uvs.zw), 0.0);
  } else {
    float edge = distanceToBox(v_local, v_rect.zw, v_turn.z);
    if (v_kind.y == 3) {
      edge = distanceToBox(v_local, v_rect.zw, min(v_turn.z * u_css, min(v_rect.z, v_rect.w)));
      // 2 CSS px wide
      edge = abs(edge) - u_css;
    }
    coverage = clamp(0.5 - edge / u_pixel, 0.0, 1.0);
    // a bit sharper than the size on screen, as the browser does it
    if (v_kind.y == 0) {
      vec2 uv = clamp(v_uv, v_uvs.xy, v_uvs.zw);
      color = readTexture(v_kind.x, uv, -0.5);
      if (v_fade.y < 1.0) {
        // from the soft picture, or from the color of the empty place
        vec4 before = v_fade.x < 0.0
          ? v_color
          : readTexture(int(v_fade.x), v_fade.z == 1.0
            // the blur is a part of another texture
            ? mix(v_color.xy, v_color.zw, clamp(v_local / v_rect.zw * 0.5 + 0.5, 0.0, 1.0))
            : uv, 0.0);
        color = mix(before, color, v_fade.y);
      }
    } else {
      color = v_color;
    }
  }
  if (v_kind.z == 1 && color.a > 0.0) {
    // invert(93%) hue-rotate(180deg), the filter for SVG images in the dark
    vec3 c = color.rgb / color.a;
    c = c * -0.86 + 0.93;
    c = clamp(mat3(
      -0.574, 0.426, 0.426,
      1.430, 0.430, 1.430,
      0.144, 0.144, -0.856
    ) * c, 0.0, 1.0);
    color.rgb = c * color.a;
  }
  if (v_kind.w == 1) {
    vec2 halfSize = (v_clip.zw - v_clip.xy) * 0.5;
    float edge = distanceToBox(
      v_scene - v_clip.xy - halfSize,
      halfSize,
      min(8.0 * u_css, min(halfSize.x, halfSize.y))
    );
    coverage *= clamp(0.5 - edge / u_pixel, 0.0, 1.0);
  }
  color *= coverage * v_turn.w;
}`;

/** The dots of the ground, in one pass over the view. The same sizes and colors
 * as `getDotGridCSS`. */
const DOTS_VERTEX = `#version 300 es
void main() {
  gl_Position = vec4(vec2(gl_VertexID & 1, gl_VertexID >> 1) * 4.0 - 1.0, 0.0, 1.0);
}`;

const DOTS_FRAGMENT = `#version 300 es
precision highp float;
uniform vec4 u_linear;  // device px to the scene
uniform vec2 u_offset;
uniform vec4 u_dots;    // step, radius in device px, step and radius of the bold ones
uniform float u_scale;  // device px for each unit of the scene
uniform vec4 u_color;
uniform vec4 u_bold;
out vec4 color;
float cover(vec2 scene, float step, float radius) {
  if (step == 0.0) {
    return 0.0;
  }
  vec2 d = (scene - round(scene / step) * step) * u_scale;
  return clamp(radius + 0.5 - length(d), 0.0, 1.0);
}
void main() {
  vec2 p = gl_FragCoord.xy;
  vec2 scene = vec2(
    u_linear.x * p.x + u_linear.z * p.y,
    u_linear.y * p.x + u_linear.w * p.y
  ) + u_offset;
  vec4 bold = u_bold * cover(scene, u_dots.z, u_dots.w);
  color = bold + u_color * cover(scene, u_dots.x, u_dots.y) * (1.0 - bold.a);
}`;

const compile = (gl: WebGL2RenderingContext, type: number, source: string) => {
  const shader = gl.createShader(type)!;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  return shader;
};

export type Batch = { start: number; count: number; textures: WebGLTexture[] };

export type ViewUniforms = {
  /** scene to clip space */
  linear: readonly [number, number, number, number];
  offset: readonly [number, number];
  pixel: number;
  css: number;
  /** ms, and the length of a fade */
  time: number;
  fade: number;
};

const link = (gl: WebGL2RenderingContext, sources: [string, string]) => {
  const program = gl.createProgram()!;
  const shaders = [
    compile(gl, gl.VERTEX_SHADER, sources[0]),
    compile(gl, gl.FRAGMENT_SHADER, sources[1]),
  ];
  shaders.forEach((shader) => gl.attachShader(program, shader));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(
      [
        gl.getProgramInfoLog(program),
        ...shaders.map((shader) => gl.getShaderInfoLog(shader)),
      ].join("\n"),
    );
  }
  shaders.forEach((shader) => gl.deleteShader(shader));
  return program;
};

type Vec4 = readonly [number, number, number, number];

export type Dots = {
  /** device px, from the bottom left, to the scene */
  linear: Vec4;
  offset: readonly [number, number];
  /** device px for each unit of the scene */
  scale: number;
  /** units of the scene, 0 for none, and device px */
  step: number;
  radius: number;
  boldStep: number;
  boldRadius: number;
  /** premultiplied */
  color: Vec4;
  boldColor: Vec4;
};

/** The program, and one buffer with all quads in the order of the elements. */
export class QuadProgram {
  private readonly program: WebGLProgram;
  private readonly buffer: WebGLBuffer;
  private readonly vao: WebGLVertexArrayObject;
  private readonly uniforms: Record<
    "view" | "offset" | "pixel" | "css" | "time",
    WebGLUniformLocation | null
  >;
  private capacity = 0;
  private readonly dots: WebGLProgram;
  private readonly dotsVao: WebGLVertexArrayObject;
  private readonly dotUniforms: Record<
    "linear" | "offset" | "dots" | "scale" | "color" | "bold",
    WebGLUniformLocation | null
  >;

  constructor(private readonly gl: WebGL2RenderingContext) {
    const program = link(gl, [VERTEX, FRAGMENT]);
    this.program = program;
    const locate = (name: string) => gl.getUniformLocation(program, name);
    this.uniforms = {
      view: locate("u_view"),
      offset: locate("u_offset"),
      pixel: locate("u_pixel"),
      css: locate("u_css"),
      time: locate("u_time"),
    };
    gl.useProgram(program);
    gl.uniform1iv(
      locate("u_textures"),
      Array.from({ length: TEXTURE_SLOTS }, (_, slot) => slot),
    );
    this.buffer = gl.createBuffer()!;
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    for (let i = 0; i < FLOATS_PER_QUAD / 4; i++) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribDivisor(i, 1);
    }
    this.dots = link(gl, [DOTS_VERTEX, DOTS_FRAGMENT]);
    this.dotsVao = gl.createVertexArray()!;
    const locateDots = (name: string) => gl.getUniformLocation(this.dots, name);
    this.dotUniforms = {
      linear: locateDots("u_linear"),
      offset: locateDots("u_offset"),
      dots: locateDots("u_dots"),
      scale: locateDots("u_scale"),
      color: locateDots("u_color"),
      bold: locateDots("u_bold"),
    };
    gl.enable(gl.BLEND);
    // colors are premultiplied
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);
  }

  setQuads(quads: Float32Array) {
    const { gl } = this;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    if (quads.byteLength > this.capacity) {
      this.capacity = quads.byteLength * 2;
      gl.bufferData(gl.ARRAY_BUFFER, this.capacity, gl.DYNAMIC_DRAW);
    }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, quads);
  }

  draw(
    batches: readonly Batch[],
    view: ViewUniforms,
    width: number,
    height: number,
    dots: Dots | null,
  ) {
    const { gl, uniforms } = this;
    // An upload leaves its texture there, and that of a hidden image may never
    // show, also not when a later bind fails.
    for (let slot = 0; slot < TEXTURE_SLOTS; slot++) {
      gl.activeTexture(gl.TEXTURE0 + slot);
      gl.bindTexture(gl.TEXTURE_2D, null);
    }
    gl.viewport(0, 0, width, height);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (dots) {
      gl.useProgram(this.dots);
      gl.bindVertexArray(this.dotsVao);
      gl.uniform4f(this.dotUniforms.linear, ...dots.linear);
      gl.uniform2f(this.dotUniforms.offset, ...dots.offset);
      gl.uniform4f(
        this.dotUniforms.dots,
        dots.step,
        dots.radius,
        dots.boldStep,
        dots.boldRadius,
      );
      gl.uniform1f(this.dotUniforms.scale, dots.scale);
      gl.uniform4f(this.dotUniforms.color, ...dots.color);
      gl.uniform4f(this.dotUniforms.bold, ...dots.boldColor);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.useProgram(this.program);
    gl.uniform4f(uniforms.view, ...view.linear);
    gl.uniform2f(uniforms.offset, ...view.offset);
    gl.uniform1f(uniforms.pixel, view.pixel);
    gl.uniform1f(uniforms.css, view.css);
    gl.uniform2f(uniforms.time, view.time, view.fade);
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    for (const { start, count, textures } of batches) {
      textures.forEach((texture, slot) => {
        gl.activeTexture(gl.TEXTURE0 + slot);
        gl.bindTexture(gl.TEXTURE_2D, texture);
      });
      // WebGL has no first instance
      for (let i = 0; i < FLOATS_PER_QUAD / 4; i++) {
        gl.vertexAttribPointer(
          i,
          4,
          gl.FLOAT,
          false,
          FLOATS_PER_QUAD * 4,
          (start * FLOATS_PER_QUAD + i * 4) * 4,
        );
      }
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    }
    gl.activeTexture(gl.TEXTURE0);
  }
}
