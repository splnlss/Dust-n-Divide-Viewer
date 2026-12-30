struct Figure {
  position: vec3f,
  scale: f32,
  quaternion: vec4f,
  clipFrom: u32,
  clipTo: u32,
  clipBlend: f32,
  clipShare: f32,
  fadeFrom: u32,
  fadeTo: u32,
  fadeBlend: f32,
  count: u32,
  base: u32,
}

@group(0) @binding(0) var<uniform> figure: Figure;
@group(0) @binding(1) var<storage, read> clip: array<u32>;
@group(0) @binding(2) var<storage, read> fadeClip: array<u32>;
@group(0) @binding(3) var<storage, read_write> splats: array<f32>;

fn clipHalf(at: u32) -> f32 {
  return unpack2x16float(clip[at >> 1u])[at & 1u];
}

fn fadeHalf(at: u32) -> f32 {
  return unpack2x16float(fadeClip[at >> 1u])[at & 1u];
}

fn clipPoint(at: u32) -> vec3f {
  return vec3f(clipHalf(at), clipHalf(at + 1u), clipHalf(at + 2u));
}

fn fadePoint(at: u32) -> vec3f {
  return vec3f(fadeHalf(at), fadeHalf(at + 1u), fadeHalf(at + 2u));
}

fn pointLot(point: u32) -> f32 {
  var h = (point + 1u) * 0x9e3779b1u;
  h ^= h >> 15u;
  h *= 0x85ebca6bu;
  h ^= h >> 13u;
  return f32(h) / 4294967296.0;
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let point = id.x;
  if (point >= figure.count) { return; }
  let at = point * 3u;
  var p: vec3f;
  if (pointLot(point) >= figure.clipShare) {
    p = mix(fadePoint(figure.fadeFrom + at), fadePoint(figure.fadeTo + at), figure.fadeBlend);
  } else {
    p = mix(clipPoint(figure.clipFrom + at), clipPoint(figure.clipTo + at), figure.clipBlend);
  }
  let t = 2.0 * cross(figure.quaternion.xyz, p);
  let placed = figure.position + figure.scale * (p + figure.quaternion.w * t + cross(figure.quaternion.xyz, t));
  let o = (figure.base + point) * 4u;
  splats[o] = placed.x;
  splats[o + 1u] = placed.y;
  splats[o + 2u] = placed.z;
}
