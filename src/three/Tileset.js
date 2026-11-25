import { Group, Raycaster, Sphere } from 'three/webgpu';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { TilesRenderer } from '3d-tiles-renderer';
import { GLTFExtensionsPlugin } from '3d-tiles-renderer/plugins';

export class Tileset extends Group {
    #renderer;
    #tiles = null;
    #camera = null;
    #raycaster = new Raycaster();
    #errorTarget;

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

    get tiles() {
        return this.#tiles;
    }

    load(url) {
        this.#disposeTiles();
        const tiles = new TilesRenderer(url);
        tiles.registerPlugin(new GLTFExtensionsPlugin({ meshoptDecoder: MeshoptDecoder }));
        tiles.errorTarget = this.#errorTarget;
        tiles.group.rotation.x = -Math.PI / 2;
        this.add(tiles.group);
        this.#tiles = tiles;
        const loaded = new Promise((resolve, reject) => {
            tiles.addEventListener('load-root-tileset', () => resolve(this));
            tiles.addEventListener('load-error', ({ tile, error }) => {
                if (!tile) reject(error);
            });
        });
        tiles.update();
        return loaded;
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
        camera.updateMatrixWorld();
        this.updateMatrixWorld();
        tiles.update();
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
    }

    #disposeTiles() {
        if (!this.#tiles) return;
        this.remove(this.#tiles.group);
        this.#tiles.dispose();
        this.#tiles = null;
        this.#camera = null;
    }
}
