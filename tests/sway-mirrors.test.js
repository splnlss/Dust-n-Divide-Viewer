import assert from 'node:assert/strict';
import test from 'node:test';
import { BoxGeometry, Group, Matrix4, Mesh, Vector4 } from 'three/webgpu';
import { MIRROR_GLASS, hasMirrorGlass, mirrorViews } from '../src/three/mirrors.js';
import { writeSway } from '../src/three/sway.js';

const rows = () => Array.from({ length: 5 }, () => new Vector4());
const sway = (extra = {}) => ({ matrix: new Matrix4().makeScale(10, 2, 10), windMps: [4, 0, 0], leanPerM: 0.05, amount: 1, leavesOnly: 1, timeS: 3, ...extra });

test('sway is off without an effect, without wind and at amount 0', () => {
    for (const effect of [null, sway({ windMps: [0, 0, 0] }), sway({ amount: 0 })]) {
        const [along, up, across, wind, look] = rows();
        look.x = 1;
        writeSway(effect, new Matrix4(), along, up, across, wind, look);
        assert.equal(look.x, 0);
    }
});

test('the top of the region leans by its height times leanPerM at 4 m/s', () => {
    const [along, up, across, wind, look] = rows();
    writeSway(sway(), new Matrix4(), along, up, across, wind, look);
    assert.ok(Math.abs(wind.x - 0.1) < 1e-9);
    assert.equal(up.dot(new Vector4(0, 2, 0, 1)), 1);
    assert.equal(along.dot(new Vector4(10, 0, 0, 1)), 1);
});

test('sway keeps its size in metres on a scaled splat', () => {
    const [along, up, across, wind, look] = rows();
    writeSway(sway(), new Matrix4().makeScale(0.5, 0.5, 0.5), along, up, across, wind, look);
    assert.ok(Math.abs(wind.x * 0.5 - 0.1) < 1e-9);
});

function cab() {
    const model = new Group();
    const glass = (name, xs) => {
        const boxes = xs.map((x) => new BoxGeometry(0.2, 0.12, 0.01).translate(x, 0, 0));
        const mesh = new Mesh(boxes[0]);
        if (boxes[1]) {
            const position = mesh.geometry.attributes.position;
            const both = new Float32Array(position.array.length * 2);
            both.set(position.array);
            both.set(boxes[1].attributes.position.array, position.array.length);
            mesh.geometry.setAttribute('position', new position.constructor(both, 3));
        }
        mesh.name = name;
        mesh.position.set(0, 1.6, 1.2);
        model.add(mesh);
    };
    glass(MIRROR_GLASS.center, [0]);
    glass(MIRROR_GLASS.sides, [-1, 1]);
    return model;
}

test('each mirror looks back past the viewer and its glass fills one tile', () => {
    const views = mirrorViews(cab(), [-0.5, 1.56, 0.25]);
    assert.equal(views.length, 3);
    for (const { camera, uvs } of views) {
        assert.ok(camera.matrixWorld.elements[10] > 0.9);
        for (const uv of uvs.flat()) assert.ok(uv >= 0 && uv <= 1);
        assert.ok(Math.max(...uvs.flat()) > 0.9);
    }
});

test('a model without mirror glass is recognised before mirrors are made for it', () => {
    assert.equal(hasMirrorGlass(cab()), true);
    assert.equal(hasMirrorGlass(new Group()), false);
});
