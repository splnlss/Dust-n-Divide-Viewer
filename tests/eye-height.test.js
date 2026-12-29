import assert from 'node:assert/strict';
import test from 'node:test';
import { Group, PerspectiveCamera, Vector3 } from 'three/webgpu';
import { World } from '../src/story/World.js';
import { GaussianSplats } from '../src/three/GaussianSplats.js';
import { XRNavigation } from '../src/three/navigation.js';

function headset(height, startFloorY) {
    const session = new EventTarget();
    session.inputSources = [];
    const space = new EventTarget();
    const position = { x: 0.25, y: height, z: -0.5 };
    const frame = { getViewerPose: () => ({ transform: { position } }) };
    const xr = Object.assign(new EventTarget(), {
        getSession: () => session, getReferenceSpace: () => space, getFrame: () => frame,
    });
    const nav = new XRNavigation({ xr }, new Group(), { startPosition: [8, 4.2, 6], startYaw: Math.PI / 2, startFloorY });
    xr.dispatchEvent(new Event('sessionstart'));
    function update() {
        nav.update(1 / 60);
        return nav.headWorld([position.x, position.y, position.z]);
    }
    return { nav, position, space, update };
}

for (const height of [1.2, 1.7]) {
    test(`local-floor tracking at ${height} m survives arrival, teleport, reset and a new scene`, () => {
        const { nav, position, space, update } = headset(height, 3);
        assert.deepEqual(update(), [8, 3 + height, 6]);
        assert.equal(nav.rig.position.y, 3);

        // A released arc hit is in reference-space metres.
        nav.aiming.set({}, { release: true, hit: [1, 0, 2] });
        assert.equal(update()[1], 3 + height);
        nav.aiming.set({}, { release: true, hit: [1, 2, 2] });
        assert.equal(update()[1], 5 + height);

        // A pending hit in the old reference space must not move the floor after recentering.
        nav.aiming.set({}, { release: true, hit: [1, -1, 2] });
        position.x = position.z = 0;
        position.y = height === 1.2 ? 1.7 : 1.2;
        space.dispatchEvent(new Event('reset'));
        assert.equal(update()[1], 5 + position.y);
        assert.equal(nav.rig.position.y, 5);

        nav.opts.startFloorY = 0;
        nav.placed = false;
        assert.deepEqual(update(), [8, position.y, 6]);
    });
}

test('an absolute head target still works when no starting floor is supplied', () => {
    assert.deepEqual(headset(1.7).update(), [8, 4.2, 6]);
});

test('opening a site aligns the stored Entry Point above the visitor floor at either head height', async t => {
    t.mock.method(GaussianSplats.prototype, 'load', async function () { Object.defineProperty(this, 'ready', { value: true }); });
    const scene = { nodes: [
        { id: 'site', type: 'Group', children: [
            { id: 'full', type: 'GaussianSplat', visible: false, props: { src: 'model' } },
            { id: 'entry', type: 'EntryPoint', position: [0, 1.6, 0] },
            { id: 'stairs', type: 'EntryPoint', position: [0, 3.6, 0] },
        ] },
        { id: 'open', type: 'Flight', props: { target: 'site', durationS: 0.1, open: { splat: 'full', entry: 'entry' } } },
        { id: 'blink', type: 'Flight', props: { target: 'site', open: { splat: 'full', entry: 'stairs', face: true } } },
    ], graph: { rules: [
        { when: { node: 'scene', event: 'start' }, then: [{ node: 'open', do: 'play' }] },
        { when: { node: 'site', event: 'move' }, then: [{ node: 'blink', do: 'play' }] },
    ] } };
    for (const height of [1.2, 1.7]) {
        const camera = new PerspectiveCamera();
        camera.position.set(2, 3 + height, 4);
        const world = new World({ scene, story: {}, camera, options: { entryEyeHeight: 1.6, eyeHeight: 1.2 },
            visitor: height === 1.2 ? undefined : () => ({ origin: new Vector3(2, 3, 4), headingRad: 0 }),
            assetUrl: () => 'model', renderer: { backend: { isWebGPUBackend: true }, xr: {} } });
        try {
            world.start();
            await world.replayPassage(0.5, [{ id: 'open', at: 0.1 }]);
            assert.deepEqual(world.spawn().position, [2, 4.6, 4]);
            world.emitTracked('site', 'move');
            world.advancePassage(1.1);
            assert.ok(Math.abs(world.spawn('stairs').position[1] - 4.6) < 1e-8);
            assert.equal(camera.position.y, 3 + height);
        } finally { world.dispose(); }
    }
});
