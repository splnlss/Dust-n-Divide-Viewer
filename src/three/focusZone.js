import { Color, MathUtils, Matrix4, SRGBColorSpace } from 'three/webgpu';
import { dot, max, mix, output, positionWorld, smoothstep, sqrt, uniform, vec3, vec4 } from 'three/tsl';
import { DUST_COLOR } from './GaussianSplats.js';

export class FocusZone {
    #toZone = uniform(new Matrix4());
    #feather = uniform(0.15);
    #opacity = uniform(1);
    #dust = uniform(0);
    #everywhere = uniform(0);
    #dustColor = uniform(new Color());

    fades = false;

    set({ matrix, amount, feather = 0.15, outsideOpacity = 0.1, outsideDust = 1, everywhere = 0, dustColor = DUST_COLOR }) {
        this.#toZone.value.copy(matrix).invert();
        this.#feather.value = Math.max(feather, 1e-4);
        this.#opacity.value = MathUtils.lerp(1, outsideOpacity, amount);
        this.#dust.value = outsideDust * amount;
        this.#everywhere.value = everywhere;
        this.#dustColor.value.setRGB(...dustColor, SRGBColorSpace);
        this.fades = this.#opacity.value < 1;
    }

    get outside() {
        return { opacity: this.#opacity.value, dust: this.#dust.value };
    }

    applyTo(material) {
        const reach = this.#toZone.mul(vec4(positionWorld, 1)).xyz.length();
        const outside = max(smoothstep(1, this.#feather.add(1), reach), this.#everywhere);
        const light = dot(output.rgb, vec3(0.2126, 0.7152, 0.0722)).max(0);
        const dusty = this.#dustColor.mul(sqrt(light).mul(0.6).add(0.7));
        material.outputNode = vec4(mix(output.rgb, dusty, outside.mul(this.#dust)), output.a.mul(mix(1, this.#opacity, outside)));
        material.needsUpdate = true;
    }
}
