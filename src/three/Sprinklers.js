import { BufferAttribute, BufferGeometry, Color, DoubleSide, Group, Matrix4, Mesh, MeshBasicNodeMaterial, SRGBColorSpace, Vector3 } from 'three/webgpu';
import { attribute, cameraPosition, float, mix, modelWorldMatrixInverse, mx_noise_float, positionGeometry, smoothstep, uint, uniform, varying, vec2, vec3, vec4, wgslFn } from 'three/tsl';
import { GaussianSplats } from './GaussianSplats.js';
import { layOutSprinklers } from '../scene/sprinklers.js';
import { SprayPlayer } from '../webgpu/SprayPlayer.js';
import { HASH_WGSL, PRESSURE_WGSL } from '../webgpu/pressure.js';

const WATER_COLOR = [0.86, 0.92, 0.95];
const BEFORE_SPLATS = -1;
const SPRAY_REACH_M = 40;
const MIST_CLEAR_M = [4, 24];
const pressureFn = wgslFn(PRESSURE_WGSL, [wgslFn(HASH_WGSL)]);

function mistCards(nozzles) {
    const corners = [
        [-1, 0],
        [1, 0],
        [1, 1],
        [-1, 1],
    ];
    const card = new Float32Array(nozzles.length * 12);
    const place = new Float32Array(nozzles.length * 16);
    const timing = new Float32Array(nozzles.length * 16);
    const index = [];
    nozzles.forEach((n, i) => {
        corners.forEach(([side, up], c) => {
            card.set([side, up, i], (i * 4 + c) * 3);
            place.set([n.alongM, n.groundY, n.padM, n.throwM], (i * 4 + c) * 4);
            timing.set([n.opensS, n.sputterS, n.rampS, n.strength], (i * 4 + c) * 4);
        });
        index.push(...[0, 1, 2, 0, 2, 3].map((c) => i * 4 + c));
    });
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(card, 3));
    geometry.setAttribute('nozzlePlace', new BufferAttribute(place, 4));
    geometry.setAttribute('nozzleTiming', new BufferAttribute(timing, 4));
    geometry.setIndex(index);
    return geometry;
}

function mistMaterial(timeS, strength, color) {
    const place = attribute('nozzlePlace', 'vec4');
    const timing = attribute('nozzleTiming', 'vec4');
    const side = positionGeometry.x;
    const up = positionGeometry.y;
    const nozzle = positionGeometry.z;
    const eye = modelWorldMatrixInverse.mul(vec4(cameraPosition, 1)).xyz;
    const toEye = eye.xz.sub(vec2(place.x, 0));
    const distanceM = toEye.length();
    const across = vec2(toEye.y, toEye.x.negate()).div(distanceM.max(0.01));
    const opened = pressureFn({ nozzle: uint(nozzle), openS: timeS.sub(timing.x).sub(0.8), sputterS: float(0), rampS: timing.y.add(timing.z), strength: timing.w });
    const reachM = place.w.mul(mix(0.4, 1, opened));
    const material = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: DoubleSide, fog: true });
    material.positionNode = vec3(place.x.add(across.x.mul(side).mul(reachM)), place.y.add(up.mul(place.z).mul(1.05)), across.y.mul(side).mul(reachM));
    const shown = varying(opened.mul(smoothstep(...MIST_CLEAR_M, distanceM)));
    const at = varying(vec3(side, up, nozzle));
    const edge = float(1).sub(smoothstep(0.35, 1, at.x.abs().div(mix(1, 0.35, at.y.mul(at.y)))));
    const streaks = mx_noise_float(vec3(at.x.mul(5), at.y.mul(1.6).add(timeS.mul(1.1)), at.z.mul(7.3))).mul(0.5).add(0.6);
    const fall = smoothstep(0, 0.12, at.y).mul(float(1).sub(smoothstep(0.75, 1, at.y)));
    material.colorNode = color;
    material.opacityNode = edge.mul(streaks).mul(fall).mul(shown).mul(strength);
    return material;
}

export class Sprinklers extends Group {
    #layout;
    #spray;
    #player = null;
    #mist;
    #timeS = uniform(0);
    #wind = new Vector3();
    #toLocal = new Matrix4();
    #color;

    constructor(renderer, { mist = 0.45, color = WATER_COLOR, ...settings }) {
        super();
        this.#layout = layOutSprinklers(settings);
        this.#color = color;
        this.#spray = new GaussianSplats(renderer);
        this.#spray.rotation.set(0, 0, 0);
        const linear = new Color().setRGB(...color, SRGBColorSpace);
        this.#mist = new Mesh(mistCards(this.#layout.nozzles.slice(0, settings.count)), mistMaterial(this.#timeS, uniform(mist), vec3(linear.r, linear.g, linear.b)));
        this.#mist.frustumCulled = false;
        this.#mist.renderOrder = BEFORE_SPLATS;
        this.#mist.visible = mist > 0;
        this.add(this.#spray, this.#mist);
    }

    get wetting() {
        const { startsS, waterMps, lengthM, throwM } = this.#layout;
        return { matrix: this.matrixWorld, frontS: this.#timeS.value - startsS, waterMps, lengthM, radiusM: throwM[1] };
    }

    async load() {
        const { drops, nozzles } = this.#layout;
        const spray = await this.#spray.loadPoints(drops.length);
        if (!spray.scene) return;
        const player = new SprayPlayer(spray.splatRenderer, this.#layout);
        await player.load();
        if (!spray.scene) return player.dispose();
        const heights = nozzles.map((n) => n.groundY);
        spray.scene.setBounds([-SPRAY_REACH_M, Math.min(...heights) - 1, -SPRAY_REACH_M], [this.#layout.lengthM + SPRAY_REACH_M, Math.max(...heights) + SPRAY_REACH_M / 2, SPRAY_REACH_M]);
        this.#player = player;
        this.play(this.#timeS.value, [0, 0, 0]);
    }

    play(timeS, windMps) {
        this.#timeS.value = timeS;
        if (!this.#player) return;
        const { x, y, z } = this.#wind.fromArray(windMps).applyMatrix4(this.#toLocal.copy(this.matrixWorld).setPosition(0, 0, 0).invert());
        this.#player.play({ base: this.#spray.scene.base, timeS, windMps: [x, y, z], color: this.#color });
    }

    dispose() {
        this.#player?.dispose();
        this.#player = null;
        this.#spray.dispose();
        this.#mist.geometry.dispose();
        this.#mist.material.dispose();
    }
}
