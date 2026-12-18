import assert from 'node:assert/strict';
import test from 'node:test';
import { BoxGeometry, Group, Mesh, PerspectiveCamera, PlaneGeometry, Ray, Vector3 } from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { World } from '../src/story/World.js';

function collisionScene() {
    const ground = new Mesh(new PlaneGeometry(20, 20).rotateX(-Math.PI / 2));
    ground.name = 'ground';
    const wall = new Mesh(new BoxGeometry(2, 4, 2));
    wall.name = 'walls';
    wall.position.set(5, 2, 0);
    return new Group().add(ground, wall);
}

async function worldWithMap(t, trackTransforms) {
    t.mock.method(GLTFLoader.prototype, 'loadAsync', async () => ({ scene: collisionScene() }));
    const scene = { nodes: [{ id: 'map', type: 'CollisionMap', props: { src: 'map.glb' } }], graph: { rules: [] } };
    const world = new World({ scene, story: {}, camera: new PerspectiveCamera(), assetUrl: () => 'map.glb', trackTransforms, renderer: { backend: { isWebGPUBackend: true }, xr: {}, compileAsync: async () => {} } });
    world.start();
    await world.load({ waitForTiles: false });
    world.updateMatrixWorld(true);
    return world;
}

const down = (x, z) => new Ray(new Vector3(x, 10, z), new Vector3(0, -1, 0));

test('a collision map gives teleport hits on its ground and none on its walls', async (t) => {
    const world = await worldWithMap(t, false);
    try {
        assert.equal(world.hasCollisionMaps, true);
        assert.deepEqual(world.walkableHit(down(1, 1)).toArray(), [1, 0, 1]);
        assert.equal(world.walkableHit(down(5, 0)), null);
        assert.equal(world.walkableHit(down(50, 0)), null);
    } finally {
        world.dispose();
    }
});

test('a collision map is drawn as a wireframe only while authoring', async (t) => {
    const played = await worldWithMap(t, false);
    const authored = await worldWithMap(t, true);
    try {
        assert.equal(played.actorObject('map').children[0].visible, false);
        assert.equal(authored.actorObject('map').children[0].visible, true);
        assert.equal(authored.actorObject('map').children[0].children[0].material.wireframe, true);
    } finally {
        played.dispose();
        authored.dispose();
    }
});
