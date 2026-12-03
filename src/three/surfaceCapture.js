import { DepthTexture, DirectionalLight, FloatType, Group, HemisphereLight, NearestFilter, OrthographicCamera, RenderTarget, Scene, Sphere, Vector2, Vector3 } from 'three/webgpu';
import { Fn, float, ivec2, select, textureLoad, uniform, vec2, vec4 } from 'three/tsl';

export const CAPTURE_PX = 512;

const depthTarget = () => new RenderTarget(CAPTURE_PX, CAPTURE_PX, { depthTexture: new DepthTexture(CAPTURE_PX, CAPTURE_PX, FloatType) });

export class SurfaceCapture {
    #target = depthTarget();
    #depthCopy = depthTarget();
    colorTexture = this.#target.texture;
    origin = uniform(new Vector2());
    size = uniform(1);
    #top = uniform(0);
    #depthRangeM = uniform(1);
    #near = uniform(0);
    #reversed = uniform(0);
    #scene = new Scene();
    #holder = new Group();

    constructor() {
        for (const texture of [this.colorTexture, this.#target.depthTexture, this.#depthCopy.depthTexture]) texture.minFilter = texture.magFilter = NearestFilter;
        this.#holder.matrixAutoUpdate = false;
        const sun = new DirectionalLight(0xffe2bf, 2.2);
        sun.position.set(-0.4, 1, 0.5);
        this.#scene.add(this.#holder, new HemisphereLight(0xfff1de, 0x4a3724, 1.2), sun);
        const texelOf = (xz) =>
            ivec2(
                xz
                    .sub(this.origin)
                    .div(this.size)
                    .mul(CAPTURE_PX)
                    .clamp(0, CAPTURE_PX - 1),
            );
        this.surfaceAtTexel = Fn(([texel]) => {
            const stored = textureLoad(this.#depthCopy.depthTexture, texel).x;
            const depth = select(this.#reversed.greaterThan(0.5), float(1).sub(stored), stored);
            const xz = vec2(texel).add(0.5).div(CAPTURE_PX).mul(this.size).add(this.origin);
            const y = this.#top.sub(this.#near).sub(depth.mul(this.#depthRangeM));
            return vec4(xz.x, y, xz.y, select(depth.lessThan(0.9999), 1, 0));
        });
        this.surfaceAt = Fn(([xz]) => this.surfaceAtTexel(texelOf(xz)));
        this.colorAt = Fn(([xz]) => textureLoad(this.colorTexture, texelOf(xz)));
        this.heightAt = Fn(([xz, fallback]) => {
            const surface = this.surfaceAt(xz);
            return select(surface.w.greaterThan(0.5), surface.y, fallback);
        });
    }

    warmed = false;
    #pending = null;
    #cleared = false;
    #sphere = new Sphere();

    capture(renderer, group, sphere) {
        this.#pending = null;
        this.#withSetup(renderer, group, sphere, (camera) => renderer.render(this.#scene, camera));
        this.#finish(renderer);
        this.warmed = true;
    }

    warmUp(renderer, group, sphere, budgetMs) {
        const startMs = performance.now();
        if (!this.#pending) {
            this.#sphere.copy(sphere);
            this.#pending = [];
            group.traverseVisible((o) => o.isMesh && this.#pending.push(o));
            this.#cleared = false;
            if (!this.#pending.length) return (this.#pending = null);
        }
        const meshes = [];
        group.traverse((o) => o.isMesh && meshes.push(o));
        const shown = meshes.map((mesh) => mesh.visible);
        const autoClear = renderer.autoClear;
        this.#withSetup(renderer, group, this.#sphere, (camera) => {
            while (this.#pending.length && performance.now() - startMs < budgetMs) {
                const mesh = this.#pending.pop();
                if (!meshes.includes(mesh)) continue;
                for (const other of meshes) other.visible = other === mesh;
                renderer.autoClear = !this.#cleared;
                renderer.render(this.#scene, camera);
                this.#cleared = true;
            }
        });
        renderer.autoClear = autoClear;
        meshes.forEach((mesh, i) => (mesh.visible = shown[i]));
        if (this.#pending.length) return;
        this.#pending = null;
        this.warmed = true;
    }

    invalidate() {
        this.warmed = false;
        this.#pending = null;
    }

    #finish(renderer) {
        const target = renderer.getRenderTarget();
        renderer.setRenderTarget(this.#depthCopy);
        renderer.clear();
        renderer.setRenderTarget(target);
        renderer.copyTextureToTexture(this.#target.depthTexture, this.#depthCopy.depthTexture);
    }

    #withSetup(renderer, group, sphere, draw) {
        const parent = group.parent;
        parent.updateMatrixWorld(true);
        this.#holder.matrix.copy(parent.matrixWorld);
        this.#holder.matrixWorldNeedsUpdate = true;
        this.#holder.add(group);
        const r = sphere.radius;
        const camera = new OrthographicCamera(-r, r, r, -r, 0.01, r * 4);
        camera.position.copy(sphere.center).add(new Vector3(0, r * 2, 0));
        camera.up.set(0, 0, -1);
        camera.lookAt(sphere.center);
        camera.updateMatrixWorld();
        this.origin.value.set(sphere.center.x - r, sphere.center.z - r);
        this.size.value = r * 2;
        this.#top.value = camera.position.y;
        this.#near.value = camera.near;
        this.#depthRangeM.value = camera.far - camera.near;
        this.#reversed.value = renderer.reversedDepthBuffer ? 1 : 0;

        const xr = renderer.xr.enabled;
        const target = renderer.getRenderTarget();
        const clearAlpha = renderer.getClearAlpha();
        renderer.xr.enabled = false;
        renderer.setClearAlpha(0);
        renderer.setRenderTarget(this.#target);
        try {
            draw(camera);
        } finally {
            renderer.setRenderTarget(target);
            renderer.setClearAlpha(clearAlpha);
            renderer.xr.enabled = xr;
            parent.add(group);
        }
    }

    dispose() {
        this.#target.dispose();
        this.#depthCopy.dispose();
    }
}
