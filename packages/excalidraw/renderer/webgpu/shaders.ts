/** Floats for each quad: 8 vec4. See `Quad` in the shader. */
export const QUAD_FLOATS = 32;

export const QuadKind = {
  /** a photo: smooth edges, rounded corners */
  image: 0,
  /** a picture of an element, drawn by Canvas 2D, on whole pixels */
  raster: 1,
  /** the outline of a frame, with a width in screen px */
  frame: 2,
  /** one color */
  solid: 3,
  /** the link icon at a corner of an element, with a size in screen px */
  link: 4,
} as const;

export const DRAW_SHADER = /* wgsl */ `
struct View {
  // scene to device px
  matrix: vec4f,
  offset: vec2f,
  size: vec2f,
  // device px for each scene unit
  px: f32,
  zoom: f32,
  frameRadius: f32,
  frameStroke: f32,
  // ms
  time: f32,
  fadeTime: f32,
};
@group(0) @binding(0) var<uniform> view: View;
@group(1) @binding(0) var pictures: texture_2d_array<f32>;
@group(1) @binding(1) var smoothly: sampler;

struct Quad {
  // the turn and the flip: element to scene
  @location(0) turn: vec4f,
  // middle and half of the size
  @location(1) box: vec4f,
  @location(2) uv: vec4f,
  // radius, opacity, layer, kind
  @location(3) style: vec4f,
  // middle and half of the size of the frame that clips it, in the scene
  @location(4) clip: vec4f,
  // the same for the label of an arrow, which nothing is drawn under
  @location(5) hole: vec4f,
  @location(6) color: vec4f,
  // px for each scene unit that a raster was drawn at; the time when it starts to
  // fade in, or 0; for photos, what to do with the part in 'color': 1 leaves it
  // out, 2 shows only it, with a texture that has nothing else
  @location(7) extra: vec4f,
};
struct Varying {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
  @location(1) local: vec2f,
  @location(2) scene: vec2f,
  @location(3) @interpolate(flat) half: vec2f,
  @location(4) @interpolate(flat) style: vec4f,
  @location(5) @interpolate(flat) clip: vec4f,
  @location(6) @interpolate(flat) hole: vec4f,
  @location(7) @interpolate(flat) color: vec4f,
  @location(8) @interpolate(flat) shown: f32,
  @location(9) @interpolate(flat) part: f32,
};

fn toDevice(scene: vec2f) -> vec2f {
  return vec2f(
    view.matrix.x * scene.x + view.matrix.z * scene.y,
    view.matrix.y * scene.x + view.matrix.w * scene.y,
  ) + view.offset;
}

@vertex fn vertex(@builtin(vertex_index) index: u32, quad: Quad) -> Varying {
  let corner = vec2f(f32(index & 1u), f32(index >> 1u)) * 2 - 1;
  let kind = u32(quad.style.w);
  let turn = mat2x2f(quad.turn.xy, quad.turn.zw);
  var middle = vec2f(0);
  var half = quad.box.zw;
  // one more px on each side, for smooth edges
  var margin = 0.0;
  if (kind == ${QuadKind.link}u) {
    let size = 1 / max(view.zoom, 1);
    middle = vec2f(8, -8) * size;
    half = vec2f(7) * size;
  } else if (kind == ${QuadKind.frame}u) {
    margin = view.frameStroke + 1 / view.px;
  } else if (kind != ${QuadKind.raster}u) {
    margin = 1 / view.px;
  }
  let local = corner * (half + margin);
  let scene = quad.box.xy + turn * (middle + local);
  var device = toDevice(scene);

  if (kind == ${QuadKind.raster}u && abs(quad.extra.x - view.px) < view.px * 1e-4) {
    let right = toDevice(quad.box.xy + turn * vec2f(half.x, 0)) - toDevice(quad.box.xy);
    if (min(abs(right.x), abs(right.y)) < 0.01) {
      let first = toDevice(quad.box.xy - turn * half);
      device += round(first + 1e-3) - first;
    }
  }

  var out: Varying;
  out.position = vec4f(device / view.size * vec2f(2, -2) + vec2f(-1, 1), 0, 1);
  out.uv = mix(quad.uv.xy, quad.uv.zw, local / max(half, vec2f(1e-6)) * 0.5 + 0.5);
  out.local = local;
  out.scene = scene;
  out.half = half;
  out.style = quad.style;
  out.clip = quad.clip;
  out.hole = quad.hole;
  out.color = quad.color;
  out.part = quad.extra.z;
  out.shown = select(
    clamp((view.time - quad.extra.y) / view.fadeTime, 0, 1),
    1,
    quad.extra.y == 0,
  );
  return out;
}

// less than 0 inside
fn getDistance(point: vec2f, half: vec2f, radius: f32) -> f32 {
  let r = min(radius, min(half.x, half.y));
  let q = abs(point) - half + r;
  return length(max(q, vec2f(0))) + min(max(q.x, q.y), 0) - r;
}
fn getCover(distance: f32) -> f32 {
  return clamp(0.5 - distance * view.px, 0, 1);
}

@fragment fn fragment(in: Varying) -> @location(0) vec4f {
  let kind = u32(in.style.w);
  // The bias makes up for the blur between two of the smaller sizes.
  let inPart = (in.uv - in.color.xy) / max(in.color.zw - in.color.xy, vec2f(1e-6));
  let uv = select(in.uv, inPart, in.part == 2);
  let texel = textureSampleBias(pictures, smoothly, uv, u32(in.style.z), -0.5);
  var color = texel;
  var cover = 1.0;
  if (kind == ${QuadKind.frame}u) {
    color = in.color;
    let distance = getDistance(in.local, in.half, view.frameRadius);
    cover = getCover(abs(distance) - view.frameStroke / 2);
  } else if (kind == ${QuadKind.solid}u) {
    color = in.color;
    cover = getCover(getDistance(in.local, in.half, in.style.x));
  } else if (kind == ${QuadKind.image}u) {
    cover = getCover(getDistance(in.local, in.half, in.style.x));
    let isInPart = all(inPart >= vec2f(0)) && all(inPart < vec2f(1));
    if ((in.part == 1 && isInPart) || (in.part == 2 && !isInPart)) {
      cover = 0;
    }
  }
  if (in.clip.z > 0) {
    cover *= getCover(getDistance(in.scene - in.clip.xy, in.clip.zw, view.frameRadius));
  }
  if (in.hole.z > 0) {
    cover *= 1 - getCover(getDistance(in.scene - in.hole.xy, in.hole.zw, 0));
  }
  return color * (cover * in.style.y * in.shown);
}
`;

/** Makes each smaller size from the one before it. */
export const MIPMAP_SHADER = /* wgsl */ `
@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var target_: texture_storage_2d<rgba8unorm, write>;
@group(0) @binding(2) var smoothly: sampler;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(target_);
  if (id.x >= size.x || id.y >= size.y) {
    return;
  }
  let uv = (vec2f(id.xy) + 0.5) / vec2f(size);
  textureStore(target_, id.xy, textureSampleLevel(source, smoothly, uv, 0));
}
`;

/** The dots under the elements: the same look as `getDotGridCSS`. */
export const DOT_SHADER = /* wgsl */ `
struct Dots {
  // device px to the scene
  matrix: vec4f,
  // the scene at the top left, from a bold dot
  start: vec2f,
  // 0 for none
  step: f32,
  boldStep: f32,
  color: vec4f,
  boldColor: vec4f,
  // in device px, with the zoom taken out
  radius: f32,
  boldRadius: f32,
  // device px for each scene unit
  px: f32,
};
@group(0) @binding(0) var<uniform> dots: Dots;

@vertex fn vertex(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
  return vec4f(f32(index & 1u) * 4 - 1, f32(index >> 1u) * 4 - 1, 0, 1);
}

fn getCover(point: vec2f, step: f32, radius: f32) -> f32 {
  if (step == 0) {
    return 0;
  }
  let toDot = point - round(point / step) * step;
  return clamp(0.5 + radius - length(toDot) * dots.px, 0, 1);
}

@fragment fn fragment(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let point = dots.start + vec2f(
    dots.matrix.x * position.x + dots.matrix.z * position.y,
    dots.matrix.y * position.x + dots.matrix.w * position.y,
  );
  let small = dots.color * getCover(point, dots.step, dots.radius);
  let bold = dots.boldColor * getCover(point, dots.boldStep, dots.boldRadius);
  return bold + small * (1 - bold.a);
}
`;
