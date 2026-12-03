import { DoubleSide, Mesh, MeshBasicNodeMaterial, PlaneGeometry } from 'three/webgpu';
import { float, floor, fract, hash, length, mix, mx_fractal_noise_float, smoothstep, uniform, uv, vec2, vec3 } from 'three/tsl';

const SPECK_CELLS = [16, 7];
const MARGIN = 1.6;
// hash() takes a uint, so cell indices are kept positive
const SPECK_CELL_OFFSET = 1e5;
const SPECK_DRIFT = [0.35, 0.06];

export class DustSmudge extends Mesh {
    #time = uniform(0);
    #opacity = uniform(1);

    constructor({ widthM = 2, heightM = 1, core = [0.05, 0.032, 0.02], edge = [0.3, 0.22, 0.15], depthTest = true } = {}) {
        const material = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, depthTest, side: DoubleSide, fog: false });
        super(new PlaneGeometry(widthM * MARGIN, heightM * MARGIN), material);
        const time = this.#time;
        const q = uv().mul(2).sub(1).mul(MARGIN);
        const billow = mx_fractal_noise_float(vec3(q.mul(vec2(2.2, 1.6)), time.mul(0.12)), 4, 2, 0.5).mul(0.28);
        const reach = length(q.mul(vec2(0.92, 1.45))).add(billow);
        const body = float(1).sub(smoothstep(0.6, 0.9, reach));

        const grain = mx_fractal_noise_float(vec3(q.mul(vec2(7, 4)), time.mul(0.04)), 3, 2, 0.5);
        const color = mix(vec3(...core), vec3(...edge), smoothstep(0.45, 0.95, reach).mul(0.8).add(grain.mul(0.25)).clamp(0, 1));

        const cells = q.mul(vec2(...SPECK_CELLS)).sub(vec2(...SPECK_DRIFT).mul(time).mul(vec2(...SPECK_CELLS)));
        const cell = floor(cells).add(SPECK_CELL_OFFSET);
        const seed = hash(cell.x.add(cell.y.mul(157)).mod(16777216));
        const offset = vec2(hash(cell.x.mul(3.1).add(cell.y.mul(71))), hash(cell.x.mul(5.7).add(cell.y.mul(29)))).sub(0.5).mul(0.6);
        const speck = float(1).sub(smoothstep(0.02, 0.16, length(fract(cells).sub(0.5).sub(offset)))).mul(smoothstep(0.86, 0.94, seed));
        const shed = smoothstep(0.7, 0.9, reach).mul(float(1).sub(smoothstep(0.9, 1.25, reach)));

        material.colorNode = color;
        material.opacityNode = body.max(speck.mul(shed).mul(0.6)).mul(this.#opacity);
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
