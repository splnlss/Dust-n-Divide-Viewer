import { BufferAttribute, Color, DoubleSide, InstancedBufferGeometry, Mesh, MeshBasicNodeMaterial, Sphere, Vector3 } from 'three/webgpu';
import { clamp, cos, cross, dot, float, fract, hash, instanceIndex, max, mix, normalize, positionGeometry, pow, sin, smoothstep, uniform, varying, vec2, vec3 } from 'three/tsl';
import { cheapNoise } from './noiseTexture.js';

export const GHOST_DEFAULTS = {
    opacity: 0.8,
    faceOpacity: 0.9,
    solidOpacity: 0.95,
    dustColor: '#cdb596',
    legsTopM: -0.95,
    floorM: -1.785,
    legTrace: 0.22,
    edgePx: 48,
    edgeDust: 0.85,
    grains: 9000,
    grainM: 0.0026,
    grainOpacity: 0.9,
    bodyDust: 0.3,
    legsDust: 1.25,
    feetDust: 1.4,
    feetTopM: -1.2,
    dustLight: 0.16,
    feetClouds: 700,
    feetCloudM: 0.12,
    feetCloudOpacity: 0.7,
    wisps: 900,
    wispM: 0.05,
    wispOpacity: 0.75,
    travelM: 1.5,
    fallM: 0.45,
    lifeS: 5.7,
    seenWithinM: [6, 10],
};

export const AFTER_SPLATS = 0.5;
const LEE_STEP_PX = 45;
const LEE_STEPS = 9;
const LEGS_SHARE = 0.8;
const WISP_SIDES = 6;
const GRAIN_SIDES = 3;

export function polygonAroundUnitCircle(sides) {
    const corner = (k) => [Math.cos((2 * Math.PI * k) / sides), Math.sin((2 * Math.PI * k) / sides), 0].map((v) => v / Math.cos(Math.PI / sides));
    return new Float32Array(Array.from({ length: sides - 2 }, (_, k) => [corner(0), corner(k + 1), corner(k + 2)]).flat(2));
}

export const ghostLook = (ghost) => (ghost ? { ...GHOST_DEFAULTS, ...(ghost === true ? {} : ghost) } : null);

export function acrossView(viewer, target) {
    const away = new Vector3().subVectors(target, viewer).setY(0);
    return away.lengthSq() < 1e-6 ? null : away.normalize().cross(new Vector3(0, 1, 0)).negate();
}

const UP = new Vector3(0, 1, 0);
const TURN_PER_S = 0.7;
const FASTEST_TURN_RAD_PER_S = 0.35;
const TURN_EASE_S = 0.5;

export function turnWindToward(turn, wanted, dtS) {
    const { direction } = turn;
    const offRad = Math.atan2(direction.z * wanted.x - direction.x * wanted.z, direction.x * wanted.x + direction.z * wanted.z);
    const wantedSpeed = Math.min(FASTEST_TURN_RAD_PER_S, Math.max(-FASTEST_TURN_RAD_PER_S, offRad * TURN_PER_S));
    turn.radPerS += (wantedSpeed - turn.radPerS) * (1 - Math.exp(-dtS / TURN_EASE_S));
    direction.applyAxisAngle(UP, turn.radPerS * dtS);
    return Math.abs(offRad);
}

const LONGEST_STEP_S = 0.1;
const DRIFT_MPS = 0.11;

export function advanceGhost(live, elapsedS) {
    const stepS = Math.min(Math.max(elapsedS, 0), LONGEST_STEP_S);
    live.timeS.value += stepS;
    live.drifted.value.addScaledVector(live.wind.value, stepS * DRIFT_MPS);
}

export const ghostUniforms = (look) => ({ timeS: uniform(0), drifted: uniform(new Vector3()), wind: uniform(new Vector3(-1, 0, 0)), eye: uniform(new Vector3(0, 0, 2)), dust: uniform(new Color(look.dustColor)) });

const dusted = (look, live, linear, amount, glow = 0.3) => {
    const light = dot(linear, vec3(0.2126, 0.7152, 0.0722));
    return mix(linear, live.dust.mul(light.mul(1.3).add(glow)), amount);
};

const EDGE_STEPS = Array.from({ length: 8 }, (_, k) => (k + 0.5) / 8);
const DUST_CLEAR_PX = 70;

function coverToward(live, surface, uv, reachPx) {
    const reach = vec2(live.wind.x, live.wind.y.negate()).mul(vec2(reachPx / surface.widthPx, reachPx / surface.heightPx));
    return EDGE_STEPS.map((share) => surface.alphaAt(uv.add(reach.mul(share)))).reduce((sum, alpha) => sum.add(alpha)).div(EDGE_STEPS.length);
}

export function ghostSurface(look, live, surface, uv, place, vertexUv) {
    const face = surface.faceAt(uv);
    const legs = smoothstep(look.legsTopM, look.floorM, place.y);
    const drift = place.sub(live.drifted).toVar();
    const clumps = cheapNoise(drift.mul(vec3(5, 15, 5)));
    const grain = cheapNoise(drift.mul(vec3(60, 150, 60)));
    const matter = clumps.mul(0.45).add(grain.mul(0.55)).mul(0.7).add(0.5);
    const feet = smoothstep(look.feetTopM, look.floorM + 0.06, place.y);
    const bare = float(1).sub(varying(coverToward(live, surface, vertexUv, look.edgePx))).mul(float(1).sub(face.mul(0.6)));
    const edge = clamp(bare.add(bare.mul(grain.mul(0.7).add(clumps.mul(0.35)))), 0, 1).toVar();
    const loss = legs.mul(0.6).mul(float(1).sub(face));
    const trace = float(look.legTrace).mul(float(1).sub(smoothstep(0.75, 1.1, legs))).mul(clumps.mul(0.5).add(0.7));
    const kept = max(smoothstep(loss.sub(0.2), loss.add(0.14), matter), trace).mul(float(1).sub(smoothstep(0.3, 0.85, edge))).mul(float(1).sub(smoothstep(0.45, 1, feet.add(clumps.mul(0.3)))));
    const motes = clamp(clumps.mul(0.7).add(grain.mul(0.4)).add(0.5), 0, 1).toVar();
    const dustiness = mix(mix(look.bodyDust, look.legsDust, legs), look.feetDust, feet).mul(float(1).sub(face.mul(0.7)));
    const dusting = clamp(dustiness.mul(mix(motes.mul(1.1), motes.mul(0.4).add(0.8), feet)), 0, 1);
    const color = dusted(look, live, surface.colorAt(uv), max(smoothstep(0.05, 0.65, edge).mul(look.edgeDust), dusting.mul(0.92)), mix(0.3, 0.55, max(legs, feet)));
    const glint = motes.sub(0.5).mul(2 * look.dustLight).mul(float(1).sub(face.mul(0.6))).add(1);
    return {
        color: color.mul(glint),
        opacity: mix(mix(look.opacity, look.faceOpacity, face), look.solidOpacity, smoothstep(0.4, 1, motes)).mul(kept).mul(surface.opacity),
    };
}

export function ghostDust(look, live, surface) {
    return [
        look.feetClouds > 0 && dustLayer(look, live, surface, { count: look.feetClouds, sizeM: look.feetCloudM, stretch: 2, opacity: look.feetCloudOpacity, stream: 60, wisp: true, atFeet: true }),
        look.wisps > 0 && dustLayer(look, live, surface, { count: look.wisps, sizeM: look.wispM, stretch: 4.5, opacity: look.wispOpacity, stream: 40, wisp: true }),
        look.grains > 0 && dustLayer(look, live, surface, { count: look.grains, sizeM: look.grainM, stretch: 3.5, opacity: look.grainOpacity, stream: 20, wisp: false }),
    ].filter(Boolean);
}

function leeEdge(live, surface, start) {
    const step = vec2(live.wind.x, live.wind.y.negate()).mul(vec2(LEE_STEP_PX / surface.widthPx, LEE_STEP_PX / surface.heightPx)).toVar();
    let inside = float(1);
    let edge = start;
    for (let k = 1; k <= LEE_STEPS; k++) {
        const next = start.add(step.mul(k)).toVar();
        inside = inside.mul(surface.alphaAt(next).greaterThan(0.5).select(1, 0)).toVar();
        edge = inside.greaterThan(0.5).select(next, edge).toVar();
    }
    return edge;
}

function dustLayer(look, live, surface, { count, sizeM, stretch, opacity, stream, wisp, atFeet = false }) {
    const random = (i) => hash(instanceIndex.add((stream + i) * 1_000_003));
    const start = vec2(random(1), atFeet ? surface.uvAt(vec3(0, look.floorM, 0)).y.sub(random(2).mul(random(2)).mul(0.24)) : random(2)).toVar();
    const startLow = smoothstep(look.legsTopM + 0.35, look.floorM + 0.2, surface.positionAt(start).y);
    const uv = atFeet ? start : random(3).lessThan(startLow.mul(LEGS_SHARE)).select(start, leeEdge(live, surface, start)).toVar();
    const home = surface.positionAt(uv).toVar();
    const low = smoothstep(look.legsTopM + 0.35, look.floorM + 0.2, home.y);
    const shown = smoothstep(0.5, 0.8, surface.alphaAt(start)).mul(float(1).sub(surface.faceAt(uv)));
    const age = fract(live.timeS.div(random(4).mul(0.8).add(0.6).mul(look.lifeS)).add(random(5))).toVar();
    const reach = pow(age, 1.6).mul(atFeet ? look.travelM * 0.35 : look.travelM).mul(random(6).mul(0.9).add(0.45));
    const at = home.mul(3.1).add(random(7).mul(4)).add(vec3(0, live.timeS.mul(0.5), 0));
    const swirl = vec3(sin(at.y).add(cos(at.z.mul(1.3))).mul(0.4), sin(at.x.mul(1.1)).add(cos(at.y.mul(0.9).add(age.mul(5)))), sin(at.x.mul(1.2)).add(cos(at.y.mul(0.8))));
    const carried = home.add(live.wind.mul(reach)).add(swirl.mul(age).mul(0.09)).sub(vec3(0, age.mul(age).mul(look.fallM).mul(low.mul(0.7).add(0.3)), 0));
    const center = vec3(carried.x, max(carried.y, float(look.floorM + (wisp ? sizeM * 0.5 : 0.01)).add(random(8).mul(0.05))), carried.z).toVar();
    const toEye = normalize(live.eye.sub(center));
    const along = normalize(live.wind.sub(toEye.mul(dot(live.wind, toEye))).add(vec3(1e-4, 0, 0)));
    const across = cross(toEye, along);
    const halfM = float(sizeM).mul(random(9).mul(1.1).add(0.5)).mul(wisp ? age.mul(1.6).add(0.5) : float(1).sub(age.mul(0.35)));
    const corner = positionGeometry.xy;
    const size = shown.greaterThan(0.01).select(halfM, 0);

    const material = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: DoubleSide, fog: false });
    const place = center.add(along.mul(corner.x.mul(size).mul(stretch))).add(across.mul(corner.y.mul(size))).toVar();
    material.positionNode = place;
    const cornerUv = surface.uvAt(place).toVar();
    const placeUv = varying(cornerUv);
    const overFeet = varying(smoothstep(look.feetTopM, look.floorM + 0.3, place.y));
    const offBody = float(1).sub(smoothstep(0.05, 0.5, surface.alphaAt(placeUv))).mul(pow(float(1).sub(varying(coverToward(live, surface, cornerUv, -DUST_CLEAR_PX))), 1.5));
    const q = varying(corner);
    const seed = varying(random(10));
    const soft = float(1).sub(smoothstep(0.1, 1, q.length()));
    const strands = wisp ? smoothstep(-0.15, 0.75, cheapNoise(vec3(q.x.mul(2.2).sub(live.timeS.mul(0.5)), q.y.mul(6).add(q.x.mul(0.8)), seed.mul(61)))) : float(1);
    const life = smoothstep(0, 0.12, age).mul(float(1).sub(smoothstep(0.45, 1, age)));
    material.colorNode = varying(dusted(look, live, surface.colorAt(uv), clamp(age.mul(1.4).add(wisp ? 0.6 : 0.5), 0, 1)));
    material.opacityNode = soft.mul(strands).mul(atFeet ? overFeet : max(offBody, overFeet.mul(0.85))).mul(varying(life.mul(shown))).mul(opacity).mul(surface.opacity);
    const geometry = new InstancedBufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(polygonAroundUnitCircle(wisp ? WISP_SIDES : GRAIN_SIDES), 3));
    geometry.instanceCount = count;
    geometry.boundingSphere = new Sphere(new Vector3(), 50);
    const mesh = new Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = AFTER_SPLATS + (wisp ? 0.1 : 0.2);
    return mesh;
}
