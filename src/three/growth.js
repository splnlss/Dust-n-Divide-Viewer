import { Matrix4 } from 'three/webgpu';

export const GROWTH_WGSL = `
fn growth(p: vec3f, plane: vec4f, when: vec4f, span: vec4f, origin: vec4f) -> vec4f {
  if (when.y <= 0.0) { return vec4f(1.0, 1.0, 1.0, 0.0); }
  let height = dot(plane, vec4f(p, 1.0));
  let cell = floor(p.xz / 0.22);
  let own = fract(sin(dot(cell, vec2f(127.1, 311.7))) * 43758.5453);
  let u = clamp(when.x - mix(-0.35, 0.65, own) * when.z, 0.0, 1.0);
  let grown = u * u * u * (u * (u * 6.0 - 15.0) + 10.0);
  let outward = min(1.0, distance(p, origin.xyz) / origin.w);
  let arrives = select(smoothstep(span.x, span.y, grown), 1.0, span.y <= 0.0);
  let leaves = select(smoothstep(span.z, span.w, grown), 0.0, span.w <= 0.0);
  let shown = clamp((arrives * 1.15 - outward) / 0.15, 0.0, 1.0) * (1.0 - clamp((leaves * 1.15 - outward) / 0.15, 0.0, 1.0));
  let soil = 1.0 - smoothstep(0.02, 0.05, height);
  let share = grown / when.y;
  let taller = max(0.02, select(sqrt(share), share, share > 1.0));
  let stretch = mix(taller, 1.0, soil);
  let sprouted = mix(clamp(share / 0.05, 0.0, 1.0), smoothstep(0.0, 0.12, grown), soil);
  return vec4f(stretch, mix(0.45 + 0.55 * min(1.0, share), 1.0, soil), shown * sprouted * (1.0 - soil * when.w), soil);
}`;

export const WETTING_WGSL = `
fn wetting(p: vec3f, along: vec4f, across: vec4f, water: vec4f) -> f32 {
  if (water.z <= 0.0) { return 0.0; }
  let x = dot(along, vec4f(p, 1.0));
  let waitedS = water.x - x / water.y - 2.5;
  if (waitedS <= 0.0 || x < 0.0 || x > water.z) { return 0.0; }
  let wander = 0.9 * sin(x * 0.21) + 0.6 * sin(x * 0.83 + 2.0) + 0.35 * sin(x * 2.9 + 1.0);
  let z = abs(dot(across, vec4f(p, 1.0)) + wander * 0.5);
  let ragged = 0.35 * sin(x * 5.3 + z * 4.1) + 0.25 * sin(x * 11.7 - z * 8.3);
  let reach = water.w * mix(0.3, 1.0, smoothstep(0.0, 6.0, waitedS));
  return (1.0 - smoothstep(0.5 * reach, 1.1 * reach, z + ragged)) * (1.0 - exp(-waitedS * 0.3));
}`;

const toLocal = new Matrix4();

export function writeGrowth(growth, splatMatrixWorld, plane, when, span, origin) {
    when.y = growth ? growth.stage : 0;
    if (!growth) return;
    const { matrix, amount, stage, variation, arrives = [0, 0], leaves = [0, 0], spreadM, soil } = growth;
    const e = toLocal.copy(matrix).invert().multiply(splatMatrixWorld).elements;
    plane.set(e[1], e[5], e[9], e[13]);
    when.set(amount, stage, variation, soil ? 0 : 1);
    span.set(...arrives, ...leaves);
    const [x, y, z] = toLocal.invert().elements.slice(12, 15);
    origin.set(x, y, z, spreadM);
}

export function writeWetting(wetting, matrixWorld, along, across, water) {
    water.z = 0;
    if (!wetting) return;
    const { matrix, frontS, waterMps, lengthM, radiusM } = wetting;
    const e = toLocal.copy(matrix).invert().multiply(matrixWorld).elements;
    along.set(e[0], e[4], e[8], e[12]);
    across.set(e[2], e[6], e[10], e[14]);
    water.set(frontS, waterMps, lengthM, radiusM);
}

export function growthGone({ amount, variation, arrives = [0, 0], leaves = [0, 0] }) {
    const u = Math.min(Math.max(amount, 0), 1);
    const eased = (x) => {
        const c = Math.min(Math.max(x, 0), 1);
        return c * c * c * (c * (c * 6 - 15) + 10);
    };
    if (amount + 0.35 * variation <= 0) return true;
    if (arrives[1] > 0 && eased(u + 0.35 * variation) <= arrives[0]) return true;
    return leaves[1] > 0 && eased(u - 0.65 * variation) >= leaves[1];
}
