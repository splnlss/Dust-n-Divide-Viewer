import { BackSide, Color, Group, Mesh, MeshBasicNodeMaterial, SphereGeometry, SRGBColorSpace, Vector3 } from 'three/webgpu';
import { float, mix, mx_noise_float, normalize, positionLocal, smoothstep, time, uniform, vec3 } from 'three/tsl';

const LOWEST_ELEVATION = -0.6;
const BOTTOM_FADE = 0.4;
const NOISE_SCALE = [2.5, 4];
const STRETCH = 4;
const EVOLVE = 0.02;

export class DustHaze extends Group {
    #travelled = uniform(new Vector3());
    #wind = new Vector3();
    #opacity = uniform(1);

    constructor({ color, radiiM = [35, 70], height = 0.4, strength = 0.7 }) {
        super();
        const dust = new Color().setRGB(...color, SRGBColorSpace);
        const thetaStart = Math.acos(height);
        const thetaLength = Math.acos(LOWEST_ELEVATION) - thetaStart;
        radiiM.forEach((radiusM, layer) => {
            const direction = normalize(positionLocal);
            const e = direction.y;
            const scale = NOISE_SCALE[layer % NOISE_SCALE.length];
            const field = positionLocal.sub(this.#travelled).mul(scale / radiusM);
            const waves = mx_noise_float(vec3(field.x.add(layer * 17.3), field.y.mul(STRETCH).sub(time.mul(EVOLVE)), field.z)).mul(0.5).add(0.5);
            const band = float(1).sub(smoothstep(0, height, e)).mul(smoothstep(LOWEST_ELEVATION, LOWEST_ELEVATION + BOTTOM_FADE, e));
            const material = new MeshBasicNodeMaterial({ side: BackSide, transparent: true, depthWrite: false, fog: false });
            material.colorNode = vec3(dust.r, dust.g, dust.b).mul(mix(0.8, 1.15, waves));
            material.opacityNode = band.mul(waves).mul(strength / radiiM.length).mul(this.#opacity);
            const shell = new Mesh(new SphereGeometry(radiusM, 64, 12, 0, 2 * Math.PI, thetaStart, thetaLength), material);
            shell.renderOrder = -1;
            shell.frustumCulled = false;
            this.add(shell);
        });
    }

    get opacity() {
        return this.#opacity.value;
    }
    set opacity(value) {
        this.#opacity.value = value;
        this.visible = value > 0;
    }

    blow(windMps, dtS) {
        this.#travelled.value.addScaledVector(this.#wind.fromArray(windMps), dtS);
    }

    dispose() {
        for (const shell of this.children) {
            shell.geometry.dispose();
            shell.material.dispose();
        }
    }
}
