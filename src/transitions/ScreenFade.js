import { Color, Mesh, MeshBasicNodeMaterial, PlaneGeometry } from 'three/webgpu';
import { float, length, max, screenSize, screenUV, select, smoothstep, uniform, vec2, vec4 } from 'three/tsl';

const DISTANCE_M = 0.1;
const HALF_SIZE_M = 0.6;

export class ScreenFade extends Mesh {
    #color = uniform(new Color(0, 0, 0));
    #opacity = uniform(0);
    #iris = uniform(0);
    #feather = uniform(0.25);

    constructor() {
        super(new PlaneGeometry(HALF_SIZE_M * 2, HALF_SIZE_M * 2), new MeshBasicNodeMaterial({ transparent: true, depthTest: false, depthWrite: false }));
        this.position.z = -DISTANCE_M;
        this.renderOrder = 1000;
        this.frustumCulled = false;
        const aspect = screenSize.x.div(screenSize.y);
        const fromCenter = length(screenUV.mul(2).sub(1).mul(vec2(aspect, 1))).div(length(vec2(aspect, 1)));
        const closing = float(1).sub(this.#iris);
        const irisAlpha = smoothstep(closing.sub(this.#feather), closing, fromCenter).mul(select(this.#iris.greaterThan(0), 1, 0));
        this.material.colorNode = vec4(this.#color, max(this.#opacity, irisAlpha));
        this.visible = false;
    }

    get color() {
        return this.#color.value.toArray();
    }
    set color(rgb) {
        this.#color.value.fromArray(rgb);
    }

    get opacity() {
        return this.#opacity.value;
    }
    set opacity(value) {
        this.#opacity.value = value;
        this.#updateVisible();
    }

    get iris() {
        return this.#iris.value;
    }
    set iris(closed) {
        this.#iris.value = closed;
        this.#updateVisible();
    }

    set feather(share) {
        this.#feather.value = share;
    }

    #updateVisible() {
        this.visible = this.#opacity.value > 0 || this.#iris.value > 0;
    }

    dispose() {
        this.geometry.dispose();
        this.material.dispose();
    }
}
