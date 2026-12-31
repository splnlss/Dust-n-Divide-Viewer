import { Euler, Group, Matrix4, Object3D, Quaternion, Sphere, Vector3 } from 'three/webgpu';
import { ModeSwitch } from '../modes.js';
import { createNode } from './nodes.js';
import { CameraMove, FadeCut, FlipMove, FlightPath, OrbitMove, readCurveV1 } from '../transitions/moves.js';
import { ScreenFade } from '../transitions/ScreenFade.js';
import { windSpeed } from './gusts.js';
import { acrossView, turnWindToward } from '../three/videoGhost.js';
import { labelSprite } from './labels.js';

const RAD_TO_DEG = 180 / Math.PI;
const UP = new Vector3(0, 1, 0);
const LOADING_PULSE_S = 1.2;
const LOADING_LABEL_DEG = 2;

export const STORY_DEFAULTS = {
    budget: 1_000_000,
    xrBudget: 1_000_000,
    tileErrorTarget: 6,
    xrTileErrorTarget: 12,
    linkColor: 0xffc966,
    linkHoverColor: 0xffffff,
    linkLabelHeight: 0.16,
    linkLabelMinDeg: 1.5,
    eyeHeight: 1.6,
    attention: { node: null, distanceM: 1.5, heightM: 1 },
    sky: { zenith: [0.24, 0.45, 0.78], horizon: [0.72, 0.83, 0.93], ground: [0.38, 0.38, 0.36] },
};

export function defaultAssetUrl(story, path) {
    return /^[a-z]+:\/\//i.test(path) ? path : new URL(path, story.asset_base || location.href).href;
}
const FRAME_PITCH_RAD = 25 / RAD_TO_DEG;
const WARM_LIMIT_MS = 8000;
const MODEL_FOLD_RATE = 3;
const UNDERSIDE_TYPES = ['Placeholder', 'GaussianSplat'];
const ISLAND_GROW_S = 1.5;
const LOAD_RETRY_MS = 3000;
const NO_TRANSFORMS = Object.freeze([]);
const WIND_CHANGE_S = 3;
const WIND_SETTLED_RAD = 0.02;
const GUSTS_HZ = 0.15;

const windAt = ({ direction = [1, 0, 0], minMps = 0, maxMps = minMps, gustsHz = GUSTS_HZ } = {}) => ({ direction: new Vector3().fromArray(direction).normalize(), minMps, maxMps, gustsHz });

export class World extends Group {
    cameraPose = null;
    #ctx;
    #viewCamera;
    #rules;
    #sequence;
    #current = -1;
    #point = null;
    #transformSources;
    #transitionStarts = new Map();
    #onNavigate;
    #onStoryPoint;
    #onPassageOpen;
    #holdPendingOpen = false;
    #nodes = new Map();
    #assetLease;
    #authoringNodes;
    #onCamera = [];
    #actionScope;
    #mediaScopes;
    #modeScope;
    #timers = [];
    #tweens = [];
    #flights = [];
    #timeS = 0;
    #hovered = null;
    #releaseCamera = false;
    #warned = new Set();
    #lastFocus = null;
    #screen = null;
    #modes;
    #dioramaNode = null;
    #dioramaFrames = new Map();
    #slots = new Map();
    #pendingOpen = null;
    #preloads = new Set();
    #wantDiorama = null;
    #isolating = false;
    #islandShare = 0;
    #isolated = [];
    #loadingLabel = null;
    #loadingAspect = 1;
    #loadingGlow = null;
    #visitor;
    #space = 0;
    #spaceTarget = 0;
    #spaceLook = {};
    #windTurn = null;
    #wind = { from: windAt(), to: windAt(), now: windAt(), phase: 0, speedMps: 0, elapsedS: 0, durationS: 0 };

    constructor({ renderer, story, scene, camera, audioListener, xr = () => renderer.xr.isPresenting, visitor = null, trackTransforms = false, onStoryPoint, onPassageOpen, onNavigate = () => {}, options = {}, assetUrl = defaultAssetUrl }) {
        super();
        if (trackTransforms) this.#transformSources = new Map();
        this.#visitor = visitor ?? (() => this.#visitorFromCamera());
        this.#ctx = { renderer, story, camera, audioListener, xr, sky: scene.sky ?? options.sky ?? STORY_DEFAULTS.sky, options: { ...STORY_DEFAULTS, ...options }, assetUrl: (path) => assetUrl(story, path), warnOnce: (message) => this.#warnOnce(message), emit: (id, event) => this.#inScope(this.#mediaScopes?.get(id), this.#emit, id, event), windMps: [0, 0, 0] };
        this.#rules = scene.graph?.rules ?? [];
        this.#sequence = scene.graph?.sequence ?? [];
        this.#onNavigate = onNavigate;
        this.#onStoryPoint = onStoryPoint;
        this.#onPassageOpen = onPassageOpen;
        this.#modes = new ModeSwitch(options.diorama);
        const nodes = scene.nodes ?? [];
        if (trackTransforms && !this.#rules.length) this.#authoringNodes = structuredClone(nodes);
        this.#ctx.authoring = trackTransforms;
        this.#ctx.authoringBase = !!this.#authoringNodes;
        this.#build(nodes, this);
        const firstLook = this.#nodes.get(this.#sequence[0])?.props.space;
        if (firstLook) {
            this.#space = this.#spaceTarget = 1;
            this.#spaceLook = firstLook;
        }
    }

    #matchingAsset(previous, id, node) {
        const source = previous?.#nodes.get(id);
        if (!source || !source.hasLoanableAsset || source.def.type !== node.def.type ||
            JSON.stringify(source.props) !== JSON.stringify(node.props)) return;
        if (['src', 'audio'].some(field => node.props[field] &&
            this.#ctx.assetUrl(node.props[field]) !== previous.#ctx.assetUrl(node.props[field]))) return;
        return source;
    }

    // Both Worlds use the same renderer. The lender must be parked until
    // release; it retains ownership of every streamed or decoded asset.
    borrowLoadedAssets(previous) {
        if (this.#assetLease || previous.#assetLease || this === previous) throw new Error('The World already has an asset lease.');
        if (previous.#ctx.renderer !== this.#ctx.renderer) throw new Error('Worlds must share a renderer to borrow loaded assets.');
        const returns = [];
        const release = () => {
            if (this.#assetLease !== release) return;
            this.#assetLease = previous.#assetLease = undefined;
            // Three caches render objects per camera and scene. Drop those
            // bindings before returning shared geometry and materials.
            this.traverse(object => Object3D.prototype.dispose.call(object));
            for (const giveBack of returns.reverse()) giveBack();
        };
        this.#assetLease = previous.#assetLease = release;
        try {
            for (const [id, node] of this.#nodes) {
                const source = this.#matchingAsset(previous, id, node);
                if (!source || node.loading) continue;
                if (source.lendMediaTo) {
                    const giveBack = source.lendMediaTo(node);
                    if (!giveBack) continue;
                    this.#nodes.set(id, source);
                    returns.push(() => { this.#nodes.set(id, node); giveBack(); });
                } else {
                    const giveBack = node.borrowAsset(source);
                    if (giveBack) returns.push(giveBack);
                }
            }
        } catch (error) {
            release();
            throw error;
        }
        return release;
    }

    async load({ onProgress = () => {}, waitForTiles = true, borrowFrom } = {}) {
        this.updateMatrixWorld(true);
        const loads = [];
        for (const node of this.#nodes.values()) {
            if (node.load && !this.#isUnderSplat(node) && (this.#shown(node) || node.props.preload) && !this.#matchingAsset(borrowFrom, node.def.id, node)) loads.push(this.#ensureLoaded(node));
        }
        const steps = loads.length + 2;
        let done = 0;
        onProgress(0);
        await Promise.all(loads.map((loading) => loading.then(() => onProgress(++done / steps))));
        if (waitForTiles) await this.#warmTilesets();
        onProgress(++done / steps);
        this.updateMatrixWorld(true);
        await this.#ctx.renderer.compileAsync(this.parent ?? this, this.#ctx.camera);
        onProgress(1);
    }

    async verifyDraftAssets() {
        const nodes = [...this.#nodes.values()];
        await Promise.all(nodes.map(node => node.loading));
        const failed = nodes.find(node => node.loadError);
        if (failed) throw new Error('Could not load ' + failed.def.id + ': ' + failed.loadError.message);
    }

    async #warmTilesets() {
        const nodes = [...this.#nodes.values()].filter((node) => node.tileset && this.#shown(node));
        if (!nodes.length) return;
        const opacity = nodes.map((node) => node.tileset.opacity);
        for (const node of nodes) node.tileset.opacity = 0;
        const startMs = performance.now();
        while (performance.now() - startMs < WARM_LIMIT_MS && !nodes.every((node) => node.tileset.ready)) {
            await new Promise((resolve) => setTimeout(resolve, 16));
            if (nodes.some((node) => node.disposed)) return;
            this.updateMatrixWorld();
            for (const node of nodes) node.update(this.#ctx.camera);
        }
        nodes.forEach((node, i) => (node.tileset.opacity = opacity[i]));
    }

    start(point = this.#sequence[0]) {
        this.#placeAttention();
        this.#emit('scene', 'start');
        if (point) this.#goToStoryPoint(point);
    }

    next() {
        if (this.#current >= this.#sequence.length - 1) return false;
        this.#goToStoryPoint(this.#sequence[this.#current + 1]);
        return true;
    }

    back() {
        if (this.#current <= 0) return false;
        this.#goToStoryPoint(this.#sequence[this.#current - 1]);
        return true;
    }

    goToStoryPoint(id, { replayTransition = false } = {}) {
        this.#goToStoryPoint(id, replayTransition);
    }

    // A host can validate a draft with an isolated camera, then present it through
    // its existing camera. Move only objects the world owns.
    setCamera(camera, viewCamera = camera) {
        this.#ctx.camera = camera;
        this.#viewCamera = viewCamera;
        for (const object of this.#onCamera) viewCamera.add(object);
        if (this.#screen) viewCamera.add(this.#screen);
    }

    // Resolve live objects by document identity, independently of mesh names.
    actorObject(id) {
        return this.#nodes.get(id)?.object;
    }

    // Only an idle authoring base can change its empty Groups in place. All
    // asset, behavior, reparenting, and sibling order changes require staging.
    reconcileGroupLeaves(nodes) {
        if (!this.#authoringNodes || this.#point) return false;
        function index(defs, parent, result = new Map()) {
            for (const def of defs) {
                const {children, ...fields} = def;
                result.set(def.id, {def, parent, fields:JSON.stringify(fields), leaf:def.type === 'Group' && !children?.length});
                if (children) index(children, def.id, result);
            }
            return result;
        }
        const before = index(this.#authoringNodes);
        const after = index(nodes);
        const remove = [];
        const add = [];
        const retained = [];
        for (const [id, old] of before) {
            const next = after.get(id);
            if (next) {
                if (next.parent !== old.parent || next.fields !== old.fields) return false;
                retained.push(id);
            } else {
                const node = this.#nodes.get(id);
                if (!old.leaf || node.object.children.length) return false;
                remove.push(node);
            }
        }
        let cursor = 0;
        for (const [id, next] of after) {
            if (before.has(id)) {
                if (retained[cursor++] !== id) return false;
            } else {
                if (!next.leaf || (next.parent && !before.has(next.parent))) return false;
                add.push(next);
            }
        }
        for (const node of remove) {
            node.object.removeFromParent();
            this.#nodes.delete(node.def.id);
            node.dispose();
        }
        for (const {def, parent} of add) this.#build([def], parent ? this.actorObject(parent) : this);
        this.#authoringNodes = structuredClone(nodes);
        return true;
    }

    prepareFlightEdit(id, props) {
        const node = this.#nodes.get(id);
        if (node?.def.type !== 'Flight') throw new Error('Unknown active Flight.');
        const target = props.target ?? 'camera';
        if (target !== 'camera' && !this.#nodes.has(target)) throw new Error('Unknown Flight target.');
        const path = props.keys ? new FlightPath(props) : null;
        return () => {
            node.props = node.def.props = props;
            node.target = target;
            node.path = path;
        };
    }

    async prepareMediaSource(id, source, signal) {
        const node = this.#nodes.get(id);
        if (!node?.prepareSource) throw new Error('Select an audio or video clip.');
        await node.prepareSource(source, signal);
    }

    get steps() {
        return this.#sequence.map((id) => ({ id, title: this.#nodes.get(id)?.props.title ?? id }));
    }

    emit(id, event) {
        this.#emit(id, event);
    }

    selectById(id) {
        const node = this.#nodes.get(id);
        if (node?.def.type === 'Hotspot') this.select(node);
    }

    get storyPoint() {
        return this.#point;
    }

    // Original scene actions, ordered by their latest dispatch along the route.
    // A host may retain this immutable snapshot until its identity changes.
    transformSources(id) {
        return this.#transformSources?.get(id) ?? NO_TRANSFORMS;
    }

    // A queued transform has no placement yet. A live flight is between its authored keys.
    transformActivity(id) {
        if (!this.#transformSources) return;
        const moving = this.#flights.find(flight => flight.transform?.node === id);
        if (moving) return {state:moving.path.loop ? 'looping' : 'moving', action:moving.transform};
        const queued = this.#timers.find(timer => timer.action.do === 'transform' && timer.action.node === id);
        if (queued) return {state:'pending',action:queued.action};
    }

    // Delayed actions, nested events and media completions inherit their
    // initiating dispatch. A caller can observe one event in a running World.
    emitTracked(id, event) {
        const scope = Symbol('event');
        this.#mediaScopes ??= new Map();
        this.#inScope(scope, this.#emit, id, event);
        return () => this.hasPendingActions(scope);
    }

    #inScope(scope, run, ...args) {
        const previous = this.#actionScope;
        this.#actionScope = scope;
        try { return run.call(this, ...args); }
        finally { this.#actionScope = previous; }
    }

    hasPendingActions(scope) {
        const matches = work => work && (!scope || work.scope === scope);
        if (this.#timers.some(matches) || this.#tweens.some(matches) || this.#flights.some(matches) ||
            matches(this.#pendingOpen) || matches(this.#wantDiorama)) return true;
        if ((!scope || this.#modeScope === scope) && this.#modes.inTransition) return true;
        for (const [id, node] of this.#nodes) {
            if (node.mediaPlaying && (!scope || this.#mediaScopes?.get(id) === scope)) return true;
        }
        return false;
    }

    // A recorded visit has an exact duration. For a link with no recorded
    // clock, finish finite scheduled actions before moving on. Media and loops
    // may last indefinitely and do not determine when the visitor can leave.
    advancePassage(elapsedS) {
        const camera = this.#ctx.camera;
        const advance = seconds => {
            const frames = Math.ceil(seconds * 30);
            for (let frame = 0; frame < frames; frame++) {
                this.update(seconds / frames, camera);
                const pose = this.cameraPose;
                if (pose?.hasPosition) camera.position.copy(pose.position);
                if (pose?.hasQuaternion) camera.quaternion.copy(pose.quaternion);
                if (pose) camera.updateMatrixWorld(true);
            }
        };
        if (elapsedS !== undefined) return advance(elapsedS);
        const seen = new Set();
        for (;;) {
            let seconds = 0;
            function include(key, duration) {
                if (duration <= 0 || seen.has(key)) return;
                seen.add(key);
                seconds = Math.max(seconds, duration);
            }
            for (const timer of this.#timers) include(timer.action, timer.atS - this.#timeS);
            for (const tween of this.#tweens) include(tween.node, tween.durationS - tween.elapsedS);
            for (const flight of this.#flights) {
                if (!flight.path.loop) include(flight.node, flight.path.durationS - flight.elapsedS);
            }
            if (!seconds) return;
            // Cross the boundary even when splitting a duration into frames
            // rounds the accumulated clock just below its scheduled time.
            advance(seconds + Number.EPSILON * Math.max(1, this.#timeS + seconds) * 32);
        }
    }

    // Asset availability is independent of story time. During reconstruction
    // a warm cache must perform the same proxy/full swaps as the visited route.
    async replayPassage(elapsedS, openings, signal) {
        const camera = this.#ctx.camera;
        const finishOpen = async id => {
            const pending = this.#pendingOpen;
            if (!pending || (id !== undefined && pending.node.def.id !== id)) return;
            const node = pending.splatNode;
            await this.#ensureLoaded(node);
            signal?.throwIfAborted();
            if (node.loadError) throw node.loadError;
            while (this.#pendingOpen === pending && !node.splats?.ready) {
                if (node.disposed) return;
                node.prepare(camera);
                await new Promise(resolve => setTimeout(resolve, 16));
                signal?.throwIfAborted();
            }
            if (this.#pendingOpen === pending) this.#inScope(pending.scope, this.#stepPendingOpen, camera);
        };
        signal?.throwIfAborted();
        this.#holdPendingOpen = true;
        let previous = 0;
        try {
            if (openings) {
                for (const {id, at} of openings) {
                    this.advancePassage(Math.max(0, at - previous));
                    await finishOpen(id);
                    previous = at;
                }
            } else await finishOpen();
            this.advancePassage(elapsedS === undefined ? undefined : Math.max(0, elapsedS - previous));
        } finally {
            this.#holdPendingOpen = false;
        }
    }

    suspendMedia() {
        const paused = [];
        for (const node of this.#nodes.values()) {
            if (!node.mediaPlaying) continue;
            if (node.pause) node.pause();
            else node.stop();
            paused.push(node);
        }
        return () => { for (const node of paused) if (!node.disposed) node.resume(); };
    }

    get storyPointTitle() {
        return this.#nodes.get(this.#point)?.props.title ?? null;
    }

    get storyPointSite() {
        return this.#nodes.get(this.#point)?.props.diorama ?? null;
    }

    get storyPointNarration() {
        return this.#nodes.get(this.#point)?.props.narration ?? null;
    }

    spawn(id) {
        const entries = [...this.#nodes.values()].filter((node) => node.def.type === 'EntryPoint');
        const entry = id === undefined ? (entries.find((node) => node.props.default) ?? entries[0]) : entries.find(node => node.def.id === id);
        if (id !== undefined && !entry) throw new Error('Unknown arrival entry ' + id);
        if (!entry) return null;
        this.updateMatrixWorld(true);
        const euler = new Euler().setFromQuaternion(entry.object.getWorldQuaternion(new Quaternion()), 'YXZ');
        return { position: entry.object.getWorldPosition(new Vector3()).toArray(), yawDeg: euler.y * RAD_TO_DEG, pitchDeg: euler.x * RAD_TO_DEG };
    }

    update(dtS, camera) {
        if (this.#releaseCamera) this.cameraPose = null;
        this.#releaseCamera = false;
        this.#timeS += dtS;
        for (const timer of this.#timers.filter((t) => t.atS <= this.#timeS)) {
            this.#timers.splice(this.#timers.indexOf(timer), 1);
            this.#inScope(timer.scope, this.#run, timer.action);
        }
        for (const tween of [...this.#tweens]) this.#stepTween(tween, dtS);
        for (const flight of [...this.#flights]) this.#stepFlight(flight, dtS);
        if (this.#pendingOpen && !this.#holdPendingOpen) this.#inScope(this.#pendingOpen.scope, this.#stepPendingOpen, camera);
        if (this.#wantDiorama) this.#inScope(this.#wantDiorama.scope, this.#stepWantDiorama);
        this.#stepDiorama(dtS);
        for (const [splatNode, frame] of this.#dioramaFrames) this.#unfoldWith(frame.with, splatNode.splats?.gather ?? null, this.#shown(splatNode));
        this.#stepWind(dtS);
        this.updateMatrixWorld();
        this.#stepTriggers();
        for (const node of this.#nodes.values())
            node.render?.(
                (id) => this.#nodes.get(id),
                (other) => this.#shown(other),
            );
        for (const node of this.#nodes.values()) {
            if (node.update && this.#shown(node)) node.update(camera);
            else if (node.prepare && (node.props.preload || this.#preloads.has(node))) node.prepare(camera);
        }
        for (const node of this.#preloads) this.#ensureLoaded(node);
    }

    #visitorFromCamera() {
        const matrix = this.#ctx.camera.matrixWorld;
        const origin = new Vector3().setFromMatrixPosition(matrix);
        origin.y -= this.#ctx.options.eyeHeight;
        const forward = new Vector3(0, 0, -1).transformDirection(matrix);
        return { origin, headingRad: Math.atan2(-forward.x, -forward.z) };
    }

    faceVisitor() {
        if (this.#modes.progress > 0 || this.#nodes.get(this.storyPoint)?.props.diorama) return;
        this.#placeAttention();
    }

    #placeAttention() {
        const { node, distanceM, heightM } = this.#ctx.options.attention;
        return this.#placeInFront(node, distanceM, heightM);
    }

    #placeInFront(id, distanceM = this.#ctx.options.attention.distanceM, heightM = this.#ctx.options.attention.heightM) {
        const attention = this.#nodes.get(id)?.object;
        if (!attention) return null;
        const { origin, headingRad } = this.#visitor();
        const point = origin.clone().addScaledVector(new Vector3(-Math.sin(headingRad), 0, -Math.cos(headingRad)), distanceM);
        point.y += heightM;
        this.#flights = this.#flights.filter((flight) => flight.object !== attention);
        this.updateMatrixWorld(true);
        attention.position.copy(attention.parent.worldToLocal(point));
        attention.quaternion.setFromAxisAngle(UP, headingRad).premultiply(attention.parent.getWorldQuaternion(new Quaternion()).invert());
        this.updateMatrixWorld(true);
        return attention;
    }

    #stepTriggers() {
        const { origin: visitorOrigin } = this.#visitor();
        for (const node of this.#nodes.values()) {
            if (node.def.type !== 'Trigger') continue;
            const active = this.#shown(node) && this.#modes.progress === 0;
            const inside = active && node.contains(visitorOrigin);
            if (inside === node.inside) continue;
            node.inside = inside;
            if (inside && node.props.once && node.fired) continue;
            if (inside) node.fired = true;
            this.#emit(node.def.id, inside ? 'enter' : 'exit');
        }
    }

    pick(raycaster) {
        const targets = [];
        for (const node of this.#nodes.values()) if (node.def.type === 'Hotspot' && this.#shown(node)) targets.push(node.target);
        return raycaster.intersectObjects(targets, false)[0]?.object.userData.node ?? null;
    }

    get turntable() {
        for (const node of this.#nodes.values()) if (node.def.type === 'Turntable' && this.#shown(node) && node.turnable) return node;
        return null;
    }

    pickTurntable(raycaster) {
        let nearest = null;
        for (const node of this.#nodes.values()) {
            if ((node.def.type !== 'Turntable' && node.def.type !== 'River') || !this.#shown(node)) continue;
            const at = node.hit(raycaster);
            if (at && (!nearest || at.distanceM < nearest.at.distanceM)) nearest = { node, at };
        }
        return nearest;
    }

    hover(node) {
        if (node === this.#hovered) return;
        if (this.#hovered) {
            this.#hovered.hover(false);
            this.#emit(this.#hovered.def.id, 'unhover');
        }
        this.#hovered = node;
        if (node) {
            node.hover(true);
            this.#emit(node.def.id, 'hover');
        }
    }

    select(node) {
        this.#emit(node.def.id, 'select');
    }

    get canDiorama() {
        if (!this.#nodes.get(this.storyPoint)?.props.diorama) return false;
        return this.#modes.progress > 0 || (!this.cameraPose && !!this.#dioramaCandidate());
    }

    get diorama() {
        return this.#modes.diorama;
    }

    get windSpeedMps() {
        return this.#wind.speedMps;
    }

    #turnWind(direction, dtS) {
        const ghost = [...this.#nodes.values()].find((node) => node.turnsWind && this.#shown(node));
        const wanted = ghost && acrossView(this.#visitor().origin, new Vector3().setFromMatrixPosition(ghost.object.matrixWorld));
        if (!wanted && !this.#windTurn) return direction.clone();
        this.#windTurn ??= { direction: direction.clone().setY(0).normalize(), radPerS: 0 };
        const offRad = turnWindToward(this.#windTurn, wanted ?? direction, dtS);
        const turned = this.#windTurn.direction.clone();
        if (!wanted && offRad < WIND_SETTLED_RAD) this.#windTurn = null;
        return turned;
    }

    #stepWind(dtS) {
        const { from, to, now } = this.#wind;
        const wind = this.#wind;
        wind.elapsedS += dtS;
        const t = wind.durationS > 0 ? Math.min(wind.elapsedS / wind.durationS, 1) : 1;
        const eased = t * t * (3 - 2 * t);
        now.direction.lerpVectors(from.direction, to.direction, eased).normalize();
        for (const key of ['minMps', 'maxMps', 'gustsHz']) now[key] = from[key] + (to[key] - from[key]) * eased;
        wind.phase += dtS * now.gustsHz;
        wind.speedMps = windSpeed(now, wind.phase);
        this.#ctx.windMps = this.#turnWind(now.direction, dtS).multiplyScalar(wind.speedMps).toArray();
    }

    get dioramaShare() {
        return this.#modes.share;
    }

    get spaceShare() {
        return Math.max(this.#space, this.#modes.share);
    }

    get floor() {
        if (this.#modes.progress > 0) return { y: this.#modes.floorY, gridScale: 1 };
        return { y: this.#spaceLook.floorY ?? null, gridScale: this.#spaceLook.gridScale ?? 1 };
    }

    toggleDiorama(floorY) {
        if (this.#modes.progress === 0) this.#dioramaNode = this.#dioramaCandidate();
        const sphere = this.#dioramaNode?.boundingSphere();
        if (!sphere) return false;
        this.#modeScope = this.#actionScope;
        const frame = this.#dioramaFrames.get(this.#dioramaNode);
        if (frame) {
            if (this.#modes.progress === 0) this.#gatherInFront(frame);
            const center = frame.site.getWorldPosition(new Vector3());
            this.#modes.toggle({ camera: this.#ctx.camera, center, sceneRadiusM: frame.radiusM, floorY, ...this.#slotWorld(frame.site) });
            if (!this.#modes.diorama && frame.proxy) this.#swapToFull(this.#dioramaNode, frame.proxy);
        } else {
            this.#modes.toggle({ camera: this.#ctx.camera, center: sphere.center, sceneRadiusM: sphere.radius, floorY });
        }
        if (this.storyPoint) this.#emit(this.storyPoint, this.#modes.diorama ? 'diorama' : 'scene');
        return true;
    }

    #gatherInFront({ site, wheel }) {
        this.updateMatrixWorld(true);
        const siteWorld = site.matrixWorld.clone();
        if (!this.#placeAttention() || !wheel) return;
        const slot = this.#slots.get(site).position;
        this.#flights = this.#flights.filter((flight) => flight.object !== wheel.object);
        const front = this.#frontOf(wheel, slot);
        if (front.position) wheel.object.position.fromArray(front.position);
        else wheel.object.quaternion.fromArray(front.quaternion);
        this.updateMatrixWorld(true);
        wheel.object.matrixWorld.clone().invert().multiply(siteWorld).decompose(site.position, site.quaternion, site.scale);
        this.updateMatrixWorld(true);
    }

    #frontOf(wheel, slot) {
        for (const node of this.#nodes.values()) {
            if (node.def.type === 'River' && [node.props.target].flat().includes(wheel.def.id)) return { position: node.positionAt(-slot.z, wheel.object).toArray() };
        }
        return { quaternion: new Quaternion().setFromAxisAngle(UP, -Math.atan2(slot.x, slot.z)).toArray() };
    }

    #slotWorld(site) {
        const slot = this.#slots.get(site);
        return { to: site.parent.localToWorld(slot.position.clone()), scale: site.parent.matrixWorld.getMaxScaleOnAxis() * slot.scale.x };
    }

    get canFlip() {
        if (!this.#modes.diorama || this.#modes.progress < 1 || !this.#dioramaNode) return false;
        const undersides = this.#undersides(this.#dioramaNode);
        return undersides.length > 0 && undersides.every((under) => !under.load || !this.#shown(under) || under.splats?.ready);
    }

    get flipped() {
        return this.#modes.turnTarget === 1;
    }

    flip() {
        if (!this.canFlip) return false;
        this.#modeScope = this.#actionScope;
        const right = new Vector3(1, 0, 0).applyQuaternion(this.#ctx.camera.getWorldQuaternion(new Quaternion())).setY(0);
        if (!this.flipped && right.lengthSq() > 1e-6) this.#modes.turnAxis.copy(right.normalize());
        this.#modes.turnTarget = this.flipped ? 0 : 1;
        if (this.storyPoint) this.#emit(this.storyPoint, this.flipped ? 'flip' : 'unflip');
        return true;
    }

    #undersides(node) {
        return [...this.#nodes.values()].filter((other) => UNDERSIDE_TYPES.includes(other.def.type) && other.props.under === node.def.id);
    }

    #isUnderSplat(node) {
        return node.def.type === 'GaussianSplat' && !!node.props.under;
    }

    #gatherUnderSplats(gather, frame) {
        for (const under of this.#nodes.values()) {
            if (!this.#isUnderSplat(under)) continue;
            const mine = !!frame && under.props.under === this.#dioramaNode?.def.id && this.#shown(under);
            if (mine && this.#modes.diorama) this.#ensureLoaded(under);
            if (!under.splats) continue;
            const pulled = gather && mine;
            under.splats.visible = !!pulled;
            under.splats.gather = pulled ? { ...gather, radiusM: Math.min(gather.radiusM, under.boundingSphere().radius / Math.SQRT2), cut: this.#seamCut(frame.site, under, -1) } : null;
        }
    }

    #seamCut(site, under, side) {
        const seamY = site.worldToLocal(under.object.getWorldPosition(new Vector3())).y;
        return { point: site.localToWorld(new Vector3(0, seamY - side * this.#modes.options.islandOverlapM, 0)), normal: UP.clone().multiplyScalar(side).transformDirection(site.matrixWorld) };
    }

    #placeUndersides() {
        for (const node of this.#nodes.values()) if (node.def.type === 'Placeholder') node.gatherMatrix = null;
        const gather = this.#modes.gather;
        if (!gather || !this.#dioramaNode) return;
        const u = Math.min(1, gather.progress * (1 + gather.spread));
        const pulled = 1 - (1 - u) ** 3;
        const toSlot = new Matrix4()
            .makeTranslation(gather.to.x, gather.to.y, gather.to.z)
            .multiply(new Matrix4().makeScale(gather.scale, gather.scale, gather.scale))
            .multiply(new Matrix4().makeRotationAxis(gather.turnAxis, gather.turnRad))
            .multiply(new Matrix4().makeTranslation(-gather.from.x, -gather.from.y, -gather.from.z));
        const identity = new Matrix4();
        for (let i = 0; i < 16; i++) toSlot.elements[i] = identity.elements[i] + (toSlot.elements[i] - identity.elements[i]) * pulled;
        for (const node of this.#undersides(this.#dioramaNode)) if (node.def.type === 'Placeholder') node.gatherMatrix = toSlot;
    }

    pickDiorama(raycaster) {
        if (this.flipped) return false;
        const gather = this.#modes.diorama ? this.#modes.gather : null;
        return !!gather && raycaster.ray.intersectsSphere(new Sphere(gather.to, this.#modes.options.radiusM * 1.5));
    }

    #dioramaCandidate() {
        const node = this.#nodes.get(this.#nodes.get(this.storyPoint)?.props.diorama);
        return node?.splats && this.#shown(node) ? node : null;
    }

    #tintTilesetSkies() {
        const space = this.#ctx.options.space;
        if (!space) return;
        const share = this.spaceShare;
        const sky = this.#ctx.sky;
        const mixed = Object.fromEntries(['zenith', 'horizon', 'ground'].map((key) => [key, sky[key].map((v, i) => v + (space[key][i] - v) * share)]));
        for (const node of this.#nodes.values()) node.tileset?.setSky(mixed);
    }

    #stepDiorama(dtS) {
        const spaceStep = dtS / this.#modes.options.durationS;
        this.#space = this.#spaceTarget > this.#space ? Math.min(this.#spaceTarget, this.#space + spaceStep) : Math.max(this.#spaceTarget, this.#space - spaceStep);
        this.#modes.update(dtS);
        this.#ctx.dioramaShare = this.#modes.share;
        this.#tintTilesetSkies();
        const frame = this.#dioramaNode && this.#dioramaFrames.get(this.#dioramaNode);
        this.#isolate(frame);
        const island = !!frame && this.#modes.turning;
        const islandStep = dtS / ISLAND_GROW_S;
        this.#islandShare = island ? Math.min(1, this.#islandShare + islandStep) : Math.max(0, this.#islandShare - islandStep);
        if (!this.#dioramaNode?.splats) {
            this.#gatherUnderSplats(null, null);
            return this.#placeUndersides();
        }
        if (frame && this.#modes.progress > 0) {
            const { to, scale } = this.#slotWorld(frame.site);
            const grown = this.#islandShare * this.#islandShare * (3 - 2 * this.#islandShare);
            this.#modes.follow({ to, scale: scale * (1 + (this.#modes.options.islandScale - 1) * grown) });
        }
        this.#placeUndersides();
        const gather = this.#modes.gather;
        const islandUnder = island ? this.#undersides(this.#dioramaNode).find((under) => under.splats && this.#shown(under)) : null;
        if (gather && frame) gather.cut = islandUnder ? this.#seamCut(frame.site, islandUnder, 1) : this.#floorCut(frame.site);
        this.#dioramaNode.splats.gather = gather;
        this.#gatherUnderSplats(gather, frame);
        if (frame?.proxy?.splats) frame.proxy.splats.gather = this.#modes.diorama ? gather : null;
        if (frame?.proxy && this.#modes.diorama && this.#modes.progress === 1 && this.#dioramaNode.object.visible !== island) {
            this.#dioramaNode.object.visible = island;
            frame.proxy.object.visible = !island;
        }
        if (this.#modes.progress === 0) this.#dioramaNode = null;
    }

    #unfoldWith(nodes = [], gather, shown) {
        for (const node of nodes) {
            node.object.visible = shown;
            if (node.splats) node.splats.gather = gather;
            else if ('unfolded' in node) node.unfolded = gather ? Math.max(0, 1 - gather.progress * MODEL_FOLD_RATE) : 1;
        }
    }

    #floorCut(site) {
        return { point: site.localToWorld(new Vector3(0, -this.#modes.options.cutBelowM, 0)), normal: UP.clone().transformDirection(site.matrixWorld) };
    }

    #isolate(frame) {
        const isolate = !!frame?.wheel && this.#modes.turning;
        if (isolate === this.#isolating) return;
        this.#isolating = isolate;
        if (!isolate) {
            for (const object of this.#isolated) object.visible = true;
            this.#isolated = [];
            return;
        }
        this.#isolated = [...this.#nodes.values()].filter((node) => (node.def.type === 'Turntable' || node.def.type === 'River') && node.targets.includes(frame.wheel) && node.object.visible).map((node) => node.object);
        for (const object of this.#isolated) object.visible = false;
    }

    setXR() {
        for (const node of this.#nodes.values()) node.apply?.();
    }

    get splats() {
        return [...this.#nodes.values()].filter((node) => node.splats && this.#shown(node)).map((node) => node.splats);
    }

    get hasCollisionMaps() {
        return this.#collisionMaps().length > 0;
    }

    walkableHit(ray) {
        let nearest = null;
        for (const node of this.#collisionMaps()) {
            const hit = node.hit(ray);
            if (hit && (!nearest || hit.distanceM < nearest.distanceM)) nearest = hit;
        }
        return nearest?.walkable ? nearest.point : null;
    }

    #collisionMaps() {
        return [...this.#nodes.values()].filter((node) => node.def.type === 'CollisionMap' && node.model && this.#shown(node));
    }

    get tilesets() {
        return [...this.#nodes.values()].filter((node) => node.tileset && this.#shown(node)).map((node) => node.tileset);
    }

    boundingSpheres() {
        return [...this.#nodes.values()]
            .filter((node) => node.boundingSphere && this.#shown(node))
            .map((node) => node.boundingSphere())
            .filter(Boolean);
    }

    dispose() {
        this.#assetLease?.();
        this.#hovered = null;
        this.cameraPose = null;
        for (const node of this.#nodes.values()) node.dispose();
        for (const object of this.#onCamera) object.removeFromParent();
        this.#screen?.removeFromParent();
        this.#screen?.dispose();
        this.clear();
    }

    #build(defs, parent) {
        for (const def of defs) {
            if (def.type === 'Flight') readCurveV1(def.props?.flightCurve);
            if (def.type === 'StoryPoint') readCurveV1(def.props?.transitionCurve);
            const node = createNode(def, this.#ctx);
            if (this.#nodes.has(def.id)) this.#warnOnce(`Two nodes are called "${def.id}"`);
            this.#nodes.set(def.id, node);
            if (node.parent === 'camera') {
                this.#ctx.camera.add(node.object);
                this.#onCamera.push(node.object);
            } else {
                parent.add(node.object);
            }
            this.#build(def.children ?? [], node.object);
        }
    }

    #shown(node) {
        for (let o = node.object; o && o !== this; o = o.parent) {
            if (!o.visible) return false;
            if (o === this.#ctx.camera) return true;
        }
        return true;
    }

    #ensureLoaded(node) {
        node.loading ??= node.load().then(() => { node.loadError = null; }).catch((err) => {
            node.loadError = err;
            console.warn(`Could not load ${node.def.id}, retrying:`, err);
            setTimeout(() => (node.loading = null), LOAD_RETRY_MS);
        });
        return node.loading;
    }

    #loadShown(root) {
        root.object.traverse((o) => {
            const node = this.#nodes.get(o.name);
            if (node?.object === o && node.load && !this.#isUnderSplat(node) && this.#shown(node)) this.#ensureLoaded(node);
        });
    }

    #emit(id, event) {
        for (const rule of this.#rules) {
            if (rule.when.node !== id || rule.when.event !== event) continue;
            for (const action of rule.then) {
                if (action.delayS > 0) this.#timers.push({ scope:this.#actionScope, atS: this.#timeS + action.delayS, action });
                else this.#run(action);
            }
        }
    }

    #run(action) {
        const args = action.args ?? {};
        if (action.node === 'scene') {
            if (action.do === 'goToScene') this.#onNavigate(args.scene, args.entry, args.point);
            else if (action.do === 'goToStoryPoint') this.#goToStoryPoint(args.point);
            else if (action.do === 'next') this.next();
            else if (action.do === 'back') this.back();
            else if (action.do === 'diorama') this.#wantDiorama = { scope:this.#actionScope, on: args.on ?? true, flipped: args.flipped ?? false, turnTo: args.turnTo ?? null, turned: false };
            else if (action.do === 'face') this.#placeInFront(args.node, args.distanceM, args.heightM);
            else if (action.do === 'emit') this.#emit(args.node, args.event);
            else if (action.do === 'preload') this.#preload(args.node);
            else this.#warnOnce(`scene ${action.do} is not supported yet`);
            return;
        }
        const node = this.#nodes.get(action.node);
        if (!node) return this.#warnOnce(`No node "${action.node}"`);
        if (this.#mediaScopes && (action.do === 'play' || action.do === 'resume') && 'mediaPlaying' in node) {
            this.#mediaScopes.set(node.def.id, this.#actionScope);
        }
        switch (action.do) {
            case 'show':
                node.object.visible = true;
                this.#loadShown(node);
                break;
            case 'hide':
                node.object.visible = false;
                if (this.#hovered && !this.#shown(this.#hovered)) this.hover(null);
                break;
            case 'play':
                if (node.def.type === 'Flight') this.#playFlight(node);
                else if (node.play) node.play();
                else this.#warnOnce(`${node.def.type} play is not supported yet`);
                break;
            case 'resume':
                if (node.resume) node.resume();
                else this.#warnOnce(`${node.def.type} resume is not supported`);
                break;
            case 'stop':
            case 'pause':
                if (action.do === 'pause' && node.pause) node.pause();
                else node.stop?.();
                this.#flights = this.#flights.filter((flight) => flight.node !== node);
                if (node.target === 'camera') this.#releaseCamera = true;
                break;
            case 'set':
                this.#set(node, args);
                break;
            case 'transform':
                if (this.#transformSources) {
                    const previous = this.transformSources(action.node);
                    this.#transformSources.set(action.node, Object.freeze([...previous.filter(source => source !== action), action]));
                }
                this.#transform(node, args, action);
                break;
            default:
                this.#warnOnce(`${action.do} is not supported yet`);
        }
    }

    #preload(id) {
        const node = this.#nodes.get(id);
        if (!node?.load) return this.#warnOnce(`scene preload needs a node that loads, not "${id}"`);
        this.#preloads.add(node);
        this.#ensureLoaded(node);
    }

    #goToStoryPoint(id, replayTransition = false) {
        const point = this.#nodes.get(id);
        if (point?.def.type !== 'StoryPoint') return this.#warnOnce(`No story point "${id}"`);
        this.#timers = [];
        this.#tweens = [];
        if (this.#flights.some((flight) => !flight.object)) this.#releaseCamera = true;
        for (const flight of this.#flights) if (flight.open) flight.open.splats.gather = null;
        this.#flights = [];
        this.#endLoading();
        this.#pendingOpen = null;
        this.#wantDiorama = null;
        this.#preloads.clear();
        if (this.#screen) this.#screen.opacity = 0;
        for (const frame of this.#dioramaFrames.values()) if (frame.proxy?.splats) frame.proxy.splats.gather = null;
        const previous = this.storyPoint;
        if (previous) this.#emit(previous, 'leave');
        this.#spaceTarget = point.props.space ? 1 : 0;
        if (point.props.space) this.#spaceLook = point.props.space;
        if (!previous) this.#space = this.#spaceTarget;
        const wind = this.#wind;
        wind.to = windAt(point.props.wind);
        wind.from = previous ? { ...wind.now, direction: wind.now.direction.clone() } : wind.to;
        wind.elapsedS = 0;
        wind.durationS = point.props.windChangeS ?? WIND_CHANGE_S;
        const index = this.#sequence.indexOf(id);
        if (index >= 0) this.#current = index;
        this.#point = id;
        this.#onStoryPoint?.(id, this.#timeS);
        this.#moveCamera(point, replayTransition);
        this.#emit(id, 'enter');
    }

    #moveCamera(point, replayTransition) {
        const transition = point.props.transition ?? 'fly';
        const progress = readCurveV1(point.def.props?.transitionCurve);
        if (transition === 'none') return;
        this.updateMatrixWorld(true);
        const camera = this.#ctx.camera;
        camera.updateMatrixWorld(true);
        const replayStart = replayTransition ? this.#transitionStarts.get(point.def.id) : undefined;
        const start = replayStart ?? { position: camera.getWorldPosition(new Vector3()), quaternion: camera.getWorldQuaternion(new Quaternion()) };
        this.#transitionStarts.set(point.def.id, start);
        const end = { position: point.object.getWorldPosition(new Vector3()), quaternion: point.object.getWorldQuaternion(new Quaternion()) };
        if (transition === 'fade') return this.#fly(point, new FadeCut({ end, durationS: point.props.durationS ?? 1.2, progress, start: replayStart }), null);
        if (transition !== 'fly')
            return this.#fly(
                point,
                new FlightPath({
                    keys: [
                        { atS: 0, position: end.position.toArray(), quaternion: end.quaternion.toArray() },
                        { atS: 0, position: end.position.toArray(), quaternion: end.quaternion.toArray() },
                    ],
                }),
                null,
            );
        const forward = new Vector3(0, 0, -1).applyQuaternion(end.quaternion);
        const focus = end.position.clone().addScaledVector(forward, Math.max(start.position.distanceTo(end.position), 1));
        this.#fly(point, new CameraMove({ start, end, focus, durationS: point.props.durationS, progress }), null);
    }

    #screenFade() {
        if (!this.#screen) {
            this.#screen = new ScreenFade();
            (this.#viewCamera ?? this.#ctx.camera).add(this.#screen);
        }
        return this.#screen;
    }

    #set(node, { uniforms, durationS = 0, ...props }) {
        if (uniforms && node.uniforms) {
            for (const running of this.#tweens.filter((tween) => tween.node === node)) {
                for (const key of Object.keys(uniforms)) delete running.to[key];
            }
            this.#tweens = this.#tweens.filter((tween) => tween.node !== node || Object.keys(tween.to).length > 0);
            const from = Object.fromEntries(Object.keys(uniforms).map((key) => [key, structuredClone(node.uniforms[key] ?? uniforms[key])]));
            const tween = { scope:this.#actionScope, node, from, to: { ...uniforms }, durationS, elapsedS: 0 };
            this.#tweens.push(tween);
            this.#stepTween(tween, 0);
        }
        if (Object.keys(props).length) node.set?.(props);
    }

    #stepTween(tween, dtS) {
        tween.elapsedS += dtS;
        const f = tween.durationS > 0 ? Math.min(1, tween.elapsedS / tween.durationS) : 1;
        for (const [key, to] of Object.entries(tween.to)) {
            const from = tween.from[key];
            tween.node.uniforms[key] = typeof to === 'number' ? from + (to - from) * f : Array.isArray(to) ? to.map((v, i) => from[i] + (v - from[i]) * f) : to;
        }
        if (f < 1) return;
        this.#tweens.splice(this.#tweens.indexOf(tween), 1);
        if (tween.durationS > 0) this.#inScope(tween.scope, this.#emit, tween.node.def.id, 'ended');
    }

    #transform(node, { position, quaternion, scale, durationS = 0, keys: path, easing, loop = false }, action) {
        const o = node.object;
        const now = { atS: 0, position: o.position.toArray(), quaternion: o.quaternion.toArray(), scale: o.scale.toArray() };
        const keys = path?.length ? [now, ...path.filter((key) => key.atS > 0).map((key) => ({ ...now, ...key }))] : [now, { atS: durationS, position: position ?? now.position, quaternion: quaternion ?? now.quaternion, scale: scale ?? now.scale }];
        this.#fly(node, new FlightPath({ keys, easing, loop }), o, action);
    }

    #fly(node, path, object = node.target === 'camera' ? null : this.#nodes.get(node.target)?.object, transform) {
        if (object === undefined) return this.#warnOnce(`Flight ${node.def.id} has no target "${node.target}"`);
        this.#flights = this.#flights.filter((flight) => flight.node !== node);
        const flight = { scope:this.#actionScope, node, path, object, transform, elapsedS: 0, pose: null };
        this.#flights.push(flight);
        this.#stepFlight(flight, 0);
    }

    #playFlight(node) {
        const { orbit, flip, open, durationS } = node.props;
        if (open) return this.#playOpen(node, open, durationS);
        if (orbit) return this.#playOrbit(node, orbit, durationS);
        if (flip) return this.#playFlip(node, flip, durationS);
        if (!node.props.focus) return this.#fly(node, node.path);
        const move = this.#cameraMove(node);
        if (!move) return;
        this.#fly(node, move.path, null);
        this.#flights.at(-1).world = move.world;
    }

    #playOrbit(node, { focus, angleDeg = 360 }, durationS) {
        const focusNode = this.#nodes.get(focus);
        if (!focusNode) return this.#warnOnce(`Flight ${node.def.id} orbits a node that does not exist`);
        this.updateMatrixWorld(true);
        const camera = this.#ctx.camera;
        camera.updateMatrixWorld(true);
        const start = { position: camera.getWorldPosition(new Vector3()), quaternion: camera.getWorldQuaternion(new Quaternion()) };
        this.#fly(node, new OrbitMove({ start, center: this.#bounds(focusNode).center, angleRad: (angleDeg * Math.PI) / 180, durationS: durationS ?? 12 }), null);
    }

    #playOpen(node, { splat, entry, radiusM = 25, wheel, proxy, with: withIds = [], face = false, keep = false, blinkS = 1 }, durationS = this.#modes.options.durationS) {
        const site = this.#nodes.get(node.target)?.object;
        const splatNode = this.#nodes.get(splat);
        const entryNode = this.#nodes.get(entry);
        const proxyNode = proxy ? this.#nodes.get(proxy) : null;
        const withNodes = withIds.map((id) => this.#nodes.get(id)).filter(Boolean);
        if (!site || !splatNode?.load || !entryNode || (proxy && !proxyNode)) return this.#warnOnce(`Flight ${node.def.id} opens a node that does not exist`);
        if (this.#isOpen(site, splatNode)) {
            if (keep) return this.#emit(node.def.id, 'ended');
            const end = this.#siteAt(site, entryNode, face, false);
            this.#flights = this.#flights.filter((flight) => flight.object !== site);
            return this.#fly(node, new FadeCut({ end, durationS: blinkS }), site);
        }
        if (keep && this.#modes.progress > 0 && this.#dioramaFrames.get(splatNode)?.site === site) return this.#emit(node.def.id, 'ended');
        if (this.#modes.progress > 0) {
            if (this.#dioramaNode?.splats) this.#dioramaNode.splats.gather = null;
            this.#dioramaNode = null;
            this.#modes.reset();
        }
        for (const [other, frame] of this.#dioramaFrames) {
            if (other === splatNode) continue;
            this.#unfoldWith(frame.with, null, false);
            frame.with = [];
            if (!frame.proxy) continue;
            if (frame.proxy.splats) frame.proxy.splats.gather = null;
            this.#dioramaFrames.delete(other);
        }
        for (const other of this.#nodes.values()) {
            const loaded = other.def.type === 'GaussianSplat' && !other.props.preload && (other.splats || other.loading);
            if (loaded && other !== splatNode && other.props.under !== splatNode.def.id && !withNodes.includes(other) && !this.#preloads.has(other)) other.unload();
        }
        this.#ensureLoaded(splatNode);
        for (const other of withNodes) if (other.load) this.#ensureLoaded(other);
        this.#endLoading();
        this.#pendingOpen = { scope:this.#actionScope, node, durationS, site, splatNode, entryNode, proxyNode, withNodes, radiusM, face, wheelNode: this.#nodes.get(wheel) ?? null };
    }

    #isOpen(site, splatNode) {
        if (this.#modes.progress > 0 || this.#dioramaFrames.get(splatNode)?.site !== site || !this.#shown(splatNode) || !splatNode.splats?.ready) return false;
        this.updateMatrixWorld(true);
        return Math.abs(site.matrixWorld.getMaxScaleOnAxis() - 1) < 1e-3;
    }

    #siteAt(site, entryNode, face, commit) {
        this.updateMatrixWorld(true);
        const before = { position: site.position.clone(), quaternion: site.quaternion.clone(), scale: site.scale.clone() };
        const standingEye = this.#ctx.camera.getWorldPosition(new Vector3());
        standingEye.y = this.#visitor().origin.y + this.#ctx.options.eyeHeight;
        site.scale.setScalar(1 / site.parent.matrixWorld.getMaxScaleOnAxis());
        if (face) {
            const forward = new Vector3(0, 0, -1).applyQuaternion(entryNode.object.getWorldQuaternion(new Quaternion()));
            const turn = new Quaternion().setFromAxisAngle(UP, this.#visitor().headingRad - Math.atan2(-forward.x, -forward.z));
            const siteWorld = site.getWorldQuaternion(new Quaternion());
            site.quaternion.copy(site.parent.getWorldQuaternion(new Quaternion()).invert().multiply(turn.multiply(siteWorld)));
        }
        site.updateMatrixWorld(true);
        const entryInSite = site.worldToLocal(entryNode.object.getWorldPosition(new Vector3()));
        const siteWorld = standingEye.sub(entryInSite.applyQuaternion(site.getWorldQuaternion(new Quaternion())));
        site.position.copy(site.parent.worldToLocal(siteWorld));
        const end = { position: site.position.clone(), quaternion: site.quaternion.clone() };
        if (!commit) {
            site.position.copy(before.position);
            site.quaternion.copy(before.quaternion);
            site.scale.copy(before.scale);
        }
        this.updateMatrixWorld(true);
        return end;
    }

    #stepWantDiorama() {
        const want = this.#wantDiorama;
        if (!want || this.#pendingOpen || this.#flights.some((flight) => flight.open || (flight.object && this.#dioramaFrameOf(flight.object)))) return;
        if (!want.on) {
            if (this.#modes.diorama) this.toggleDiorama(this.#visitor().origin.y);
            this.#wantDiorama = null;
            return;
        }
        if (!this.#modes.diorama) {
            if (this.canDiorama) this.toggleDiorama(this.#visitor().origin.y);
            return;
        }
        if (this.#modes.progress < 1) return;
        if (want.turnTo && !want.turned) {
            want.turned = true;
            const site = this.#nodes.get(want.turnTo)?.object;
            const wheel = this.#dioramaFrames.get(this.#dioramaNode)?.wheel;
            const slot = site && (this.#slots.get(site)?.position ?? site.position);
            if (wheel && slot) this.#transform(wheel, { ...this.#frontOf(wheel, slot), durationS: 3 });
        }
        if (this.flipped !== want.flipped) {
            if (this.canFlip) this.flip();
            else if (want.flipped) return;
        }
        this.#wantDiorama = null;
    }

    #dioramaFrameOf(object) {
        for (const frame of this.#dioramaFrames.values()) if (frame.site === object) return frame;
        return null;
    }

    #stepPendingOpen(camera) {
        const pending = this.#pendingOpen;
        if (!pending) return;
        const { node, durationS, site, splatNode, entryNode, proxyNode, withNodes, radiusM, face, wheelNode } = pending;
        if (!splatNode.splats?.ready) {
            this.#ensureLoaded(splatNode);
            this.#showLoading(proxyNode ?? splatNode, camera);
            return splatNode.prepare(camera);
        }
        this.#endLoading();
        this.#pendingOpen = null;
        this.#onPassageOpen?.(node.def.id, this.#timeS);
        if (proxyNode) this.#swapToFull(splatNode, proxyNode);
        for (const [other, slot] of this.#slots) {
            if (other === site) continue;
            other.position.copy(slot.position);
            other.scale.copy(slot.scale);
        }
        if (!this.#slots.has(site)) this.#slots.set(site, { position: site.position.clone(), scale: site.scale.clone() });
        this.#openSite(node, { site, splatNode, entryNode, radiusM, face, wheelNode, proxyNode, withNodes }, durationS);
    }

    #showLoading(shownNode, camera) {
        const sphere = shownNode.boundingSphere();
        if (!sphere) return;
        const phase = ((performance.now() / 1000) * 2 * Math.PI) / LOADING_PULSE_S;
        shownNode.splats.glow = 1.4 + 0.3 * Math.sin(phase);
        if (!this.#loadingLabel) {
            this.#loadingLabel = labelSprite('Loading…', 1);
            this.#loadingAspect = this.#loadingLabel.scale.x;
            this.#loadingLabel.renderOrder = 900;
        }
        const label = this.#loadingLabel;
        if (!label.parent) this.add(label);
        const aboveWorld = sphere.center.clone().addScaledVector(UP, sphere.radius);
        const distanceM = camera.getWorldPosition(new Vector3()).distanceTo(aboveWorld);
        const heightM = (2 * distanceM * Math.tan((LOADING_LABEL_DEG * Math.PI) / 360)) / this.matrixWorld.getMaxScaleOnAxis();
        label.position.copy(this.worldToLocal(aboveWorld.addScaledVector(UP, heightM)));
        label.scale.set(heightM * this.#loadingAspect, heightM, 1);
        label.material.opacity = 0.6 + 0.4 * Math.sin(phase);
        this.#loadingGlow = shownNode;
    }

    #endLoading() {
        if (this.#loadingGlow?.splats) this.#loadingGlow.splats.glow = 1;
        this.#loadingGlow = null;
        this.#loadingLabel?.removeFromParent();
    }

    #swapToFull(splatNode, proxyNode) {
        splatNode.object.visible = true;
        proxyNode.object.visible = false;
        if (proxyNode.splats) proxyNode.splats.gather = null;
    }

    #openSite(node, { site, splatNode, entryNode, radiusM, face, wheelNode, proxyNode, withNodes }, durationS) {
        this.#ctx.camera.updateMatrixWorld(true);
        this.#siteAt(site, entryNode, face, true);
        const scale = site.scale.toArray();
        this.#fly(
            node,
            new FlightPath({
                keys: [
                    { atS: 0, scale },
                    { atS: durationS, scale },
                ],
            }),
            site,
        );
        const flight = this.#flights.at(-1);
        flight.open = { progress: readCurveV1(node.props.flightCurve), splats: splatNode.splats, site, from: site.getWorldPosition(new Vector3()), radiusM };
        this.#dioramaFrames.set(splatNode, { site, radiusM, wheel: wheelNode, proxy: proxyNode, with: withNodes });
        this.#stepFlight(flight, 0);
    }

    #playFlip(node, { angleDeg = 180, axis = [1, 0, 0], liftM = 0 }, durationS) {
        const target = this.#nodes.get(node.target);
        if (!target) return this.#warnOnce(`Flight ${node.def.id} flips a node that does not exist`);
        this.updateMatrixWorld(true);
        const o = target.object;
        const pivot = o.parent.worldToLocal(this.#bounds(target).center.clone());
        const move = new FlipMove({ position: o.position, quaternion: o.quaternion, pivot, axis: new Vector3().fromArray(axis), angleRad: (angleDeg * Math.PI) / 180, liftM, durationS: durationS ?? 3 });
        this.#fly(node, move, o);
    }

    #cameraMove(node) {
        const { focus, from, to, facing, world, margin = 1.15, durationS } = node.props;
        const focusNode = this.#nodes.get(focus);
        const toNode = to ? this.#nodes.get(to) : null;
        const worldNode = world ? this.#nodes.get(world.node) : null;
        if (!focusNode || (to && !toNode) || (world && !worldNode)) return this.#warnOnce(`Flight ${node.def.id} names a node that does not exist`);
        this.updateMatrixWorld(true);
        const w = worldNode?.object;
        const p0 = w ? w.position.clone() : new Vector3();
        const s0 = w ? w.scale.x : 1;
        const toLocal = (v) => (w ? w.parent.worldToLocal(v.clone()).sub(p0).divideScalar(s0) : v.clone());
        const camera = this.#ctx.camera;
        camera.updateMatrixWorld(true);
        const start = { position: toLocal(camera.getWorldPosition(new Vector3())), quaternion: camera.getWorldQuaternion(new Quaternion()) };
        const bounds = this.#bounds(focusNode);
        const focusLocal = toLocal(bounds.center);
        const fromNode = from ? this.#nodes.get(from) : this.#lastFocus;
        const fromLocal = fromNode ? toLocal(this.#bounds(fromNode).center) : focusLocal;
        this.#lastFocus = focusNode;
        let end;
        if (toNode) {
            end = { position: toLocal(toNode.object.getWorldPosition(new Vector3())), quaternion: toNode.object.getWorldQuaternion(new Quaternion()) };
        } else {
            const halfFov = (Math.min(camera.fov, 2 * Math.atan(Math.tan((camera.fov * Math.PI) / 360) * camera.aspect) * RAD_TO_DEG) * Math.PI) / 360;
            const distance = ((bounds.radius / s0) * margin) / Math.sin(halfFov);
            const facingNode = facing ? this.#nodes.get(facing) : null;
            const level = focusLocal.clone().sub(start.position).setY(0);
            if (level.lengthSq() < 1e-8) level.set(0, 0, -1);
            const direction = facingNode ? new Vector3(0, 0, -1).applyQuaternion(facingNode.object.getWorldQuaternion(new Quaternion())) : level.normalize().multiplyScalar(Math.cos(FRAME_PITCH_RAD)).setY(-Math.sin(FRAME_PITCH_RAD));
            const quaternion = new Quaternion().setFromUnitVectors(new Vector3(0, 0, -1), direction);
            const yawPitch = new Euler().setFromQuaternion(quaternion, 'YXZ');
            end = { position: focusLocal.clone().addScaledVector(direction, -distance), quaternion: new Quaternion().setFromEuler(new Euler(yawPitch.x, yawPitch.y, 0, 'YXZ')) };
        }
        let moveWorld = null;
        if (w) {
            const s1 = world.scale?.[0] ?? s0;
            const anchor = toNode ? end.position : focusLocal;
            const p1 = world.position ? new Vector3().fromArray(world.position) : p0.clone().addScaledVector(anchor, s0 - s1);
            moveWorld = { object: w, p0, s0, p1, s1 };
        }
        return { path: new CameraMove({ start, end, from: fromLocal, focus: focusLocal, world: moveWorld, durationS }), world: moveWorld };
    }

    #bounds(node) {
        const own = node.boundingSphere?.();
        if (own) return own;
        const spheres = [];
        node.object.traverse((o) => {
            const child = this.#nodes.get(o.name);
            if (child && child !== node && child.object === o && this.#shown(child)) spheres.push(child.boundingSphere?.());
        });
        const found = spheres.filter(Boolean);
        if (!found.length) return new Sphere(node.object.getWorldPosition(new Vector3()), 0);
        const union = found[0].clone();
        for (const sphere of found.slice(1)) union.union(sphere);
        return union;
    }

    #stepFlight(flight, dtS) {
        flight.elapsedS += dtS;
        const pose = (flight.pose = flight.path.sample(flight.elapsedS, flight.pose ?? undefined));
        if (pose.fade !== undefined) this.#screenFade().opacity = flight.path.done(flight.elapsedS) ? 0 : pose.fade;
        if (flight.open) {
            const { splats, site, from, radiusM } = flight.open;
            const { to, scale } = this.#slotWorld(site);
            const elapsed = Math.min(1, flight.elapsedS / flight.path.durationS);
            const progress = 1 - (flight.open.progress ? flight.open.progress(elapsed) : elapsed);
            splats.gather = progress > 0 ? { progress, from, to, radiusM, scale, spread: this.#modes.options.spread } : null;
        }
        if (flight.world) {
            flight.world.object.position.copy(pose.worldPosition);
            flight.world.object.scale.setScalar(pose.worldScale);
        }
        if (flight.object) {
            if (pose.hasPosition) flight.object.position.copy(pose.position);
            if (pose.hasQuaternion) flight.object.quaternion.copy(pose.quaternion);
            if (pose.hasScale) flight.object.scale.copy(pose.scale);
        } else {
            this.cameraPose = pose;
        }
        if (!flight.path.done(flight.elapsedS)) return;
        this.#flights.splice(this.#flights.indexOf(flight), 1);
        if (!flight.object && flight.node.returnControl !== false) this.#releaseCamera = true;
        if (flight.path.durationS > 0) this.#inScope(flight.scope, this.#emit, flight.node.def.id, 'ended');
    }

    #warnOnce(message) {
        if (this.#warned.has(message)) return;
        this.#warned.add(message);
        console.warn(message);
    }
}
