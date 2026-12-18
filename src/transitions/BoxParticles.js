import { Color, Sprite, SpriteNodeMaterial, Vector2, Vector3 } from 'three/webgpu';
import { Fn, cameraProjectionMatrix, dot, exp, length, select, float, hash, instanceIndex, instancedArray, max, modelViewMatrix, mx_noise_vec3, screenSize, smoothstep, uniform, uv, vec2, vec3, vec4 } from 'three/tsl';

const MIN_PIXELS = 2;

export class BoxParticles extends Sprite {
    #renderer;
    #storage;
    #dt = uniform(0);
    #time = uniform(0);
    #size = uniform(new Vector3(10, 10, 10));
    #wind = uniform(new Vector3());
    #turbulence = uniform(0.3);
    #grain = uniform(0.03);
    #streak = uniform(new Vector2(1, 1));
    #color = uniform(new Color(1, 1, 1));
    #opacity = uniform(1);
    #radius = uniform(0);
    #init;
    #step;
    #started = false;

    constructor(renderer, { count = 10000, sizeM = [10, 10, 10], windMps = [0, -1, 0], turbulenceMps = 0.3, grainSizeM = 0.03, streak = [1, 1], color = [1, 1, 1], opacity = 1, radiusM = 0, soft = false } = {}) {
        super(new SpriteNodeMaterial({ transparent: true, depthWrite: false }));
        this.#renderer = renderer;
        this.count = count;
        this.frustumCulled = false;
        this.set({ sizeM, windMps, turbulenceMps, grainSizeM, streak, color, opacity, radiusM });
        this.#build(count, soft);
    }

    set({ sizeM, windMps, turbulenceMps, grainSizeM, streak, color, opacity, radiusM } = {}) {
        if (radiusM !== undefined) this.#radius.value = radiusM;
        if (sizeM) this.#size.value.fromArray(sizeM);
        if (windMps) this.#wind.value.fromArray(windMps);
        if (turbulenceMps !== undefined) this.#turbulence.value = turbulenceMps;
        if (grainSizeM !== undefined) this.#grain.value = grainSizeM;
        if (streak) this.#streak.value.fromArray(streak);
        if (color) this.#color.value.fromArray(color);
        if (opacity !== undefined) this.opacity = opacity;
    }

    get opacity() {
        return this.#opacity.value;
    }
    set opacity(value) {
        this.#opacity.value = value;
    }

    restart() {
        this.#started = false;
    }

    step(dtS) {
        if (!this.visible || this.#opacity.value <= 0) return;
        if (!this.#started) {
            this.#renderer.compute(this.#init);
            this.#started = true;
        }
        this.#dt.value = dtS;
        this.#time.value += dtS;
        this.#renderer.compute(this.#step);
    }

    dispose() {
        this.#init.dispose();
        this.#step.dispose();
        for (const attribute of this.#storage) attribute.dispose();
        this.material.dispose();
    }

    #build(count, softGrains) {
        const pos = instancedArray(count, 'vec4');
        this.#storage = [pos.value];
        const seed = (k) => hash(float(instanceIndex).mul(11).add(k));
        const half = this.#size.mul(0.5);
        this.#init = Fn(() => {
            const falling = this.#wind.y.lessThan(0);
            const above = select(falling, half.y.add(seed(2).mul(this.#size.y)), seed(2).sub(0.5).mul(this.#size.y));
            pos.element(instanceIndex).assign(vec4(seed(1).sub(0.5).mul(this.#size.x), above, seed(3).sub(0.5).mul(this.#size.z), seed(4)));
        })().compute(count);
        this.#step = Fn(() => {
            const p = pos.element(instanceIndex);
            const swirl = mx_noise_vec3(p.xyz.mul(0.2).add(vec3(0, this.#time.mul(0.3), p.w.mul(10)))).mul(this.#turbulence);
            const moved = p.xyz.add(
                this.#wind
                    .add(swirl)
                    .mul(float(0.7).add(p.w.mul(0.6)))
                    .mul(this.#dt),
            );
            const across = moved.xz.add(half.xz).mod(this.#size.xz).sub(half.xz);
            const wrappedY = moved.y.add(half.y).mod(this.#size.y).sub(half.y);
            const height = select(this.#wind.y.lessThan(0), select(moved.y.lessThan(half.y.negate()), moved.y.add(this.#size.y), moved.y), wrappedY);
            p.assign(vec4(across.x, height, across.y, p.w));
        })().compute(count);

        const particle = pos.element(instanceIndex);
        const toEdge = half.sub(particle.xyz.abs()).div(half.max(1e-3));
        const edgeFade = smoothstep(0, 0.15, toEdge.x.min(toEdge.y).min(toEdge.z));
        const disc = uv().mul(2).sub(1);
        const soft = softGrains ? exp(dot(disc, disc).mul(-4)).sub(0.0183).max(0) : float(1).sub(smoothstep(0, 1, dot(disc, disc)));
        const radius = this.#radius.max(1e-3);
        const inDome = length(vec3(particle.x, particle.y.add(half.y).mul(radius.div(this.#size.y)), particle.z)).div(radius);
        const domeFade = select(this.#radius.greaterThan(0), float(1).sub(smoothstep(0.15, 1, inDome)), float(1));
        const grain = this.#grain.mul(float(0.6).add(particle.w.mul(0.8)));
        const depth = modelViewMatrix.mul(vec4(particle.xyz, 1)).z.negate().max(1e-3);
        const metresPerPixel = depth.div(cameraProjectionMatrix.element(1).element(1).mul(screenSize.y).mul(0.5));
        const drawn = max(grain, metresPerPixel.mul(MIN_PIXELS));
        const coverage = grain.div(drawn);
        const material = this.material;
        material.positionNode = particle.xyz;
        material.scaleNode = vec2(drawn, drawn).mul(this.#streak);
        material.colorNode = vec4(this.#color, 1);
        material.opacityNode = soft.mul(edgeFade).mul(domeFade).mul(coverage.mul(coverage)).mul(this.#opacity);
    }
}
