import { Mesh, MeshBasicNodeMaterial, PlaneGeometry } from 'three/webgpu';
import { cameraPosition, exp, float, fract, fwidth, length, positionWorld, smoothstep, uniform, vec3 } from 'three/tsl';

const SIZE_M = 400;

export class DotGrid extends Mesh {
    #opacity = uniform(0);
    #scale = uniform(1);

    constructor({ spacingM = 0.5, dotM = 0.008, fadeM = 4, color = [0.55, 0.6, 0.7] } = {}) {
        const material = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false });
        super(new PlaneGeometry(SIZE_M, SIZE_M).rotateX(-Math.PI / 2), material);
        const spacing = this.#scale.mul(spacingM);
        const dotSize = this.#scale.mul(dotM);
        const fromDot = length(fract(positionWorld.xz.div(spacing)).sub(0.5).mul(spacing));
        const pixelM = fwidth(fromDot);
        const dot = float(1).sub(smoothstep(dotSize.sub(pixelM), dotSize.add(pixelM), fromDot)).mul(dotSize.div(pixelM).min(1));
        const nearby = exp(length(positionWorld.xz.sub(cameraPosition.xz)).div(this.#scale.mul(-fadeM)));
        material.colorNode = vec3(...color);
        material.opacityNode = dot.mul(nearby).mul(this.#opacity);
        this.frustumCulled = false;
        this.renderOrder = -1;
        this.visible = false;
    }

    get opacity() {
        return this.#opacity.value;
    }
    set opacity(value) {
        this.#opacity.value = value;
        this.visible = value > 0;
    }

    get gridScale() {
        return this.#scale.value;
    }
    set gridScale(value) {
        this.#scale.value = value;
        this.scale.setScalar(value);
    }

    follow(camera, floorY) {
        camera.getWorldPosition(this.position);
        this.position.y = floorY;
    }

    dispose() {
        this.geometry.dispose();
        this.material.dispose();
    }
}
