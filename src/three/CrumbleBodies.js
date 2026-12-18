import { BufferAttribute, BufferGeometry, DoubleSide, Mesh, MeshStandardNodeMaterial, Vector2 } from 'three/webgpu';
import { Fn, If, attribute, cameraViewMatrix, cos, dot, float, instanceIndex, instancedArray, max, min, modelWorldMatrixInverse, normalize, select, sin, uniform, varying, vec2, vec3, vec4 } from 'three/tsl';
import { CRUMB_M, crumbRandom, crumbSite, crumbleHeights, crumbleMove, crumblePiece, crumbleTimes } from './crumble.js';

const RING = 16;
const CAP_SINK = 0.4;
const RIM_STEPS = 5;
const SLOPE_STEP_M = 0.3;
const SHADE = [1, 0.72, 0.42, 0.32];
const CRUMB_SLOTS = 6;
const FRAME_SLOTS = 4;

function bodyGeometry() {
    const corners = [[-1, 0]];
    for (const kind of [0, 1, 2, 3]) for (let k = 0; k < RING; k++) corners.push([k, kind]);
    corners.push([-1, 3]);
    const ring = (kind, k) => 1 + kind * RING + (k % RING);
    const index = [];
    for (let k = 0; k < RING; k++) {
        index.push(0, ring(0, k), ring(0, k + 1));
        index.push(ring(1, k), ring(2, k + 1), ring(1, k + 1), ring(1, k), ring(2, k), ring(2, k + 1));
        index.push(corners.length - 1, ring(3, k + 1), ring(3, k));
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(corners.length * 3), 3));
    geometry.setAttribute('corner', new BufferAttribute(new Float32Array(corners.flat()), 2));
    geometry.setIndex(index);
    return geometry;
}

export class CrumbleBodies extends Mesh {
    #renderer;
    #storage;
    #effects;
    #fx;
    #capture;
    #base = uniform(new Vector2());
    #columns = uniform(1);
    #thickness = uniform(0.25);
    #init;
    #ring;
    #frame;

    constructor(renderer, effects, capture, columns) {
        super(bodyGeometry(), new MeshStandardNodeMaterial({ side: DoubleSide, roughness: 1, metalness: 0 }));
        this.#renderer = renderer;
        this.#effects = effects;
        this.#fx = effects.crumble;
        this.#capture = capture;
        this.columns = columns;
        this.count = columns * columns;
        this.frustumCulled = false;
        this.visible = false;
        this.#build(this.count);
    }

    start(thicknessM) {
        const origin = this.#capture.origin.value;
        const crumbM = CRUMB_M * this.#fx.unit.value;
        this.#base.value.set(Math.floor(origin.x / crumbM) - 1, Math.floor(origin.y / crumbM) - 1);
        this.#columns.value = this.columns;
        this.#thickness.value = thicknessM * this.#fx.unit.value;
        this.#renderer.compute(this.#init);
        this.#renderer.compute(this.#ring);
        this.visible = true;
    }

    stop() {
        this.visible = false;
    }

    step() {
        if (this.visible) this.#renderer.compute(this.#frame);
    }

    dispose() {
        this.#init.dispose();
        this.#ring.dispose();
        this.#frame.dispose();
        for (const attribute of this.#storage) attribute.dispose();
        this.geometry.dispose();
        this.material.dispose();
    }

    #build(count) {
        const fx = this.#fx;
        const capture = this.#capture;
        const crumbs = instancedArray(count * CRUMB_SLOTS, 'vec4');
        const frames = instancedArray(count * FRAME_SLOTS, 'vec4');
        const ring = instancedArray(count * RING, 'vec4');
        this.#storage = [crumbs.value, frames.value, ring.value];
        const slot = (array, slots, i, n) => array.element(float(i).mul(slots).add(n));
        const crumb = (i, n) => slot(crumbs, CRUMB_SLOTS, i, n);
        const frame = (i, n) => slot(frames, FRAME_SLOTS, i, n);
        const cellOfBody = (i) => this.#base.add(vec2(i.mod(this.#columns), i.div(this.#columns).floor()));

        this.#init = Fn(() => {
            const i = float(instanceIndex);
            const site = crumbSite(cellOfBody(i), fx.unit);
            const surface = capture.surfaceAt(site.xy);
            const cells = crumblePiece(site.xy, fx.unit);
            const { c0, c1, c2 } = cells;
            const thickness = this.#thickness.mul(crumbRandom(site.z, 12).mul(0.4).add(0.6));
            crumb(instanceIndex, 0).assign(vec4(site.x, surface.y, site.y, select(surface.w.greaterThan(0.5), thickness, 0)));
            crumb(instanceIndex, 1).assign(c0);
            crumb(instanceIndex, 2).assign(c1);
            crumb(instanceIndex, 3).assign(c2);
            crumb(instanceIndex, 4).assign(crumbleTimes(c0, c1, c2, fx.center, fx.radius, fx.durationS));
            crumb(instanceIndex, 5).assign(vec4(crumbleHeights(capture, cells, surface.y), 0));
        })().compute(count);

        this.#ring = Fn(() => {
            const j = float(instanceIndex);
            const i = j.div(RING).floor();
            const angle = j.mod(RING).mul((2 * Math.PI) / RING);
            const direction = vec2(cos(angle), sin(angle));
            const cell = cellOfBody(i);
            const site = crumbSite(cell, fx.unit).xy;
            const reach = fx.unit.mul(CRUMB_M * 1.5).toVar();
            for (let x = -2; x <= 2; x++) {
                for (let y = -2; y <= 2; y++) {
                    if (x === 0 && y === 0) continue;
                    const toNeighbour = crumbSite(cell.add(vec2(x, y)), fx.unit).xy.sub(site);
                    const along = dot(toNeighbour, direction);
                    const bisector = dot(toNeighbour, toNeighbour).div(max(along, 1e-4).mul(2));
                    reach.assign(select(along.greaterThan(1e-4), min(reach, bisector), reach));
                }
            }
            If(capture.surfaceAt(site.add(direction.mul(reach))).w.lessThan(0.5), () => {
                const inside = float(0).toVar();
                const outside = reach.toVar();
                for (let n = 0; n < RIM_STEPS; n++) {
                    const middle = inside.add(outside).mul(0.5);
                    const onSurface = capture.surfaceAt(site.add(direction.mul(middle))).w.greaterThan(0.5);
                    inside.assign(select(onSurface, middle, inside));
                    outside.assign(select(onSurface, outside, middle));
                }
                reach.assign(inside);
            });
            const edge = site.add(direction.mul(reach));
            const b = crumb(i, 0);
            ring.element(instanceIndex).assign(vec4(edge.x, capture.heightAt(edge, b.y), edge.y, 1));
        })().compute(count * RING);

        this.#frame = Fn(() => {
            const b = crumb(instanceIndex, 0);
            const t = crumb(instanceIndex, 4);
            const shown = b.w.greaterThan(0).and(fx.time.greaterThanEqual(t.x)).and(fx.time.lessThan(t.w));
            frame(instanceIndex, 3).assign(vec4(0));
            If(shown, () => {
                const [c0, c1, c2] = [1, 2, 3].map((n) => crumb(instanceIndex, n));
                const h = crumb(instanceIndex, 5).xyz;
                const move = (p) => crumbleMove(p, fx.time, c0, c1, c2, t, h, fx.center, fx.wind, fx.gravity, fx.unit);
                const origin = move(b.xyz);
                frame(instanceIndex, 0).assign(vec4(move(b.xyz.add(vec3(1, 0, 0))).sub(origin), 0));
                frame(instanceIndex, 1).assign(vec4(move(b.xyz.add(vec3(0, 1, 0))).sub(origin), 0));
                frame(instanceIndex, 2).assign(vec4(move(b.xyz.add(vec3(0, 0, 1))).sub(origin), 0));
                frame(instanceIndex, 3).assign(vec4(origin, 1));
            });
        })().compute(count);

        const corner = attribute('corner', 'vec2');
        const k = corner.x;
        const kind = corner.y;
        const b = crumb(instanceIndex, 0);
        const edge = ring.element(float(instanceIndex).mul(RING).add(max(k, 0)));
        const top = select(k.lessThan(0), b.xyz, edge.xyz);
        const sink = select(kind.lessThan(0.5), b.w.mul(CAP_SINK), select(kind.greaterThan(1.5), b.w, 0));
        const rest = top.sub(vec3(0, sink, 0)).sub(b.xyz);
        const outward = normalize(vec3(edge.x.sub(b.x), 0, edge.z.sub(b.z)).add(vec3(1e-5, 0, 0)));
        const stepM = fx.unit.mul(SLOPE_STEP_M);
        const heightNear = (dx, dz) => capture.heightAt(top.xz.add(vec2(dx, dz)), top.y);
        const slope = normalize(vec3(heightNear(stepM.negate(), 0).sub(heightNear(stepM, 0)), stepM.mul(2), heightNear(0, stepM.negate()).sub(heightNear(0, stepM))));
        const restNormal = select(kind.lessThan(0.5), slope, select(kind.greaterThan(2.5), vec3(0, -1, 0), outward));
        const [ax, ay, az, origin] = [0, 1, 2, 3].map((n) => frame(instanceIndex, n));
        const moved = origin.xyz.add(ax.xyz.mul(rest.x)).add(ay.xyz.mul(rest.y)).add(az.xyz.mul(rest.z));
        const normal = ax.xyz.mul(restNormal.x).add(ay.xyz.mul(restNormal.y)).add(az.xyz.mul(restNormal.z));
        const shade = select(kind.lessThan(0.5), SHADE[0], select(kind.lessThan(1.5), SHADE[1], select(kind.lessThan(2.5), SHADE[2], SHADE[3])));
        const material = this.material;
        material.positionNode = modelWorldMatrixInverse.mul(vec4(select(origin.w.greaterThan(0.5), moved, vec3(0)), 1)).xyz;
        material.colorNode = vec4(varying(capture.colorAt(top.xz).rgb.mul(shade)), 1);
        material.normalNode = normalize(cameraViewMatrix.mul(vec4(normalize(varying(normal)), 0)).xyz);
        material.outputNode = this.#effects.fadeToBackground();
    }
}
