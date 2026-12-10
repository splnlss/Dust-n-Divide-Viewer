export const GATHER_TURN_WGSL = `
fn gatherTurn(v: vec3f, progress: vec4f, share: f32) -> vec3f {
  let angle = progress.z * share;
  if (angle == 0.0) { return v; }
  let k = vec3f(cos(progress.w), 0.0, sin(progress.w));
  return v * cos(angle) + cross(k, v) * sin(angle) + k * dot(k, v) * (1.0 - cos(angle));
}`;

export const GATHER_WGSL = `
fn gather(p: vec3f, origin: vec4f, destination: vec4f, progress: vec4f) -> vec4f {
  if (progress.x <= 0.0) { return vec4f(p, 0.0); }
  let order = clamp(distance(p, origin.xyz) / origin.w, 0.0, 1.0);
  let u = clamp(progress.x * (1.0 + progress.y) - order * progress.y, 0.0, 1.0);
  let pulled = 1.0 - (1.0 - u) * (1.0 - u) * (1.0 - u);
  return vec4f(mix(p, destination.xyz + gatherTurn(p - origin.xyz, progress, 1.0) * destination.w, pulled), pulled);
}`;
