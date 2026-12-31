import { BufferAttribute, BufferGeometry, Color, CustomBlending, IndirectStorageBufferAttribute, Matrix4, Mesh, NodeMaterial, Object3D, OneFactor, OneMinusSrcAlphaFactor, SRGBColorSpace, StorageBufferAttribute, Vector2, Vector3, Vector4, WebGPURenderer } from 'three/webgpu';
import { cameraProjectionMatrix, cameraViewMatrix, mat4 as mat4Node, storage, uint, uniform, uniformArray, varying, vec4, vertexIndex, wgslFn } from 'three/tsl';
import { invert, mat4, transformDir, transformPoint } from '../math.js';
import { closePly, isPlyName, openPly } from '../scene/ply.js';
import { SplatScene } from '../scene/SplatScene.js';
import { PointScene } from '../scene/PointScene.js';
import { RangeAllocator } from '../scene/RangeAllocator.js';
import { SCENE_SHIFT, SCENE_SLOTS, SplatRenderer } from '../webgpu/SplatRenderer.js';
import { standalone } from '../platform.js';
import { enableWebGpuHelp } from '../webgpuHelp.js';
import { WATERLINE_REACHES, WATERLINE_WGSL, clearWaterline, writeWaterline } from './waterline.js';
import { BRUSH_WGSL } from './brush.js';
import { SWAY_WGSL, writeSway } from './sway.js';
import { GROWTH_WGSL, WETTING_WGSL, writeGrowth, writeWetting } from './growth.js';
import { GATHER_TURN_WGSL, GATHER_WGSL } from '../webgpu/gather.js';

const RELEASE_SHARE = 0.65;
const gatherTurnFn = wgslFn(GATHER_TURN_WGSL);
const gatherFn = wgslFn(GATHER_WGSL, [gatherTurnFn]);
const submergedFn = wgslFn(WATERLINE_WGSL);
const growthFn = wgslFn(GROWTH_WGSL);
const wettingFn = wgslFn(WETTING_WGSL);
const swayFn = wgslFn(SWAY_WGSL);
const brushFn = wgslFn(BRUSH_WGSL);
export const DUST_COLOR = [0.66, 0.56, 0.44];
const FIRST_POOL_SPLATS = 1 << 20;
const FIRST_POOL_DRAWN = 1 << 19;
const POOL_GROWTH = 1.5;
// Quest 3's driver reads zeros when an index is masked with &, extractBits works
const splatIndexFn = wgslFn(`fn splatIndex(tagged: u32) -> u32 { return extractBits(tagged, 0u, ${SCENE_SHIFT}u); }`);
const ROUND_SPLAT_SHAPE = [0x00003c00, 0x3c000000, 0x3c000000];
const TABLE_ROWS = 49;
const ROW = { model: 0, revealIn: 4, vignetteIn: 5, soft: 6, build: 7, buildUp: 8, buildSide: 9, buildTimes: 10, scatter: 11, scatterDrift: 12, scatterDown: 13, scatterShape: 14, grade: 15, focus: 16, focusLook: 20, focusDust: 21, focusWind: 22, focusOutside: 23, fogColor: 24, fogRange: 25, gatherFrom: 26, gatherTo: 27, gatherProgress: 28, gatherCut: 29, flags: 30, waterAlongA: 31, waterAboveA: 32, waterAcrossA: 33, waterAlongB: 34, waterAboveB: 35, waterAcrossB: 36, growPlane: 37, growWhen: 38, growSpan: 39, growFrom: 40, wetAlong: 41, wetAcross: 42, wetWater: 43, swayAlong: 44, swayUp: 45, swayAcross: 46, swayWind: 47, swayLook: 48 };
const WATER_ROWS = ['A', 'B'].map((reach) => [`waterAlong${reach}`, `waterAbove${reach}`, `waterAcross${reach}`]);
const GROWTH_ROWS = ['growPlane', 'growWhen', 'growSpan', 'growFrom', 'wetAlong', 'wetAcross', 'wetWater'];
const SWAY_ROWS = ['swayAlong', 'swayUp', 'swayAcross', 'swayWind', 'swayLook'];
const ROW_DEFAULTS = { revealIn: [0, 0, 0, 1e9], vignetteIn: [0, 0, 0, 1e9], buildUp: [0, 1, 0, 1], buildSide: [1, 0, 0, 1], scatterDown: [0, -1, 0, 1], grade: [1, 1, 1, 1], focusOutside: [1, 0, 0, 0], gatherFrom: [0, 0, 0, 1], gatherTo: [0, 0, 0, 1], gatherCut: [0, 0, 0, -1] };
const FOCUS_ROWS = ['focusLook', 'focusDust', 'focusWind', 'focusOutside'];
const MOVING_ROWS = ['build', 'buildUp', 'buildSide', 'buildTimes', 'scatter', 'scatterDrift', 'scatterDown', 'scatterShape', 'gatherFrom', 'gatherTo', 'gatherProgress', 'gatherCut', ...WATER_ROWS.flat()];
const BASE_ROWS = Object.keys(ROW).filter((name) => !['model', 'focus', ...GROWTH_ROWS, ...SWAY_ROWS, ...FOCUS_ROWS, ...MOVING_ROWS].includes(name));
const vectorRows = ({ growth, sway, focus, moving }) => [...BASE_ROWS, ...(moving ? MOVING_ROWS : []), ...(focus ? FOCUS_ROWS : []), ...(growth ? GROWTH_ROWS : []), ...(sway ? SWAY_ROWS : [])];

const DEFAULTS = {
    budget: standalone ? 1_000_000 : 3_000_000,
    capacity: standalone ? 8_000_000 : 12_000_000,
    sortBits: standalone ? 18 : 20,
    lodBase: 5,
    lodMult: 3,
    gazePenalty: 3,
    minPixel: standalone ? 1 : 0.2,
    maxSigma: 1.7,
    minOpacity: 0.05,
    f16: true,
    tieBreak: standalone ? 0 : 32,
    sortSkip: standalone ? 1 : 0,
    finestLod: 0,
};

export async function createWebGPURenderer(parameters = {}) {
    if (!navigator.gpu) throw new Error(enableWebGpuHelp);
    const base = { powerPreference: 'high-performance' };
    const adapter = (await navigator.gpu.requestAdapter({ ...base, xrCompatible: true })) ?? (await navigator.gpu.requestAdapter(base));
    if (!adapter) throw new Error(`No WebGPU adapter found.\n\n${enableWebGpuHelp}`);
    const splatNeeds = SplatRenderer.deviceDescriptor(adapter);
    const device = await adapter.requestDevice({
        requiredFeatures: [...adapter.features],
        requiredLimits: { ...parameters.requiredLimits, ...splatNeeds.requiredLimits },
    });
    const renderer = new WebGPURenderer({ antialias: false, ...parameters, device });
    await renderer.init();
    if (!renderer.backend.isWebGPUBackend) throw new Error(enableWebGpuHelp);
    return renderer;
}

const splatVertex = (maxR2, alphaCut, { growth, sway, brush, focus, moving }) =>
    wgslFn(
        `
fn splatVertex(a: vec4f, b: vec4<u32>, vidx: u32, modelView: mat4x4f, proj: mat4x4f, viewport: vec2f, params: vec4f${focus ? ', focus: mat4x4f' : ''}${vectorRows({ growth, sway, focus, moving }).map((name) => `, ${name}: vec4f`).join('')}) -> mat4x4f {
  let MAX_R2 = ${maxR2.toFixed(6)};
  let ALPHA_CUT = ${alphaCut.toFixed(8)};
  let LOWPASS = 0.3;
  let DRIFT_SIZE = 0.5;
  let DRIFT_S = 6.0;
  let GATHER_CROP = 1.25;
  let near = params.x;
  let minTrace = params.y;
  let maxExtent = params.z;
  let culled = mat4x4f(vec4f(0.0, 0.0, 2.0, 1.0), vec4f(0.0), vec4f(0.0), vec4f(0.0));
  let vi = vidx & 3u;
${growth ? `  let grown = growth(a.xyz, growPlane, growWhen, growSpan, growFrom);
  if (grown.z <= 0.0) { return culled; }` : ''}
  var center = a.xyz;
  var scatterFade = 1.0;
${moving ? `  if (scatterShape.y > 0.0) {
    let seed = fract(sin(dot(a.xyz, vec3f(39.3468, 11.135, 83.155))) * 43758.5453);
    let d = a.xyz - scatter.xyz;
    let edge = 1.0 - clamp(length(d - scatterDown.xyz * dot(d, scatterDown.xyz)) / scatterShape.z, 0.0, 1.0);
    let downwind = clamp(0.5 + dot(d, normalize(scatterDrift.xyz + vec3f(1e-6))) / (2.0 * scatterShape.z), 0.0, 1.0);
    let order = select(edge, 1.0 - downwind, scatterShape.w > 0.5) * 0.8 + seed * 0.2;
    let since = max(scatter.w - order * scatterShape.y, 0.0);
    let tumble = (vec3f(fract(seed * 7.13), fract(seed * 3.71), fract(seed * 5.37)) - 0.5) * scatterShape.z * 0.15;
    center = a.xyz + (scatterDrift.xyz + tumble) * since + scatterDown.xyz * (0.5 * scatterDrift.w * since * since);
    scatterFade = 1.0 - smoothstep(0.0, scatterDown.w, since);
    if (scatterFade <= 0.0) { return culled; }
  }` : ''}
${growth ? `  if (growWhen.y > 0.0) { center += growPlane.xyz * dot(growPlane, vec4f(a.xyz, 1.0)) * (grown.x - 1.0); }` : ''}
${sway ? `  if (swayLook.x > 0.0) { center += sway(a.xyz, unpack4x8unorm(bitcast<u32>(a.w)).rgb, swayAlong, swayUp, swayAcross, swayWind, swayLook)${growth ? ' * min(grown.x, 1.0)' : ''}; }` : ''}
  var inFocus = 1.0;
  var focusAlpha = 1.0;
  var driftSize = 1.0;
  var drifting = 0.0;
${focus ? `  if (focusDust.w > 0.0) {
    inFocus = 0.0;
    if (focusOutside.y < 1.0) {
      let reach = length((focus * vec4f(a.xyz, 1.0)).xyz);
      let featherEdge = 1.0 + max(focusLook.x, 1e-4);
      inFocus = (1.0 - smoothstep(1.0, featherEdge, reach)) * (1.0 - focusOutside.y);
    }
    focusAlpha = mix(focusLook.y, 1.0, inFocus);
    let seed = fract(sin(dot(a.xyz, vec3f(93.989, 67.345, 21.427))) * 24634.6345);
    let windSpeed = length(focusWind.xyz);
    if (inFocus <= 0.0 && seed < focusLook.z && windSpeed > 1e-5) {
      let moveS = DRIFT_S * (0.6 + 0.8 * fract(seed * 3.17));
      let restS = moveS * (0.5 + fract(seed * 7.31));
      let cycleS = moveS + restS;
      let t = (focusWind.w + fract(seed * 13.7) * cycleS) % cycleS;
      if (t < moveS) {
        let u = t / moveS;
        let arc = sin(u * 3.14159265);
        let side = normalize(cross(focusWind.xyz, vec3f(0.0, 1.0, 0.0)) + vec3f(1e-5, 0.0, 0.0));
        let sway = sin(t * 1.7 + seed * 40.0) * 0.08 * windSpeed * moveS * arc;
        center += (focusWind.xyz * t + side * sway) * focusDust.w;
        focusAlpha = focusLook.w * arc + focusLook.y * (1.0 - smoothstep(0.0, 0.15, u));
        driftSize = mix(1.0, DRIFT_SIZE, smoothstep(0.0, 0.15, u));
        drifting = smoothstep(0.0, 0.15, u) * focusDust.w;
      } else {
        focusAlpha = focusLook.y * smoothstep(0.0, min(restS, 2.0), t - moveS);
      }
    }
    inFocus = mix(1.0, inFocus, focusDust.w);
    focusAlpha = mix(1.0, focusAlpha, focusDust.w);
    driftSize = mix(1.0, driftSize, focusDust.w);
  }` : ''}
  var gatherSize = 1.0;
${moving ? `  let pulled = gather(center, gatherFrom, gatherTo, gatherProgress);
  center = pulled.xyz;
  gatherSize = mix(1.0, gatherTo.w, pulled.w);
  focusAlpha *= mix(1.0, 1.0 - smoothstep(1.0, GATHER_CROP, distance(a.xyz, gatherFrom.xyz) / gatherFrom.w), pulled.w);
  if (dot(a.xyz, gatherCut.xyz) < gatherCut.w) { focusAlpha *= 1.0 - pulled.w; }` : ''}
  if (focusAlpha <= 0.0) { return culled; }
  let vp = (modelView * vec4f(center, 1.0)).xyz;
  let depth = -vp.z;
  if (depth < near) { return culled; }
  var col = unpack4x8unorm(bitcast<u32>(a.w));
  let jitter = fract(sin(dot(a.xyz, vec3f(12.9898, 78.233, 37.719))) * 43758.5453);
  let toReveal = distance(a.xyz, revealIn.xyz) + jitter * soft.x;
  if (toReveal > revealIn.w) { return culled; }
  var appear = 1.0;
${moving ? `  if (buildTimes.z > 0.5) {
    let d = a.xyz - build.xyz;
    let up = dot(d, buildUp.xyz);
    let across = d - buildUp.xyz * up;
    let along = dot(across, buildSide.xyz) / buildSide.w;
    let order = clamp(0.85 * clamp(0.5 + 0.5 * along, 0.0, 1.0) + 0.15 * clamp(up / buildUp.w, 0.0, 1.0), 0.0, 1.0);
    let landS = mix(buildTimes.x, buildTimes.y, order);
    appear = smoothstep(landS - 0.1, landS + 0.4, build.w);
    if (appear <= 0.0) { return culled; }
  }` : ''}
  let grow = clamp((revealIn.w - toReveal) / max(soft.x, 1e-4), 0.0, 1.0) * appear * scatterFade;
  let toVignette = distance(a.xyz, vignetteIn.xyz) + (jitter - 0.5) * soft.y;
  col.a *= grow * (1.0 - smoothstep(vignetteIn.w, vignetteIn.w + max(soft.y, 1e-4), toVignette));
  col.a *= focusAlpha${growth ? ' * grown.z' : ''};
${moving ? '  col.a *= (1.0 - submerged(a.xyz, waterAlongA, waterAboveA, waterAcrossA)) * (1.0 - submerged(a.xyz, waterAlongB, waterAboveB, waterAcrossB));' : ''}
  if (soft.w > 0.0) { col.a *= smoothstep(soft.z, soft.z + soft.w, length(vp) + (jitter - 0.5) * soft.w); }
  if (col.a < ALPHA_CUT) { return culled; }
  let c0 = unpack2x16float(b.x);
  let c1 = unpack2x16float(b.y);
  let c2 = unpack2x16float(b.z);
  let scale = bitcast<f32>(b.w) * grow * grow * driftSize * driftSize * gatherSize * gatherSize;
  var S = mat3x3f(c0.x, c0.y, c1.x, c0.y, c1.y, c2.x, c1.x, c2.x, c2.y);
${moving ? `  if (gatherProgress.z != 0.0 && pulled.w > 0.0) {
    let R = mat3x3f(gatherTurn(vec3f(1.0, 0.0, 0.0), gatherProgress, pulled.w), gatherTurn(vec3f(0.0, 1.0, 0.0), gatherProgress, pulled.w), gatherTurn(vec3f(0.0, 0.0, 1.0), gatherProgress, pulled.w));
    S = R * S * transpose(R);
  }` : ''}
${growth ? `  if (growWhen.y > 0.0) {
    let across = grown.y;
    let upward = min(grown.x, 1.25) * grown.y;
    let lift = growPlane.xyz;
    let G = mat3x3f(vec3f(across, 0.0, 0.0) + lift * lift.x * (upward - across), vec3f(0.0, across, 0.0) + lift * lift.y * (upward - across), vec3f(0.0, 0.0, across) + lift * lift.z * (upward - across));
    S = G * S * G;
  }` : ''}
  let focal = 0.5 * viewport * vec2f(proj[0].x, proj[1].y);
  let r0 = vec3f(modelView[0].x, modelView[1].x, modelView[2].x);
  let r1 = vec3f(modelView[0].y, modelView[1].y, modelView[2].y);
  let r2 = vec3f(modelView[0].z, modelView[1].z, modelView[2].z);
  let iz = 1.0 / depth;
  let t0 = focal.x * iz * (r0 + (vp.x * iz) * r2);
  let t1 = focal.y * iz * (r1 + (vp.y * iz) * r2);
  let St0 = S * t0;
  let St1 = S * t1;
  var ca = dot(t0, St0) * scale;
  let cb = dot(t0, St1) * scale;
  var cc = dot(t1, St1) * scale;
  if (ca + cc < minTrace) { return culled; }
  if (flags.x > 0.5) {
    let detOrig = ca * cc - cb * cb;
    let detBlur = (ca + LOWPASS) * (cc + LOWPASS) - cb * cb;
    col.a *= sqrt(max(detOrig / detBlur, 0.0));
  }
  ca += LOWPASS;
  cc += LOWPASS;
  let mid = 0.5 * (ca + cc);
  let rad = length(vec2f(0.5 * (ca - cc), cb));
  let l1 = mid + rad;
  let l2 = max(mid - rad, 0.1);
  var ax = vec2f(cb, l1 - ca);
  let axl = dot(ax, ax);
  ax = select(vec2f(1.0, 0.0), ax * inverseSqrt(axl), axl > 1e-12);
  let kc = exp(-0.5 * MAX_R2);
  let kEdge = kc + ALPHA_CUT * (1.0 - kc) / col.a;
  let r = sqrt(clamp(-2.0 * log(min(kEdge, 1.0)), 0.0, MAX_R2));
  let e1 = min(r * sqrt(l1), maxExtent);
  let e2 = min(r * sqrt(l2), maxExtent);
  let clip = proj * vec4f(vp, 1.0);
  let pxToClip = 2.0 / viewport * clip.w;
  if (any(abs(clip.xy) > vec2f(clip.w) + max(e1, e2) * pxToClip)) { return culled; }
  let corner = vec2f(f32(vi & 1u), f32(vi >> 1u)) * 2.0 - 1.0;
  let off = corner.x * e1 * ax + corner.y * e2 * vec2f(-ax.y, ax.x);
${growth ? `  if (wetWater.z > 0.0) { col = vec4f(col.rgb * mix(vec3f(1.0), vec3f(0.58, 0.6, 0.64), wetting(a.xyz, wetAlong, wetAcross, wetWater) * select(1.0, grown.w, growWhen.y > 0.0)), col.a); }` : ''}
  let linear = select(pow((col.rgb + 0.055) / 1.055, vec3f(2.4)), col.rgb / 12.92, col.rgb <= vec3f(0.04045)) * grade.rgb * grade.w;
  let fogged = select(0.0, clamp((length(vp) - fogRange.x) / max(fogRange.y - fogRange.x, 1e-4), 0.0, 1.0), fogColor.w > 0.5);
${focus ? `  let dusty = focusDust.rgb * (0.7 + 0.6 * sqrt(dot(linear, vec3f(0.2126, 0.7152, 0.0722))));
  let lit = mix(linear, dusty, max((1.0 - inFocus) * focusOutside.x, drifting));` : '  let lit = linear;'}
  let shown = mix(lit, fogColor.rgb, fogged);
  let pos = vec4f(clip.xy + off * pxToClip, clamp(clip.z, 0.0, clip.w), clip.w);
  return mat4x4f(pos, vec4f(corner * r, ${brush ? 'jitter, flags.y * smoothstep(3.0, 9.0, r * sqrt(l1))' : '0.0, 0.0'}), vec4f(shown, col.a), vec4f(0.0));
}`,
        [...(moving ? [gatherFn, gatherTurnFn, submergedFn] : []), ...(growth ? [growthFn, wettingFn] : []), ...(sway ? [swayFn] : [])],
    );

const splatFragment = (maxR2, alphaCut, brush) =>
    wgslFn(`
fn splatFragment(q: vec2f${brush ? ', look: vec2f' : ''}, color: vec4f) -> vec4f {
  let kc = exp(-0.5 * ${maxR2.toFixed(6)});
  var a = color.a * (exp(-0.5 * dot(q, q)) - kc) / (1.0 - kc);
${brush ? '  if (look.y > 0.0) { a = min(a * brush(q, look), 1.0); }' : ''}
  if (a < ${alphaCut.toFixed(8)}) { discard; }
  return vec4f(color.rgb * a, a);
}`, brush ? [brushFn] : []);

function borrowedAttribute(three, attribute, gpuBuffer) {
    three.backend.get(attribute).buffer = gpuBuffer;
    return attribute;
}

const RETURNED = { destroy() {} };

function returnAttribute(three, attribute) {
    three.backend.get(attribute).buffer = RETURNED;
    attribute.dispose();
}

function standing(object, root) {
    let shown = true;
    for (let o = object; o; o = o.parent) {
        if (o === root) return shown ? 'shown' : 'hidden';
        shown &&= o.visible;
    }
    return 'elsewhere';
}

const pools = new WeakMap();

class SplatSlice {
    pool;
    capacity;
    maxDraw;
    pendingDecodes = [];
    intervals = null;
    boundsMin = [0, 0, 0];
    boundsMax = [0, 0, 0];
    #ranges = new Map();

    constructor(pool, capacity, maxDraw) {
        this.pool = pool;
        this.capacity = capacity;
        this.maxDraw = maxDraw;
    }

    createAllocator() {
        const { pool, capacity } = this;
        const ranges = this.#ranges;
        return {
            capacity,
            used: 0,
            alloc(size) {
                if (this.used + size > capacity) return -1;
                const start = pool.alloc(size);
                if (start < 0) return -1;
                ranges.set(start, size);
                this.used += size;
                return start;
            },
            release(start, size) {
                ranges.delete(start);
                pool.allocator.release(start, size);
                this.used -= size;
            },
        };
    }

    queueDecode(src, base) {
        this.pendingDecodes.push({ src, base });
    }

    setIntervals(data, count, total) {
        this.intervals = { data, count, total: Math.min(total, this.maxDraw) };
        this.pool.composed = null;
    }

    uploadPly(floats, base, count, batchSplats) {
        return this.pool.renderer.uploadPly(floats, base, count, batchSplats);
    }

    finishPly() {
        this.pool.renderer.finishPly();
    }

    release() {
        for (const [start, size] of this.#ranges) this.pool.allocator.release(start, size);
        this.#ranges.clear();
        this.intervals = null;
        this.pool.composed = null;
    }
}

class SplatPool {
    three;
    renderer;
    ready;
    allocator;
    members = new Set();
    meshes = new Map();
    table = Array.from({ length: SCENE_SLOTS * TABLE_ROWS }, () => new Vector4());
    splatA = null;
    generation = 0;
    composed = null;
    inFrame = false;
    #minPixel;
    #tableNode = uniformArray(this.table, 'vec4');
    #viewport = uniform(new Vector2(1, 1));
    #params = uniform(new Vector3(0.05, 0.04, 1024));
    #size = new Vector2();
    #geometry = null;
    #materials = new Map();
    #makeMaterial = null;
    #borrowed = [];
    #wanted = { capacity: 0, maxDraw: 0 };
    #intervalData = new Uint32Array(2048);
    #hitTests = [];
    #views = [];
    #eyeWorld = mat4();
    #lastFrame = -1;
    #crowded = false;
    #destroyed = false;

    static join(three, options, member) {
        let pool = pools.get(three);
        if (!pool) pools.set(three, (pool = new SplatPool(three, options)));
        pool.members.add(member);
        return pool;
    }

    constructor(three, o) {
        this.three = three;
        this.#minPixel = o.minPixel;
        this.renderer = new SplatRenderer(three.backend.device, { capacity: FIRST_POOL_SPLATS, maxDraw: FIRST_POOL_DRAWN, sortBits: o.sortBits, tieBreak: o.tieBreak, f16: o.f16, maxSigma: o.maxSigma, minOpacity: o.minOpacity, sortSkip: o.sortSkip });
        this.allocator = new RangeAllocator(this.renderer.capacity);
        this.ready = this.renderer.init([], false).then(() => this.#build());
    }

    leave(member) {
        this.members.delete(member);
        this.composed = null;
        if (this.members.size > 0) return;
        this.#destroyed = true;
        pools.delete(this.three);
        for (const mesh of this.meshes.values()) mesh.removeFromParent();
        this.meshes.clear();
        for (const pending of this.#hitTests.splice(0)) pending.resolve(null);
        this.#dispose(this.#geometry, this.#materials, this.#borrowed);
        this.renderer.destroy();
    }

    alloc(size) {
        const start = this.allocator.alloc(size);
        if (start >= 0) return start;
        this.#wanted.capacity = Math.max(this.#wanted.capacity, this.renderer.capacity + size);
        if (this.inFrame) return -1;
        this.#grow();
        return this.allocator.alloc(size);
    }

    #grow() {
        const r = this.renderer;
        const wanted = this.#wanted;
        this.#wanted = { capacity: 0, maxDraw: 0 };
        const fit = (want, has, limit) => (want > has ? Math.min(limit, Math.max(want, Math.ceil(has * POOL_GROWTH))) : has);
        const capacity = fit(wanted.capacity, r.capacity, SplatRenderer.maxCapacity(r.device));
        const maxDraw = fit(wanted.maxDraw, r.maxDraw, r.drawLimit);
        if (capacity === r.capacity && maxDraw === r.maxDraw) return;
        r.resize(capacity, maxDraw);
        this.allocator.grow(r.capacity);
        this.composed = null;
        this.generation++;
        this.#build();
    }

    #dispose(geometry, materials, borrowed) {
        for (const attribute of borrowed) returnAttribute(this.three, attribute);
        geometry?.dispose();
        for (const material of materials.values()) material.dispose();
    }

    #materialFor(shown) {
        const has = { growth: false, sway: false, brush: false, focus: false, moving: false };
        for (const { growth, wetting, sway, brush, disperse, focus, gather, materialize, waterlines } of shown) {
            has.growth ||= !!(growth || wetting);
            has.sway ||= !!sway;
            has.brush ||= brush > 0;
            has.focus ||= !!focus && (focus.amount ?? 1) > 0;
            has.moving ||= !!(disperse || materialize || waterlines?.size || (gather && gather.progress > 0));
        }
        const key = `${has.growth}${has.sway}${has.brush}${has.focus}${has.moving}`;
        if (!this.#materials.has(key)) this.#materials.set(key, this.#makeMaterial(has));
        return this.#materials.get(key);
    }

    #build() {
        if (this.#destroyed) return;
        const three = this.three;
        const renderer = this.renderer;
        const stale = [this.#geometry, this.#materials, this.#borrowed];
        const order = storage(borrowedAttribute(three, new StorageBufferAttribute(new Uint32Array(4), 1), renderer.order), 'uint', renderer.maxDraw).toReadOnly();
        const splatA = (this.splatA = storage(borrowedAttribute(three, new StorageBufferAttribute(new Float32Array(4), 4), renderer.splatA), 'vec4', renderer.capacity).toReadOnly());
        const splatB = storage(borrowedAttribute(three, new StorageBufferAttribute(new Uint32Array(4), 4), renderer.splatB), 'uvec4', renderer.capacity).toReadOnly();
        const geometry = new BufferGeometry();
        const index = borrowedAttribute(three, new BufferAttribute(new Uint32Array(6), 1), renderer.indexBuffer);
        geometry.setIndex(index);
        geometry.setAttribute('position', new BufferAttribute(new Float32Array(3), 3));
        const indirect = borrowedAttribute(three, new IndirectStorageBufferAttribute(new Uint32Array(8), 1), renderer.drawArgs);
        geometry.setIndirect(
            indirect,
            Array.from({ length: renderer.drawBatches }, (_, k) => 32 + 20 * k),
        );
        const maxR2 = renderer.maxSigma * renderer.maxSigma;
        const tagged = order.element(vertexIndex.shiftRight(2));
        const id = splatIndexFn({ tagged });
        const firstRow = tagged.shiftRight(uint(SCENE_SHIFT)).mul(uint(TABLE_ROWS));
        const row = (name, column = 0) => this.#tableNode.element(firstRow.add(uint(ROW[name] + column)));
        const matrix = (name) => mat4Node(row(name, 0), row(name, 1), row(name, 2), row(name, 3));
        this.#makeMaterial = (has) => {
            const packed = splatVertex(
                maxR2,
                renderer.alphaCut,
                has,
            )({
                a: splatA.element(id),
                b: splatB.element(id),
                vidx: vertexIndex,
                modelView: cameraViewMatrix.mul(matrix('model')),
                proj: cameraProjectionMatrix,
                viewport: this.#viewport,
                params: vec4(this.#params, 0),
                ...(has.focus ? { focus: matrix('focus') } : {}),
                ...Object.fromEntries(vectorRows(has).map((name) => [name, row(name)])),
            });
            const material = new NodeMaterial();
            material.vertexNode = packed.element(0);
            material.fragmentNode = splatFragment(maxR2, renderer.alphaCut, has.brush)({ q: varying(packed.element(1).xy), ...(has.brush ? { look: varying(packed.element(1).zw) } : {}), color: varying(packed.element(2)) });
            material.transparent = true;
            material.fog = false;
            material.depthWrite = false;
            material.depthTest = true;
            material.blending = CustomBlending;
            material.blendSrc = OneFactor;
            material.blendDst = OneMinusSrcAlphaFactor;
            material.blendSrcAlpha = OneFactor;
            material.blendDstAlpha = OneMinusSrcAlphaFactor;
            return material;
        };
        this.#geometry = geometry;
        this.#materials = new Map();
        const plain = this.#materialFor([]);
        this.#borrowed = [order.value, splatA.value, splatB.value, indirect, index];
        for (const mesh of this.meshes.values()) {
            mesh.geometry = geometry;
            mesh.material = plain;
        }
        this.#dispose(...stale);
    }

    attend(member) {
        if (this.#destroyed || !this.#geometry) return;
        if (!this.inFrame) this.#grow();
        let root = member;
        while (root.parent) root = root.parent;
        if (!root.isScene || this.meshes.has(root)) return;
        const mesh = new Mesh(this.#geometry, this.#materialFor([]));
        mesh.name = 'Gaussian splats';
        mesh.frustumCulled = false;
        mesh.onBeforeRender = (three, scene, camera) => this.#frame(mesh, camera);
        this.meshes.set(root, mesh);
        root.add(mesh);
    }

    #viewpoint(camera) {
        const three = this.three;
        const eyes = three.xr.isPresenting ? three.xr.getCamera().cameras : [];
        const inHeadset = eyes.length > 0;
        const cameras = inHeadset ? eyes : [camera];
        const views = this.#views;
        views.length = cameras.length;
        const eye = [0, 0, 0];
        for (let i = 0; i < cameras.length; i++) {
            const c = cameras[i];
            const v = (views[i] ??= { viewport: [0, 0, 1, 1] });
            v.view = c.matrixWorldInverse.elements;
            v.proj = c.projectionMatrix.elements;
            invert(this.#eyeWorld, v.view);
            for (let axis = 0; axis < 3; axis++) eye[axis] += this.#eyeWorld[12 + axis] / cameras.length;
        }
        const view = views[0].view;
        return { views, eye, forward: [-view[2], -view[6], -view[10]], near: inHeadset ? three.xr.getCamera().near : camera.near, size: inHeadset ? this.#size.set(cameras[0].viewport.z, cameras[0].viewport.w) : three.getDrawingBufferSize(this.#size) };
    }

    #takeDecodes() {
        for (const member of this.members) {
            const decodes = member.slice?.pendingDecodes;
            if (decodes?.length) this.renderer.pendingDecodes.push(...decodes.splice(0));
        }
    }

    prepare(member, camera) {
        const { eye, forward } = this.#viewpoint(camera);
        member.updateWorldMatrix(true, false);
        member.advance(eye, forward, performance.now());
        this.#takeDecodes();
        if (this.renderer.pendingDecodes.length === 0) return;
        const encoder = this.renderer.device.createCommandEncoder();
        this.renderer.encodeDecodes(encoder);
        this.renderer.device.queue.submit([encoder.finish()]);
    }

    hitTest(member, ray) {
        return new Promise((resolve) => this.#hitTests.push({ member, ray, resolve }));
    }

    #frame(mesh, camera) {
        const three = this.three;
        const renderer = this.renderer;
        const frame = three.info.calls;
        if (frame === this.#lastFrame) return;
        this.#lastFrame = frame;
        const root = mesh.parent;
        const shown = [];
        let present = 0;
        for (const member of this.members) {
            const state = standing(member, root);
            if (state !== 'elsewhere') present++;
            if (state === 'shown' && member.scene && !member.gone) shown.push(member);
        }
        if (present === 0) {
            this.meshes.delete(root);
            mesh.removeFromParent();
        }
        if (shown.length > SCENE_SLOTS) {
            if (!this.#crowded) console.warn(`Only ${SCENE_SLOTS} of ${shown.length} visible splat scenes are drawn`);
            this.#crowded = true;
            shown.length = SCENE_SLOTS;
        }
        if (mesh.parent) mesh.material = this.#materialFor(shown);
        const { views, eye, forward, near, size } = this.#viewpoint(camera);
        const now = performance.now();
        const scenes = [];
        let pick = null;
        let farthest = null;
        let farthestM = -1;
        this.inFrame = true;
        for (const [slot, member] of shown.entries()) {
            scenes.push(member.advance(eye, forward, now));
            for (let k = 0; k < TABLE_ROWS; k++) this.table[slot * TABLE_ROWS + k].copy(member.effectRows[k]);
            if (!pick && member.pick?.active) {
                pick = member.pick;
                pick.scene = slot;
            }
            const m = member.matrixWorld.elements;
            const awayM = Math.hypot(m[12] - eye[0], m[13] - eye[1], m[14] - eye[2]);
            if (awayM > farthestM) {
                farthestM = awayM;
                farthest = m;
            }
        }
        this.inFrame = false;
        if (farthest) mesh.position.set(farthest[12], farthest[13], farthest[14]);
        if (!this.composed || this.composed.length !== shown.length || shown.some((member, i) => this.composed[i] !== member)) this.#compose(shown);
        this.#takeDecodes();
        if (!pick && !renderer.pickPending && renderer.pickRequests.length === 0 && this.#hitTests.length > 0) {
            const { member, ray, resolve } = this.#hitTests.shift();
            const scene = shown.indexOf(member);
            if (scene < 0) resolve(null);
            else renderer.pickRequests.push({ ...ray, scene, resolve });
        }
        this.#viewport.value.copy(size);
        this.#params.value.set(near, this.#minPixel ** 2, Math.min(1024, size.x, size.y));
        renderer.render({ views, scenes, near, pick, computeOnly: true });
    }

    #compose(shown) {
        let count = 0;
        for (const member of shown) count += member.slice.intervals?.count ?? 0;
        if (this.#intervalData.length < count * 2) this.#intervalData = new Uint32Array(count * 4);
        const data = this.#intervalData;
        let n = 0;
        let total = 0;
        for (const [slot, member] of shown.entries()) {
            const iv = member.slice.intervals;
            if (!iv) continue;
            const tag = slot * 2 ** SCENE_SHIFT;
            for (let j = 0; j < iv.count && iv.data[j * 2] < iv.total; j++) {
                data[n * 2] = total + iv.data[j * 2];
                data[n * 2 + 1] = iv.data[j * 2 + 1] + tag;
                n++;
            }
            total += iv.total;
        }
        if (total > this.renderer.maxDraw) this.#wanted.maxDraw = Math.max(this.#wanted.maxDraw, total);
        this.renderer.setIntervals(data, n, total);
        this.composed = shown.slice();
    }
}


export class GaussianSplats extends Object3D {
    isGaussianSplats = true;
    scene = null;
    slice = null;
    pick = null;
    effectRows = Array.from({ length: TABLE_ROWS }, () => new Vector4());
    #three;
    #pool = null;
    #options;
    #ply = null;
    #disposed = false;
    #invModel = mat4();
    #focusMatrix = new Matrix4();
    #dustColor = new Color();
    #fogLinear = new Color();
    #gatherFrame = new Float32Array(12);
    #keyed = { model: null, gather: null, boundsMin: null, boundsMax: null };
    reveal = null;
    vignette = null;
    nearFade = null;
    materialize = null;
    disperse = null;
    grade = null;
    glow = 1;
    dim = 1;
    focus = null;
    fog = null;
    gather = null;
    waterlines = null;
    growth = null;
    gone = false;
    wetting = null;
    sway = null;
    brush = 0;

    constructor(renderer, options = {}) {
        super();
        if (!renderer.backend?.isWebGPUBackend) throw new Error('GaussianSplats needs a WebGPURenderer running on WebGPU; create it with createWebGPURenderer().');
        if (renderer.logarithmicDepthBuffer) throw new Error('GaussianSplats does not support logarithmicDepthBuffer.');
        this.#three = renderer;
        this.#options = { ...DEFAULTS, ...options };
        for (const [name, values] of Object.entries(ROW_DEFAULTS)) this.#row(name).fromArray(values);
        this.rotation.set(0, 0, Math.PI);
        this.visible = false;
    }

    #row(name) {
        return this.effectRows[ROW[name]];
    }

    get splatRenderer() {
        return this.#pool?.renderer ?? null;
    }

    get budget() {
        return this.scene?.options.budget ?? this.#options.budget;
    }
    set budget(splats) {
        this.#options.budget = splats;
        if (this.scene) this.scene.options.budget = splats;
    }

    get finestLod() {
        return this.scene?.options.finestLod ?? this.#options.finestLod;
    }
    set finestLod(level) {
        this.#options.finestLod = level;
        if (this.scene) this.scene.options.finestLod = level;
    }

    async load(source) {
        const o = this.#options;
        const isPly = isPlyName(source instanceof Blob ? source.name : source);
        if (isPly) this.#ply = await openPly(source);
        if (this.#disposed) return this;
        const pool = (this.#pool = SplatPool.join(this.#three, o, this));
        await pool.ready;
        if (this.#disposed) return this;
        const plyCount = this.#ply?.count ?? 0;
        const slice = (this.slice = new SplatSlice(pool, Math.max(o.capacity, plyCount), Math.max(plyCount, Math.ceil(Math.max(o.budget, o.maxBudget ?? 0) * 1.5))));
        const sceneOptions = { budget: o.budget, lodBase: o.lodBase, lodMult: o.lodMult, gazePenalty: o.gazePenalty, finestLod: o.finestLod };
        const scene = this.#ply ? await SplatScene.loadPly(this.#ply, slice, sceneOptions, o.onProgress) : await SplatScene.load(source, slice, sceneOptions);
        if (this.#disposed) {
            slice.release();
            return this;
        }
        this.scene = scene;
        this.visible = true;
        return this;
    }

    async loadPoints(count) {
        const pool = (this.#pool = SplatPool.join(this.#three, this.#options, this));
        await pool.ready;
        if (this.#disposed) return this;
        this.slice = new SplatSlice(pool, count, count);
        this.scene = new PointScene(this.slice, count);
        this.visible = true;
        return this;
    }

    writePoints(centersAndColors, firstPoint = 0) {
        const renderer = this.#pool.renderer;
        renderer.device.queue.writeBuffer(renderer.splatA, (this.scene.base + firstPoint) * 16, centersAndColors);
    }

    writePointSizes(sigmasM) {
        const shapes = new Uint32Array(this.scene.count * 4);
        const scales = new Float32Array(shapes.buffer);
        for (let i = 0; i < this.scene.count; i++) {
            shapes.set(ROUND_SPLAT_SHAPE, i * 4);
            scales[i * 4 + 3] = sigmasM[i] * sigmasM[i];
        }
        const renderer = this.#pool.renderer;
        renderer.device.queue.writeBuffer(renderer.splatB, this.scene.base * 16, shapes);
    }

    updateMatrixWorld(force) {
        super.updateMatrixWorld(force);
        this.#pool?.attend(this);
    }

    get ready() {
        return !!this.scene?.pinnedLoaded && this.slice.pendingDecodes.length === 0;
    }

    prepare(camera) {
        if (this.scene && !this.ready) this.#pool.prepare(this, camera);
    }

    get gatherSource() {
        return this.ready ? { splatA: this.#pool.splatA, generation: this.#pool.generation, ranges: this.scene.pinnedRanges, matrixWorld: this.matrixWorld } : null;
    }

    advance(eyeWorld, forwardWorld, now) {
        const model = this.matrixWorld.elements;
        invert(this.#invModel, model);
        this.#updateEffects();
        this.scene.update(this.#lodEye(transformPoint(this.#invModel, eyeWorld)), transformDir(this.#invModel, forwardWorld), now);
        const keyed = this.#keyed;
        keyed.model = model;
        keyed.gather = this.gather ? this.#gatherFrame : null;
        keyed.boundsMin = this.scene.boundsMin;
        keyed.boundsMax = this.scene.boundsMax;
        return keyed;
    }

    #updateEffects() {
        const invModel = this.#invModel;
        const worldScale = this.matrixWorld.getMaxScaleOnAxis();
        const model = this.matrixWorld.elements;
        for (let column = 0; column < 4; column++) this.effectRows[ROW.model + column].fromArray(model, column * 4);
        this.#row('flags').x = this.scene.antialiased ? 1 : 0;
        this.#row('flags').y = this.brush;
        const reveal = this.#row('revealIn');
        const vignette = this.#row('vignetteIn');
        const soft = this.#row('soft');
        if (this.reveal) {
            const c = transformPoint(invModel, this.reveal.center.toArray());
            const { boundsMin: lo, boundsMax: hi } = this.scene;
            let reachM = 0;
            for (let i = 0; i < 8; i++) reachM = Math.max(reachM, Math.hypot((i & 1 ? hi[0] : lo[0]) - c[0], (i & 2 ? hi[1] : lo[1]) - c[1], (i & 4 ? hi[2] : lo[2]) - c[2]));
            soft.x = reachM * 0.15;
            reveal.set(c[0], c[1], c[2], this.reveal.progress * (reachM + 2 * soft.x));
        } else {
            reveal.w = 1e9;
            soft.x = 0;
        }
        const m = this.materialize;
        this.#row('buildTimes').z = m ? 1 : 0;
        if (m) {
            const c = transformPoint(invModel, m.origin.toArray());
            const up = transformDir(invModel, [0, 1, 0]);
            const side = transformDir(invModel, m.toward?.toArray() ?? [1, 0, 0]);
            const upLength = Math.hypot(...up);
            const sideLength = Math.hypot(...side);
            this.#row('build').set(c[0], c[1], c[2], m.timeS);
            this.#row('buildUp').set(up[0] / upLength, up[1] / upLength, up[2] / upLength, m.height / worldScale);
            this.#row('buildSide').set(side[0] / sideLength, side[1] / sideLength, side[2] / sideLength, m.radius / worldScale);
            this.#row('buildTimes').set(m.startS, m.endS, 1, 0);
        }
        const sc = this.disperse;
        this.#row('scatterShape').y = sc ? sc.durationS * RELEASE_SHARE : 0;
        if (sc) {
            const c = transformPoint(invModel, sc.origin.toArray());
            const drift = transformDir(invModel, (sc.wind ?? new Vector3()).toArray());
            const down = transformDir(invModel, [0, -1, 0]);
            const downLength = Math.hypot(...down);
            this.#row('scatter').set(c[0], c[1], c[2], sc.progress * sc.durationS);
            this.#row('scatterDrift').set(drift[0], drift[1], drift[2], (sc.gravity ?? 0) / worldScale);
            this.#row('scatterDown').set(down[0] / downLength, down[1] / downLength, down[2] / downLength, sc.durationS * (1 - RELEASE_SHARE));
            this.#row('scatterShape').set(0, sc.durationS * RELEASE_SHARE, sc.radius / worldScale, sc.mode === 'wind' ? 1 : 0);
        }
        const f = this.focus;
        this.#row('focusDust').w = f ? (f.amount ?? 1) : 0;
        if (f) {
            const dust = this.#dustColor.setRGB(...(f.dustColor ?? DUST_COLOR), SRGBColorSpace);
            const focus = this.#focusMatrix.copy(f.matrix).invert().multiply(this.matrixWorld).elements;
            for (let column = 0; column < 4; column++) this.effectRows[ROW.focus + column].fromArray(focus, column * 4);
            this.#row('focusLook').set(f.feather ?? 0.15, f.outsideOpacity ?? 0.1, f.driftShare ?? 0.08, f.driftOpacity ?? 0.5);
            this.#row('focusDust').set(dust.r, dust.g, dust.b, f.amount ?? 1);
            const wind = transformDir(invModel, f.windMps ?? [0, 0, 0]);
            this.#row('focusWind').set(wind[0], wind[1], wind[2], performance.now() / 1000);
            this.#row('focusOutside').set(f.outsideDust ?? 1, f.everywhere ?? 0, 0, 0);
        }
        this.#updateGather(invModel, worldScale);
        this.#updateWaterlines();
        writeGrowth(this.growth, this.matrixWorld, this.#row('growPlane'), this.#row('growWhen'), this.#row('growSpan'), this.#row('growFrom'));
        writeWetting(this.wetting, this.matrixWorld, this.#row('wetAlong'), this.#row('wetAcross'), this.#row('wetWater'));
        writeSway(this.sway, this.matrixWorld, this.#row('swayAlong'), this.#row('swayUp'), this.#row('swayAcross'), this.#row('swayWind'), this.#row('swayLook'));
        const fog = this.fog;
        this.#row('fogColor').w = fog ? 1 : 0;
        if (fog) {
            const color = this.#fogLinear.setRGB(...fog.color, SRGBColorSpace);
            this.#row('fogColor').set(color.r, color.g, color.b, 1);
            this.#row('fogRange').set(fog.nearM / worldScale, fog.farM / worldScale, 0, 0);
        }
        const g = this.grade;
        this.#row('grade').set(g?.tint?.[0] ?? 1, g?.tint?.[1] ?? 1, g?.tint?.[2] ?? 1, (g?.exposure ?? 1) * this.glow * this.dim);
        if (this.vignette) {
            const c = transformPoint(invModel, this.vignette.center.toArray());
            vignette.set(c[0], c[1], c[2], this.vignette.radius / worldScale);
            soft.y = this.vignette.feather / worldScale;
        } else {
            vignette.w = 1e9;
            soft.y = 0;
        }
        soft.z = this.nearFade?.clearM ?? 0;
        soft.w = this.nearFade?.fadeM ?? 0;
    }

    #updateWaterlines() {
        const waterlines = [...(this.waterlines?.values() ?? [])];
        for (let i = 0; i < WATERLINE_REACHES; i++) {
            const rows = WATER_ROWS[i].map((name) => this.#row(name));
            if (waterlines[i]) writeWaterline(waterlines[i], this.matrixWorld, ...rows);
            else clearWaterline(...rows);
        }
    }

    #updateGather(invModel, worldScale) {
        const g = this.gather;
        const progress = this.#row('gatherProgress');
        const gatherFrom = this.#row('gatherFrom');
        const gatherTo = this.#row('gatherTo');
        const gatherCut = this.#row('gatherCut');
        progress.set(g ? g.progress : 0, g?.spread ?? 1.5, 0, 0);
        if (!g) return;
        if (g.turnRad) {
            const axis = transformDir(invModel, g.turnAxis.toArray());
            progress.z = g.turnRad;
            progress.w = Math.atan2(axis[2], axis[0]);
        }
        const from = transformPoint(invModel, g.from.toArray());
        const to = transformPoint(invModel, g.to.toArray());
        gatherFrom.set(from[0], from[1], from[2], g.radiusM / worldScale);
        gatherTo.set(to[0], to[1], to[2], g.scale);
        if (g.cut) {
            const point = transformPoint(invModel, g.cut.point.toArray());
            const [nx, ny, nz] = transformDir(invModel, g.cut.normal.toArray());
            const length = Math.hypot(nx, ny, nz);
            gatherCut.set(nx / length, ny / length, nz / length, (nx * point[0] + ny * point[1] + nz * point[2]) / length);
        } else gatherCut.set(0, 0, 0, -1);
        this.#gatherFrame.set([...gatherFrom.toArray(), ...gatherTo.toArray(), ...progress.toArray()]);
    }

    #lodEye(eye) {
        const g = this.gather;
        if (!g || g.progress < 0.5) return eye;
        const from = this.#row('gatherFrom');
        const to = this.#row('gatherTo');
        return [0, 1, 2].map((i) => from.getComponent(i) + (eye[i] - to.getComponent(i)) / to.w);
    }

    async hitTest(ray, maxDistance = 300) {
        if (!this.scene) return null;
        const o = ray.origin,
            d = ray.direction;
        const h = Math.hypot(d.x, d.z);
        if (h < 0.02) return null;
        const pick = { start: [o.x, o.y, o.z], dir: [d.x / h, d.z / h], slope: d.y / h, curve: 0, maxU: maxDistance * h };
        const u = await this.#pool.hitTest(this, pick);
        return u === null ? null : new Vector3(o.x + pick.dir[0] * u, o.y + pick.slope * u, o.z + pick.dir[1] * u);
    }

    dispose() {
        if (this.#disposed) return;
        this.#disposed = true;
        if (this.#ply) closePly(this.#ply);
        this.#ply = null;
        this.slice?.release();
        this.slice = null;
        this.scene = null;
        this.#pool?.leave(this);
        this.#pool = null;
    }
}
