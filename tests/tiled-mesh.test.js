import test from 'node:test';
import assert from 'node:assert/strict';
import { Group, Mesh, MeshBasicMaterial, PlaneGeometry } from 'three/webgpu';
import { tiled, tileLargeMeshes } from '../src/three/tiledMesh.js';

const triangles = (index) => {
    const found = [];
    for (let i = 0; i < index.length; i += 3) found.push([index[i], index[i + 1], index[i + 2]].join());
    return found;
};

test('tiles hold every triangle once, with smaller bounds', () => {
    const mesh = new Mesh(new PlaneGeometry(100, 100, 40, 40), new MeshBasicMaterial());
    const group = tiled(mesh, 4);
    assert.equal(group.children.length, 16);
    assert.deepEqual(group.children.flatMap((part) => triangles(part.geometry.index.array)).sort(), triangles(mesh.geometry.index.array).sort());
    for (const part of group.children) {
        assert.ok(part.geometry.boundingSphere.radius < 25);
        assert.equal(part.geometry.attributes.position, mesh.geometry.attributes.position);
    }
});

test('only large meshes are tiled, in place', () => {
    const model = new Group();
    const small = new Mesh(new PlaneGeometry(1, 1), new MeshBasicMaterial());
    const large = new Mesh(new PlaneGeometry(1, 1, 250, 250), new MeshBasicMaterial());
    large.position.set(1, 2, 3);
    model.add(large, small);
    assert.equal(tileLargeMeshes(model), model);
    assert.equal(model.children[1], small);
    assert.ok(model.children[0].isGroup);
    assert.equal(model.children[0].parent, model);
    assert.deepEqual(model.children[0].position.toArray(), [1, 2, 3]);
});
