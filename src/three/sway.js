import { Matrix4 } from 'three/webgpu';

export const SWAY_WGSL = `
fn sway(p: vec3f, color: vec3f, along: vec4f, up: vec4f, across: vec4f, wind: vec4f, look: vec4f) -> vec3f {
  if (look.x <= 0.0) { return vec3f(0.0); }
  let at = vec4f(p, 1.0);
  let height = dot(up, at);
  let edge = max(abs(dot(along, at)), abs(dot(across, at)));
  if (height <= 0.0 || edge >= 1.0) { return vec3f(0.0); }
  let leaf = mix(1.0, smoothstep(0.01, 0.06, color.g - 0.5 * (color.r + color.b)), look.y);
  let travel = dot(p, wind.xyz) * look.z;
  let own = dot(p.xz, vec2f(1.3, 1.7)) * look.w;
  let tall = min(height, 1.0);
  let gust = 0.65 + 0.35 * sin(0.22 * travel - 0.57 * wind.w);
  let slow = 0.55 + 0.45 * sin(1.57 * wind.w - 0.6 * travel);
  let quick = 0.35 * sin(4.4 * wind.w - travel + own);
  return wind.xyz * (look.x * leaf * tall * tall * (1.0 - smoothstep(0.85, 1.0, edge)) * gust * (slow + quick));
}`;

const LEAN_WIND_MPS = 4;
const toLocal = new Matrix4();

export function writeSway(sway, splatMatrixWorld, along, up, across, wind, look) {
    look.x = 0;
    if (!sway) return;
    const { matrix, windMps, leanPerM, amount, leavesOnly, timeS } = sway;
    const speedMps = Math.hypot(...windMps);
    if (!(amount > 0) || speedMps === 0) return;
    const heightM = Math.hypot(matrix.elements[4], matrix.elements[5], matrix.elements[6]);
    const e = toLocal.copy(matrix).invert().multiply(splatMatrixWorld).elements;
    along.set(e[0], e[4], e[8], e[12]);
    up.set(e[1], e[5], e[9], e[13]);
    across.set(e[2], e[6], e[10], e[14]);
    const inverse = toLocal.copy(splatMatrixWorld).invert().elements;
    const reachM = (leanPerM * heightM) / LEAN_WIND_MPS;
    const [x, y, z] = windMps;
    const local = [0, 1, 2].map((k) => (inverse[k] * x + inverse[k + 4] * y + inverse[k + 8] * z) * reachM);
    const metresPerUnit = splatMatrixWorld.getMaxScaleOnAxis();
    wind.set(...local, timeS);
    look.set(amount, leavesOnly, metresPerUnit / Math.hypot(...local), metresPerUnit);
}
