import { BufferAttribute, BufferGeometry, DoubleSide, Mesh, MeshBasicNodeMaterial, Sphere, Vector2, Vector3, Vector4 } from 'three/webgpu';
import { abs, clamp, float, max, positionGeometry, sRGBTransferOETF, texture, uniform, varying, vec2, vec3 } from 'three/tsl';
import { VideoFrames } from './VideoFrames.js';

const GRID = [256, 272];
const DETAIL_RANGE_M = 0.04;

export class VideoRelief extends Mesh {
    #video;
    #frames;
    #opacity = uniform(1);

    static async load(packUrl, options = {}) {
        const response = await fetch(packUrl);
        if (!response.ok) throw new Error(`HTTP ${response.status} for ${packUrl}`);
        const pack = await response.json();
        return new VideoRelief(pack, new URL(pack.video, packUrl).href, options);
    }

    constructor(pack, videoUrl, { squash = 0.35, tearM = 0.08, loop = true } = {}) {
        const video = Object.assign(document.createElement('video'), { muted: true, loop, playsInline: true, crossOrigin: 'anonymous', preload: 'auto', src: videoUrl });
        const frames = new VideoFrames(video);
        // three's WebGPU renderer only takes sRGB video, so data layers are re-encoded after sampling to get their raw values back
        const map = frames.texture;
        const material = new MeshBasicNodeMaterial({ side: DoubleSide, fog: false });
        super(gridGeometry(...GRID), material);
        this.frustumCulled = false;
        this.#video = video;
        this.#frames = frames;
        this.pack = pack;
        this.onBeforeRender = () => frames.update();

        const rects = pack.layout_rects_xywh;
        const [packW, packH] = pack.packed_size;
        const rect = (name) => uniform(new Vector4(rects[name][0] / packW, rects[name][1] / packH, rects[name][2] / packW, rects[name][3] / packH));
        const colour = rect('colour');
        const alpha = rect('alpha');
        const depth = rect('depth');
        const detail = rects.detail ? rect('detail') : null;
        const camera = pack.camera.colour_rect;
        const colourSize = new Vector2(camera.width, camera.height);
        const near = pack.depth.near_m;
        const far = pack.depth.far_m;
        const pivot = new Vector3().fromArray(pack.pivot_m.xyz);
        const step = vec2(1 / GRID[0], 1 / GRID[1]);

        const packUv = (r, uv) => {
            const p = vec2(r.x, r.y).add(clamp(uv, 0, 1).mul(vec2(r.z, r.w)));
            return vec2(p.x, float(1).sub(p.y));
        };
        const vertexRaw = (r, uv) => sRGBTransferOETF(texture(map, packUv(r, uv)).level(0).rgb).r;
        const depthAt = (uv) => {
            const base = float(far).sub(vertexRaw(depth, uv).mul(far - near));
            return detail ? base.add(vertexRaw(detail, uv).mul(255).sub(128).div(127).mul(DETAIL_RANGE_M)) : base;
        };

        const uv = positionGeometry.xy;
        const z = depthAt(uv);
        const jump = max(max(abs(depthAt(uv.add(vec2(step.x, 0))).sub(z)), abs(depthAt(uv.sub(vec2(step.x, 0))).sub(z))), max(abs(depthAt(uv.add(vec2(0, step.y))).sub(z)), abs(depthAt(uv.sub(vec2(0, step.y))).sub(z))));
        const torn = varying(jump.greaterThan(tearM).select(1, 0));
        const squashed = float(pivot.z).add(z.sub(pivot.z).mul(squash));
        const px = uv.mul(colourSize);
        const onRay = vec3(px.x.sub(camera.cx).div(camera.fx).mul(squashed), px.y.sub(camera.cy).div(camera.fx).mul(squashed), squashed);
        material.positionNode = vec3(onRay.x.sub(pivot.x), onRay.y.sub(pivot.y).negate(), onRay.z.sub(pivot.z).negate());

        const surfaceUv = varying(uv);
        material.maskNode = torn.lessThan(0.001).and(sRGBTransferOETF(texture(map, packUv(alpha, surfaceUv)).rgb).r.greaterThanEqual(0.5));
        material.colorNode = texture(map, packUv(colour, surfaceUv)).rgb;
        material.opacityNode = this.#opacity;
    }

    get opacity() {
        return this.#opacity.value;
    }
    set opacity(value) {
        this.#opacity.value = value;
        this.material.transparent = value < 1;
    }

    get video() {
        return this.#video;
    }

    get playing() {
        return !this.#video.paused;
    }

    play() {
        return this.#video.play().catch(() => {});
    }

    pause() {
        this.#video.pause();
    }

    seek(timeS) {
        this.#video.currentTime = timeS;
    }

    dispose() {
        this.#video.pause();
        this.#video.removeAttribute('src');
        this.#video.load();
        this.#frames.dispose();
        this.geometry.dispose();
        this.material.dispose();
    }
}

function gridGeometry(columns, rows) {
    const positions = new Float32Array((columns + 1) * (rows + 1) * 3);
    const indices = [];
    for (let j = 0; j <= rows; j++) {
        for (let i = 0; i <= columns; i++) {
            const k = (j * (columns + 1) + i) * 3;
            positions[k] = i / columns;
            positions[k + 1] = j / rows;
        }
    }
    for (let j = 0; j < rows; j++) {
        for (let i = 0; i < columns; i++) {
            const a = j * (columns + 1) + i;
            const c = a + columns + 1;
            indices.push(a, c, a + 1, a + 1, c, c + 1);
        }
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(positions, 3));
    geometry.setIndex(indices);
    geometry.boundingSphere = new Sphere(new Vector3(), 50);
    return geometry;
}
