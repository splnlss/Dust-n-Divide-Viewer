import { Box3, Group, MathUtils, Raycaster, Sphere, Vector3 } from 'three/webgpu';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { TilesRenderer } from '3d-tiles-renderer';
import { GLTFExtensionsPlugin } from '3d-tiles-renderer/plugins';
import { TileEffects } from './tileEffects.js';
import { COURSE_ARRIVED_AT, CrumbleDust, siteSignature } from './CrumbleDust.js';
import { CrumbleBodies } from './CrumbleBodies.js';
import { CRUMB_M } from './crumble.js';
import { SurfaceCapture } from './surfaceCapture.js';

const MAX_STEP_S = 0.1;
const CAPTURE_BUDGET_MS = 6;
const CAPTURE_SETTLE_MS = 1000;
const ALL_DUST_AT = 1.05;
const DUST_FADED_AFTER_LIVES = 1.5;
const GATHER_START = 0.35;
const GATHER_END = 1.3;
const MIN_FLIGHT = 0.2;
const ELEVATION_SAMPLES_PER_TILE = 1500;
const ALL_LANDED_AFTER_S = 1;
const GRAVITY_MPS2 = 9.8;

export class Tileset extends Group {
    #renderer;
    #tiles = null;
    #releaseTileListeners;
    #streamUser;
    #camera = null;
    #raycaster = new Raycaster();
    #errorTarget;
    #capture = new SurfaceCapture();
    #effects = new TileEffects(this.#capture);
    #elevations = new WeakMap();
    #sphere = new Sphere();
    #crumbleS = 0;
    #lastUpdateMs = performance.now();
    #dust = null;
    #bodies = null;
    #relief = null;
    #lastModelMs = 0;
    revealCenter = new Vector3();
    dissolve = 0;
    dissolveDurationS = 3;
    dissolveCenter = new Vector3();
    unitFrame = null;
    dissolveThicknessM = 1;
    dust = null;
    shadow = null;

    constructor(renderer, { errorTarget = 6 } = {}) {
        super();
        this.#renderer = renderer;
        this.#errorTarget = errorTarget;
    }

    get errorTarget() {
        return this.#errorTarget;
    }

    set errorTarget(value) {
        this.#errorTarget = value;
        if (this.#tiles) this.#tiles.errorTarget = value;
    }

    get reveal() {
        return this.#effects.reveal.value;
    }
    set reveal(progress) {
        this.#effects.reveal.value = progress;
    }

    get tint() {
        return this.#effects.tint.value.toArray();
    }
    set tint(rgb) {
        this.#effects.tint.value.fromArray(rgb ?? [1, 1, 1]);
    }

    get exposure() {
        return this.#effects.exposure.value;
    }
    set exposure(value) {
        this.#effects.exposure.value = value;
    }

    setOverlay({ texture = null, bounds = [0, 0, 1, 1], opacity = 1 } = {}) {
        const effects = this.#effects;
        if (texture) effects.overlay.value = texture;
        effects.overlayBounds.value.set(bounds[0], bounds[1], bounds[2] - bounds[0], bounds[3] - bounds[1]);
        effects.overlayOpacity.value = opacity;
    }

    get ready() {
        return this.#capture.warmed;
    }

    get rivers() {
        return this.#effects.rivers.value;
    }
    set rivers(progress) {
        this.#effects.rivers.value = progress;
    }

    setSky({ zenith, horizon, ground }) {
        const effects = this.#effects;
        effects.skyZenith.value.fromArray(zenith);
        effects.skyHorizon.value.fromArray(horizon);
        effects.skyGround.value.fromArray(ground);
    }

    setEdgeFade(fade) {
        const effects = this.#effects;
        effects.edgeRadius.value = fade ? fade.radius : 1e9;
        effects.edgeFeather.value = fade ? Math.max(fade.feather, 1e-3) : 1;
        if (fade) effects.edgeCenter.value.set(fade.center.x, fade.center.z);
    }

    get snow() {
        return this.#effects.snow.value;
    }
    set snow(cover) {
        this.#effects.snow.value = cover;
    }

    get sculpt() {
        return this.#effects.sculpt.value;
    }
    set sculpt(progress) {
        this.#effects.sculpt.value = progress;
    }

    get opacity() {
        return this.#effects.opacity.value;
    }
    set opacity(value) {
        this.#effects.opacity.value = value;
    }

    get tiles() {
        return this.#tiles;
    }

    // Share the stream, its decoded models and page cache. Material graphs
    // switch to this instance's uniforms and capture. Crumble simulation and
    // render targets remain private, including those of the parked owner.
    borrowStream(source) {
        const tiles = source.#tiles;
        if (!tiles || this.#tiles || source.#streamUser) throw new Error('Tileset stream is unavailable.');
        const visible = tiles.group.visible;
        function bind(effects) {
            tiles.forEachLoadedModel(scene => scene.traverse(object => {
                if (object.isMesh && object.material?.isNodeMaterial) effects.bindMaterial(object.material);
            }));
        }
        if (source.#camera) tiles.deleteCamera(source.#camera);
        source.#streamUser = this;
        this.#tiles = tiles;
        this.add(tiles.group);
        tiles.errorTarget = this.errorTarget;
        bind(this.#effects);
        return () => {
            if (this.#camera) tiles.deleteCamera(this.#camera);
            this.#camera = this.#tiles = null;
            source.#streamUser = undefined;
            source.add(tiles.group);
            if (source.#camera) tiles.setCamera(source.#camera);
            tiles.errorTarget = source.errorTarget;
            tiles.group.visible = visible;
            bind(source.#effects);
        };
    }

    load(url) {
        this.#disposeTiles();
        this.#capture.invalidate();
        this.#relief = null;
        const tiles = new TilesRenderer(url);
        tiles.registerPlugin(new GLTFExtensionsPlugin({ meshoptDecoder: MeshoptDecoder }));
        tiles.errorTarget = this.#errorTarget;
        const onModel = ({ scene }) => {
            const user = this.#streamUser ?? this;
            user.#effects.apply(scene);
            user.#lastModelMs = this.#lastModelMs = performance.now();
            if (user.dissolve <= 0) user.#capture.invalidate();
            if (user !== this && this.dissolve <= 0) this.#capture.invalidate();
        };
        tiles.addEventListener('load-model', onModel);
        tiles.group.rotation.x = -Math.PI / 2;
        this.add(tiles.group);
        this.#tiles = tiles;
        const { promise, resolve, reject } = Promise.withResolvers();
        const onRoot = () => resolve(this);
        const onError = ({ tile, error }) => {
            if (!tile) reject(error);
        };
        tiles.addEventListener('load-root-tileset', onRoot);
        tiles.addEventListener('load-error', onError);
        this.#releaseTileListeners = () => {
            tiles.removeEventListener('load-model', onModel);
            tiles.removeEventListener('load-root-tileset', onRoot);
            tiles.removeEventListener('load-error', onError);
            reject(new DOMException('Tileset disposed', 'AbortError'));
        };
        try {
            tiles.update();
        } catch (error) {
            reject(error);
        }
        return promise;
    }

    update(camera) {
        const tiles = this.#tiles;
        if (!tiles) return;
        if (camera !== this.#camera) {
            if (this.#camera) tiles.deleteCamera(this.#camera);
            tiles.setCamera(camera);
            this.#camera = camera;
        }
        tiles.setResolutionFromRenderer(camera, this.#renderer);
        // The XR camera's world matrix already includes the rig; recomputing it from its parentless local matrix would drop it.
        if (!camera.isArrayCamera) camera.updateMatrixWorld();
        this.updateMatrixWorld();
        const crumbled = this.#crumbled();
        tiles.group.visible = !crumbled;
        if (!crumbled) tiles.update();
        const nowMs = performance.now();
        const dtS = Math.min((nowMs - this.#lastUpdateMs) / 1000, MAX_STEP_S);
        this.#lastUpdateMs = nowMs;
        const sphere = this.boundingSphere(this.#sphere);
        if (!sphere) return;
        this.#effects.revealCenter.value.copy(this.revealCenter);
        this.#effects.revealRadius.value = Math.max(1e-3, this.revealCenter.distanceTo(sphere.center) + sphere.radius);
        if (this.sculpt < 1 || this.rivers < 1 || this.snow > 0 || (this.shadow && (!this.#relief || (this.shadow.progress ?? 1) < 1))) this.#measureRelief(sphere);
        this.#applyShadow();
        this.#crumble(sphere, dtS);
        this.#warmUpCapture(sphere);
    }

    #warmUpCapture(sphere) {
        const settled = performance.now() - this.#lastModelMs > CAPTURE_SETTLE_MS && this.#tiles.loadProgress >= 1;
        if (this.#capture.warmed || this.dissolve > 0 || !settled) return;
        this.#capture.warmUp(this.#renderer, this.#tiles.group, sphere, CAPTURE_BUDGET_MS);
        if (!this.#capture.warmed) return;
        this.#syncCrumbleUnit();
        this.#startBodies();
        this.#bodies.stop();
    }

    #crumble(sphere, dtS) {
        const fx = this.#effects.crumble;
        if (this.dissolve <= 0) {
            this.#crumbleS = 0;
            fx.time.value = 0;
            this.#dust?.stop();
            this.#bodies?.stop();
            for (const site of this.dust?.into ?? []) site.splats.materialize = null;
            return;
        }
        if (this.#crumbleS === 0) {
            this.#syncCrumbleUnit();
            fx.center.value.copy(this.dissolveCenter);
            fx.radius.value = this.#reachFrom(this.dissolveCenter);
            fx.durationS.value = this.dissolveDurationS;
            this.updateMatrixWorld(true);
            this.#capture.capture(this.#renderer, this.#tiles.group, sphere);
            this.#startBodies();
            if (this.dust) this.#startDust();
        }
        this.#crumbleS = this.dissolve < 1 ? Math.max(this.#crumbleS, this.dissolve * this.dissolveDurationS) : this.#crumbleS + dtS;
        fx.time.value = this.#crumbleS;
        fx.wind.value.fromArray(this.dust?.windMps ?? [0, 0, 0]).multiplyScalar(fx.unit.value);
        if (this.#crumbled()) this.#bodies?.stop();
        else this.#bodies?.step();
        const gather = this.#gatherWindow();
        for (const site of this.dust?.into ?? []) site.splats.materialize = { origin: site.origin, toward: site.toward, radius: site.radius, height: site.height, startS: gather.startS, endS: gather.endS, timeS: this.#crumbleS };
        const gathering = this.#dust?.sites.length > 0;
        const doneS = gathering ? gather.endS + ALL_LANDED_AFTER_S : this.dissolveDurationS * ALL_DUST_AT + (this.dust?.lifeS ?? 4) * DUST_FADED_AFTER_LIVES;
        if (this.#crumbleS > doneS) this.#dust?.stop();
        else this.#dust?.step(dtS);
    }

    #syncCrumbleUnit() {
        const fx = this.#effects.crumble;
        this.updateMatrixWorld(true);
        fx.unit.value = this.unitFrame ? this.unitFrame.matrixWorld.getMaxScaleOnAxis() : 1;
        fx.gravity.value = this.dust?.course ? 0 : GRAVITY_MPS2 * fx.unit.value;
    }

    get dustLead() {
        const share = Math.min(this.#crumbleS / (this.#gatherWindow().startS * COURSE_ARRIVED_AT), 1);
        return share * share * (3 - 2 * share);
    }

    #gatherWindow() {
        const durationS = this.dissolveDurationS;
        return { startS: durationS * GATHER_START, endS: durationS * GATHER_END, minFlightS: durationS * MIN_FLIGHT };
    }

    #crumbled() {
        return this.dissolve > 0 && this.#crumbleS > this.dissolveDurationS * ALL_DUST_AT;
    }

    #measureElevation(domeShape) {
        const effects = this.#effects;
        const center = effects.sculptCenter.value;
        const radius = effects.sculptRadius.value;
        const shape = domeShape.toFixed(2);
        const vertex = new Vector3();
        let sum = 0;
        let count = 0;
        let peak = -Infinity;
        this.#tiles.group.traverse((o) => {
            const positions = o.isMesh && o.visible && o.geometry.attributes.position;
            if (!positions) return;
            let measured = this.#elevations.get(o.geometry);
            if (measured?.shape !== shape) {
                measured = { shape, sum: 0, count: 0, peak: -Infinity };
                const stride = Math.max(1, Math.floor(positions.count / ELEVATION_SAMPLES_PER_TILE));
                for (let i = 0; i < positions.count; i += stride) {
                    const aboveDome = vertex.fromBufferAttribute(positions, i).applyMatrix4(o.matrixWorld).distanceTo(center) / radius - 1;
                    measured.sum += aboveDome;
                    measured.count++;
                    measured.peak = Math.max(measured.peak, aboveDome);
                }
                this.#elevations.set(o.geometry, measured);
            }
            sum += measured.sum;
            count += measured.count;
            peak = Math.max(peak, measured.peak);
        });
        if (!count) return;
        effects.reliefMean.value = (sum / count) * radius;
        effects.reliefPeak.value = peak * radius;
    }

    #measureRelief(sphere) {
        const bounds = new Box3();
        const corner = new Vector3();
        this.#tiles.group.traverse((o) => {
            if (!o.isMesh || !o.visible) return;
            if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
            const { min, max } = o.geometry.boundingBox;
            for (let i = 0; i < 8; i++) bounds.expandByPoint(corner.set(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z).applyMatrix4(o.matrixWorld));
        });
        const top = bounds.max.y;
        const rim = bounds.min.y;
        if (bounds.isEmpty() || top - rim < 1e-3) return;
        const center = new Vector3(sphere.center.x, 0, sphere.center.z);
        const reach = this.#reachFrom(center);
        const rise = top - rim;
        const radius = (reach * reach + rise * rise) / (2 * rise);
        this.#effects.sculptCenter.value.set(center.x, top - radius, center.z);
        this.#effects.sculptRadius.value = radius;
        this.#effects.sculptRim.value = rim;
        this.#effects.reach.value = Math.max(reach, 1e-3);
        if (this.snow > 0) this.#measureElevation(rise / reach);
        const position = this.getWorldPosition(new Vector3());
        this.#relief = { rim: rim - position.y, top: top - position.y, footprintCenter: bounds.getCenter(new Vector3()).setY(rim).sub(position) };
    }

    #applyShadow() {
        const effects = this.#effects;
        const shadow = this.shadow;
        effects.shadowOn.value = shadow && this.#relief ? 1 : 0;
        if (!shadow || !this.#relief) return;
        const { rim, top, footprintCenter } = this.#relief;
        const position = this.getWorldPosition(new Vector3());
        const feather = Math.max(shadow.featherM ?? 8, 1e-3);
        const progress = shadow.progress ?? 1;
        effects.shadowFeather.value = feather;
        const restY = rim + (shadow.restM ?? 6);
        effects.shadowRestY.value = shadow.sunrise ? position.y + restY : -1e9;
        if (!shadow.sunrise) {
            effects.shadowNormal.value.set(0, 1, 0);
            effects.shadowLine.value = position.y + top + feather + (restY - top - feather) * progress;
            return;
        }
        const azimuthRad = MathUtils.degToRad(shadow.azimuthDeg ?? 0);
        const elevationRad = MathUtils.degToRad(MathUtils.lerp(shadow.startDeg ?? -90, 90, MathUtils.smoothstep(progress, 0, 1)));
        const toLight = effects.shadowNormal.value.set(Math.sin(azimuthRad) * Math.cos(elevationRad), Math.sin(elevationRad), -Math.cos(azimuthRad) * Math.cos(elevationRad));
        const pivot = position.add(footprintCenter);
        pivot.y -= feather;
        effects.shadowLine.value = pivot.dot(toLight);
    }

    #reachFrom(center) {
        let reach = 1e-3;
        const corner = new Vector3();
        this.#tiles.group.traverse((o) => {
            if (!o.isMesh || !o.visible) return;
            if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
            const { min, max } = o.geometry.boundingBox;
            for (let i = 0; i < 8; i++) {
                corner.set(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z).applyMatrix4(o.matrixWorld);
                reach = Math.max(reach, Math.hypot(corner.x - center.x, corner.z - center.z));
            }
        });
        return reach;
    }

    #startBodies() {
        const columns = Math.ceil(this.#capture.size.value / (CRUMB_M * this.#effects.crumble.unit.value)) + 3;
        if (this.#bodies?.columns !== columns) {
            this.#bodies?.removeFromParent();
            this.#bodies?.dispose();
            this.#bodies = new CrumbleBodies(this.#renderer, this.#effects, this.#capture, columns);
            this.add(this.#bodies);
        }
        this.#bodies.start(this.dissolveThicknessM);
    }

    #startDust() {
        const count = this.dust.count ?? 100000;
        const sites = (this.dust.into ?? []).map((site) => ({ ...site, source: site.splats.gatherSource })).filter((site) => site.source?.ranges.length);
        if (this.#dust?.requested !== count || siteSignature(this.#dust.sites) !== siteSignature(sites)) {
            this.#dust?.removeFromParent();
            this.#dust?.dispose();
            this.#dust = new CrumbleDust(this.#renderer, this.#effects.crumble, this.#capture, { count, sites });
            this.add(this.#dust);
        }
        this.#dust.lifeS = this.dust.lifeS ?? 4;
        this.#dust.start({ ...this.#gatherWindow(), course: this.dust.course });
    }

    boundingSphere(target = new Sphere()) {
        if (!this.#tiles?.getBoundingSphere(target)) return null;
        this.updateMatrixWorld();
        return target.applyMatrix4(this.#tiles.group.matrixWorld);
    }

    hitTest(ray, maxDistance = 300) {
        if (!this.#tiles) return null;
        this.#raycaster.ray.copy(ray);
        this.#raycaster.far = maxDistance;
        return this.#raycaster.intersectObject(this.#tiles.group, true)[0]?.point ?? null;
    }

    dispose() {
        this.#disposeTiles();
        this.#dust?.dispose();
        this.#dust = null;
        this.#bodies?.dispose();
        this.#bodies = null;
        this.#capture.dispose();
    }

    #disposeTiles() {
        if (!this.#tiles) return;
        this.#releaseTileListeners();
        this.#releaseTileListeners = undefined;
        this.remove(this.#tiles.group);
        this.#tiles.dispose();
        this.#tiles = null;
        this.#camera = null;
    }
}
