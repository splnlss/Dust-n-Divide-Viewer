import {
    Audio,
    AudioListener,
    BoxGeometry,
    CircleGeometry,
    Color,
    DoubleSide,
    EdgesGeometry,
    Group,
    LineBasicMaterial,
    LineSegments,
    Matrix4,
    Mesh,
    MeshBasicMaterial,
    MeshStandardMaterial,
    Plane,
    PlaneGeometry,
    PositionalAudio,
    Quaternion,
    Raycaster,
    RingGeometry,
    Sphere,
    SphereGeometry,
    Sprite,
    SpriteNodeMaterial,
    SRGBColorSpace,
    TextureLoader,
    Vector3,
    VideoTexture,
} from 'three/webgpu';
import { cameraFar, float, positionView } from 'three/tsl';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { GaussianSplats } from '../three/GaussianSplats.js';
import { Tileset } from '../three/Tileset.js';
import { TITLE_ASPECT, TITLE_HEIGHT_EM, labelSprite, labelTexture, placeholderTexture, posterTextTexture, titleTextTexture } from './labels.js';
import { DustSmudge } from '../three/DustSmudge.js';
import { VideoFrames } from '../three/VideoFrames.js';
import { VideoRelief } from '../three/VideoRelief.js';
import { PointFigures } from '../three/PointFigures.js';
import { Sprinklers } from '../three/Sprinklers.js';
import { FieldGround } from '../three/fieldGround.js';
import { FocusZone } from '../three/focusZone.js';
import { Mirrors, hasMirrorGlass } from '../three/mirrors.js';
import { makeUnlit } from '../three/unlit.js';
import { growthGone } from '../three/growth.js';
import { FlightPath } from '../transitions/moves.js';
import { BoxParticles } from '../transitions/BoxParticles.js';
import { tileLargeMeshes } from '../three/tiledMesh.js';
import { LineReveal } from '../transitions/LineReveal.js';
import { ScreenFade } from '../transitions/ScreenFade.js';
import { makeWater } from '../three/waterSurface.js';
import { WATERLINE_REACHES } from '../three/waterline.js';
import { RiverStrip, riverOffset } from '../three/RiverStrip.js';

const notDrawnYet = new Set(['Light', 'WalkableSurface']);
const DARK_SHADE = new Color(0x15110d);
const LIGHT_SHADE = new Color(0x5e5144);
const GLASS_NAME = /glass|window|windshield|windscreen/i;
const RING_LINE_M = 0.04;
const RING_LIFT_M = 0.01;
const TURNTABLE_VELOCITY_SMOOTH_S = 0.06;
const TURNTABLE_HELD_STILL_S = 0.08;
const TURNTABLE_STOP_RAD_PER_S = 0.005;
const TURNTABLE_GRAB_DEG = 3;
const TURNTABLE_AXIS = new Vector3(0, 1, 0);
const RIVER_STOP_M_PER_S_SHARE = 0.002;
const RIVER_SETTLED_SHARE = 0.0005;
const RIVER_UNFOLDING_FROM_SCALE = 0.25;
const RIVER_UNFOLDED_AT_SCALE = 0.75;
const RIVER_GRAB_SHARE = 0.25;
const RIVER_NEAR_LEADS = 1.5;
const RIVER_DUST_HOVER_WIDTHS = 0.6;
const SOUND_DRIFT_S = 0.15;
const AUDIO_REF_DISTANCE_M = 1.5;
const POOL_PER_BUDGET = 2;
const FIGURE_LOAD_RETRY_MS = 3000;
const FIGURE_LOOKS_FROM_HOST = ['reveal', 'vignette', 'nearFade', 'grade', 'glow', 'dim', 'fog', 'gather'];
const withSceneWind = (windMps, ctx) => windMps.map((mps, i) => mps + ctx.windMps[i]);
const DRAWN_EFFECTS = ['emerge', 'sunrise', 'rivers', 'snowcover', 'sculpt', 'reveal', 'dissolve', 'fade', 'vignette', 'disperse', 'grade', 'overlay', 'screen', 'draw', 'focus', 'nearfade', 'waterline', 'grow', 'sway', 'brush'];

// Move only a loaded payload between actor roots. The actor transforms,
// authored children, rules and callbacks continue to belong to their World.
function borrowObject(node, source, field, restore = () => {}) {
    const object = source[field];
    if (!object) return;
    const parent = object.parent;
    node.object.add(object);
    node[field] = object;
    node.loading = Promise.resolve();
    return () => {
        restore();
        parent.add(object);
        node[field] = null;
        node.loading = null;
    };
}

// DOM media listeners and MediaElementAudioSourceNode belong to the actor
// that created the element. Move them together so events reach the live World.
function lendMediaActor(source, next, elements, captureFlags) {
    const root = source.object, ctx = source.ctx;
    const positions = elements.filter(Boolean).map(element => [element,element.currentTime]);
    const restoreFlags = captureFlags();
    for (const [element,time] of positions) {
        element.pause();
        if (time) element.currentTime = 0;
    }
    next.screen?.removeFromParent();
    source.object = next.object;
    source.ctx = next.ctx;
    for (const part of [source.screen, source.sound]) if (part) next.object.add(part);
    return () => {
        for (const [element,time] of positions) {
            element.pause();
            if (element.currentTime !== time) element.currentTime = time;
        }
        source.object = root;
        source.ctx = ctx;
        for (const part of [source.screen, source.sound]) if (part) root.add(part);
        if (next.screen) next.object.add(next.screen);
        restoreFlags();
    };
}

class NodeBase {
    disposed = false;

    constructor(def, ctx) {
        this.def = def;
        this.ctx = ctx;
        this.props = def.props ?? {};
        this.object = new Group();
        this.object.name = def.id;
    }

    dispose() {
        this.disposed = true;
        this.object.traverse((o) => {
            o.geometry?.dispose();
            o.material?.map?.dispose();
            o.material?.dispose();
        });
    }
}

class SplatNode extends NodeBase {
    splats = null;
    #loadId = 0;

    constructor(def, ctx) {
        super(def, ctx);
        this.budget = this.props.budget ?? null;
        this.finestLod = this.props.finestLod ?? 0;
    }

    get maxBudget() {
        return this.props.maxBudget ?? Math.max(this.ctx.options.budget, this.ctx.options.xrBudget, this.props.budget ?? 0);
    }

    get hasLoanableAsset() { return !!this.splats; }

    borrowAsset(source) {
        if (!source.splats) return;
        const splats = source.splats;
        const state = {};
        for (const key of ['reveal','vignette','nearFade','materialize','disperse','grade','glow','dim','focus','fog','gather','waterlines','growth','wetting','sway','brush','budget','finestLod']) {
            state[key] = splats[key];
        }
        for (const field of ['reveal','vignette','nearFade','materialize','disperse','grade','focus','fog','gather','waterlines','growth','wetting','sway']) splats[field] = null;
        splats.glow = 1;
        splats.brush = 0;
        const release = borrowObject(this, source, 'splats', () => Object.assign(splats, state));
        this.borrowed = true;
        this.apply();
        return () => { this.borrowed = false; release(); };
    }

    async load() {
        const loadId = ++this.#loadId;
        const splats = new GaussianSplats(this.ctx.renderer, { budget: this.#budget(), maxBudget: this.maxBudget, capacity: this.maxBudget * POOL_PER_BUDGET, finestLod: this.finestLod });
        try {
            await splats.load(this.ctx.assetUrl(this.props.src));
        } catch (err) {
            splats.dispose();
            throw err;
        }
        if (this.disposed || loadId !== this.#loadId) return splats.dispose();
        splats.rotation.set(0, 0, 0);
        this.object.add(splats);
        this.splats = splats;
    }

    set(props) {
        if ('budget' in props) this.budget = props.budget;
        if ('finestLod' in props) this.finestLod = props.finestLod;
        this.apply();
    }

    apply() {
        if (!this.splats) return;
        this.splats.budget = this.#budget();
        this.splats.finestLod = this.finestLod;
    }

    prepare(camera) {
        this.splats?.prepare(camera);
    }

    unload() {
        if (this.borrowed) return;
        this.#loadId++;
        this.splats?.removeFromParent();
        this.splats?.dispose();
        this.splats = null;
        this.loading = null;
    }

    #budget() {
        return Math.min(this.maxBudget, this.budget ?? (this.ctx.xr() ? this.ctx.options.xrBudget : this.ctx.options.budget));
    }

    boundingSphere() {
        if (!this.splats) return null;
        const s = this.splats.scene;
        const scale = this.splats.matrixWorld.getMaxScaleOnAxis();
        return new Sphere(this.splats.localToWorld(new Vector3(...s.center)), s.radius * scale);
    }

    dispose() {
        super.dispose();
        this.splats?.dispose();
        this.splats = null;
    }
}

function growthAmount({ water, growS: [fromS, toS] = [0, 1] }, uniforms, nodeById) {
    const { timeS, grown } = nodeById(water)?.uniforms ?? {};
    return uniforms?.amount ?? grown ?? (timeS === undefined ? 1 : (timeS - fromS) / (toS - fromS));
}

class SprinklersNode extends NodeBase {
    sprinklers = null;
    unfolded = 1;

    constructor(def, ctx) {
        super(def, ctx);
        this.uniforms = { timeS: 0, ...this.props.uniforms };
    }

    async load() {
        const sprinklers = new Sprinklers(this.ctx.renderer, this.props);
        await sprinklers.load();
        if (this.disposed) return sprinklers.dispose();
        this.object.add(sprinklers);
        this.sprinklers = sprinklers;
    }

    render(nodeById, shown) {
        if (!this.sprinklers) return;
        this.sprinklers.visible = this.unfolded >= 1 && !(this.ctx.dioramaShare > 0);
        if (this.sprinklers.visible && shown(this)) this.sprinklers.play(this.uniforms.timeS, this.ctx.windMps);
    }

    dispose() {
        super.dispose();
        this.sprinklers?.removeFromParent();
        this.sprinklers?.dispose();
        this.sprinklers = null;
    }
}

class PointSequenceNode extends NodeBase {
    figures = null;
    #loading = null;
    #retryAtMs = 0;
    #lastMs = performance.now();

    render(nodeById, shown) {
        const nowMs = performance.now();
        const dtS = Math.min((nowMs - this.#lastMs) / 1000, 0.1);
        this.#lastMs = nowMs;
        const host = this.props.on ? nodeById(this.props.on) : null;
        const hostSplats = host?.splats ?? null;
        const wanted = shown(this) && (!this.props.on || (!!hostSplats && shown(host)));
        if (wanted && !this.figures && !this.#loading && nowMs >= this.#retryAtMs) this.#load();
        const figures = this.figures;
        if (!figures) return;
        const parent = host?.object ?? this.object;
        if (figures.parent !== parent) parent.add(figures);
        figures.visible = wanted && (!hostSplats || hostSplats.visible);
        if (hostSplats) for (const look of FIGURE_LOOKS_FROM_HOST) figures[look] = hostSplats[look];
        if (figures.visible) figures.step(this.props.playing === false ? 0 : dtS * (this.props.speed ?? 1), this.ctx.windMps);
    }

    #load() {
        const p = this.props;
        const figures = new PointFigures(this.ctx.renderer);
        figures.rotation.set(0, 0, 0);
        this.#loading = figures
            .loadFigures({ loops: (p.loops ?? []).map((src) => this.ctx.assetUrl(src)), paths: p.paths ? this.ctx.assetUrl(p.paths) : null, clips: p.clips ? this.ctx.assetUrl(p.clips) : '', placements: p.placements ? this.ctx.assetUrl(p.placements) : null, unitM: p.unitM ?? 1 })
            .then(() => {
                if (this.disposed) return figures.dispose();
                this.figures = figures;
            })
            .catch((err) => {
                figures.dispose();
                if (this.disposed) return;
                console.warn(`Could not load ${this.def.id}, retrying:`, err);
                this.#retryAtMs = performance.now() + FIGURE_LOAD_RETRY_MS;
            })
            .finally(() => (this.#loading = null));
    }

    dispose() {
        super.dispose();
        this.figures?.removeFromParent();
        this.figures?.dispose();
        this.figures = null;
    }
}

class TilesetNode extends NodeBase {
    tileset = null;

    get hasLoanableAsset() { return !!this.tileset; }

    borrowAsset(source) {
        if (!source.tileset) return;
        const tileset = new Tileset(this.ctx.renderer, { errorTarget:this.#errorTarget() });
        const release = tileset.borrowStream(source.tileset);
        tileset.setSky(this.ctx.sky);
        tileset.unitFrame = this.object.parent;
        this.object.add(tileset);
        this.tileset = tileset;
        this.loading = Promise.resolve();
        return () => {
            release();
            tileset.removeFromParent();
            tileset.dispose();
            this.tileset = this.loading = null;
        };
    }

    async load() {
        const tileset = new Tileset(this.ctx.renderer, { errorTarget: this.#errorTarget() });
        try {
            await tileset.load(this.ctx.assetUrl(this.props.src));
        } catch (err) {
            tileset.dispose();
            throw err;
        }
        if (this.disposed) return tileset.dispose();
        tileset.setSky(this.ctx.sky);
        tileset.unitFrame = this.object.parent;
        this.object.add(tileset);
        this.tileset = tileset;
    }

    apply() {
        if (this.tileset) this.tileset.errorTarget = this.#errorTarget();
    }

    #errorTarget() {
        return this.props.errorTarget ?? (this.ctx.xr() ? this.ctx.options.xrTileErrorTarget : this.ctx.options.tileErrorTarget);
    }

    update(camera) {
        this.tileset?.update(camera);
    }

    boundingSphere() {
        return this.tileset?.boundingSphere() ?? null;
    }

    dispose() {
        super.dispose();
        this.tileset?.dispose();
        this.tileset = null;
    }
}

class HotspotNode extends NodeBase {
    label = null;
    labelAspect = 1;
    #cameraWorld = new Vector3();
    #labelWorld = new Vector3();

    constructor(def, ctx) {
        super(def, ctx);
        const radiusM = this.props.radiusM ?? 0.3;
        const material = new MeshBasicMaterial({ color: this.ctx.options.linkColor, transparent: true, opacity: 0.85 });
        material.visible = (this.props.look ?? 'orb') !== 'none';
        this.target = new Mesh(new SphereGeometry(radiusM, 32, 16), material);
        this.target.userData.node = this;
        this.object.add(this.target);
        if (this.props.label) {
            this.label = labelSprite(this.props.label, 1);
            this.labelAspect = this.label.scale.x;
            this.object.add(this.label);
        }
    }

    update(camera) {
        if (!this.label) return;
        const { linkLabelHeight, linkLabelMinDeg } = this.ctx.options;
        const distanceM = this.#cameraWorld.setFromMatrixPosition(camera.matrixWorld).distanceTo(this.object.getWorldPosition(this.#labelWorld));
        const scale = this.object.matrixWorld.getMaxScaleOnAxis();
        const localHeight = Math.max(linkLabelHeight, (2 * distanceM * Math.tan((linkLabelMinDeg * Math.PI) / 360)) / scale);
        this.label.scale.set(localHeight * this.labelAspect, localHeight, 1);
        this.label.position.y = (this.props.radiusM ?? 0.3) + localHeight;
    }

    hover(on) {
        this.target.material.color.set(on ? this.ctx.options.linkHoverColor : this.ctx.options.linkColor);
        this.target.scale.setScalar(on ? 1.15 : 1);
    }
}

class AnnotationNode extends NodeBase {
    constructor(def, ctx) {
        super(def, ctx);
        const onCamera = this.props.placement === 'camera';
        this.labels = this.props.style === 'dust' ? this.#dust(onCamera) : this.props.style === 'poster' ? [this.#poster(onCamera)] : [this.#label(onCamera)];
        this.object.add(...this.labels, ...(this.smudge ? [this.smudge] : []));
        this.parent = onCamera ? 'camera' : null;
        this.uniforms = { opacity: 1 };
    }

    #label(onCamera) {
        const { texture, aspect, heightEm } = labelTexture(this.props.text);
        const heightM = (this.props.fontSizeM ?? 0.08) * heightEm;
        const options = { map: texture, transparent: true, depthWrite: false, depthTest: !onCamera };
        const label = (this.props.billboard ?? true) ? new Sprite(new SpriteNodeMaterial(options)) : new Mesh(new PlaneGeometry(1, 1), new MeshBasicMaterial({ ...options, side: DoubleSide }));
        label.scale.set(heightM * aspect, heightM, 1);
        if (onCamera) label.renderOrder = 900;
        return label;
    }

    #poster(onCamera) {
        const { texture, aspect } = posterTextTexture(this.props.text, this.props.font);
        const widthM = this.props.widthM ?? 1;
        const text = new Mesh(new PlaneGeometry(widthM, widthM / aspect), new MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false, depthTest: !onCamera, side: DoubleSide }));
        text.renderOrder = onCamera ? 1002 : 1;
        return text;
    }

    #dust(onCamera) {
        const heightM = (this.props.fontSizeM ?? 0.08) * TITLE_HEIGHT_EM;
        this.smudge = new DustSmudge({ widthM: heightM * TITLE_ASPECT, heightM, depthTest: !onCamera });
        this.smudge.renderOrder = onCamera ? 1001 : 0;
        const text = new Mesh(new PlaneGeometry(heightM * TITLE_ASPECT, heightM), new MeshBasicMaterial({ map: titleTextTexture(this.props.text, this.props.font), transparent: true, depthWrite: false, depthTest: !onCamera, side: DoubleSide }));
        text.position.z = this.props.textOffsetM ?? heightM * 0.08;
        text.renderOrder = onCamera ? 1002 : 1;
        return [text];
    }

    render() {
        for (const label of this.labels) {
            label.material.opacity = this.uniforms.opacity;
            label.visible = this.uniforms.opacity > 0;
        }
        if (!this.smudge) return;
        this.smudge.opacity = this.uniforms.opacity;
        this.smudge.update(performance.now() / 1000);
    }
}

class EffectNode extends NodeBase {
    #center = new Vector3();

    constructor(def, ctx) {
        super(def, ctx);
        this.uniforms = structuredClone(this.props.uniforms ?? {});
        if (!DRAWN_EFFECTS.includes(this.props.effect)) ctx.warnOnce(`ShaderEffect "${this.props.effect}" is not drawn yet; its values still animate and fire ended`);
        if (this.props.effect === 'screen') {
            this.screen = new ScreenFade();
            this.object.add(this.screen);
            this.parent = 'camera';
        }
    }

    get hasLoanableAsset() { return this.texture !== undefined; }

    borrowAsset(source) {
        if (source.texture === undefined) return;
        this.textureSource = source;
        this.texture = source.texture;
        return () => { this.textureSource = this.texture = undefined; };
    }

    #overlayTexture() {
        if (this.textureSource) return (this.texture = this.textureSource.texture);
        if (this.texture !== undefined || !this.props.src) return this.texture ?? null;
        this.texture = null;
        new TextureLoader().load(this.ctx.assetUrl(this.props.src), (texture) => {
            if (this.disposed) return texture.dispose();
            texture.colorSpace = SRGBColorSpace;
            this.texture = texture;
        });
        return null;
    }

    dispose() {
        if (!this.textureSource) this.texture?.dispose();
        super.dispose();
    }

    render(nodeById) {
        const { effect, targets = [] } = this.props;
        const u = this.uniforms;
        const center = this.object.getWorldPosition(this.#center);
        const scale = this.object.matrixWorld.getMaxScaleOnAxis();
        if (this.screen) {
            this.screen.opacity = u.opacity ?? 0;
            this.screen.iris = u.iris ?? 0;
            if (u.color) this.screen.color = u.color;
        }
        for (const id of targets) {
            const target = nodeById(id);
            const tiles = target?.tileset;
            const splats = target?.splats;
            if (effect === 'emerge' && tiles) {
                tiles.shadow = { progress: u.progress ?? 1, featherM: (u.featherM ?? 8) * scale, restM: (u.restM ?? 6) * scale };
            } else if (effect === 'sunrise' && tiles) {
                tiles.shadow = { sunrise: true, progress: u.progress ?? 1, featherM: (u.featherM ?? 8) * scale, restM: (u.restM ?? 6) * scale, azimuthDeg: u.azimuthDeg ?? 0, startDeg: u.startDeg ?? -90 };
            } else if (effect === 'rivers' && tiles) {
                tiles.rivers = u.progress ?? 1;
            } else if (effect === 'snowcover' && tiles) {
                tiles.snow = u.cover ?? 0;
            } else if (effect === 'vignette' && tiles) {
                tiles.setEdgeFade({ center, radius: (u.radiusM ?? 1e6) * scale, feather: (u.featherM ?? 1) * scale });
            } else if (effect === 'sculpt' && tiles) {
                tiles.sculpt = u.progress ?? 1;
            } else if (effect === 'reveal' && tiles) {
                tiles.reveal = u.progress ?? 1;
                tiles.revealCenter.copy(center);
            } else if (effect === 'dissolve' && tiles) {
                tiles.dissolve = u.amount ?? 0;
                tiles.dissolveDurationS = this.props.durationS ?? 3;
                tiles.dissolveCenter.copy(center);
            } else if (effect === 'fade' && tiles) {
                tiles.opacity = u.opacity ?? 1;
            } else if (effect === 'reveal' && splats) {
                splats.reveal = (u.progress ?? 1) >= 1 || this.ctx.authoringBase ? null : { progress: u.progress ?? 1, center: center.clone() };
            } else if (effect === 'vignette' && splats) {
                splats.vignette = { center: center.clone(), radius: (u.radiusM ?? 1e6) * scale, feather: (u.featherM ?? 1) * scale };
            } else if (effect === 'focus' && splats) {
                const amount = (u.amount ?? 1) * (1 - (this.ctx.dioramaShare ?? 0));
                splats.focus = amount > 0 ? { matrix: this.object.matrixWorld, feather: u.feather, outsideOpacity: u.outsideOpacity, driftShare: u.driftShare, driftOpacity: u.driftOpacity, outsideDust: u.outsideDust, everywhere: u.everywhere, windMps: withSceneWind(u.windMps ?? [0, 0, 0], this.ctx), amount } : null;
            } else if (effect === 'focus' && target?.setFocus) {
                target.setFocus({ matrix: this.object.matrixWorld, feather: u.feather, outsideOpacity: u.outsideOpacity, outsideDust: u.outsideDust, everywhere: u.everywhere, amount: (u.amount ?? 1) * (1 - (this.ctx.dioramaShare ?? 0)) });
            } else if (effect === 'nearfade' && splats) {
                const fadeM = (u.fadeM ?? 0) * scale;
                splats.nearFade = fadeM > 0 && !(this.ctx.dioramaShare > 0) ? { clearM: (u.clearM ?? 0) * scale, fadeM } : null;
            } else if (effect === 'waterline' && splats) {
                splats.waterlines ??= new Map();
                splats.waterlines.set(this.def.id, { matrix: this.object.matrixWorld, depthM: u.depthM ?? 0.12 });
                if (splats.waterlines.size > WATERLINE_REACHES) this.ctx.warnOnce(`Only ${WATERLINE_REACHES} waterlines are drawn on ${id}`);
            } else if (effect === 'grow' && splats) {
                const sprinklers = this.props.water ? nodeById(this.props.water)?.sprinklers : null;
                const { stage = 1, variation = 0.14, arrives, leaves, spreadM = 50, soil = true } = this.props;
                splats.growth = this.ctx.authoringBase ? null : { matrix: this.object.matrixWorld, amount: growthAmount(this.props, u, nodeById), stage, variation, arrives, leaves, soil, spreadM: spreadM * scale };
                splats.wetting = sprinklers?.wetting ?? null;
                splats.gone = !!splats.growth && growthGone(splats.growth);
            } else if (effect === 'brush' && splats) {
                splats.brush = u.amount ?? 1;
            } else if (effect === 'sway' && splats) {
                const amount = u.amount ?? 1;
                splats.sway = amount > 0 ? { matrix: this.object.matrixWorld, windMps: withSceneWind(u.windMps ?? [0, 0, 0], this.ctx), leanPerM: u.leanPerM ?? 0.044, amount, leavesOnly: this.props.leavesOnly === false ? 0 : 1, timeS: performance.now() / 1000 } : null;
            } else if (effect === 'disperse' && splats) {
                const progress = u.progress ?? 0;
                const gravity = u.gravity ?? 9.8;
                splats.disperse = progress > 0 ? { origin: center.clone(), radius: (u.radiusM ?? 25) * scale, progress, durationS: this.props.durationS ?? 4, wind: new Vector3().fromArray(withSceneWind(u.windMps ?? [0, 0, 0], this.ctx)), gravity, mode: gravity > 0 ? 'crumble' : 'wind' } : null;
            } else if (effect === 'grade' && (tiles || splats)) {
                const tint = u.tint ?? [1, 1, 1];
                const exposure = u.exposure ?? 1;
                if (tiles) {
                    tiles.tint = tint;
                    tiles.exposure = exposure;
                }
                if (splats) splats.grade = { tint, exposure };
            } else if (effect === 'overlay' && tiles) {
                const [width, depth] = (this.props.sizeM ?? [100, 100]).map((m) => m * scale);
                tiles.setOverlay({ texture: this.#overlayTexture(), bounds: [center.x - width / 2, center.z - depth / 2, center.x + width / 2, center.z + depth / 2], opacity: this.texture ? (u.opacity ?? 1) : 0 });
            } else if (effect === 'draw' && target?.lines) {
                target.lines.progress = u.progress ?? 1;
            } else if (tiles || splats) {
                this.ctx.warnOnce(`ShaderEffect "${effect}" is not drawn on ${tiles ? 'tilesets' : 'splats'} yet`);
            }
        }
    }
}

class ParticlesNode extends NodeBase {
    playing = false;
    #into = null;
    #lastMs = performance.now();

    constructor(def, ctx) {
        super(def, ctx);
        this.playing = this.props.autoplay ?? false;
        this.uniforms = { opacity: 1 };
        if (!this.props.from) {
            const p = this.props;
            this.box = new BoxParticles(ctx.renderer, {
                count: p.count ?? 10000,
                sizeM: Array.isArray(p.sizeM) ? p.sizeM : [p.sizeM ?? 10, p.sizeM ?? 10, p.sizeM ?? 10],
                windMps: p.windMps ?? [0, -1, 0],
                turbulenceMps: p.turbulenceMps ?? 0.3,
                grainSizeM: p.grainSizeM ?? 0.02,
                streak: p.streak ?? [1, 1],
                color: p.color ?? [0.8, 0.7, 0.55],
                radiusM: p.radiusM ?? 0,
                soft: p.soft ?? false,
            });
            this.object.add(this.box);
        }
    }

    dispose() {
        if (this.box) {
            this.box.removeFromParent();
            this.box.dispose();
        }
        super.dispose();
    }

    play() {
        this.playing = true;
        this.box?.restart();
    }

    stop() {
        this.playing = false;
    }

    render(nodeById, shown) {
        const nowMs = performance.now();
        const dtS = Math.min((nowMs - this.#lastMs) / 1000, 0.1);
        this.#lastMs = nowMs;
        if (this.box) {
            this.box.visible = this.playing && this.uniforms.opacity > 0;
            this.box.opacity = this.uniforms.opacity;
            this.box.set({ windMps: withSceneWind(this.props.windMps ?? [0, -1, 0], this.ctx) });
            if (shown(this)) this.box.step(dtS);
            return;
        }
        const from = this.props.from ? nodeById(this.props.from) : null;
        const tiles = from?.tileset;
        if (!tiles) return;
        if (!this.playing || !shown(from)) {
            for (const site of tiles.dust?.into ?? []) site.splats.materialize = null;
            if (!this.playing) tiles.dust = null;
            return;
        }
        const river = nodeById(this.props.along);
        const course = river?.course?.() ?? null;
        if (course) river.uniforms.reach = Math.min((tiles.dustLead * river.lengthM) / river.mistFarM, 1);
        tiles.dust = { count: this.props.count ?? 10000, windMps: withSceneWind(this.props.windMps ?? [0, 0, 0], this.ctx), lifeS: this.props.lifeS ?? 4, into: this.#sites(nodeById, tiles, course), course };
    }

    #sites(nodeById, tiles, course) {
        const ids = this.props.into ?? [];
        const ready = ids.map((id) => nodeById(id)?.splats).filter(Boolean);
        if (this.#into?.length === ready.length && this.#into.every((site, i) => site.splats === ready[i])) {
            for (const site of this.#into) this.#place(site, tiles, course);
            return this.#into;
        }
        this.#into = ready.map((splats) => this.#place({ splats, origin: new Vector3(), toward: new Vector3(1, 0, 0) }, tiles, course));
        return this.#into;
    }

    #place(site, tiles, course) {
        const scale = site.splats.parent.matrixWorld.getMaxScaleOnAxis();
        site.splats.parent.getWorldPosition(site.origin);
        const source = tiles.boundingSphere()?.center;
        if (course) {
            const fromStart = site.origin.clone().sub(course.origin);
            const beside = fromStart.dot(course.side) - riverOffset(fromStart.dot(course.forward), { fromM: course.fromM, toM: course.fromM + course.spanM });
            site.toward.copy(course.side).multiplyScalar(beside < 0 ? -1 : 1);
        } else if (source) site.toward.set(site.origin.x - source.x, 0, site.origin.z - source.z);
        if (site.toward.lengthSq() < 1e-8) site.toward.set(1, 0, 0);
        site.toward.normalize();
        site.radius = (this.props.gatherRadiusM ?? 22) * scale;
        site.height = (this.props.gatherHeightM ?? 8) * scale;
        return site;
    }
}

class FlightNode extends NodeBase {
    constructor(def, ctx) {
        super(def, ctx);
        this.path = this.props.keys ? new FlightPath(this.props) : null;
        this.target = this.props.target ?? 'camera';
        this.returnControl = this.props.returnControl ?? true;
    }
}

class DatasetNode extends NodeBase {
    lines = null;

    get hasLoanableAsset() { return !!this.lines; }

    borrowAsset(source) {
        if (!source.lines) return;
        const progress = source.lines.progress;
        const release = borrowObject(this, source, 'lines', () => { source.lines.progress = progress; });
        this.lines.progress = this.props.progress ?? 1;
        return release;
    }

    async load() {
        const p = this.props;
        if (p.view !== 'lines') return this.ctx.warnOnce(`Dataset view "${p.view}" is not drawn yet`);
        let lines = p.lines?.map((points) => ({ points }));
        if (!lines && p.src) {
            const data = await (await fetch(this.ctx.assetUrl(p.src))).json();
            if (p.crs !== 'local') return this.ctx.warnOnce('Dataset lines need crs "local" (metres in the node); geographic coordinates are not placed yet');
            lines = [];
            for (const feature of data.features ?? []) {
                const g = feature.geometry;
                const parts = g?.type === 'LineString' ? [g.coordinates] : g?.type === 'MultiLineString' ? g.coordinates : [];
                for (const part of parts) lines.push({ points: part.map((c) => (c.length > 2 ? c : [c[0], 0, c[1]])), start: feature.properties?.start ?? 0 });
            }
        }
        if (this.disposed || !lines) return;
        this.lines = new LineReveal({ lines, widthM: p.widthM ?? 0.5, color: p.color, progress: p.progress ?? 1 });
        this.object.add(this.lines);
    }
}

class VideoNode extends NodeBase {
    relief = null;
    sound = null;
    #playing = false;
    #wasPlaying = false;
    #soundElement = null;

    constructor(def, ctx) {
        super(def, ctx);
        this.screen = this.props.src ? new Group() : this.#placeholder();
        this.object.add(this.screen);
    }

    get hasLoanableAsset() { return !!this.relief; }

    lendMediaTo(next) {
        if (!this.relief) return;
        return lendMediaActor(this, next, [this.relief.video,this.#soundElement], () => {
            const playing = this.#playing, wasPlaying = this.#wasPlaying, visible = this.screen.visible;
            const soundElement = this.#soundElement;
            this.#playing = this.#wasPlaying = false;
            return () => {
                this.#playing = playing;
                this.#wasPlaying = wasPlaying;
                this.screen.visible = visible;
                if (!soundElement && this.#soundElement) {
                    this.#soundElement.pause();
                    this.#soundElement.removeAttribute('src');
                    this.#soundElement.load();
                    this.sound.disconnect();
                    this.sound.removeFromParent();
                    this.#soundElement = this.sound = null;
                }
            };
        });
    }

    async load() {
        if (!this.props.src) return;
        const relief = await VideoRelief.load(this.ctx.assetUrl(this.props.src), { squash: this.props.squash, tearM: this.props.tearM, loop: this.props.loop ?? true, ghost: this.props.ghost });
        if (this.disposed) return relief.dispose();
        this.relief = relief;
        this.screen.add(relief);
        relief.video.addEventListener('ended', () => {
            this.#playing = false;
            this.#soundElement?.pause();
            this.ctx.emit(this.def.id, 'ended');
        });
        if (this.#playing) this.play();
    }

    get turnsWind() {
        return !!this.props.ghost && this.mediaPlaying;
    }

    get mediaPlaying() {
        return this.#playing && (!this.relief || !this.relief.video.paused);
    }

    play() {
        this.#playing = true;
        if (!this.relief) return;
        this.relief.play();
        if (!this.props.audio) return;
        this.#ensureSound();
        this.#soundElement.currentTime = this.relief.video.currentTime;
        this.sound.context.resume();
        this.#soundElement.play().catch((err) => console.warn(`Could not play ${this.def.id} sound:`, err));
    }

    resume() {
        if (this.#wasPlaying && !this.relief?.video.ended) this.play();
    }

    stop() {
        this.#wasPlaying = this.#playing;
        this.#playing = false;
        this.relief?.pause();
        this.#soundElement?.pause();
    }

    render() {
        this.screen.visible = !(this.ctx.dioramaShare > 0);
        this.relief?.blow(this.ctx.windMps);
        const sound = this.#soundElement;
        if (!sound || !this.#playing || !this.relief) return;
        if (Math.abs(sound.currentTime - this.relief.video.currentTime) > SOUND_DRIFT_S) sound.currentTime = this.relief.video.currentTime;
    }

    dispose() {
        this.relief?.dispose();
        this.#soundElement?.pause();
        this.#soundElement?.removeAttribute('src');
        this.sound?.disconnect();
        super.dispose();
    }

    #ensureSound() {
        if (this.#soundElement) return;
        this.#soundElement = Object.assign(document.createElement('audio'), { crossOrigin: 'anonymous', preload: 'auto', src: this.ctx.assetUrl(this.props.audio) });
        this.sound = new PositionalAudio(this.ctx.audioListener ?? listenerOn(this.ctx.camera));
        this.sound.setRefDistance(AUDIO_REF_DISTANCE_M);
        this.sound.setMediaElementSource(this.#soundElement);
        this.object.add(this.sound);
    }

    #placeholder() {
        const [widthM, heightM] = this.props.sizeM ?? [1.6, 0.9];
        const screen = new Mesh(new PlaneGeometry(widthM, heightM), new MeshBasicMaterial({ color: 0x6b5440, transparent: true, opacity: 0.85, side: DoubleSide }));
        const { texture, aspect } = labelTexture(this.props.placeholder ?? '3D video');
        const labelHeightM = heightM * 0.3;
        const label = new Mesh(new PlaneGeometry(labelHeightM * aspect, labelHeightM), new MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false, side: DoubleSide }));
        label.position.z = 0.01;
        return new Group().add(screen, label);
    }
}

class AudioNode extends NodeBase {
    element = null;
    sound = null;
    #wasPlaying = false;
    #fromStart = true;

    get hasLoanableAsset() { return !!this.element; }

    lendMediaTo(next) {
        if (!this.element) return;
        return lendMediaActor(this, next, [this.element], () => {
            const wasPlaying = this.#wasPlaying, fromStart = this.#fromStart, visible = this.screen?.visible;
            this.#wasPlaying = false;
            this.#fromStart = true;
            return () => {
                this.#wasPlaying = wasPlaying;
                this.#fromStart = fromStart;
                if (this.screen) this.screen.visible = visible;
            };
        });
    }

    async prepareSource(source, signal) {
        signal.throwIfAborted();
        let url;
        try { url = new URL(this.ctx.assetUrl(source)); }
        catch { throw new Error('Invalid media URL for ' + this.def.id + ': ' + source); }
        if (!['https:', 'http:'].includes(url.protocol)) throw new Error('Unsupported media URL: ' + source);
        const probe = document.createElement(this.def.type === 'VideoPlane' ? 'video' : 'audio');
        probe.crossOrigin = 'anonymous';
        probe.preload = 'auto';
        const listeners = new AbortController();
        let timeout;
        try {
            await new Promise((resolve, reject) => {
                const fail = (reason) => reject(new Error('Cannot play ' + this.def.id + ' (' + source + '): ' + reason));
                probe.addEventListener('canplay', () => {
                    const issue = this.#mediaIssue(probe, true);
                    if (issue) fail(issue);
                    else resolve();
                }, { signal: listeners.signal });
                probe.addEventListener('error', () => fail('media load failed'), { signal: listeners.signal });
                signal.addEventListener('abort', () => reject(signal.reason), { signal: listeners.signal });
                timeout = setTimeout(() => fail('media load timed out'), 12000);
                probe.src = url.href;
                probe.load();
            });
        } finally {
            clearTimeout(timeout);
            listeners.abort();
            probe.removeAttribute('src');
            probe.load();
        }
    }

    get mediaPlaying() {
        return !!this.element && !this.element.paused;
    }

    play() {
        if (!this.element) this.#create();
        else if (this.element.src !== this.ctx.assetUrl(this.props.src)) {
            this.stop();
            this.element.src = this.ctx.assetUrl(this.props.src);
            this.element.load();
        }
        if (this.element.ended || this.#pastEnd()) return;
        if (this.#fromStart && this.props.startS) this.element.currentTime = this.props.startS;
        this.#fromStart = false;
        this.sound.context.resume();
        this.element.play().catch((err) => err.name !== 'AbortError' && console.warn(`Could not play ${this.def.id}:`, err));
    }

    resume() {
        if (this.#wasPlaying) this.play();
    }

    pause() {
        this.#wasPlaying = !!this.element && !this.element.paused;
        this.element?.pause();
    }

    stop() {
        this.#wasPlaying = false;
        this.#fromStart = true;
        if (!this.element) return;
        this.element.pause();
        this.element.currentTime = 0;
    }

    #mediaIssue(element, requireFullCut = false) {
        const { startS = 0, endS } = this.props;
        if (Number.isFinite(element.duration) && (element.duration <= startS || (requireFullCut && endS != null && element.duration < endS))) return 'the clip is shorter than its authored bounds';
        if (this.def.type === 'VideoPlane' && !(element.videoWidth > 0 && element.videoHeight > 0)) return 'the clip has no video track';
        return null;
    }

    #pastEnd() {
        return this.props.endS != null && !this.#fromStart && this.element.currentTime >= this.props.endS;
    }

    dispose() {
        this.stop();
        this.element?.removeAttribute('src');
        this.sound?.disconnect();
        super.dispose();
    }

    createElement(src) {
        return Object.assign(document.createElement('audio'), { crossOrigin: 'anonymous', preload: 'auto', loop: this.props.loop ?? false, src });
    }

    #create() {
        const p = this.props;
        this.element = this.createElement(this.ctx.assetUrl(p.src));
        const listener = this.ctx.audioListener ?? listenerOn(this.ctx.camera);
        this.sound = p.placement === 'camera' ? new Audio(listener) : new PositionalAudio(listener);
        if (this.sound.setRefDistance) {
            this.sound.setRefDistance(p.refDistanceM ?? 1);
            this.sound.setRolloffFactor(p.rolloff ?? 1);
        }
        this.sound.setMediaElementSource(this.element);
        this.sound.setVolume(p.volume ?? 1);
        this.object.add(this.sound);
        this.element.addEventListener('loadedmetadata', () => {
            const issue = this.#mediaIssue(this.element);
            if (issue) {
                this.element.pause();
                this.ctx.warnOnce('Cannot play ' + this.def.id + ' (' + this.props.src + '): ' + issue);
            } else if (Number.isFinite(this.element.duration) && p.endS > this.element.duration) {
                this.ctx.warnOnce('Playing ' + this.def.id + ' (' + this.props.src + ') to source end at ' + this.element.duration + ' s; authored end is ' + p.endS + ' s.');
            }
        });
        this.element.addEventListener('error', () => this.ctx.warnOnce('Could not load ' + this.def.id + ' (' + this.props.src + ')'));
        this.element.addEventListener('ended', () => this.ctx.emit(this.def.id, 'ended'));
        if (p.endS != null)
            this.element.addEventListener('timeupdate', () => {
                if (this.element.paused || this.element.currentTime < p.endS) return;
                this.element.pause();
                this.#wasPlaying = false;
                this.ctx.emit(this.def.id, 'ended');
            });
    }
}

class VideoPlaneNode extends AudioNode {
    constructor(def, ctx) {
        super(def, ctx);
        const widthM = this.props.widthM ?? 1.6;
        this.screen = new Mesh(new PlaneGeometry(1, 1), new MeshBasicMaterial({ color: 0x222222 }));
        this.screen.scale.set(widthM, this.props.heightM ?? (widthM * 9) / 16, 1);
        this.object.add(this.screen);
    }

    render() {
        this.screen.visible = !(this.ctx.dioramaShare > 0);
        this.frames?.update();
    }

    createElement(src) {
        const video = Object.assign(document.createElement('video'), { crossOrigin: 'anonymous', preload: 'auto', playsInline: true, loop: this.props.loop ?? false, muted: this.props.muted ?? false, src });
        if (!this.props.heightM) video.addEventListener('loadedmetadata', () => {
            if (video.videoWidth > 0 && video.videoHeight > 0) this.screen.scale.setY((this.screen.scale.x * video.videoHeight) / video.videoWidth);
        });
        this.frames = new VideoFrames(video);
        this.screen.material.map = this.frames.texture;
        this.screen.material.color.set(0xffffff);
        this.screen.material.needsUpdate = true;
        return video;
    }
}

function listenerOn(camera) {
    let listener = camera.children.find((child) => child instanceof AudioListener);
    if (!listener) {
        listener = new AudioListener();
        camera.add(listener);
    }
    return listener;
}

class TurntableNode extends NodeBase {
    targets = [];
    #plane = new Plane();
    #normal = new Vector3();
    #origin = new Vector3();
    #point = new Vector3();
    #turn = new Quaternion();
    #velocityRadPerS = 0;
    #lastTurnMs = 0;
    #spinning = false;
    #lastSpinMs = 0;
    #hovered = false;

    constructor(def, ctx) {
        super(def, ctx);
        this.radiusM = this.props.radiusM ?? 1;
        this.uniforms = { opacity: 1 };
        this.dampS = this.props.dampS ?? 0.6;
    }

    get hovered() {
        return this.#hovered;
    }

    set hovered(on) {
        this.#hovered = on;
    }

    get turnable() {
        return this.uniforms.opacity >= 0.5;
    }

    render(get) {
        this.targets = [this.props.target].flat().map(get).filter(Boolean);
        if (!this.#spinning) return;
        const nowMs = performance.now();
        const dtS = Math.min((nowMs - this.#lastSpinMs) / 1000, 0.1);
        this.#lastSpinMs = nowMs;
        this.#rotate(this.#velocityRadPerS * dtS);
        this.#velocityRadPerS *= Math.exp(-dtS / this.dampS);
        if (Math.abs(this.#velocityRadPerS) < TURNTABLE_STOP_RAD_PER_S) this.#spinning = false;
    }

    grab() {
        this.#spinning = false;
        this.#velocityRadPerS = 0;
        this.#lastTurnMs = performance.now();
    }

    release() {
        const nowMs = performance.now();
        if ((nowMs - this.#lastTurnMs) / 1000 > TURNTABLE_HELD_STILL_S) this.#velocityRadPerS = 0;
        this.#spinning = this.#velocityRadPerS !== 0;
        this.#lastSpinMs = nowMs;
    }

    angleAt(raycaster) {
        const m = this.object.matrixWorld;
        this.#plane.setFromNormalAndCoplanarPoint(this.#normal.copy(TURNTABLE_AXIS).transformDirection(m), this.#origin.setFromMatrixPosition(m));
        if (!raycaster.ray.intersectPlane(this.#plane, this.#point)) return null;
        const distanceM = this.#point.distanceTo(raycaster.ray.origin);
        const local = this.object.worldToLocal(this.#point.clone());
        return { angleRad: Math.atan2(local.x, local.z), radius: Math.hypot(local.x, local.z), distanceM, point: this.#point.clone() };
    }

    hit(raycaster) {
        if (!this.turnable) return null;
        const at = this.angleAt(raycaster);
        if (!at) return null;
        if (at.radius <= this.radiusM) return at;
        return this.targets.some((target) => target.tileset?.hitTest(raycaster.ray)) ? at : null;
    }

    turn(deltaRad) {
        const nowMs = performance.now();
        const dtS = Math.max((nowMs - this.#lastTurnMs) / 1000, 1e-3);
        this.#velocityRadPerS += (deltaRad / dtS - this.#velocityRadPerS) * (1 - Math.exp(-dtS / TURNTABLE_VELOCITY_SMOOTH_S));
        this.#lastTurnMs = nowMs;
        this.#rotate(deltaRad);
    }

    #rotate(deltaRad) {
        this.#turn.setFromAxisAngle(TURNTABLE_AXIS, deltaRad);
        for (const target of this.targets) target.object.quaternion.premultiply(this.#turn);
    }
}

class RiverNode extends NodeBase {
    targets = [];
    stops = [];
    #plane = new Plane();
    #normal = new Vector3();
    #origin = new Vector3();
    #point = new Vector3();
    #velocityMPerS = 0;
    #lastSlideMs = 0;
    #sliding = false;
    #settling = false;
    #lastStepMs = 0;
    #hovered = false;

    constructor(def, ctx) {
        super(def, ctx);
        const p = this.props;
        this.widthM = p.widthM ?? 1;
        this.lengthM = p.lengthM ?? 10;
        this.leadM = p.leadM ?? this.widthM * 4;
        this.front = new Vector3().fromArray(p.front ?? [0, 0, 0]);
        this.shape = { fromM: -this.leadM * RIVER_NEAR_LEADS, toM: this.lengthM + this.leadM };
        this.mistNearM = p.mistNearM ?? this.lengthM * 0.15;
        this.mistFarM = p.mistFarM ?? this.lengthM * 0.45;
        this.dampS = p.dampS ?? 0.6;
        this.settlePerS = p.settlePerS ?? 5;
        this.uniforms = { opacity: 1, reach: 1 };
        this.radPerM = 1 / (this.lengthM + 2 * this.leadM);
        this.strip = new RiverStrip({ widthM: this.widthM, ...this.shape, bankRadM: p.bankRadM ?? 0,
            edgeFeather: p.edgeFeather, color: p.color, mistNearM: this.mistNearM, mistFarM: this.mistFarM });
        this.object.add(this.strip);
    }

    set hovered(on) {
        this.#hovered = on;
    }

    get panM() {
        const track = this.targets[0]?.object;
        return track ? track.position.z - this.front.z : 0;
    }

    alongOf(stop) {
        return -(stop.def.position?.[2] ?? 0);
    }

    positionAt(alongM, track = this.targets[0]?.object) {
        const along = Math.min(Math.max(alongM, 0), this.lengthM);
        return new Vector3(this.front.x - riverOffset(along, this.shape), track?.position.y ?? 0, this.front.z + along);
    }

    #slideTo(alongM) {
        for (const target of this.targets) target.object.position.copy(this.positionAt(alongM, target.object));
    }

    render(get) {
        this.targets = [this.props.target].flat().map(get).filter(Boolean);
        this.stops = [this.props.stops ?? []].flat().map(get).filter(Boolean);
        const nowMs = performance.now();
        const dtS = Math.min((nowMs - this.#lastStepMs) / 1000, 0.1);
        this.#lastStepMs = nowMs;
        if (this.#sliding) {
            this.#slideTo(this.panM + this.#velocityMPerS * dtS);
            this.#velocityMPerS *= Math.exp(-dtS / this.dampS);
            if (Math.abs(this.#velocityMPerS) < this.lengthM * RIVER_STOP_M_PER_S_SHARE) {
                this.#sliding = false;
                this.#settling = this.stops.length > 0;
            }
        } else if (this.#settling) {
            const pan = this.panM;
            const nearest = this.stops.map((stop) => this.alongOf(stop)).reduce((best, along) => (Math.abs(along - pan) < Math.abs(best - pan) ? along : best));
            if (Math.abs(nearest - pan) < this.lengthM * RIVER_SETTLED_SHARE) this.#settling = false;
            else this.#slideTo(pan + (nearest - pan) * Math.min(dtS * this.settlePerS, 1));
        }
        const pan = this.panM;
        const track = this.targets[0]?.object;
        if (track) this.strip.position.set(track.position.x - this.object.position.x, 0, track.position.z - this.object.position.z);
        this.strip.frontM = pan;
        this.strip.mist = !this.ctx.authoring;
        const reach = this.uniforms.reach ?? 1;
        this.strip.reach = reach;
        this.strip.opacity = this.uniforms.opacity;
        this.strip.visible = this.uniforms.opacity > 0;
        for (const stop of this.stops) {
            const awayM = Math.abs(this.alongOf(stop) - pan);
            const sweptM = this.shape.fromM - pan + (this.mistFarM + this.mistNearM - this.shape.fromM + pan) * reach;
            const swept = Math.min(Math.max((sweptM - (this.alongOf(stop) - pan)) / Math.max(this.mistNearM, 1e-6), 0), 1);
            const clear = this.ctx.authoring ? 1 : (1 - Math.min(Math.max((awayM - this.mistNearM) / Math.max(this.mistFarM - this.mistNearM, 1e-6), 0), 1)) * swept;
            if (stop.label) {
                stop.label.material.opacity = clear * clear;
                stop.target.visible = clear > 0;
                continue;
            }
            const unfolded = Math.min(Math.max((stop.object.matrixWorld.getMaxScaleOnAxis() - RIVER_UNFOLDING_FROM_SCALE) / (RIVER_UNFOLDED_AT_SCALE - RIVER_UNFOLDING_FROM_SCALE), 0), 1);
            const shown = Math.max(clear, unfolded);
            stop.object.traverse((o) => {
                if (!(o instanceof GaussianSplats)) return;
                o.dim = shown * shown;
                o.visible = shown > 0;
            });
        }
    }

    course() {
        const m = this.strip.matrixWorld;
        const scale = m.getMaxScaleOnAxis();
        return {
            origin: new Vector3().setFromMatrixPosition(m),
            forward: new Vector3(0, 0, -1).transformDirection(m),
            side: new Vector3(1, 0, 0).transformDirection(m),
            fromM: this.shape.fromM * scale,
            spanM: (this.shape.toM - this.shape.fromM) * scale,
            hoverM: this.widthM * scale * RIVER_DUST_HOVER_WIDTHS,
            reachM: this.mistFarM * scale,
        };
    }

    grab() {
        this.#sliding = false;
        this.#settling = false;
        this.#velocityMPerS = 0;
        this.#lastSlideMs = performance.now();
    }

    release() {
        const nowMs = performance.now();
        if ((nowMs - this.#lastSlideMs) / 1000 > TURNTABLE_HELD_STILL_S) this.#velocityMPerS = 0;
        this.#sliding = true;
        this.#lastStepMs = nowMs;
    }

    angleAt(raycaster) {
        const track = this.targets[0]?.object;
        if (!track?.parent) return null;
        const m = this.object.matrixWorld;
        this.#plane.setFromNormalAndCoplanarPoint(this.#normal.copy(TURNTABLE_AXIS).transformDirection(m), this.#origin.setFromMatrixPosition(m));
        if (!raycaster.ray.intersectPlane(this.#plane, this.#point)) return null;
        const distanceM = this.#point.distanceTo(raycaster.ray.origin);
        const local = track.parent.worldToLocal(this.#point.clone());
        const pan = this.panM;
        const alongM = pan + this.front.z - local.z;
        return { angleRad: local.z * this.radPerM, shoreM: this.strip.shoreDistanceM(local.x - track.position.x, alongM), alongM, distanceM, point: this.#point.clone() };
    }

    hit(raycaster) {
        if (this.uniforms.opacity < 0.5) return null;
        const at = this.angleAt(raycaster);
        if (!at || at.alongM < -this.leadM || at.alongM > this.lengthM + this.leadM) return null;
        const slack = Math.max(this.widthM * RIVER_GRAB_SHARE, (at.distanceM * Math.tan((TURNTABLE_GRAB_DEG * Math.PI) / 180)) / this.object.matrixWorld.getMaxScaleOnAxis());
        return at.shoreM <= slack ? at : null;
    }

    turn(deltaRad) {
        const deltaM = deltaRad / this.radPerM;
        const nowMs = performance.now();
        const dtS = Math.max((nowMs - this.#lastSlideMs) / 1000, 1e-3);
        this.#velocityMPerS += (deltaM / dtS - this.#velocityMPerS) * (1 - Math.exp(-dtS / TURNTABLE_VELOCITY_SMOOTH_S));
        this.#lastSlideMs = nowMs;
        this.#slideTo(this.panM + deltaM);
    }
}

class TriggerNode extends NodeBase {
    inside = false;
    fired = false;
    ring = null;
    #local = new Vector3();

    constructor(def, ctx) {
        super(def, ctx);
        if (this.props.look === 'ring' && this.props.shape === 'sphere') {
            this.ring = groundRing(this.props.radiusM, ctx.options.linkColor);
            this.object.add(this.ring);
        }
    }

    contains(worldPoint) {
        const p = this.object.worldToLocal(this.#local.copy(worldPoint));
        if (this.ring) return Math.hypot(p.x, p.z) <= this.props.radiusM;
        if (this.props.shape === 'sphere') return p.length() <= this.props.radiusM;
        const [x, y, z] = this.props.sizeM;
        return Math.abs(p.x) <= x / 2 && Math.abs(p.y) <= y / 2 && Math.abs(p.z) <= z / 2;
    }
}

function groundRing(radiusM, color) {
    const line = new Mesh(new RingGeometry(Math.max(0, radiusM - RING_LINE_M), radiusM, 96), new MeshBasicMaterial({ color, transparent: true, opacity: 0.9, depthWrite: false, side: DoubleSide }));
    const fill = new Mesh(new CircleGeometry(radiusM, 96), new MeshBasicMaterial({ color, transparent: true, opacity: 0.12, depthWrite: false, side: DoubleSide }));
    const ring = new Group().add(fill, line);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = RING_LIFT_M;
    return ring;
}

class PlainNode extends NodeBase {
    constructor(def, ctx) {
        super(def, ctx);
        if (notDrawnYet.has(def.type)) ctx.warnOnce(`${def.type} is not drawn yet`);
    }
}

const FADING_SOLID_ORDER = -0.5;

class ModelNode extends NodeBase {
    model = null;
    unfolded = 1;
    #solid = new Map();
    #drawnUnfolded = 1;
    #drawnFading = false;
    #focusZone = null;
    #field = null;
    #mirrors = null;
    #mirrorsPlaying = false;
    #mirrorsHeld = false;

    get hasLoanableAsset() { return !!this.model; }

    borrowAsset(source) {
        if (!source.model) return;
        const visible = source.model.visible;
        return borrowObject(this, source, 'model', () => { source.model.visible = visible; });
    }

    async load() {
        const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
        const gltf = await loader.loadAsync(this.ctx.assetUrl(this.props.src));
        if (this.disposed) return;
        if (this.props.water) {
            const { panorama } = this.props.water;
            await makeWater(gltf.scene, { ...this.props.water, panorama: panorama && this.ctx.assetUrl(panorama) });
            if (this.disposed) return;
        }
        if (this.props.field) {
            const { soil, shadow } = this.props.field;
            this.#field = await FieldGround.create(gltf.scene, { ...this.props.field, soil: soil && this.ctx.assetUrl(soil), shadow: shadow && { ...shadow, src: this.ctx.assetUrl(shadow.src) } });
            if (this.disposed) return this.#field.dispose();
        }
        this.model = gltf.scene;
        if (this.props.look === 'dark') darken(this.model);
        if (this.props.look === 'black') blacken(this.model);
        if (this.props.look === 'unlit') makeUnlit(this.model, this.props);
        if (this.props.mirrors && !hasMirrorGlass(this.model)) this.ctx.warnOnce(`${this.def.id} has no mirror glass to show its mirrors on`);
        else if (this.props.mirrors) {
            this.#mirrors = new Mirrors(this.model, { ...this.props.mirrors, src: this.ctx.assetUrl(this.props.mirrors.src) });
            if (this.#mirrorsPlaying) this.#runMirrors();
        }
        if (this.props.backdrop) {
            pushBehind(this.model);
            this.model = tileLargeMeshes(this.model);
        }
        this.#focusModel();
        this.object.add(this.model);
    }

    setFocus(focus) {
        const isNew = !this.#focusZone;
        this.#focusZone ??= new FocusZone();
        this.#focusZone.set(focus);
        if (isNew) this.#focusModel();
    }

    #focusModel() {
        if (!this.#focusZone || !this.model) return;
        const materials = new Set();
        this.model.traverse((part) => [part.material ?? []].flat().forEach((material) => materials.add(material)));
        for (const material of materials) this.#focusZone.applyTo(material);
    }

    #runMirrors() {
        this.#mirrors?.video.play().catch((err) => err.name !== 'AbortError' && console.warn(`Could not play ${this.def.id} mirrors:`, err));
    }

    play() {
        if (!this.props.mirrors) return this.ctx.warnOnce(`${this.def.id} has nothing to play`);
        this.#mirrorsPlaying = true;
        this.#mirrorsHeld = false;
        if (this.#mirrors) this.#mirrors.video.currentTime = 0;
        this.#runMirrors();
    }

    pause() {
        this.#mirrorsHeld ||= this.#mirrorsPlaying;
        this.#mirrorsPlaying = false;
        this.#mirrors?.video.pause();
    }

    resume() {
        if (!this.#mirrorsHeld) return;
        this.#mirrorsHeld = false;
        this.#mirrorsPlaying = true;
        this.#runMirrors();
    }

    stop() {
        this.pause();
        this.#mirrorsHeld = false;
        if (this.#mirrors) this.#mirrors.video.currentTime = 0;
    }

    dispose() {
        this.#mirrors?.dispose();
        this.#field?.dispose();
        super.dispose();
    }

    render(nodeById) {
        if (!this.model) return;
        this.#mirrors?.update();
        if (this.#field) this.#field.update({ wetting: nodeById(this.props.field.water)?.sprinklers?.wetting, growth: Math.min(Math.max(growthAmount(this.props.field, null, nodeById), 0), 1) });
        this.model.visible = this.unfolded > 0 && (this.unfolded < 1 || !(this.ctx.dioramaShare > 0));
        const fading = this.unfolded < 1 || !!this.#focusZone?.fades;
        if (this.unfolded === this.#drawnUnfolded && fading === this.#drawnFading) return;
        this.#drawnUnfolded = this.unfolded;
        this.#drawnFading = fading;
        this.model.traverse((part) => {
            for (const material of [part.material ?? []].flat()) {
                if (!this.#solid.has(material)) this.#solid.set(material, { transparent: material.transparent, opacity: material.opacity });
                const solid = this.#solid.get(material);
                material.transparent = solid.transparent || fading;
                material.opacity = solid.opacity * this.unfolded;
                if (!solid.transparent) part.renderOrder = fading ? FADING_SOLID_ORDER : 0;
            }
        });
    }
}

const WALKABLE_NAME = /^ground/i;
const COLLISION_WIRE_COLOR = 0x35e0ff;

class CollisionMapNode extends NodeBase {
    model = null;
    #raycaster = new Raycaster();

    async load() {
        const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
        const gltf = await loader.loadAsync(this.ctx.assetUrl(this.props.src));
        if (this.disposed) return;
        const wire = new MeshBasicMaterial({ color: COLLISION_WIRE_COLOR, wireframe: true, side: DoubleSide });
        const meshes = [];
        gltf.scene.traverse((o) => {
            if (!o.isMesh) return;
            o.material = wire;
            meshes.push(o);
        });
        const named = meshes.some((mesh) => WALKABLE_NAME.test(mesh.name));
        for (const mesh of meshes) mesh.userData.walkable = !named || WALKABLE_NAME.test(mesh.name);
        gltf.scene.visible = !!this.ctx.authoring;
        this.model = gltf.scene;
        this.object.add(this.model);
    }

    hit(ray, maxDistance = 300) {
        if (!this.model) return null;
        this.#raycaster.ray.copy(ray);
        this.#raycaster.far = maxDistance;
        const nearest = this.#raycaster.intersectObject(this.model, true)[0];
        return nearest ? { point: nearest.point, distanceM: nearest.distance, walkable: nearest.object.userData.walkable } : null;
    }
}

// Tuned: keeps a backdrop behind anything nearer than about 700 m with a 0.05 m near plane.
const BACKDROP_DEPTH_SLIVER = 2e-5;

function pushBehind(model) {
    const farShare = positionView.z.negate().div(cameraFar).clamp(0, 1);
    const depth = float(1).sub(float(BACKDROP_DEPTH_SLIVER).mul(float(1).sub(farShare)));
    model.traverse((o) => {
        for (const material of [o.material ?? []].flat()) material.depthNode = depth;
    });
}

function isGlass(mesh) {
    return mesh.material.opacity < 1 || GLASS_NAME.test(mesh.material.name) || GLASS_NAME.test(mesh.name);
}

function darken(model) {
    const glass = new MeshBasicMaterial({ color: 0xa9b1b3, transparent: true, opacity: 0.08, depthWrite: false, side: DoubleSide });
    const shades = new Map();
    model.traverse((o) => {
        if (o.isLine || o.isLineSegments || o.isPoints) o.visible = false;
        if (!o.isMesh) return;
        const original = o.material;
        if (isGlass(o)) {
            o.material = glass;
            return;
        }
        const c = original.color ?? new Color(0.5, 0.5, 0.5);
        const shade = Math.round((original.map ? 0.4 : c.r * 0.3 + c.g * 0.59 + c.b * 0.11) * 8);
        if (!shades.has(shade)) shades.set(shade, new MeshStandardMaterial({ color: DARK_SHADE.clone().lerp(LIGHT_SHADE, shade / 8), roughness: 0.95, metalness: 0, side: DoubleSide }));
        o.material = shades.get(shade);
    });
}

function blacken(model) {
    const black = new MeshBasicMaterial({ color: 0x000000, side: DoubleSide });
    const glass = new MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.15, depthWrite: false, side: DoubleSide });
    model.traverse((o) => {
        if (o.isLine || o.isLineSegments || o.isPoints) o.visible = false;
        if (!o.isMesh) return;
        o.material = isGlass(o) ? glass : black;
    });
}

class PlaceholderNode extends NodeBase {
    gatherMatrix = null;
    #carrier = new Group();
    #facing = new Group();
    #inverse = new Matrix4();
    #cameraLocal = new Vector3();

    constructor(def, ctx) {
        super(def, ctx);
        const radiusM = (this.props.sizeM ?? 20) / 2;
        const edgeM = radiusM * 0.025;
        const white = { color: 0xffffff, side: DoubleSide };
        const arch = new Mesh(new RingGeometry(radiusM - edgeM, radiusM, 96, 1, 0, Math.PI), new MeshBasicMaterial(white));
        const { texture, aspect } = placeholderTexture(this.props.text ?? 'Placeholder');
        const textWidthM = Math.min(radiusM * 1.5, radiusM * 0.7 * aspect);
        const text = new Mesh(new PlaneGeometry(textWidthM, textWidthM / aspect), new MeshBasicMaterial({ ...white, map: texture, transparent: true, depthWrite: false }));
        text.position.y = radiusM * 0.4;
        this.#facing.add(arch, text);
        this.#carrier.add(this.#facing);
        if (this.props.boxM) {
            const [w, h, d] = this.props.boxM;
            const box = new LineSegments(new EdgesGeometry(new BoxGeometry(w, h, d)), new LineBasicMaterial({ color: 0xffffff }));
            box.position.y = h / 2;
            this.#carrier.add(box);
        }
        this.#carrier.matrixAutoUpdate = false;
        this.object.add(this.#carrier);
    }

    render() {
        this.#carrier.visible = !!this.props.under || !(this.ctx.dioramaShare > 0);
        if (this.gatherMatrix) this.#carrier.matrix.copy(this.#inverse.copy(this.object.matrixWorld).invert()).multiply(this.gatherMatrix).multiply(this.object.matrixWorld);
        else this.#carrier.matrix.identity();
        this.#carrier.matrixWorldNeedsUpdate = true;
    }

    update(camera) {
        this.#inverse.multiplyMatrices(this.object.matrixWorld, this.#carrier.matrix).invert();
        this.#cameraLocal.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(this.#inverse);
        this.#facing.rotation.y = Math.atan2(this.#cameraLocal.x, this.#cameraLocal.z);
    }
}

const TYPES = {
    GaussianSplat: SplatNode,
    PointSequence: PointSequenceNode,
    Sprinklers: SprinklersNode,
    Tileset: TilesetNode,
    Hotspot: HotspotNode,
    Annotation: AnnotationNode,
    ShaderEffect: EffectNode,
    Particles: ParticlesNode,
    Flight: FlightNode,
    Dataset: DatasetNode,
    Video3D: VideoNode,
    Trigger: TriggerNode,
    Audio: AudioNode,
    Turntable: TurntableNode,
    River: RiverNode,
    Placeholder: PlaceholderNode,
    VideoPlane: VideoPlaneNode,
    Model: ModelNode,
    CollisionMap: CollisionMapNode,
};

export function createNode(def, ctx) {
    const node = new (TYPES[def.type] ?? PlainNode)(def, ctx);
    const o = node.object;
    o.position.fromArray(def.position ?? [0, 0, 0]);
    o.quaternion.fromArray(def.quaternion ?? [0, 0, 0, 1]);
    o.scale.fromArray(def.scale ?? [1, 1, 1]);
    o.visible = def.visible ?? true;
    return node;
}
