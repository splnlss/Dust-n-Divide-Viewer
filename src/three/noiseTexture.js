import { Data3DTexture, LinearFilter, RedFormat, RepeatWrapping } from 'three/webgpu';
import { texture3D, vec3 } from 'three/tsl';

const CELLS = 16;
const TEXELS = 64;
const FADE = (t) => t * t * t * (t * (t * 6 - 15) + 10);
const mix = (a, b, t) => a + (b - a) * t;

function slope(corner, x, y, z) {
    const h = corner & 15;
    const u = h < 8 ? x : y;
    const v = h < 4 ? y : h === 12 || h === 14 ? x : z;
    return (h & 1 ? -u : u) + (h & 2 ? -v : v);
}

export function noiseTexels(texels = TEXELS, cells = CELLS) {
    const corners = new Uint8Array(cells ** 3);
    let seed = 1;
    for (let i = 0; i < corners.length; i++) {
        seed = Math.imul(seed, 1664525) + 1013904223;
        corners[i] = (seed >>> 24) & 15;
    }
    const cornerAt = (x, y, z) => corners[((z % cells) * cells + (y % cells)) * cells + (x % cells)];
    const out = new Uint8Array(texels ** 3);
    let k = 0;
    for (let c = 0; c < texels; c++) {
        const pz = (c * cells) / texels, z = Math.floor(pz), fz = pz - z, wz = FADE(fz);
        for (let b = 0; b < texels; b++) {
            const py = (b * cells) / texels, y = Math.floor(py), fy = py - y, wy = FADE(fy);
            for (let a = 0; a < texels; a++) {
                const px = (a * cells) / texels, x = Math.floor(px), fx = px - x, wx = FADE(fx);
                const row = (j, l) => mix(slope(cornerAt(x, y + j, z + l), fx, fy - j, fz - l), slope(cornerAt(x + 1, y + j, z + l), fx - 1, fy - j, fz - l), wx);
                const value = mix(mix(row(0, 0), row(1, 0), wy), mix(row(0, 1), row(1, 1), wy), wz);
                out[k++] = Math.round(Math.min(1, Math.max(0, value * 0.5 + 0.5)) * 255);
            }
        }
    }
    return out;
}

let shared = null;

function noiseTexture() {
    if (shared) return shared;
    shared = new Data3DTexture(noiseTexels(), TEXELS, TEXELS, TEXELS);
    shared.format = RedFormat;
    shared.minFilter = shared.magFilter = LinearFilter;
    shared.wrapS = shared.wrapT = shared.wrapR = RepeatWrapping;
    shared.unpackAlignment = 1;
    shared.needsUpdate = true;
    return shared;
}

export const cheapNoise = (at) => {
    const p = vec3(at).toVar();
    return texture3D(noiseTexture(), vec3(p.x, p.y, p.z.add(p.y.mul(0.37))).div(CELLS)).level(0).r.mul(2).sub(1);
};
