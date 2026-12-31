import { Matrix4, Sprite, SpriteNodeMaterial, Vector3 } from 'three/webgpu';
import { Fn, If, clamp, dot, float, floatBitsToUint, hash, instanceIndex, instancedArray, ivec2, length, max, mix, modelWorldMatrixInverse, mx_noise_vec3, normalize, pow, select, sin, smoothstep, sqrt, step, textureLoad, uint, uniform, unpackUnorm4x8, uv, varying, vec2, vec3, vec4 } from 'three/tsl';
import { crumbleHeights, crumbleMove, crumblePiece, crumbleTimes } from './crumble.js';
import { CAPTURE_PX } from './surfaceCapture.js';
import { riverOffsetNode } from './RiverStrip.js';
import { standalone } from '../platform.js';

// Tuned on Quest 3: a third of the dust, each grain larger and each puff denser to cover as much
const DRAWN_SHARE = standalone ? 1 / 3 : 1;
const MIN_GRAIN_M = 0.06 / Math.sqrt(DRAWN_SHARE);
const GRAIN_RANGE = 12;
const PUFF_SHARE = 0.15;
const SPAWN_STEP_S = 0.05;
const LANDING_CANDIDATES = 6;
const MIN_TARGET_ALPHA = 0.25;
const FALL_LINEAR = 0.45;
const DRIFT_FROM = 0.1;
const PUFF_STRIDE = 25;
const PUFF_MIN_M = 3;
const PUFF_MAX_M = 10;
const PUFF_GROW_S = 3;
const PUFF_SPREAD_MPS = 1.2;
const PUFF_OPACITY = 1 - (1 - 0.14) ** (1 / DRAWN_SHARE);
const PUFF_LIGHT = [0.78, 0.58, 0.4];
const COURSE_JOINED_AT = 0.3;
const COURSE_LEFT_FROM = 0.55;
export const COURSE_ARRIVED_AT = 0.85;
const PULLED_AT = 0.06;
const COURSE_LIFT_HOVERS = 0.6;
const COURSE_GUST_HOVERS = 0.45;
const COURSE_GUST_LENGTH_HOVERS = 6;
const COURSE_GUST_PER_S = 0.25;
const COURSE_PUFF_SPREAD_HOVERS = 1.2;

export const landingTime = Fn(([p, origin, toward, radius, height, startS, endS]) => {
    const d = p.sub(origin);
    const along = dot(vec2(d.x, d.z), toward.xz).div(radius);
    const order = clamp(clamp(along.mul(0.5).add(0.5), 0, 1).mul(0.85).add(clamp(d.y.div(height), 0, 1).mul(0.15)), 0, 1);
    return mix(startS, endS, order);
});

export class CrumbleDust extends Sprite {
    #renderer;
    #storage;
    #fx;
    #capture;
    #sites;
    #dt = uniform(0);
    #life = uniform(4);
    #invScale = uniform(1);
    #gatherStart = uniform(0);
    #gatherEnd = uniform(1);
    #minFlight = uniform(1);
    #courseOrigin = uniform(new Vector3());
    #courseForward = uniform(new Vector3(0, 0, -1));
    #courseSide = uniform(new Vector3(1, 0, 0));
    #courseFromM = uniform(0);
    #courseSpanM = uniform(1);
    #courseHoverM = uniform(0);
    #courseReachM = uniform(0);
    #followCourse = uniform(0);
    #init;
    #assign = [];
    #step;
    #place;
    #cloud = null;

    constructor(renderer, crumble, capture, { count = 100000, sites = [] } = {}) {
        super(new SpriteNodeMaterial());
        this.#renderer = renderer;
        this.#fx = crumble;
        this.#capture = capture;
        this.#sites = sites.map((site) => ({ ...site, originNode: uniform(site.origin.clone()), towardNode: uniform(site.toward.clone()), modelNode: uniform(new Matrix4().copy(site.source.matrixWorld)) }));
        this.sites = sites;
        this.requested = count;
        this.count = Math.ceil(count * DRAWN_SHARE);
        this.frustumCulled = false;
        this.visible = false;
        this.#build(this.count);
    }

    set lifeS(seconds) {
        this.#life.value = seconds;
    }

    start({ startS, endS, minFlightS, course = null }) {
        this.#followCourse.value = course ? 1 : 0;
        if (course) {
            this.#courseFromM.value = course.fromM;
            this.#courseHoverM.value = course.hoverM;
            this.#courseReachM.value = course.reachM;
            this.#courseOrigin.value.copy(course.origin);
            this.#courseForward.value.copy(course.forward);
            this.#courseSide.value.copy(course.side);
            this.#courseSpanM.value = course.spanM;
        }
        this.#gatherStart.value = startS;
        this.#gatherEnd.value = endS;
        this.#minFlight.value = minFlightS;
        for (const site of this.#sites) {
            site.originNode.value.copy(site.origin);
            site.towardNode.value.copy(site.toward);
            site.modelNode.value.copy(site.source.matrixWorld);
        }
        this.#renderer.compute(this.#init);
        for (const assign of this.#assign) this.#renderer.compute(assign);
        this.visible = true;
    }

    stop() {
        this.visible = false;
    }

    step(dtS) {
        if (!this.visible) return;
        this.#dt.value = dtS;
        this.#invScale.value = 1 / this.matrixWorld.getMaxScaleOnAxis();
        this.#renderer.compute(this.#step);
        this.#renderer.compute(this.#place);
    }

    dispose() {
        this.#init.dispose();
        for (const assign of this.#assign) assign.dispose();
        this.#step.dispose();
        this.#place.dispose();
        for (const attribute of this.#storage) attribute.dispose();
        this.material.dispose();
        this.#cloud?.material.dispose();
    }

    #build(count) {
        const fx = this.#fx;
        const rest = instancedArray(count, 'vec4');
        const paint = instancedArray(count, 'vec4');
        const pos = instancedArray(count, 'vec4');
        const vel = instancedArray(count, 'vec4');
        const targets = instancedArray(count, 'vec4');
        const targetPaint = instancedArray(count, 'vec4');
        const placed = instancedArray(count, 'vec4');
        const tinted = instancedArray(count, 'vec4');
        this.#storage = [rest.value, paint.value, pos.value, vel.value, targets.value, targetPaint.value, placed.value, tinted.value];
        const capture = this.#capture;
        const colorTexture = capture.colorTexture;
        const grainSeed = (k) => hash(float(instanceIndex).mul(13).add(k));
        const sites = this.#sites;

        this.#init = Fn(() => {
            const texel = ivec2(grainSeed(1).mul(CAPTURE_PX).floor(), grainSeed(2).mul(CAPTURE_PX).floor());
            const surface = capture.surfaceAtTexel(texel);
            const color = textureLoad(colorTexture, texel);
            const size = pow(GRAIN_RANGE, pow(grainSeed(3), 5)).mul(MIN_GRAIN_M).mul(fx.unit);
            const { c0, c1, c2 } = crumblePiece(surface.xz, fx.unit);
            const times = crumbleTimes(c0, c1, c2, fx.center, fx.radius, fx.durationS);
            const puff = grainSeed(4).lessThan(PUFF_SHARE);
            const spawnS = select(puff, times.x.add(grainSeed(5).mul(0.3)), times.w.add(grainSeed(5).mul(fx.durationS).mul(0.05)));
            rest.element(instanceIndex).assign(vec4(surface.xyz, select(surface.w.greaterThan(0.5), spawnS, 1e9)));
            paint.element(instanceIndex).assign(vec4(color.rgb, size));
            pos.element(instanceIndex).assign(vec4(surface.xyz, -1));
            vel.element(instanceIndex).assign(vec4(0));
            targets.element(instanceIndex).assign(vec4(0, 0, 0, 1e9));
            targetPaint.element(instanceIndex).assign(vec4(0, 0, 0, -1));
        })().compute(count);

        this.#assign = sites.map((site, k) => {
            const ranges = site.source.ranges;
            let total = 0;
            const starts = ranges.map((range) => {
                const start = total;
                total += range.count;
                return start;
            });
            return Fn(() => {
                const siteOfGrain = hash(float(instanceIndex).mul(7).add(3)).mul(sites.length).floor();
                If(siteOfGrain.equal(k).and(rest.element(instanceIndex).w.lessThan(1e8)), () => {
                    const needS = rest.element(instanceIndex).w.add(this.#minFlight);
                    const soonest = vec4(0, 0, 0, 1e9).toVar();
                    const soonestColor = vec4(0).toVar();
                    const latest = vec4(0, 0, 0, -1).toVar();
                    const latestColor = vec4(0).toVar();
                    for (let c = 0; c < LANDING_CANDIDATES; c++) {
                        const u = hash(
                            float(instanceIndex)
                                .mul(31)
                                .add(c * 17 + k * 101 + 5),
                        ).mul(total);
                        let id = uint(ranges.at(-1).base).add(
                            uint(
                                u
                                    .sub(starts.at(-1))
                                    .max(0)
                                    .min(ranges.at(-1).count - 1),
                            ),
                        );
                        for (let j = ranges.length - 2; j >= 0; j--) id = select(u.lessThan(starts[j + 1]), uint(ranges[j].base).add(uint(u.sub(starts[j]).max(0))), id);
                        const splat = site.source.splatA.element(id);
                        const world = site.modelNode.mul(vec4(splat.xyz, 1)).xyz;
                        const color = unpackUnorm4x8(floatBitsToUint(splat.w));
                        const near = length(world.xz.sub(site.originNode.xz)).lessThan(site.radius * 0.95);
                        const valid = color.a.greaterThan(MIN_TARGET_ALPHA).and(near);
                        const landS = landingTime(world, site.originNode, site.towardNode, float(site.radius), float(site.height), this.#gatherStart, this.#gatherEnd);
                        If(valid.and(landS.greaterThanEqual(needS)).and(landS.lessThan(soonest.w)), () => {
                            soonest.assign(vec4(world, landS));
                            soonestColor.assign(color);
                        });
                        If(valid.and(landS.greaterThan(latest.w)), () => {
                            latest.assign(vec4(world, landS));
                            latestColor.assign(color);
                        });
                    }
                    const found = soonest.w.lessThan(1e8);
                    const chosen = select(found, soonest, latest);
                    const chosenColor = select(found, soonestColor, latestColor);
                    If(chosen.w.greaterThan(0), () => {
                        targets.element(instanceIndex).assign(vec4(chosen.xyz, max(chosen.w, needS)));
                        targetPaint.element(instanceIndex).assign(vec4(pow(chosenColor.rgb, vec3(2.2)), k));
                    });
                });
            })().compute(count);
        });

        this.#step = Fn(() => {
            const r = rest.element(instanceIndex);
            const p = pos.element(instanceIndex);
            const v = vel.element(instanceIndex);
            const smallness = float(1).sub(paint.element(instanceIndex).w.div(fx.unit.mul(MIN_GRAIN_M * GRAIN_RANGE)));
            If(fx.time.lessThan(r.w), () => {
                p.w.assign(-1);
            })
                .ElseIf(p.w.lessThan(0), () => {
                    const cells = crumblePiece(r.xz, fx.unit);
                    const { c0, c1, c2 } = cells;
                    const times = crumbleTimes(c0, c1, c2, fx.center, fx.radius, fx.durationS);
                    const heights = crumbleHeights(capture, cells, fx.center.y);
                    const now = crumbleMove(r.xyz, fx.time, c0, c1, c2, times, heights, fx.center, fx.wind, fx.gravity, fx.unit);
                    const before = crumbleMove(r.xyz, fx.time.sub(SPAWN_STEP_S), c0, c1, c2, times, heights, fx.center, fx.wind, fx.gravity, fx.unit);
                    const kick = vec3(grainSeed(6).sub(0.5), grainSeed(7).mul(0.6).add(0.2), grainSeed(8).sub(0.5)).mul(fx.unit.mul(1.2));
                    v.assign(vec4(now.sub(before).div(SPAWN_STEP_S).add(kick), 0));
                    p.assign(vec4(now, 0));
                    r.assign(vec4(now, r.w));
                })
                .Else(() => {
                    const drag = mix(0.3, 2.5, smallness);
                    const swirl = mx_noise_vec3(p.xyz.div(fx.unit).mul(0.12).add(vec3(0, fx.time.mul(0.4), 0))).mul(mix(0.5, 3, smallness)).mul(fx.unit);
                    const accel = vec3(0, fx.gravity.negate(), 0).add(fx.wind.sub(v.xyz).mul(drag)).add(swirl);
                    const velocity = v.xyz.add(accel.mul(this.#dt));
                    v.assign(vec4(velocity, 0));
                    p.assign(vec4(p.xyz.add(velocity.mul(this.#dt)), p.w.add(this.#dt)));
                });
        })().compute(count);

        const view = (index) => {
            const grain = pos.element(index);
            const look = paint.element(index);
            const released = rest.element(index);
            const target = targets.element(index);
            const targetLook = targetPaint.element(index);
            const gathered = targetLook.w.greaterThanEqual(0);
            const smallness = float(1).sub(look.w.div(fx.unit.mul(MIN_GRAIN_M * GRAIN_RANGE)));
            const flightS = max(target.w.sub(released.w), 1e-3);
            const flight = clamp(fx.time.sub(released.w).div(flightS), 0, 1);
            const drop = flight.mul(FALL_LINEAR).add(flight.mul(flight).mul(1 - FALL_LINEAR));
            const drift = smoothstep(DRIFT_FROM, 1, flight);
            const straight = vec3(mix(released.x, target.x, drift), mix(released.y, target.y, drop), mix(released.z, target.z, drift));
            const alongOf = (point) => dot(point.sub(this.#courseOrigin), this.#courseForward);
            const swayAt = (along) => riverOffsetNode(along, this.#courseFromM, this.#courseSpanM);
            const besideOf = (point) => dot(point.sub(this.#courseOrigin), this.#courseSide).sub(swayAt(alongOf(point)));
            const joined = smoothstep(0, COURSE_JOINED_AT, flight);
            const leaving = smoothstep(COURSE_LEFT_FROM, 1, flight);
            const along = mix(alongOf(released.xyz), alongOf(target.xyz), smoothstep(0, COURSE_ARRIVED_AT, flight));
            const beside = besideOf(released.xyz).mul(joined.oneMinus()).add(besideOf(target.xyz).mul(leaving));
            const carried = this.#courseOrigin.add(this.#courseForward.mul(along)).add(this.#courseSide.mul(swayAt(along).add(beside)));
            const glide = smoothstep(0, COURSE_ARRIVED_AT, flight);
            const liftOver = (share) => sin(share.mul(Math.PI)).mul(this.#courseHoverM).mul(COURSE_LIFT_HOVERS);
            const gustAt = (alongM, strength) =>
                mx_noise_vec3(vec3(alongM.div(this.#courseHoverM.max(1e-4).mul(COURSE_GUST_LENGTH_HOVERS)), hash(float(index)).mul(40), fx.time.mul(COURSE_GUST_PER_S)))
                    .mul(this.#courseHoverM)
                    .mul(COURSE_GUST_HOVERS)
                    .mul(strength);
            const carriedY = mix(mix(released.y, this.#courseOrigin.y.add(this.#courseHoverM), glide).add(liftOver(glide)), target.y, leaving);
            const path = mix(straight, vec3(carried.x, carriedY, carried.z).add(gustAt(along, joined.mul(leaving.oneMinus()))), this.#followCourse);
            const pull = select(gathered, mix(smoothstep(0, PULLED_AT, flight), 1, this.#followCourse), float(0));
            const life = this.#life.mul(mix(0.7, 1.4, smallness));
            const adrift = clamp(grain.w.div(life), 0, 1);
            const adriftAlong = alongOf(released.xyz).add(this.#courseReachM.mul(adrift));
            const adriftBeside = besideOf(released.xyz).mul(smoothstep(0, COURSE_JOINED_AT, adrift).oneMinus());
            const adriftFlat = this.#courseOrigin.add(this.#courseForward.mul(adriftAlong)).add(this.#courseSide.mul(swayAt(adriftAlong).add(adriftBeside)));
            const adriftY = mix(released.y, this.#courseOrigin.y.add(this.#courseHoverM), smoothstep(0, COURSE_ARRIVED_AT, adrift)).add(liftOver(adrift));
            const loose = mix(grain.xyz, vec3(adriftFlat.x, adriftY, adriftFlat.z).add(gustAt(adriftAlong, smoothstep(0, COURSE_JOINED_AT, adrift))), this.#followCourse);
            const lifeFade = float(1).sub(smoothstep(life.mul(0.6), life, grain.w));
            const landFade = float(1).sub(smoothstep(0.85, 1, flight));
            return {
                look,
                released,
                gathered,
                flight,
                shown: select(gathered, mix(grain.xyz, path, pull), loose),
                fade: select(gathered, landFade, lifeFade).mul(step(0, grain.w)),
                tint: mix(look.rgb, targetLook.rgb, select(gathered, smoothstep(0.25, 0.95, flight), float(0))),
            };
        };

        this.#place = Fn(() => {
            const g = view(instanceIndex);
            const shrink = select(g.gathered, mix(1, 0.3, smoothstep(0.4, 1, g.flight)), float(1));
            placed.element(instanceIndex).assign(vec4(g.shown, g.look.w.mul(g.fade).mul(shrink)));
            tinted.element(instanceIndex).assign(vec4(g.tint, 1));
        })().compute(count);

        const grain = placed.element(instanceIndex);
        const disc = uv().mul(2).sub(1);
        const r2 = dot(disc, disc);
        const normal = normalize(vec3(disc, sqrt(float(1).sub(r2).max(0))));
        const shade = dot(normal, normalize(vec3(-0.4, 0.6, 0.7)))
            .mul(0.45)
            .add(0.55);
        const material = this.material;
        material.positionNode = modelWorldMatrixInverse.mul(vec4(grain.xyz, 1)).xyz;
        material.scaleNode = grain.w.mul(this.#invScale);
        material.colorNode = vec4(varying(tinted.element(instanceIndex).xyz).mul(shade), 1);
        material.maskNode = r2.lessThan(1);

        const puffIndex = instanceIndex.mul(PUFF_STRIDE);
        const puff = view(puffIndex);
        const puffSeed = (k) => hash(float(puffIndex).mul(17).add(k));
        const ageS = max(fx.time.sub(puff.released.w), 0);
        const spreadM = mix(ageS.mul(PUFF_SPREAD_MPS).mul(fx.unit), smoothstep(0, PUFF_GROW_S, ageS).mul(this.#courseHoverM).mul(COURSE_PUFF_SPREAD_HOVERS), this.#followCourse);
        const billow = vec3(puffSeed(1).sub(0.5), puffSeed(2).mul(0.5), puffSeed(3).sub(0.5)).mul(spreadM);
        const puffSize = mix(PUFF_MIN_M, PUFF_MAX_M, smoothstep(0, PUFF_GROW_S, ageS)).mul(puffSeed(4).mul(0.6).add(0.7)).mul(fx.unit);
        const softness = disc.length().mul(disc.length()).mul(-3).exp();
        const cloudMaterial = new SpriteNodeMaterial({ transparent: true, depthWrite: false });
        cloudMaterial.positionNode = modelWorldMatrixInverse.mul(vec4(puff.shown.add(billow), 1)).xyz;
        cloudMaterial.scaleNode = puffSize.mul(step(0, ageS.sub(1e-3))).mul(this.#invScale);
        cloudMaterial.colorNode = vec4(mix(puff.tint, vec3(...PUFF_LIGHT), 0.55), 1);
        cloudMaterial.opacityNode = softness
            .mul(puff.fade)
            .mul(smoothstep(0, 0.6, ageS))
            .mul(PUFF_OPACITY);
        const cloud = new Sprite(cloudMaterial);
        cloud.count = Math.ceil(count / PUFF_STRIDE);
        cloud.frustumCulled = false;
        this.add(cloud);
        this.#cloud = cloud;
    }
}

export const siteSignature = (sites) => sites.map((site) => `${site.source.generation}/${site.source.ranges.map((r) => `${r.base}:${r.count}`).join(',')}|${site.radius}|${site.height}`).join(';');
