import assert from 'node:assert/strict';
import test from 'node:test';
import { Group, PerspectiveCamera, Vector3 } from 'three/webgpu';
import { World } from '../src/story/World.js';
import { GaussianSplats } from '../src/three/GaussianSplats.js';
import { XRNavigation } from '../src/three/navigation.js';

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} is not ${expected}`);

function headset(startFloorY) {
    const session = Object.assign(new EventTarget(), { inputSources: [] });
    const position = { x: 0.25, y: 1.2, z: -0.5 };
    const xr = Object.assign(new EventTarget(), {
        getSession: () => session,
        getReferenceSpace: () => ({}),
        getFrame: () => ({ getViewerPose: () => ({ transform: { position, orientation: { x: 0, y: 0, z: 0, w: 1 } } }) }),
    });
    const nav = new XRNavigation({ xr }, new Group(), { startPosition: [8, 4.6, 6], startYaw: Math.PI / 2, startFloorY });
    xr.dispatchEvent(new Event('sessionstart'));
    const head = () => {
        nav.update(1 / 60);
        return nav.headWorld([position.x, position.y, position.z]);
    };
    return { nav, position, head };
}

test('entering VR puts the real floor at the starting floor, sitting or standing', () => {
    const { nav, position, head } = headset(3);
    const seated = head();
    near(seated[0], 8);
    near(seated[1], 4.2);
    near(seated[2], 6);
    position.y = 1.8;
    near(head()[1], 4.8);
    near(nav.rig.position.y, 3);
    nav.aiming.set({}, { release: true, hit: [1, 2, 2] });
    near(head()[1], 6.8);
});

test('without a starting floor the head starts at the exact position', () => near(headset().head()[1], 4.6));

test('opening a site puts its ground at the visitor floor in VR and leaves the desktop view unchanged', async (t) => {
    t.mock.method(GaussianSplats.prototype, 'load', async function () {
        Object.defineProperty(this, 'ready', { value: true });
    });
    const scene = {
        nodes: [
            { id: 'site', type: 'Group', children: [
                { id: 'full', type: 'GaussianSplat', visible: false, props: { src: 'model' } },
                { id: 'entry', type: 'EntryPoint', position: [0, 1.6, 0] },
            ] },
            { id: 'open', type: 'Flight', props: { target: 'site', durationS: 0.1, open: { splat: 'full', entry: 'entry' } } },
        ],
        graph: { rules: [{ when: { node: 'scene', event: 'start' }, then: [{ node: 'open', do: 'play' }] }] },
    };
    for (const { eyeM, inVR } of [{ eyeM: 1.2, inVR: true }, { eyeM: 1.8, inVR: true }, { eyeM: 1.6, inVR: false }]) {
        const camera = new PerspectiveCamera();
        camera.position.set(2, 3 + eyeM, 4);
        const visitor = inVR ? () => ({ origin: new Vector3(2, 3, 4), headingRad: 0 }) : undefined;
        const world = new World({ scene, story: {}, camera, visitor, assetUrl: () => 'model', renderer: { backend: { isWebGPUBackend: true }, xr: {} } });
        try {
            world.start();
            await world.replayPassage(0.5, [{ id: 'open', at: 0.1 }]);
            world.updateMatrixWorld(true);
            near(world.spawn().position[1], 4.6);
        } finally {
            world.dispose();
        }
    }
});
