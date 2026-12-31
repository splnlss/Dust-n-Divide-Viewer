import { BufferAttribute, BufferGeometry, DoubleSide, MathUtils, Matrix4, Mesh, MeshBasicNodeMaterial, Sphere, Vector2, Vector3, Vector4 } from 'three/webgpu';
import { abs, clamp, float, max, positionGeometry, sRGBTransferOETF, smoothstep, texture, uniform, varying, vec2, vec3 } from 'three/tsl';
import { VideoFrames } from './VideoFrames.js';
import { AFTER_SPLATS, advanceGhost, ghostDust, ghostLook, ghostSurface, ghostUniforms } from './videoGhost.js';

const GRID = [256, 272];
const DETAIL_RANGE_M = 0.04;
const NEAREST_M = 0.001;
const SCALE = new Vector3();
const NEIGHBOURS = [-1, 0, 1].flatMap((x) => [-1, 0, 1].map((y) => [x, y]));
const FACE_ZONE = [0.05, 0.3];

export class VideoRelief extends Mesh {
    #video;
    #frames;
    #opacity = uniform(1);
    #live = null;
    #nearness = uniform(1);
    #seenWithinM = null;
    #windWorld = new Vector3(-1, 0, 0);
    #toLocal = new Matrix4();
    #followedMs = performance.now();

    static async load(packUrl, options = {}) {
        const response = await fetch(packUrl);
        if (!response.ok) throw new Error(`HTTP ${response.status} for ${packUrl}`);
        const pack = await response.json();
        return new VideoRelief(pack, new URL(pack.video, packUrl).href, options);
    }

    constructor(pack, videoUrl, { squash = 0.35, tearM = 0.08, loop = true, ghost = null } = {}) {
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
        this.onBeforeRender = (renderer, scene, camera) => {
            frames.update();
            if (this.#live) this.#follow(camera);
        };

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

        const jumpAt = (uv, z) => max(max(abs(depthAt(uv.add(vec2(step.x, 0))).sub(z)), abs(depthAt(uv.sub(vec2(step.x, 0))).sub(z))), max(abs(depthAt(uv.add(vec2(0, step.y))).sub(z)), abs(depthAt(uv.sub(vec2(0, step.y))).sub(z))));
        const placeAt = (uv, z) => {
            const squashed = float(pivot.z).add(z.sub(pivot.z).mul(squash));
            const px = uv.mul(colourSize);
            return vec3(px.x.sub(camera.cx).div(camera.fx).mul(squashed).sub(pivot.x), px.y.sub(camera.cy).div(camera.fx).mul(squashed).sub(pivot.y).negate(), squashed.sub(pivot.z).negate());
        };

        const uv = positionGeometry.xy;
        const z = depthAt(uv);
        const torn = varying(jumpAt(uv, z).greaterThan(tearM).select(1, 0));
        const surfaceUv = varying(uv);
        material.maskNode = torn.lessThan(0.001).and(sRGBTransferOETF(texture(map, packUv(alpha, surfaceUv)).rgb).r.greaterThanEqual(0.5));

        const look = ghostLook(ghost);
        if (!look) {
            material.positionNode = placeAt(uv, z);
            material.colorNode = texture(map, packUv(colour, surfaceUv)).rgb;
            material.opacityNode = this.#opacity;
            return;
        }
        const faceZone = rects.face_zone ? rect('face_zone') : null;
        const surface = {
            widthPx: camera.width,
            heightPx: camera.height,
            opacity: this.#opacity.mul(this.#nearness),
            alphaAt: (at) => vertexRaw(alpha, at),
            faceAt: (at) => (faceZone ? smoothstep(...FACE_ZONE, vertexRaw(faceZone, at)) : float(0)),
            positionAt: (at) => placeAt(at, depthAt(at)),
            uvAt: (at) => {
                const squashed = max(float(pivot.z).sub(at.z), NEAREST_M);
                const px = vec2(at.x.add(pivot.x), float(pivot.y).sub(at.y)).mul(camera.fx).div(squashed).add(vec2(camera.cx, camera.cy));
                return px.div(colourSize);
            },
            colorAt: (at) => texture(map, packUv(colour, at)).level(0).rgb,
        };
        const live = (this.#live = ghostUniforms(look));
        this.#seenWithinM = look.seenWithinM;
        const place = placeAt(uv, z).toVar();
        const blank = NEIGHBOURS.map(([x, y]) => vertexRaw(alpha, uv.add(step.mul(vec2(x, y))))).reduce((most, a) => max(most, a)).lessThan(0.3);
        material.positionNode = blank.select(vec3(uniform(NaN)), place);
        const { color, opacity } = ghostSurface(look, live, surface, surfaceUv, varying(place), uv);
        material.colorNode = color;
        material.opacityNode = opacity;
        material.alphaTest = 0.02;
        material.transparent = true;
        this.renderOrder = AFTER_SPLATS;
        this.add(...ghostDust(look, live, surface));
    }

    blow(windMps) {
        if (Math.hypot(...windMps) > 0.01) this.#windWorld.fromArray(windMps).normalize();
    }

    #follow(camera) {
        this.#toLocal.copy(this.matrixWorld).invert();
        this.#live.wind.value.copy(this.#windWorld).transformDirection(this.#toLocal);
        const nowMs = performance.now();
        advanceGhost(this.#live, (nowMs - this.#followedMs) / 1000);
        this.#followedMs = nowMs;
        const eye = this.#live.eye.value.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(this.#toLocal);
        const [fullM, goneM] = this.#seenWithinM;
        this.#nearness.value = 1 - MathUtils.smoothstep(eye.length() * this.getWorldScale(SCALE).y, fullM, goneM);
    }

    get opacity() {
        return this.#opacity.value;
    }
    set opacity(value) {
        this.#opacity.value = value;
        this.material.transparent = !!this.#live || value < 1;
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
        for (const layer of this.children) {
            layer.geometry.dispose();
            layer.material.dispose();
        }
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
