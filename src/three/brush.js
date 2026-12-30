export const BRUSH_WGSL = `
fn brush(q: vec2f, look: vec2f) -> f32 {
  let shift = look.x * 61.7;
  let bend = q.y + 0.18 * sin(q.x * 1.3 + shift);
  let across = bend * 5.5 + shift;
  let cell = floor(across);
  let blend = smoothstep(0.0, 1.0, across - cell);
  let hair = mix(fract(sin(cell * 127.1 + shift) * 43758.5453), fract(sin((cell + 1.0) * 127.1 + shift) * 43758.5453), blend);
  let dry = smoothstep(-0.4, 1.7, q.x * sign(look.x - 0.5));
  let body = 1.0 - smoothstep(0.75, 1.25, abs(bend) + 0.35 * hair);
  let stroke = body * mix(1.0, smoothstep(0.25, 0.7, hair), 0.35 + 0.6 * dry);
  return mix(1.0, stroke * 1.35, look.y);
}`;
