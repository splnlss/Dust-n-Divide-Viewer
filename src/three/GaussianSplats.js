import { BufferAttribute, BufferGeometry, Color, CustomBlending, IndirectStorageBufferAttribute, Matrix4, Mesh, NodeMaterial, OneFactor, OneMinusSrcAlphaFactor, SRGBColorSpace, StorageBufferAttribute, Vector2, Vector3, Vector4, WebGPURenderer } from 'three/webgpu';
import { cameraProjectionMatrix, modelViewMatrix, storage, uniform, varying, vec4, vertexIndex, wgslFn } from 'three/tsl';
import { invert, mat4, transformDir, transformPoint } from '../math.js';
import { closePly, isPlyName, openPly } from '../scene/ply.js';
import { SplatScene } from '../scene/SplatScene.js';
import { SplatRenderer } from '../webgpu/SplatRenderer.js';
import { standalone } from '../platform.js';
import { enableWebGpuHelp } from '../webgpuHelp.js';
import { GATHER_TURN_WGSL, GATHER_WGSL } from '../webgpu/gather.js';

const RELEASE_SHARE = 0.65;
const gatherTurnFn = wgslFn(GATHER_TURN_WGSL);
const gatherFn = wgslFn(GATHER_WGSL, [gatherTurnFn]);
const DUST_COLOR = [0.66, 0.56, 0.44];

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

const splatVertex = (maxR2, alphaCut, antialiased) =>
    wgslFn(
        `
fn splatVertex(a: vec4f, b: vec4<u32>, vidx: u32, modelView: mat4x4f, proj: mat4x4f, viewport: vec2f, params: vec4f, revealIn: vec4f, vignetteIn: vec4f, soft: vec4f, build: vec4f, buildUp: vec4f, buildSide: vec4f, buildTimes: vec4f, scatter: vec4f, scatterDrift: vec4f, scatterDown: vec4f, scatterShape: vec4f, grade: vec4f, focus: mat4x4f, focusLook: vec4f, focusDust: vec4f, focusWind: vec4f, focusOutside: vec4f, fogColor: vec4f, fogRange: vec4f, gatherFrom: vec4f, gatherTo: vec4f, gatherProgress: vec4f, gatherCut: vec4f) -> mat4x4f {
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
  var center = a.xyz;
  var scatterFade = 1.0;
  if (scatterShape.y > 0.0) {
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
  }
  var inFocus = 1.0;
  var focusAlpha = 1.0;
  var driftSize = 1.0;
  var drifting = 0.0;
  if (focusDust.w > 0.0) {
    let reach = length((focus * vec4f(a.xyz, 1.0)).xyz);
    let featherEdge = 1.0 + max(focusLook.x, 1e-4);
    inFocus = (1.0 - smoothstep(1.0, featherEdge, reach)) * (1.0 - focusOutside.y);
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
  }
  let pulled = gather(center, gatherFrom, gatherTo, gatherProgress);
  center = pulled.xyz;
  let gatherSize = mix(1.0, gatherTo.w, pulled.w);
  focusAlpha *= mix(1.0, 1.0 - smoothstep(1.0, GATHER_CROP, distance(a.xyz, gatherFrom.xyz) / gatherFrom.w), pulled.w);
  if (dot(a.xyz, gatherCut.xyz) < gatherCut.w) { focusAlpha *= 1.0 - pulled.w; }
  if (focusAlpha <= 0.0) { return culled; }
  let vp = (modelView * vec4f(center, 1.0)).xyz;
  let depth = -vp.z;
  if (depth < near) { return culled; }
  var col = unpack4x8unorm(bitcast<u32>(a.w));
  let jitter = fract(sin(dot(a.xyz, vec3f(12.9898, 78.233, 37.719))) * 43758.5453);
  let toReveal = distance(a.xyz, revealIn.xyz) + jitter * soft.x;
  if (toReveal > revealIn.w) { return culled; }
  var appear = 1.0;
  if (buildTimes.z > 0.5) {
    let d = a.xyz - build.xyz;
    let up = dot(d, buildUp.xyz);
    let across = d - buildUp.xyz * up;
    let along = dot(across, buildSide.xyz) / buildSide.w;
    let order = clamp(0.85 * clamp(0.5 + 0.5 * along, 0.0, 1.0) + 0.15 * clamp(up / buildUp.w, 0.0, 1.0), 0.0, 1.0);
    let landS = mix(buildTimes.x, buildTimes.y, order);
    appear = smoothstep(landS - 0.1, landS + 0.4, build.w);
    if (appear <= 0.0) { return culled; }
  }
  let grow = clamp((revealIn.w - toReveal) / max(soft.x, 1e-4), 0.0, 1.0) * appear * scatterFade;
  let toVignette = distance(a.xyz, vignetteIn.xyz) + (jitter - 0.5) * soft.y;
  col.a *= grow * (1.0 - smoothstep(vignetteIn.w, vignetteIn.w + max(soft.y, 1e-4), toVignette));
  col.a *= focusAlpha;
  if (soft.w > 0.0) { col.a *= smoothstep(soft.z, soft.z + soft.w, length(vp) + (jitter - 0.5) * soft.w); }
  if (col.a < ALPHA_CUT) { return culled; }
  let c0 = unpack2x16float(b.x);
  let c1 = unpack2x16float(b.y);
  let c2 = unpack2x16float(b.z);
  let scale = bitcast<f32>(b.w) * grow * grow * driftSize * driftSize * gatherSize * gatherSize;
  var S = mat3x3f(c0.x, c0.y, c1.x, c0.y, c1.y, c2.x, c1.x, c2.x, c2.y);
  if (gatherProgress.z != 0.0 && pulled.w > 0.0) {
    let R = mat3x3f(gatherTurn(vec3f(1.0, 0.0, 0.0), gatherProgress, pulled.w), gatherTurn(vec3f(0.0, 1.0, 0.0), gatherProgress, pulled.w), gatherTurn(vec3f(0.0, 0.0, 1.0), gatherProgress, pulled.w));
    S = R * S * transpose(R);
  }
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
  if (${antialiased}) {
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
  let linear = select(pow((col.rgb + 0.055) / 1.055, vec3f(2.4)), col.rgb / 12.92, col.rgb <= vec3f(0.04045)) * grade.rgb * grade.w;
  let dusty = focusDust.rgb * (0.7 + 0.6 * sqrt(dot(linear, vec3f(0.2126, 0.7152, 0.0722))));
  let fogged = select(0.0, clamp((length(vp) - fogRange.x) / max(fogRange.y - fogRange.x, 1e-4), 0.0, 1.0), fogColor.w > 0.5);
  let dustiness = max((1.0 - inFocus) * focusOutside.x, drifting);
  let shown = mix(mix(linear, dusty, dustiness), fogColor.rgb, fogged);
  let pos = vec4f(clip.xy + off * pxToClip, clamp(clip.z, 0.0, clip.w), clip.w);
  return mat4x4f(pos, vec4f(corner * r, 0.0, 0.0), vec4f(shown, col.a), vec4f(0.0));
}`,
        [gatherFn, gatherTurnFn],
    );

const splatFragment = (maxR2, alphaCut) =>
    wgslFn(`
fn splatFragment(q: vec2f, color: vec4f) -> vec4f {
  let kc = exp(-0.5 * ${maxR2.toFixed(6)});
  let a = color.a * (exp(-0.5 * dot(q, q)) - kc) / (1.0 - kc);
  if (a < ${alphaCut.toFixed(8)}) { discard; }
  return vec4f(color.rgb * a, a);
}`);

function borrowedAttribute(three, attribute, gpuBuffer) {
    three.backend.get(attribute).buffer = gpuBuffer;
    return attribute;
}

export class GaussianSplats extends Mesh {
    isGaussianSplats = true;
    scene = null;
    splatRenderer = null;
    pick = null;
    #three;
    #storageBindings = [];
    #options;
    #ply = null;
    #invModel = mat4();
    #eyeWorld = mat4();
    #views = [];
    #size = new Vector2();
    #viewport = uniform(new Vector2(1, 1));
    #params = uniform(new Vector3(0.05, 0.04, 1024));
    #revealIn = uniform(new Vector4(0, 0, 0, 1e9));
    #vignetteIn = uniform(new Vector4(0, 0, 0, 1e9));
    #soft = uniform(new Vector4(0, 0, 0, 0));
    #build = uniform(new Vector4());
    #buildUp = uniform(new Vector4(0, 1, 0, 1));
    #buildSide = uniform(new Vector4(1, 0, 0, 1));
    #buildTimes = uniform(new Vector4());
    #scatter = uniform(new Vector4());
    #scatterDrift = uniform(new Vector4());
    #scatterDown = uniform(new Vector4(0, -1, 0, 1));
    #scatterShape = uniform(new Vector4());
    #grade = uniform(new Vector4(1, 1, 1, 1));
    #focus = uniform(new Matrix4());
    #focusLook = uniform(new Vector4());
    #focusDust = uniform(new Vector4());
    #focusWind = uniform(new Vector4());
    #focusOutside = uniform(new Vector4(1, 0, 0, 0));
    #dustColor = new Color();
    #fogColor = uniform(new Vector4());
    #fogRange = uniform(new Vector4());
    #fogLinear = new Color();
    #gatherFrom = uniform(new Vector4(0, 0, 0, 1));
    #gatherTo = uniform(new Vector4(0, 0, 0, 1));
    #gatherProgress = uniform(new Vector4());
    #gatherCut = uniform(new Vector4(0, 0, 0, -1));
    #gatherFrame = new Float32Array(12);
    #splatA = null;
    reveal = null;
    vignette = null;
    nearFade = null;
    materialize = null;
    disperse = null;
    grade = null;
    glow = 1;
    focus = null;
    fog = null;
    gather = null;
    #lastFrame = -1;

    constructor(renderer, options = {}) {
        super(new BufferGeometry(), new NodeMaterial());
        if (!renderer.backend?.isWebGPUBackend) throw new Error('GaussianSplats needs a WebGPURenderer running on WebGPU; create it with createWebGPURenderer().');
        if (renderer.logarithmicDepthBuffer) throw new Error('GaussianSplats does not support logarithmicDepthBuffer.');
        this.#three = renderer;
        this.#options = { ...DEFAULTS, ...options };
        this.rotation.set(0, 0, Math.PI);
        this.frustumCulled = false;
        this.visible = false;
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
        const three = this.#three;
        const isPly = isPlyName(source instanceof Blob ? source.name : source);
        if (isPly) this.#ply = await openPly(source);
        const renderer = new SplatRenderer(three.backend.device, {
            capacity: Math.max(o.capacity, this.#ply?.count ?? 0),
            maxDraw: Math.max(this.#ply?.count ?? 0, Math.ceil(Math.max(o.budget, o.maxBudget ?? 0) * 1.5)),
            sortBits: o.sortBits,
            tieBreak: o.tieBreak,
            f16: o.f16,
            maxSigma: o.maxSigma,
            minOpacity: o.minOpacity,
            sortSkip: o.sortSkip,
        });
        await renderer.init([], false);
        const sceneOptions = { budget: o.budget, lodBase: o.lodBase, lodMult: o.lodMult, gazePenalty: o.gazePenalty, finestLod: o.finestLod };
        this.scene = this.#ply ? await SplatScene.loadPly(this.#ply, renderer, sceneOptions, o.onProgress) : await SplatScene.load(source, renderer, sceneOptions);
        this.splatRenderer = renderer;
        this.#buildMesh(renderer);
        this.visible = true;
        return this;
    }

    #buildMesh(renderer) {
        const three = this.#three;
        const order = storage(borrowedAttribute(three, new StorageBufferAttribute(new Uint32Array(4), 1), renderer.order), 'uint', renderer.maxDraw).toReadOnly();
        const splatA = (this.#splatA = storage(borrowedAttribute(three, new StorageBufferAttribute(new Float32Array(4), 4), renderer.splatA), 'vec4', renderer.capacity).toReadOnly());
        const splatB = storage(borrowedAttribute(three, new StorageBufferAttribute(new Uint32Array(4), 4), renderer.splatB), 'uvec4', renderer.capacity).toReadOnly();
        const geometry = new BufferGeometry();
        geometry.setIndex(borrowedAttribute(three, new BufferAttribute(new Uint32Array(6), 1), renderer.indexBuffer));
        geometry.setAttribute('position', new BufferAttribute(new Float32Array(3), 3));
        const indirect = borrowedAttribute(three, new IndirectStorageBufferAttribute(new Uint32Array(8), 1), renderer.drawArgs);
        this.#storageBindings = [order.value, splatA.value, splatB.value, indirect];
        geometry.setIndirect(
            indirect,
            Array.from({ length: renderer.drawBatches }, (_, k) => 32 + 20 * k),
        );
        const maxR2 = renderer.maxSigma * renderer.maxSigma;
        const id = order.element(vertexIndex.shiftRight(2));
        const packed = splatVertex(
            maxR2,
            renderer.alphaCut,
            this.scene.antialiased,
        )({
            a: splatA.element(id),
            b: splatB.element(id),
            vidx: vertexIndex,
            modelView: modelViewMatrix,
            proj: cameraProjectionMatrix,
            viewport: this.#viewport,
            params: vec4(this.#params, 0),
            revealIn: this.#revealIn,
            vignetteIn: this.#vignetteIn,
            soft: this.#soft,
            build: this.#build,
            buildUp: this.#buildUp,
            buildSide: this.#buildSide,
            buildTimes: this.#buildTimes,
            scatter: this.#scatter,
            scatterDrift: this.#scatterDrift,
            scatterDown: this.#scatterDown,
            scatterShape: this.#scatterShape,
            grade: this.#grade,
            focus: this.#focus,
            focusLook: this.#focusLook,
            focusDust: this.#focusDust,
            focusWind: this.#focusWind,
            focusOutside: this.#focusOutside,
            fogColor: this.#fogColor,
            fogRange: this.#fogRange,
            gatherFrom: this.#gatherFrom,
            gatherTo: this.#gatherTo,
            gatherProgress: this.#gatherProgress,
            gatherCut: this.#gatherCut,
        });
        const material = new NodeMaterial();
        material.vertexNode = packed.element(0);
        material.fragmentNode = splatFragment(maxR2, renderer.alphaCut)({ q: varying(packed.element(1).xy), color: varying(packed.element(2)) });
        material.transparent = true;
        material.fog = false;
        material.depthWrite = false;
        material.depthTest = true;
        material.blending = CustomBlending;
        material.blendSrc = OneFactor;
        material.blendDst = OneMinusSrcAlphaFactor;
        material.blendSrcAlpha = OneFactor;
        material.blendDstAlpha = OneMinusSrcAlphaFactor;
        this.geometry.dispose();
        this.geometry = geometry;
        this.material.dispose();
        this.material = material;
    }

    get ready() {
        return !!this.scene?.pinnedLoaded && this.splatRenderer.pendingDecodes.length === 0;
    }

    prepare(camera) {
        if (this.scene && !this.ready) this.onBeforeRender(this.#three, null, camera);
    }

    get gatherSource() {
        return this.ready ? { splatA: this.#splatA, ranges: this.scene.pinnedRanges, matrixWorld: this.matrixWorld } : null;
    }

    onBeforeRender(three, scene, camera) {
        const renderer = this.splatRenderer;
        if (!renderer) return;
        const frame = three.info.calls;
        if (frame === this.#lastFrame) return;
        this.#lastFrame = frame;
        const cameras = three.xr.isPresenting ? three.xr.getCamera().cameras : [camera];
        const views = this.#views;
        views.length = cameras.length;
        for (let i = 0; i < cameras.length; i++) {
            const c = cameras[i];
            const v = (views[i] ??= { viewport: [0, 0, 1, 1] });
            v.view = c.matrixWorldInverse.elements;
            v.proj = c.projectionMatrix.elements;
        }
        if (three.xr.isPresenting) this.#size.set(cameras[0].viewport.z, cameras[0].viewport.w);
        else three.getDrawingBufferSize(this.#size);
        this.#viewport.value.copy(this.#size);
        const near = three.xr.isPresenting ? three.xr.getCamera().near : camera.near;
        this.#params.value.set(near, this.#options.minPixel ** 2, Math.min(1024, this.#size.x, this.#size.y));
        this.updateWorldMatrix(true, false);
        const model = this.matrixWorld.elements;
        invert(this.#invModel, model);
        let x = 0,
            y = 0,
            z = 0;
        for (const v of views) {
            invert(this.#eyeWorld, v.view);
            x += this.#eyeWorld[12] / views.length;
            y += this.#eyeWorld[13] / views.length;
            z += this.#eyeWorld[14] / views.length;
        }
        this.#updateEffects();
        const view = views[0].view;
        this.scene.update(this.#lodEye(transformPoint(this.#invModel, [x, y, z])), transformDir(this.#invModel, [-view[2], -view[6], -view[10]]), performance.now());
        renderer.render({ views, model, near, antialiased: this.scene.antialiased, minTrace: this.#options.minPixel ** 2, pick: this.pick, computeOnly: true, gather: this.gather ? this.#gatherFrame : null });
    }

    #updateEffects() {
        const invModel = this.#invModel;
        const worldScale = this.matrixWorld.getMaxScaleOnAxis();
        const reveal = this.#revealIn.value;
        const vignette = this.#vignetteIn.value;
        const soft = this.#soft.value;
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
        this.#buildTimes.value.z = m ? 1 : 0;
        if (m) {
            const c = transformPoint(invModel, m.origin.toArray());
            const up = transformDir(invModel, [0, 1, 0]);
            const side = transformDir(invModel, m.toward?.toArray() ?? [1, 0, 0]);
            const upLength = Math.hypot(...up);
            const sideLength = Math.hypot(...side);
            this.#build.value.set(c[0], c[1], c[2], m.timeS);
            this.#buildUp.value.set(up[0] / upLength, up[1] / upLength, up[2] / upLength, m.height / worldScale);
            this.#buildSide.value.set(side[0] / sideLength, side[1] / sideLength, side[2] / sideLength, m.radius / worldScale);
            this.#buildTimes.value.set(m.startS, m.endS, 1, 0);
        }
        const sc = this.disperse;
        this.#scatterShape.value.y = sc ? sc.durationS * RELEASE_SHARE : 0;
        if (sc) {
            const c = transformPoint(invModel, sc.origin.toArray());
            const drift = transformDir(invModel, (sc.wind ?? new Vector3()).toArray());
            const down = transformDir(invModel, [0, -1, 0]);
            const downLength = Math.hypot(...down);
            this.#scatter.value.set(c[0], c[1], c[2], sc.progress * sc.durationS);
            this.#scatterDrift.value.set(drift[0], drift[1], drift[2], (sc.gravity ?? 0) / worldScale);
            this.#scatterDown.value.set(down[0] / downLength, down[1] / downLength, down[2] / downLength, sc.durationS * (1 - RELEASE_SHARE));
            this.#scatterShape.value.set(0, sc.durationS * RELEASE_SHARE, sc.radius / worldScale, sc.mode === 'wind' ? 1 : 0);
        }
        const f = this.focus;
        this.#focusDust.value.w = f ? (f.amount ?? 1) : 0;
        if (f) {
            const dust = this.#dustColor.setRGB(...(f.dustColor ?? DUST_COLOR), SRGBColorSpace);
            this.#focus.value.copy(f.matrix).invert().multiply(this.matrixWorld);
            this.#focusLook.value.set(f.feather ?? 0.15, f.outsideOpacity ?? 0.1, f.driftShare ?? 0.08, f.driftOpacity ?? 0.5);
            this.#focusDust.value.set(dust.r, dust.g, dust.b, f.amount ?? 1);
            const wind = transformDir(invModel, f.windMps ?? [0, 0, 0]);
            this.#focusWind.value.set(wind[0], wind[1], wind[2], performance.now() / 1000);
            this.#focusOutside.value.set(f.outsideDust ?? 1, f.everywhere ?? 0, 0, 0);
        }
        this.#updateGather(invModel, worldScale);
        const fog = this.fog;
        this.#fogColor.value.w = fog ? 1 : 0;
        if (fog) {
            const color = this.#fogLinear.setRGB(...fog.color, SRGBColorSpace);
            this.#fogColor.value.set(color.r, color.g, color.b, 1);
            this.#fogRange.value.set(fog.nearM / worldScale, fog.farM / worldScale, 0, 0);
        }
        const g = this.grade;
        this.#grade.value.set(g?.tint?.[0] ?? 1, g?.tint?.[1] ?? 1, g?.tint?.[2] ?? 1, (g?.exposure ?? 1) * this.glow);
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

    #updateGather(invModel, worldScale) {
        const g = this.gather;
        this.#gatherProgress.value.set(g ? g.progress : 0, g?.spread ?? 1.5, 0, 0);
        if (!g) return;
        if (g.turnRad) {
            const axis = transformDir(invModel, g.turnAxis.toArray());
            this.#gatherProgress.value.z = g.turnRad;
            this.#gatherProgress.value.w = Math.atan2(axis[2], axis[0]);
        }
        const from = transformPoint(invModel, g.from.toArray());
        const to = transformPoint(invModel, g.to.toArray());
        this.#gatherFrom.value.set(from[0], from[1], from[2], g.radiusM / worldScale);
        this.#gatherTo.value.set(to[0], to[1], to[2], g.scale);
        if (g.cut) {
            const point = transformPoint(invModel, g.cut.point.toArray());
            const [nx, ny, nz] = transformDir(invModel, g.cut.normal.toArray());
            const length = Math.hypot(nx, ny, nz);
            this.#gatherCut.value.set(nx / length, ny / length, nz / length, (nx * point[0] + ny * point[1] + nz * point[2]) / length);
        } else this.#gatherCut.value.set(0, 0, 0, -1);
        this.#gatherFrame.set([...this.#gatherFrom.value.toArray(), ...this.#gatherTo.value.toArray(), ...this.#gatherProgress.value.toArray()]);
    }

    #lodEye(eye) {
        const g = this.gather;
        if (!g || g.progress < 0.5) return eye;
        const from = this.#gatherFrom.value;
        const to = this.#gatherTo.value;
        return [0, 1, 2].map((i) => from.getComponent(i) + (eye[i] - to.getComponent(i)) / to.w);
    }

    async hitTest(ray, maxDistance = 300) {
        if (!this.splatRenderer) return null;
        const o = ray.origin,
            d = ray.direction;
        const h = Math.hypot(d.x, d.z);
        if (h < 0.02) return null;
        const pick = { start: [o.x, o.y, o.z], dir: [d.x / h, d.z / h], slope: d.y / h, curve: 0, maxU: maxDistance * h };
        const u = await this.splatRenderer.hitTest(pick);
        return u === null ? null : new Vector3(o.x + pick.dir[0] * u, o.y + pick.slope * u, o.z + pick.dir[1] * u);
    }

    dispose() {
        if (this.#ply) closePly(this.#ply);
        this.#ply = null;
        this.geometry.dispose();
        this.material.dispose();
        // The splat renderer owns the GPU buffers. Three separately tracks the
        // storage attributes wrapping them and releases its bindings on dispose.
        for (const attribute of this.#storageBindings) attribute.dispose();
        this.#storageBindings = [];
        this.splatRenderer?.destroy();
        this.splatRenderer = null;
        this.scene = null;
    }
}
