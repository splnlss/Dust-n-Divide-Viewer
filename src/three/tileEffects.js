import { Color, DataTexture, DoubleSide, MeshBasicNodeMaterial, MeshStandardNodeMaterial, Vector2, Vector3, Vector4 } from 'three/webgpu';
import {
    Fn,
    If,
    cameraViewMatrix,
    clamp,
    dFdx,
    dFdy,
    float,
    materialColor,
    mix,
    normalView,
    normalize,
    select,
    texture,
    vec2,
    hash,
    modelWorldMatrix,
    modelWorldMatrixInverse,
    mx_noise_float,
    positionGeometry,
    positionLocal,
    positionWorld,
    smoothstep,
    step,
    uniform,
    varying,
    vec3,
    vec4,
    dot,
    sqrt,
    length,
    cameraPosition,
    output,
} from 'three/tsl';
import { skyColor } from '../transitions/sky.js';
import { crumbSeamS, crumbleHeights, crumbleMove, crumblePiece, crumbleTimes, crumbleUniforms } from './crumble.js';

const COPIED = ['color', 'map', 'roughness', 'metalness', 'roughnessMap', 'metalnessMap', 'normalMap', 'normalScale', 'emissive', 'emissiveMap', 'emissiveIntensity', 'aoMap', 'aoMapIntensity', 'vertexColors', 'alphaTest', 'flatShading'];
const KINDS = [MeshBasicNodeMaterial, MeshStandardNodeMaterial].map((NodeMaterial) => {
    const sample = new NodeMaterial();
    const keys = COPIED.filter((key) => key in sample);
    sample.dispose();
    return { NodeMaterial, keys };
});
const tileMaterials = new WeakSet();
const blankOverlay = new DataTexture(new Uint8Array([255, 255, 255, 0]), 1, 1);
blankOverlay.needsUpdate = true;
const NOISE_PER_M = 0.35;
const SCULPT_NOISE_PER_M = 0.06;
const SCULPT_SPREAD = 1;
const SCULPT_ROUGHNESS = 0.3;
const SCULPT_START_HEIGHT = 0.15;
const RIVER_NOISE_PER_M = 0.15;
const RIVER_ROUGHNESS = 0.08;
const RIVER_FRONT = 0.03;
const EDGE_WIDTH = 0.06;
const CRACK_ID_RANGE = 1000;
const SAME_ID = 0.02;
const MAX_STRETCH = 1.25;

export class TileEffects {
    revealCenter = uniform(new Vector3());
    revealRadius = uniform(1);
    reveal = uniform(1);
    opacity = uniform(1);
    edgeColor = uniform(new Color(0.95, 0.72, 0.42));
    crumble = crumbleUniforms();
    tint = uniform(new Color(1, 1, 1));
    exposure = uniform(1);
    overlayBounds = uniform(new Vector4(0, 0, 1, 1));
    overlayOpacity = uniform(0);
    overlay = texture(blankOverlay);
    sculpt = uniform(1);
    sculptCenter = uniform(new Vector3());
    sculptRadius = uniform(1);
    sculptRim = uniform(0);
    rivers = uniform(1);
    riverbed = uniform(new Color(0.24, 0.17, 0.11));
    riverWater = uniform(new Color(0.25, 0.62, 1));
    edgeCenter = uniform(new Vector2());
    edgeRadius = uniform(1e9);
    edgeFeather = uniform(1);
    shadowOn = uniform(0);
    shadowNormal = uniform(new Vector3(0, 1, 0));
    shadowLine = uniform(0);
    shadowFeather = uniform(1);
    shadowRestY = uniform(-1e9);
    skyZenith = uniform(new Color(0.14, 0.09, 0.05));
    skyHorizon = uniform(new Color(0.3, 0.2, 0.11));
    skyGround = uniform(new Color(0.1, 0.065, 0.035));
    clay = uniform(new Color(0.3, 0.21, 0.14));
    #graphs = {};

    constructor(capture) {
        this.capture = capture;
    }

    material(original) {
        const standard = !original.isMeshBasicMaterial;
        const { NodeMaterial, keys } = KINDS[standard ? 1 : 0];
        const parameters = { side: DoubleSide };
        for (const key of keys) if (original[key] !== undefined) parameters[key] = original[key];
        const material = new NodeMaterial(parameters);
        material.name = original.name;
        tileMaterials.add(material);
        this.bindMaterial(material);
        return material;
    }

    bindMaterial(material) {
        if (!tileMaterials.has(material)) return;
        const standard = !material.isMeshBasicNodeMaterial;
        const isRiver = /river/i.test(material.name ?? '');
        Object.assign(material, (this.#graphs[standard + '-' + isRiver] ??= this.#graph(standard, isRiver)));
        material.needsUpdate = true;
    }

    #graph(standard, isRiver) {
        const nodes = {};
        const fx = this.crumble;
        const rest = modelWorldMatrix.mul(vec4(positionGeometry, 1)).xyz;
        const whileCrumbling = (fallback, value) =>
            Fn(() => {
                const result = fallback.toVar();
                If(fx.time.greaterThan(0), () => {
                    const { c0, c1, c2 } = crumblePiece(rest.xz, fx.unit);
                    result.assign(value(c0, c1, c2));
                });
                return result;
            })();
        const crackIds = whileCrumbling(vec3(-1), (c0, c1, c2) => vec3(hash(c0.z.add(0.5)), hash(c1.z.add(0.5)), hash(c2.z.add(0.5))).mul(CRACK_ID_RANGE));
        const crackTimesNow = whileCrumbling(vec4(1e9), (c0, c1, c2) => {
            const t = crumbleTimes(c0, c1, c2, fx.center, fx.radius, fx.durationS);
            return vec4(t.x, t.y, crumbSeamS(t), t.w);
        });
        const flatIds = varying(crackIds).setInterpolation('flat');
        const crackTimes = varying(crackTimesNow).setInterpolation('flat');
        const blendedIds = varying(crackIds);
        const shaped = Fn(() => {
            const amount = float(1).toVar();
            If(this.sculpt.lessThan(1), () => {
                const top = this.sculptCenter.y.add(this.sculptRadius);
                const upward = clamp(rest.y.sub(this.sculptRim).div(top.sub(this.sculptRim).max(1e-3)), 0, 1);
                const roughness = mx_noise_float(rest.mul(SCULPT_NOISE_PER_M)).mul(0.5).add(0.5);
                const order = upward.mul(1 - SCULPT_ROUGHNESS).add(roughness.mul(SCULPT_ROUGHNESS));
                amount.assign(smoothstep(0, 1, clamp(this.sculpt.mul(1 + SCULPT_SPREAD).sub(order.mul(SCULPT_SPREAD)), 0, 1)));
            });
            return amount;
        })();
        const fromCenter = rest.sub(this.sculptCenter);
        const domeHeight = sqrt(this.sculptRadius.mul(this.sculptRadius).sub(dot(fromCenter.xz, fromCenter.xz)).max(0));
        const smooth = vec3(rest.x, mix(this.sculptRim, this.sculptCenter.y.add(domeHeight), SCULPT_START_HEIGHT), rest.z);
        nodes.positionNode = Fn(() => {
            const local = positionLocal.toVar();
            If(this.sculpt.lessThan(1), () => {
                local.assign(modelWorldMatrixInverse.mul(vec4(mix(smooth, rest, shaped), 1)).xyz);
            });
            If(fx.time.greaterThan(0), () => {
                const cells = crumblePiece(rest.xz, fx.unit);
                const { c0, c1, c2 } = cells;
                const times = crumbleTimes(c0, c1, c2, fx.center, fx.radius, fx.durationS);
                const heights = crumbleHeights(this.capture, cells, fx.center.y);
                const moved = crumbleMove(rest, fx.time, c0, c1, c2, times, heights, fx.center, fx.wind, fx.gravity, fx.unit);
                local.assign(modelWorldMatrixInverse.mul(vec4(moved, 1)).xyz);
            });
            return local;
        })();

        const grain = mx_noise_float(positionWorld.mul(NOISE_PER_M)).mul(0.5).add(0.5);
        const distance = positionWorld.sub(this.revealCenter).length().div(this.revealRadius).add(grain.sub(0.5).mul(0.25));
        const revealCut = this.reveal.mul(1.3).sub(0.05);
        const revealEdge = float(1)
            .sub(smoothstep(0, EDGE_WIDTH, revealCut.sub(distance)))
            .mul(step(this.reveal, 0.999));
        const whole = fx.time.lessThanEqual(0);
        const notDustYet = fx.time.lessThan(crackTimes.w);
        const apart = blendedIds.sub(flatIds).abs().greaterThan(vec3(SAME_ID));
        const cracked = fx.time.greaterThanEqual(crackTimes.xyz);
        const onOpenCrack = apart.x.and(cracked.x).or(apart.y.and(cracked.y)).or(apart.z.and(cracked.z));
        const restWorld = varying(rest);
        const stretch = dFdx(positionWorld)
            .length()
            .div(dFdx(restWorld).length().max(1e-6))
            .max(dFdy(positionWorld).length().div(dFdy(restWorld).length().max(1e-6)));
        const rigid = stretch.lessThan(MAX_STRETCH);

        const overlayUv = positionWorld.xz.sub(this.overlayBounds.xy).div(this.overlayBounds.zw);
        const inside = overlayUv.x.greaterThanEqual(0).and(overlayUv.y.greaterThanEqual(0)).and(overlayUv.x.lessThanEqual(1)).and(overlayUv.y.lessThanEqual(1));
        const layer = this.overlay.sample(vec2(overlayUv.x, float(1).sub(overlayUv.y)));
        const cover = layer.a.mul(this.overlayOpacity).mul(select(inside, 1, 0));
        const top = this.sculptCenter.y.add(this.sculptRadius);
        const downhill = float(1).sub(clamp(rest.y.sub(this.sculptRim).div(top.sub(this.sculptRim).max(1e-3)), 0, 1));
        const ahead = this.rivers.mul(1 + RIVER_ROUGHNESS).sub(downhill.add(mx_noise_float(rest.mul(RIVER_NOISE_PER_M)).mul(RIVER_ROUGHNESS)));
        const flowed = smoothstep(0, RIVER_FRONT, ahead);
        const formed = varying(shaped);
        const painted = mix(this.clay, materialColor.rgb, smoothstep(0.55, 1, formed));
        const watered = isRiver ? mix(this.riverbed, this.riverWater, flowed) : painted;
        nodes.colorNode = vec4(mix(watered, layer.rgb, cover).mul(this.tint).mul(this.exposure), materialColor.a);
        const moundNormal = normalize(mix(vec3(0, 1, 0), normalize(varying(fromCenter)), SCULPT_START_HEIGHT));
        const sphereNormal = normalize(cameraViewMatrix.mul(vec4(moundNormal, 0)).xyz);
        nodes.normalNode = normalize(mix(sphereNormal, normalView, formed));
        nodes.maskNode = whole.or(notDustYet.and(onOpenCrack.not()).and(rigid)).and(distance.lessThan(revealCut)).and(this.opacity.greaterThan(0));
        nodes.outputNode = this.fadeToBackground();
        if (standard) nodes.emissiveNode = this.edgeColor.mul(revealEdge);
        return nodes;
    }

    fadeToBackground() {
        const fromEdgeCenter = length(positionWorld.xz.sub(this.edgeCenter));
        const withinEdge = float(1).sub(smoothstep(this.edgeRadius, this.edgeRadius.add(this.edgeFeather), fromEdgeCenter));
        const aboveRest = smoothstep(this.shadowRestY.sub(this.shadowFeather), this.shadowRestY, positionWorld.y);
        const lit = smoothstep(this.shadowLine.sub(this.shadowFeather), this.shadowLine, dot(positionWorld, this.shadowNormal)).mul(aboveRest);
        const aboveShadow = select(this.shadowOn.greaterThan(0.5), lit, float(1));
        const behind = skyColor({ zenith: this.skyZenith, horizon: this.skyHorizon, ground: this.skyGround }, normalize(positionWorld.sub(cameraPosition)));
        return vec4(mix(behind, output.rgb, withinEdge.mul(aboveShadow).mul(this.opacity)), 1);
    }

    apply(scene) {
        scene.traverse((o) => {
            if (!o.isMesh || !o.material || o.material.isNodeMaterial) return;
            const original = o.material;
            o.material = this.material(original);
            original.dispose();
        });
    }
}
