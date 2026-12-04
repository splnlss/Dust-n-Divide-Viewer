import { Euler, Group, Quaternion, Sphere, Vector3 } from 'three/webgpu';
import { ModeSwitch } from '../modes.js';
import { createNode } from './nodes.js';
import { CameraMove, FadeCut, FlipMove, FlightPath, OrbitMove } from '../transitions/moves.js';
import { ScreenFade } from '../transitions/ScreenFade.js';
import { windSpeed } from './gusts.js';

const RAD_TO_DEG = 180 / Math.PI;
const UP = new Vector3(0, 1, 0);

export const STORY_DEFAULTS = {
    budget: 1_000_000,
    xrBudget: 1_000_000,
    tileErrorTarget: 6,
    xrTileErrorTarget: 12,
    linkColor: 0xffc966,
    linkHoverColor: 0xffffff,
    linkLabelHeight: 0.16,
    eyeHeight: 1.6,
    attention: { node: null, distanceM: 1.5, heightM: 1 },
    sky: { zenith: [0.24, 0.45, 0.78], horizon: [0.72, 0.83, 0.93], ground: [0.38, 0.38, 0.36] },
};

export function defaultAssetUrl(story, path) {
    return /^[a-z]+:\/\//i.test(path) ? path : new URL(path, story.asset_base || location.href).href;
}
const FRAME_PITCH_RAD = 25 / RAD_TO_DEG;
const WARM_LIMIT_MS = 8000;
const WIND_CHANGE_S = 3;
const GUSTS_HZ = 0.15;

const windAt = ({ direction = [1, 0, 0], minMps = 0, maxMps = minMps, gustsHz = GUSTS_HZ } = {}) => ({ direction: new Vector3().fromArray(direction).normalize(), minMps, maxMps, gustsHz });

export class World extends Group {
    cameraPose = null;
    #ctx;
    #rules;
    #sequence;
    #current = -1;
    #point = null;
    #onNavigate;
    #nodes = new Map();
    #onCamera = [];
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
    #visitor;
    #space = 0;
    #spaceTarget = 0;
    #spaceLook = {};
    #wind = { from: windAt(), to: windAt(), now: windAt(), phase: 0, speedMps: 0, elapsedS: 0, durationS: 0 };

    constructor({ renderer, story, scene, camera, xr = () => renderer.xr.isPresenting, visitor = null, onNavigate = () => {}, options = {}, assetUrl = defaultAssetUrl }) {
        super();
        this.#visitor = visitor ?? (() => this.#visitorFromCamera());
        this.#ctx = { renderer, story, camera, xr, sky: scene.sky ?? options.sky ?? STORY_DEFAULTS.sky, options: { ...STORY_DEFAULTS, ...options }, assetUrl: (path) => assetUrl(story, path), warnOnce: (message) => this.#warnOnce(message), windMps: [0, 0, 0] };
        this.#rules = scene.graph?.rules ?? [];
        this.#sequence = scene.graph?.sequence ?? [];
        this.#onNavigate = onNavigate;
        this.#modes = new ModeSwitch(options.diorama);
        this.#build(scene.nodes ?? [], this);
        const firstLook = this.#nodes.get(this.#sequence[0])?.props.space;
        if (firstLook) {
            this.#space = this.#spaceTarget = 1;
            this.#spaceLook = firstLook;
        }
    }

    async load({ onProgress = () => {} } = {}) {
        this.updateMatrixWorld(true);
        const shown = [];
        for (const node of this.#nodes.values()) {
            if (!node.load) continue;
            if (this.#shown(node)) shown.push(this.#ensureLoaded(node));
            else if (node.props.preload) this.#ensureLoaded(node);
        }
        const steps = shown.length + 1;
        let done = 0;
        onProgress(0);
        await Promise.all(shown.map((loading) => loading.then(() => onProgress(++done / steps))));
        await this.#warmTilesets();
        onProgress(1);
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

    start() {
        this.#placeAttention();
        this.#emit('scene', 'start');
        if (this.#sequence.length) this.#goToStoryPoint(this.#sequence[0]);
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

    goToStoryPoint(id) {
        this.#goToStoryPoint(id);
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

    spawn() {
        const entries = [...this.#nodes.values()].filter((node) => node.def.type === 'EntryPoint');
        const entry = entries.find((node) => node.props.default) ?? entries[0];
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
            this.#run(timer.action);
        }
        for (const tween of [...this.#tweens]) this.#stepTween(tween, dtS);
        for (const flight of [...this.#flights]) this.#stepFlight(flight, dtS);
        this.#stepDiorama(dtS);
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
            else if (node.prepare && node.props.preload) node.prepare(camera);
        }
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
        const attention = this.#nodes.get(node)?.object;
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
        return this.#modes.progress > 0 || (!this.cameraPose && !!this.#dioramaCandidate());
    }

    get diorama() {
        return this.#modes.diorama;
    }

    get windSpeedMps() {
        return this.#wind.speedMps;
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
        this.#ctx.windMps = now.direction.clone().multiplyScalar(wind.speedMps).toArray();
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
        const frame = this.#dioramaFrames.get(this.#dioramaNode);
        if (frame) {
            if (this.#modes.progress === 0) this.#gatherInFront(frame);
            const center = frame.site.getWorldPosition(new Vector3());
            this.#modes.toggle({ camera: this.#ctx.camera, center, sceneRadiusM: frame.radiusM, floorY, ...this.#slotWorld(frame.site) });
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
        wheel.object.quaternion.setFromAxisAngle(UP, -Math.atan2(slot.x, slot.z));
        this.updateMatrixWorld(true);
        wheel.object.matrixWorld.clone().invert().multiply(siteWorld).decompose(site.position, site.quaternion, site.scale);
        this.updateMatrixWorld(true);
    }

    #slotWorld(site) {
        const slot = this.#slots.get(site);
        return { to: site.parent.localToWorld(slot.position.clone()), scale: site.parent.matrixWorld.getMaxScaleOnAxis() * slot.scale.x };
    }

    pickDiorama(raycaster) {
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
        const turning = this.#flights.some((flight) => flight.after);
        const spaceStep = turning ? 0 : dtS / this.#modes.options.durationS;
        this.#space = this.#spaceTarget > this.#space ? Math.min(this.#spaceTarget, this.#space + spaceStep) : Math.max(this.#spaceTarget, this.#space - spaceStep);
        this.#modes.update(dtS);
        this.#ctx.dioramaShare = this.#modes.share;
        this.#tintTilesetSkies();
        if (!this.#dioramaNode?.splats) return;
        const frame = this.#dioramaFrames.get(this.#dioramaNode);
        if (frame && this.#modes.progress > 0) this.#modes.follow(this.#slotWorld(frame.site));
        this.#dioramaNode.splats.gather = this.#modes.gather;
        if (this.#modes.progress === 0) this.#dioramaNode = null;
    }

    setXR() {
        for (const node of this.#nodes.values()) node.apply?.();
    }

    get splats() {
        return [...this.#nodes.values()].filter((node) => node.splats && this.#shown(node)).map((node) => node.splats);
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
        node.loading ??= node.load().catch((err) => console.warn(`Could not load ${node.def.id}:`, err));
        return node.loading;
    }

    #loadShown(root) {
        root.object.traverse((o) => {
            const node = this.#nodes.get(o.name);
            if (node?.object === o && node.load && this.#shown(node)) this.#ensureLoaded(node);
        });
    }

    #emit(id, event) {
        for (const rule of this.#rules) {
            if (rule.when.node !== id || rule.when.event !== event) continue;
            for (const action of rule.then) {
                if (action.delayS > 0) this.#timers.push({ atS: this.#timeS + action.delayS, action });
                else this.#run(action);
            }
        }
    }

    #run(action) {
        const args = action.args ?? {};
        if (action.node === 'scene') {
            if (action.do === 'goToScene') this.#onNavigate(args.scene, args.entry);
            else if (action.do === 'goToStoryPoint') this.#goToStoryPoint(args.point);
            else if (action.do === 'next') this.next();
            else if (action.do === 'back') this.back();
            return;
        }
        const node = this.#nodes.get(action.node);
        if (!node) return this.#warnOnce(`No node "${action.node}"`);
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
            case 'stop':
            case 'pause':
                node.stop?.();
                this.#flights = this.#flights.filter((flight) => flight.node !== node);
                if (node.target === 'camera') this.#releaseCamera = true;
                break;
            case 'set':
                this.#set(node, args);
                break;
            case 'transform':
                this.#transform(node, args);
                break;
            default:
                this.#warnOnce(`${action.do} is not supported yet`);
        }
    }

    #goToStoryPoint(id) {
        const point = this.#nodes.get(id);
        if (point?.def.type !== 'StoryPoint') return this.#warnOnce(`No story point "${id}"`);
        this.#timers = [];
        this.#tweens = [];
        if (this.#flights.some((flight) => !flight.object)) this.#releaseCamera = true;
        for (const flight of this.#flights) if (flight.open) flight.open.splats.gather = null;
        this.#flights = [];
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
        this.#moveCamera(point);
        this.#emit(id, 'enter');
    }

    #moveCamera(point) {
        const transition = point.props.transition ?? 'fly';
        if (transition === 'none') return;
        this.updateMatrixWorld(true);
        const camera = this.#ctx.camera;
        camera.updateMatrixWorld(true);
        const start = { position: camera.getWorldPosition(new Vector3()), quaternion: camera.getWorldQuaternion(new Quaternion()) };
        const end = { position: point.object.getWorldPosition(new Vector3()), quaternion: point.object.getWorldQuaternion(new Quaternion()) };
        if (transition === 'fade') return this.#fly(point, new FadeCut({ end, durationS: point.props.durationS ?? 1.2 }), null);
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
        this.#fly(point, new CameraMove({ start, end, focus, durationS: point.props.durationS }), null);
    }

    #screenFade() {
        if (!this.#screen) {
            this.#screen = new ScreenFade();
            this.#ctx.camera.add(this.#screen);
        }
        return this.#screen;
    }

    #set(node, { uniforms, durationS = 0, ...props }) {
        if (uniforms && node.uniforms) {
            this.#tweens = this.#tweens.filter((tween) => tween.node !== node);
            const from = Object.fromEntries(Object.keys(uniforms).map((key) => [key, structuredClone(node.uniforms[key] ?? uniforms[key])]));
            const tween = { node, from, to: uniforms, durationS, elapsedS: 0 };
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
        if (tween.durationS > 0) this.#emit(tween.node.def.id, 'ended');
    }

    #transform(node, { position, quaternion, scale, durationS = 0 }) {
        const o = node.object;
        const keys = [
            { atS: 0, position: o.position.toArray(), quaternion: o.quaternion.toArray(), scale: o.scale.toArray() },
            { atS: durationS, position: position ?? o.position.toArray(), quaternion: quaternion ?? o.quaternion.toArray(), scale: scale ?? o.scale.toArray() },
        ];
        this.#fly(node, new FlightPath({ keys }), o);
    }

    #turnToFront(site, wheel, degPerS, then) {
        this.updateMatrixWorld(true);
        const inWheelParent = wheel.object.parent.worldToLocal(site.getWorldPosition(new Vector3())).sub(wheel.object.position);
        const angleRad = -Math.atan2(inWheelParent.x, inWheelParent.z);
        if (Math.abs(angleRad) < 0.01) return then();
        const quaternion = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), angleRad).multiply(wheel.object.quaternion);
        const durationS = Math.max(0.4, (Math.abs(angleRad) * 180) / Math.PI / degPerS);
        const o = wheel.object;
        const keys = [
            { atS: 0, quaternion: o.quaternion.toArray() },
            { atS: durationS, quaternion: quaternion.toArray() },
        ];
        this.#flights = this.#flights.filter((flight) => flight.object !== o);
        const flight = { node: wheel, path: new FlightPath({ keys }), object: o, elapsedS: 0, pose: null, after: then };
        this.#flights.push(flight);
        this.#stepFlight(flight, 0);
    }

    #fly(node, path, object = node.target === 'camera' ? null : this.#nodes.get(node.target)?.object) {
        if (object === undefined) return this.#warnOnce(`Flight ${node.def.id} has no target "${node.target}"`);
        this.#flights = this.#flights.filter((flight) => flight.node !== node);
        const flight = { node, path, object, elapsedS: 0, pose: null };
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

    #playOpen(node, { splat, entry, radiusM = 25, wheel, turnDegPerS = 100 }, durationS = this.#modes.options.durationS) {
        const site = this.#nodes.get(node.target)?.object;
        const splatNode = this.#nodes.get(splat);
        const entryNode = this.#nodes.get(entry);
        if (!site || !splatNode?.splats || !entryNode) return this.#warnOnce(`Flight ${node.def.id} opens a node that does not exist or has not loaded`);
        const wheelNode = this.#nodes.get(wheel) ?? null;
        for (const [other, slot] of this.#slots) {
            if (other === site) continue;
            other.position.copy(slot.position);
            other.scale.copy(slot.scale);
        }
        if (!this.#slots.has(site)) this.#slots.set(site, { position: site.position.clone(), scale: site.scale.clone() });
        if (wheelNode) return this.#turnToFront(site, wheelNode, turnDegPerS, () => this.#openSite(node, { site, splatNode, entryNode, radiusM, wheelNode }, durationS));
        this.#openSite(node, { site, splatNode, entryNode, radiusM, wheelNode }, durationS);
    }

    #openSite(node, { site, splatNode, entryNode, radiusM, wheelNode }, durationS) {
        this.updateMatrixWorld(true);
        const camera = this.#ctx.camera;
        camera.updateMatrixWorld(true);
        const eye = camera.getWorldPosition(new Vector3());
        const entryInSite = site.worldToLocal(entryNode.object.getWorldPosition(new Vector3()));
        const parentScale = site.parent.matrixWorld.getMaxScaleOnAxis();
        site.scale.setScalar(1 / parentScale);
        site.updateMatrixWorld(true);
        const siteWorld = eye.clone().sub(entryInSite.applyQuaternion(site.getWorldQuaternion(new Quaternion())));
        site.position.copy(site.parent.worldToLocal(siteWorld));
        this.updateMatrixWorld(true);
        const scale = site.scale.toArray();
        this.#fly(node, new FlightPath({ keys: [{ atS: 0, scale }, { atS: durationS, scale }] }), site);
        const flight = this.#flights.at(-1);
        flight.open = { splats: splatNode.splats, site, from: site.getWorldPosition(new Vector3()), radiusM };
        this.#dioramaFrames.set(splatNode, { site, radiusM, wheel: wheelNode });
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
            const progress = 1 - Math.min(1, flight.elapsedS / flight.path.durationS);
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
        if (flight.after) flight.after();
        else if (flight.path.durationS > 0) this.#emit(flight.node.def.id, 'ended');
    }

    #warnOnce(message) {
        if (this.#warned.has(message)) return;
        this.#warned.add(message);
        console.warn(message);
    }
}
