import { Matrix4 } from 'three/webgpu';

export const WATERLINE_REACHES = 2;
export const WATERLINE_WGSL = `
fn submerged(p: vec3f, along: vec4f, above: vec4f, across: vec4f) -> f32 {
  let q = vec4f(p, 1.0);
  if (abs(dot(along, q)) > 1.0 || abs(dot(across, q)) > 1.0) { return 0.0; }
  return smoothstep(0.0, 1.0, -dot(above, q));
}`;

const toReach = new Matrix4();

export function writeWaterline({ matrix, depthM }, splatMatrixWorld, along, above, across) {
    const e = toReach.copy(matrix).invert().multiply(splatMatrixWorld).elements;
    along.set(e[0], e[4], e[8], e[12]);
    above.set(e[1], e[5], e[9], e[13]).divideScalar(depthM);
    across.set(e[2], e[6], e[10], e[14]);
}

export function clearWaterline(along, above, across) {
    for (const row of [along, above, across]) row.set(0, 0, 0, 1);
}
