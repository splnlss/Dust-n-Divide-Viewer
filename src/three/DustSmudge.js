import { DoubleSide, Mesh, MeshBasicNodeMaterial, PlaneGeometry } from 'three/webgpu';
import { float, length, mix, mx_fractal_noise_float, smoothstep, uniform, uv, vec2, vec3 } from 'three/tsl';

const MARGIN = 1.4;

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
