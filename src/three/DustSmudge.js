import { DataTexture, DoubleSide, LinearFilter, Mesh, MeshBasicNodeMaterial, PlaneGeometry, RepeatWrapping } from 'three/webgpu';
import { float, length, mix, smoothstep, texture, uniform, uv, vec2, vec3 } from 'three/tsl';

const MARGIN = 1.4;
const NOISE_PX = 128;
const NOISE_CELLS = 4;
const NOISE_OCTAVES = 4;

let noiseTexture = null;

function latticeNoise(cells, seed) {
    const values = Float32Array.from({ length: cells * cells }, (_, i) => {
        const h = Math.sin((i + 1) * 12.9898 + seed * 78.233) * 43758.5453;
        return (h - Math.floor(h)) * 2 - 1;
    });
    const fade = (t) => t * t * (3 - 2 * t);
    return (u, v) => {
        const x = u * cells;
        const y = v * cells;
        const x0 = Math.floor(x);
        const y0 = Math.floor(y);
        const fx = fade(x - x0);
        const fy = fade(y - y0);
        const at = (i, j) => values[(((j % cells) + cells) % cells) * cells + (((i % cells) + cells) % cells)];
        const top = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * fx;
        const bottom = at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * fx;
        return top + (bottom - top) * fy;
    };
}

function fractalNoiseTexture() {
    if (noiseTexture) return noiseTexture;
    const channels = [0, 1].map((seed) => Array.from({ length: NOISE_OCTAVES }, (_, octave) => latticeNoise(NOISE_CELLS << octave, seed * 10 + octave)));
    const data = new Uint8Array(NOISE_PX * NOISE_PX * 4);
    for (let y = 0; y < NOISE_PX; y++) {
        for (let x = 0; x < NOISE_PX; x++) {
            const i = (y * NOISE_PX + x) * 4;
            channels.forEach((octaves, c) => {
                const sum = octaves.reduce((total, noise, octave) => total + noise(x / NOISE_PX, y / NOISE_PX) * 0.5 ** octave, 0);
                data[i + c] = Math.round((sum / 1.875) * 127.5 + 127.5);
            });
            data[i + 3] = 255;
        }
    }
    noiseTexture = new DataTexture(data, NOISE_PX, NOISE_PX);
    noiseTexture.wrapS = noiseTexture.wrapT = RepeatWrapping;
    noiseTexture.minFilter = noiseTexture.magFilter = LinearFilter;
    noiseTexture.needsUpdate = true;
    return noiseTexture;
}

export class DustSmudge extends Mesh {
    #time = uniform(0);
    #opacity = uniform(1);

    constructor({ widthM = 2, heightM = 1, core = [0.05, 0.032, 0.02], edge = [0.3, 0.22, 0.15], depthTest = true } = {}) {
        const material = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, depthTest, side: DoubleSide, fog: false });
        super(new PlaneGeometry(widthM * MARGIN, heightM * MARGIN), material);
        const noise = fractalNoiseTexture();
        const time = this.#time;
        const signed = (sample) => sample.mul(2).sub(1);
        const q = uv().mul(2).sub(1).mul(MARGIN);
        const billowAt = q.mul(vec2(2.2, 1.6)).div(NOISE_CELLS);
        const drift = signed(texture(noise, billowAt.add(vec2(0.011, 0.004).mul(time))).r);
        const swirl = signed(texture(noise, billowAt.mul(1.3).sub(vec2(0.003, 0.009).mul(time))).g);
        const billow = drift.add(swirl).mul(0.5 * 0.28 * 1.6);
        const reach = length(q.mul(vec2(0.92, 1.45))).add(billow);
        const body = float(1).sub(smoothstep(0.6, 0.9, reach));

        const grain = signed(
            texture(
                noise,
                q
                    .mul(vec2(7, 4))
                    .div(NOISE_CELLS * 2)
                    .add(vec2(0.002, 0.001).mul(time)),
            ).r,
        );
        const color = mix(vec3(...core), vec3(...edge), smoothstep(0.45, 0.95, reach).mul(0.8).add(grain.mul(0.25)).clamp(0, 1));

        material.colorNode = color;
        material.opacityNode = body.mul(this.#opacity);
    }

    get opacity() {
        return this.#opacity.value;
    }
    set opacity(value) {
        this.#opacity.value = value;
        this.visible = value > 0;
    }

    update(timeS) {
        this.#time.value = timeS;
    }

    dispose() {
        this.geometry.dispose();
        this.material.dispose();
    }
}
