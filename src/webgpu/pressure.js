export const HASH_WGSL = `
fn sprinklerHash(n: u32, k: u32) -> f32 {
  var x = n * 1597334677u + k * 3812015801u + 12345u;
  x ^= x >> 16u;
  x *= 0x7feb352du;
  x ^= x >> 15u;
  x *= 0x846ca68bu;
  return f32(x ^ (x >> 16u)) / 4294967295.0;
}`;

export const PRESSURE_WGSL = `
fn sprinklerPressure(nozzle: u32, openS: f32, sputterS: f32, rampS: f32, strength: f32) -> f32 {
  if (openS < 0.0) { return 0.0; }
  if (openS < sputterS) {
    let beat = u32(openS * 5.0 + 9.0 * sprinklerHash(nozzle, 7u));
    let spit = sprinklerHash(nozzle, 20u + beat);
    if (spit > 0.88) { return strength * 0.65; }
    if (spit > 0.45) { return strength * (0.12 + 0.3 * sprinklerHash(nozzle, 60u + beat)); }
    return 0.0;
  }
  return strength * mix(0.3, 1.0, smoothstep(0.0, 1.0, (openS - sputterS) / rampS));
}`;
