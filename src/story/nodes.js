import { CircleGeometry, DoubleSide, Group, Mesh, MeshBasicMaterial, PlaneGeometry, RingGeometry, SRGBColorSpace, Sphere, SphereGeometry, Sprite, SpriteNodeMaterial, TextureLoader, Vector3 } from 'three/webgpu';
import { GaussianSplats } from '../three/GaussianSplats.js';
import { Tileset } from '../three/Tileset.js';
import { TITLE_ASPECT, TITLE_HEIGHT_EM, labelSprite, labelTexture, titleTextTexture } from './labels.js';
import { DustSmudge } from '../three/DustSmudge.js';
import { VideoRelief } from '../three/VideoRelief.js';
import { FlightPath } from '../transitions/moves.js';
import { BoxParticles } from '../transitions/BoxParticles.js';
import { LineReveal } from '../transitions/LineReveal.js';
import { ScreenFade } from '../transitions/ScreenFade.js';

const notDrawnYet = new Set(['Model', 'Audio', 'VideoPlane', 'Light', 'CollisionMap', 'WalkableSurface']);
const RING_LINE_M = 0.04;
const RING_LIFT_M = 0.01;
const POOL_PER_BUDGET = 2;
const withSceneWind = (windMps, ctx) => windMps.map((mps, i) => mps + ctx.windMps[i]);
const DRAWN_EFFECTS = ['emerge', 'sunrise', 'rivers', 'sculpt', 'reveal', 'dissolve', 'fade', 'vignette', 'disperse', 'grade', 'overlay', 'screen', 'draw', 'focus'];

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

    constructor(def, ctx) {
        super(def, ctx);
        this.budget = this.props.budget ?? null;
        this.finestLod = this.props.finestLod ?? 0;
    }

    get maxBudget() {
        return Math.max(this.ctx.options.budget, this.ctx.options.xrBudget, this.props.budget ?? 0);
    }

    async load() {
        const splats = new GaussianSplats(this.ctx.renderer, { budget: this.#budget(), maxBudget: this.maxBudget, capacity: this.maxBudget * POOL_PER_BUDGET, finestLod: this.finestLod });
        try {
            await splats.load(this.ctx.assetUrl(this.props.src));
        } catch (err) {
            splats.dispose();
            throw err;
        }
        if (this.disposed) return splats.dispose();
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

class TilesetNode extends NodeBase {
    tileset = null;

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
    constructor(def, ctx) {
        super(def, ctx);
        const radiusM = this.props.radiusM ?? 0.3;
        const material = new MeshBasicMaterial({ color: this.ctx.options.linkColor, transparent: true, opacity: 0.85 });
        material.visible = (this.props.look ?? 'orb') !== 'none';
        this.target = new Mesh(new SphereGeometry(radiusM, 32, 16), material);
        this.target.userData.node = this;
        this.object.add(this.target);
        if (this.props.label) {
            const label = labelSprite(this.props.label, this.ctx.options.linkLabelHeight);
            label.position.y = radiusM + this.ctx.options.linkLabelHeight;
            this.object.add(label);
        }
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
        this.labels = this.props.style === 'dust' ? this.#dust(onCamera) : [this.#label(onCamera)];
        this.object.add(...this.labels, ...(this.smudge ? [this.smudge] : []));
        this.parent = onCamera ? 'camera' : null;
        this.uniforms = { opacity: this.props.opacity ?? 1 };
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

    #overlayTexture() {
        if (this.texture !== undefined || !this.props.src) return this.texture ?? null;
        this.texture = null;
        new TextureLoader().load(this.ctx.assetUrl(this.props.src), (texture) => {
            texture.colorSpace = SRGBColorSpace;
            this.texture = texture;
        });
        return null;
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
                splats.reveal = (u.progress ?? 1) >= 1 ? null : { progress: u.progress ?? 1, center: center.clone() };
            } else if (effect === 'vignette' && splats) {
                splats.vignette = { center: center.clone(), radius: (u.radiusM ?? 1e6) * scale, feather: (u.featherM ?? 1) * scale };
            } else if (effect === 'focus' && splats) {
                const amount = (u.amount ?? 1) * (1 - (this.ctx.dioramaShare ?? 0));
                splats.focus = amount > 0 ? { matrix: this.object.matrixWorld, feather: u.feather, outsideOpacity: u.outsideOpacity, driftShare: u.driftShare, driftOpacity: u.driftOpacity, outsideDust: u.outsideDust, everywhere: u.everywhere, windMps: withSceneWind(u.windMps ?? [0, 0, 0], this.ctx), amount } : null;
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
        this.uniforms = { opacity: this.props.opacity ?? 1 };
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
        tiles.dust = { count: this.props.count ?? 10000, windMps: withSceneWind(this.props.windMps ?? [0, 0, 0], this.ctx), lifeS: this.props.lifeS ?? 4, into: this.#sites(nodeById, tiles) };
    }

    #sites(nodeById, tiles) {
        const ids = this.props.into ?? [];
        const ready = ids.map((id) => nodeById(id)?.splats).filter(Boolean);
        if (this.#into?.length === ready.length && this.#into.every((site, i) => site.splats === ready[i])) {
            for (const site of this.#into) this.#place(site, tiles);
            return this.#into;
        }
        this.#into = ready.map((splats) => this.#place({ splats, origin: new Vector3(), toward: new Vector3(1, 0, 0) }, tiles));
        return this.#into;
    }

    #place(site, tiles) {
        const scale = site.splats.parent.matrixWorld.getMaxScaleOnAxis();
        site.splats.parent.getWorldPosition(site.origin);
        const source = tiles.boundingSphere()?.center;
        if (source) site.toward.set(site.origin.x - source.x, 0, site.origin.z - source.z);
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
    #playing = false;

    constructor(def, ctx) {
        super(def, ctx);
        this.screen = this.props.src ? new Group() : this.#placeholder();
        this.object.add(this.screen);
    }

    async load() {
        if (!this.props.src) return;
        const relief = await VideoRelief.load(this.ctx.assetUrl(this.props.src), { squash: this.props.squash, tearM: this.props.tearM, loop: this.props.loop ?? true });
        if (this.disposed) return relief.dispose();
        this.relief = relief;
        this.screen.add(relief);
        if (this.#playing) relief.play();
    }

    play() {
        this.#playing = true;
        this.relief?.play();
    }

    stop() {
        this.#playing = false;
        this.relief?.pause();
    }

    render() {
        this.screen.visible = !(this.ctx.dioramaShare > 0);
    }

    dispose() {
        this.relief?.dispose();
        super.dispose();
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

const TYPES = { GaussianSplat: SplatNode, Tileset: TilesetNode, Hotspot: HotspotNode, Annotation: AnnotationNode, ShaderEffect: EffectNode, Particles: ParticlesNode, Flight: FlightNode, Dataset: DatasetNode, Video3D: VideoNode, Trigger: TriggerNode };

export function createNode(def, ctx) {
    const node = new (TYPES[def.type] ?? PlainNode)(def, ctx);
    const o = node.object;
    o.position.fromArray(def.position ?? [0, 0, 0]);
    o.quaternion.fromArray(def.quaternion ?? [0, 0, 0, 1]);
    o.scale.fromArray(def.scale ?? [1, 1, 1]);
    o.visible = def.visible ?? true;
    return node;
}
