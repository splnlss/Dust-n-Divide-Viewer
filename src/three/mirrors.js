import { BufferAttribute, MeshBasicNodeMaterial, PerspectiveCamera, SRGBColorSpace, Vector3 } from 'three/webgpu';
import { attribute, texture } from 'three/tsl';
import { VideoFrames } from './VideoFrames.js';

export const MIRROR_TILE = { width: 256, height: 160 };
export const MIRROR_GLASS = { center: 'mirror_glass_center', sides: 'mirror_glass_side' };
const SHARE_OF_TILE = 0.94;
const AIMS = [new Vector3(0, -0.03, -1), new Vector3(-0.12, -0.05, -1), new Vector3(0.12, -0.05, -1)].map((aim) => aim.normalize());

export const hasMirrorGlass = (model) => Object.values(MIRROR_GLASS).every((name) => model.getObjectByName(name)?.geometry);

function glassParts(model) {
    model.updateMatrixWorld(true);
    const toModel = model.matrixWorld.clone().invert();
    const points = (mesh) => Array.from({ length: mesh.geometry.attributes.position.count }, (_, index) => ({ mesh, index, at: new Vector3().fromBufferAttribute(mesh.geometry.attributes.position, index).applyMatrix4(mesh.matrixWorld).applyMatrix4(toModel) }));
    const center = points(model.getObjectByName(MIRROR_GLASS.center));
    const sides = points(model.getObjectByName(MIRROR_GLASS.sides));
    return [center, sides.filter(({ at }) => at.x < 0), sides.filter(({ at }) => at.x >= 0)];
}

export function mirrorViews(model, eyeM) {
    const eye = new Vector3(...eyeM);
    return glassParts(model).map((glass, tile) => {
        const middle = glass.reduce((sum, { at }) => sum.add(at), new Vector3()).divideScalar(glass.length);
        const normal = eye.clone().sub(middle).normalize().add(AIMS[tile]).normalize();
        const flat = glass.map(({ at }) => at.clone().addScaledVector(normal, -normal.dot(at.clone().sub(middle))));
        const camera = new PerspectiveCamera(90, MIRROR_TILE.width / MIRROR_TILE.height, 0.05, 20000);
        camera.position.copy(eye).addScaledVector(normal, -2 * normal.dot(eye.clone().sub(middle)));
        camera.lookAt(middle);
        camera.updateMatrixWorld(true);
        const seen = flat.map((at) => at.clone().applyMatrix4(camera.matrixWorldInverse));
        const tangent = Math.max(...seen.map(({ x, y, z }) => Math.max(Math.abs(y / z), Math.abs(x / z) / camera.aspect))) / SHARE_OF_TILE;
        camera.fov = (Math.atan(tangent) * 360) / Math.PI;
        camera.near = Math.max(0.05, 1.2 * camera.position.distanceTo(middle));
        camera.updateProjectionMatrix();
        const uvs = seen.map(({ x, y, z }) => [0.5 - (0.5 * x) / (z * tangent * camera.aspect), 0.5 - (0.5 * y) / (z * tangent)]);
        return { camera, glass, uvs, tile };
    });
}

export class Mirrors {
    #frames;
    #material;

    constructor(model, { src, eyeM }) {
        const video = Object.assign(document.createElement('video'), { crossOrigin: 'anonymous', preload: 'auto', playsInline: true, muted: true, src });
        this.video = video;
        this.#frames = new VideoFrames(video);
        this.#frames.texture.colorSpace = SRGBColorSpace;
        this.#material = new MeshBasicNodeMaterial();
        this.#material.colorNode = texture(this.#frames.texture, attribute('mirrorUv', 'vec2')).rgb;
        const views = mirrorViews(model, eyeM);
        for (const { glass, uvs, tile } of views) {
            glass.forEach(({ mesh, index }, i) => {
                const { geometry } = mesh;
                if (!geometry.attributes.mirrorUv) geometry.setAttribute('mirrorUv', new BufferAttribute(new Float32Array(geometry.attributes.position.count * 2), 2));
                geometry.attributes.mirrorUv.setXY(index, (tile + uvs[i][0]) / views.length, uvs[i][1]);
                mesh.material = this.#material;
            });
        }
    }

    update() {
        this.#frames.update();
    }

    dispose() {
        this.video.pause();
        this.video.removeAttribute('src');
        this.video.load();
        this.#frames.dispose?.();
        this.#material.dispose();
    }
}
