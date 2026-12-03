import { BufferAttribute, BufferGeometry, Color, DoubleSide, Mesh, MeshBasicNodeMaterial } from 'three/webgpu';
import { abs, attribute, clamp, float, max, mix, smoothstep, step, uniform, vec4 } from 'three/tsl';

const LIFT_M = 0.05;
const HEAD_SHARE = 0.04;

function ribbon(lines, widthM) {
    const positions = [];
    const along = [];
    const across = [];
    const starts = [];
    const index = [];
    for (const { points, start = 0 } of lines) {
        let total = 0;
        const lengths = [0];
        for (let i = 1; i < points.length; i++) lengths.push((total += Math.hypot(points[i][0] - points[i - 1][0], points[i][2] - points[i - 1][2])));
        const first = positions.length / 3;
        for (let i = 0; i < points.length; i++) {
            const a = points[Math.max(0, i - 1)];
            const b = points[Math.min(points.length - 1, i + 1)];
            const dx = b[0] - a[0];
            const dz = b[2] - a[2];
            const n = Math.hypot(dx, dz) || 1;
            const half = widthM / 2;
            for (const side of [-1, 1]) {
                positions.push(points[i][0] + (-dz / n) * half * side, points[i][1] + LIFT_M, points[i][2] + (dx / n) * half * side);
                along.push(total > 0 ? lengths[i] / total : 0);
                across.push(side);
                starts.push(start);
            }
            if (i > 0) {
                const k = first + (i - 1) * 2;
                index.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
            }
        }
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
    geometry.setAttribute('along', new BufferAttribute(new Float32Array(along), 1));
    geometry.setAttribute('across', new BufferAttribute(new Float32Array(across), 1));
    geometry.setAttribute('start', new BufferAttribute(new Float32Array(starts), 1));
    geometry.setIndex(index);
    return geometry;
}

export class LineReveal extends Mesh {
    #progress = uniform(0);
    #opacity = uniform(1);
    #color = uniform(new Color(0.35, 0.55, 0.75));
    #head = uniform(new Color(0.85, 0.95, 1));

    constructor({ lines = [], widthM = 0.5, color, headColor, progress = 0 } = {}) {
        super(ribbon(lines, widthM), new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: DoubleSide }));
        if (color) this.#color.value.fromArray(color);
        if (headColor) this.#head.value.fromArray(headColor);
        this.progress = progress;
        const start = attribute('start', 'float');
        const drawn = clamp(this.#progress.sub(start).div(max(float(1).sub(start), 1e-3)), 0, 1);
        const along = attribute('along', 'float');
        const shown = step(along, drawn);
        const head = smoothstep(drawn.sub(HEAD_SHARE), drawn, along).mul(step(drawn, 0.999));
        const edge = float(1).sub(smoothstep(0.6, 1, abs(attribute('across', 'float'))));
        this.material.colorNode = vec4(mix(this.#color, this.#head, head), 1);
        this.material.opacityNode = shown.mul(edge).mul(this.#opacity);
        this.renderOrder = 10;
    }

    get progress() {
        return this.#progress.value;
    }
    set progress(value) {
        this.#progress.value = value;
        this.visible = value > 0;
    }

    get opacity() {
        return this.#opacity.value;
    }
    set opacity(value) {
        this.#opacity.value = value;
    }

    dispose() {
        this.geometry.dispose();
        this.material.dispose();
    }
}
