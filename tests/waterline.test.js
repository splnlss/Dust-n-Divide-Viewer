import assert from 'node:assert/strict';
import test from 'node:test';
import { Euler, Matrix4, PerspectiveCamera, Quaternion, Vector3, Vector4 } from 'three/webgpu';
import { World } from '../src/story/World.js';
import { clearWaterline, writeWaterline } from '../src/three/waterline.js';

const smoothstep = (v) => {
    const t = Math.min(Math.max(v, 0), 1);
    return t * t * (3 - 2 * t);
};

function shareLeft(reach, splatMatrix, pointWorld) {
    const rows = [new Vector4(), new Vector4(), new Vector4()];
    if (reach) writeWaterline(reach, splatMatrix, ...rows);
    else clearWaterline(...rows);
    const local = pointWorld.clone().applyMatrix4(splatMatrix.clone().invert());
    const [along, above, across] = rows.map((row) => row.dot(new Vector4(local.x, local.y, local.z, 1)));
    return Math.abs(along) > 1 || Math.abs(across) > 1 ? 1 : 1 - smoothstep(-above);
}

test('splats fade out under the water inside the reach and nowhere else', () => {
    const turn = new Quaternion().setFromEuler(new Euler(0, 0.4, 0.002));
    const site = new Matrix4().compose(new Vector3(30, -4, 12), new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 1.1), new Vector3(1, 1, 1));
    const matrix = site.clone().multiply(new Matrix4().compose(new Vector3(100, 3, -5), turn, new Vector3(120, 1, 11)));
    const splats = site.clone().multiply(new Matrix4().makeRotationX(Math.PI));
    const at = (along, aboveM, across) => shareLeft({ matrix, depthM: 0.12 }, splats, new Vector3(along, aboveM, across).applyMatrix4(matrix));
    assert.equal(at(0, 0.5, 0), 1);
    assert.ok(Math.abs(at(0.5, -0.06, 0.5) - 0.5) < 1e-6);
    assert.ok(at(-0.9, -0.12, 0.9) < 1e-6);
    assert.equal(at(0, -1, 1.05), 1);
    assert.equal(at(1.05, -1, 0), 1);
    assert.equal(shareLeft(null, splats, new Vector3(0, -50, 0)), 1);
});

test('waterline effects reach their splats, one entry per effect', async (t) => {
    const { GaussianSplats } = await import('../src/three/GaussianSplats.js');
    t.mock.method(GaussianSplats.prototype, 'load', async function () {
        Object.defineProperty(this, 'ready', { value: true });
        this.scene = { center: [0, 0, 0], radius: 1 };
    });
    const reach = (id, x) => ({ id, type: 'ShaderEffect', position: [x, 3, 0], scale: [50, 1, 11], props: { effect: 'waterline', targets: ['scan'], uniforms: { depthM: 0.12 } } });
    const scene = { nodes: [{ id: 'scan', type: 'GaussianSplat', props: { src: 'model', preload: true } }, reach('west', -60), reach('east', 60)], graph: { rules: [] } };
    const world = new World({ scene, story: {}, camera: new PerspectiveCamera(), assetUrl: () => 'model', renderer: { backend: { isWebGPUBackend: true }, xr: {}, compileAsync: async () => {} } });
    try {
        await world.load();
        world.start();
        const camera = new PerspectiveCamera();
        for (let i = 0; i < 5; i++) {
            world.update(1 / 60, camera);
            await new Promise((resolve) => setTimeout(resolve));
        }
        const [splats] = world.splats;
        assert.deepEqual([...splats.waterlines.keys()], ['west', 'east']);
        assert.equal(splats.waterlines.get('east').depthM, 0.12);
    } finally {
        world.dispose();
    }
});
