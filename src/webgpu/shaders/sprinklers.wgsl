struct Spray {
  wind: vec3f,
  timeS: f32,
  color: vec3f,
  base: u32,
  count: u32,
}

@group(0) @binding(0) var<uniform> spray: Spray;
@group(0) @binding(1) var<storage, read> nozzles: array<array<f32, 12>>;
@group(0) @binding(2) var<storage, read> drops: array<u32>;
@group(0) @binding(3) var<storage, read_write> splats: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> shapes: array<vec4u>;

const ALONG = 0u;
const GROUND = 1u;
const PAD = 2u;
const THROW = 3u;
const OPENS = 4u;
const SPUTTER = 5u;
const RAMP = 6u;
const STRENGTH = 7u;
const FROM_VIEWER = 8u;
const GRAVITY = 9.8;
const DRAG = 2.4;
const TAU = 6.2831853;

fn openedShare(openS: f32, n: array<f32, 12>) -> f32 {
  return smoothstep(0.0, 1.0, (openS - n[SPUTTER]) / n[RAMP]);
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= spray.count) { return; }
  let index = drops[i] >> 2u;
  let kind = drops[i] & 3u;
  let n = nozzles[index];
  let h1 = sprinklerHash(i, 101u);
  let h2 = sprinklerHash(i, 102u);
  let h3 = sprinklerHash(i, 103u);
  let h4 = sprinklerHash(i, 104u);
  let h5 = sprinklerHash(i, 105u);
  let h6 = sprinklerHash(i, 106u);
  let h8 = sprinklerHash(i, 108u);
  var p = vec3f(n[ALONG], n[GROUND], 0.0);
  var alpha = 0.0;
  var velocity = vec3f(0.0, -1.0, 0.0);
  var widthM = max(0.003, 0.0008 * n[FROM_VIEWER]);
  if (kind == 0u) {
    let life = 0.55 + 0.6 * h1;
    let age = fract(spray.timeS / life + h2) * life;
    let openS = spray.timeS - age - n[OPENS];
    let pressure = sprinklerPressure(index, openS, n[SPUTTER], n[RAMP], n[STRENGTH]);
    if (pressure > 0.0 && h3 <= pressure * 1.15) {
      let reach = n[THROW] * mix(0.3, 1.0, openedShare(openS, n)) * mix(0.25, 1.0, smoothstep(0.1, 0.7, n[STRENGTH])) * sqrt(0.06 + 0.94 * h4);
      let tilt = tan(radians(-16.0 + 22.0 * h6));
      let firstFall = sqrt(2.0 * n[PAD] / GRAVITY);
      let up = 0.5 * reach * DRAG / (1.0 - exp(-DRAG * firstFall)) * tilt;
      let fallS = (up + sqrt(up * up + 2.0 * GRAVITY * n[PAD])) / GRAVITY;
      if (age < fallS) {
        let out = reach * (1.0 - exp(-DRAG * age)) / (1.0 - exp(-DRAG * fallS));
        p += vec3f(cos(TAU * h5) * out, max(0.02, n[PAD] + up * age - 0.5 * GRAVITY * age * age), sin(TAU * h5) * out) + spray.wind * age * 0.3;
        velocity = vec3f(cos(TAU * h5), 0.0, sin(TAU * h5)) * reach * DRAG * exp(-DRAG * age) / (1.0 - exp(-DRAG * fallS)) + vec3f(0.0, up - GRAVITY * age, 0.0) + spray.wind * 0.3;
        alpha = (0.32 + 0.5 * h8) * smoothstep(0.0, 0.05, age) * (1.0 - smoothstep(0.82, 1.0, age / fallS)) * mix(0.8, 0.35, smoothstep(5.0, 17.0, n[FROM_VIEWER]));
      }
    }
  } else {
    let pressure = sprinklerPressure(index, spray.timeS - n[OPENS], n[SPUTTER], n[RAMP], n[STRENGTH]);
    if (pressure > 0.0 && h3 <= pressure * 1.2) {
      let core = kind == 1u;
      let u = fract(h1 + spray.timeS * select(0.44, 0.55, core));
      let reach = 2.0 + (n[THROW] - 2.0) * min(1.0, pressure);
      let swing = 0.35 * sin(TAU * spray.timeS / 7.0);
      let rise = tan(radians(24.0));
      let spread = select(0.25 + 1.8 * u * u, 0.05, core);
      let across = (h2 - 0.5) * spread * 2.0;
      let far = reach * u;
      p += vec3f(cos(swing) * far - sin(swing) * across, n[PAD] + reach * rise * u - (n[PAD] + reach * rise) * u * u + (h4 - 0.5) * spread, sin(swing) * far + cos(swing) * across) + spray.wind * u;
      velocity = vec3f(cos(swing) * reach, reach * rise - 2.0 * (n[PAD] + reach * rise) * u, sin(swing) * reach);
      widthM = select(widthM, 0.05, core);
      alpha = select(0.3, 0.45, core) * sqrt(sin(3.14159265 * u)) * min(1.0, pressure);
    }
  }
  let lengthM = max(widthM, clamp(length(velocity) * 0.011, 0.012, 0.09));
  let along = normalize(velocity);
  let stretch = (lengthM * lengthM) / (widthM * widthM) - 1.0;
  shapes[spray.base + i] = vec4u(
    pack2x16float(vec2f(1.0 + stretch * along.x * along.x, stretch * along.x * along.y)),
    pack2x16float(vec2f(stretch * along.x * along.z, 1.0 + stretch * along.y * along.y)),
    pack2x16float(vec2f(stretch * along.y * along.z, 1.0 + stretch * along.z * along.z)),
    bitcast<u32>(widthM * widthM));
  let rgb = clamp(spray.color * (0.9 + 0.2 * h8), vec3f(0.0), vec3f(1.0));
  splats[spray.base + i] = vec4f(p, bitcast<f32>(pack4x8unorm(vec4f(rgb, alpha))));
}
