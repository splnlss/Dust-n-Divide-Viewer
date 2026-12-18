import assert from 'node:assert/strict';
import test from 'node:test';
import { Group, Raycaster, Vector3 } from 'three/webgpu';
import { createNode } from '../src/story/nodes.js';
import { riverOffset } from '../src/three/RiverStrip.js';

function river(props = {}) {
    const parent = new Group();
    const defs = [
        { id: 'track', type: 'Group', position: [0, 0, 5] },
        { id: 'a', type: 'Group', position: [2, 0, 0] },
        { id: 'b', type: 'Group', position: [-2, 0, -10] },
        { id: 'c', type: 'Group', position: [2, 0, -20] },
        { id: 'river', type: 'River', props: { target: 'track', stops: ['a', 'b', 'c'], widthM: 2, lengthM: 20, leadM: 4, front: [0, 0, 5], ...props } },
    ];
    const nodes = new Map(defs.map((def) => [def.id, createNode(def, { options: {}, warnOnce() {} })]));
    parent.add(nodes.get('track').object, nodes.get('river').object);
    for (const id of ['a', 'b', 'c']) nodes.get('track').object.add(nodes.get(id).object);
    parent.updateMatrixWorld(true);
    const node = nodes.get('river');
    const render = () => {
        node.render((id) => nodes.get(id));
        parent.updateMatrixWorld(true);
    };
    render();
    return { node, track: nodes.get('track').object, render, parent };
}

const down = (x, z) => {
    const raycaster = new Raycaster();
    raycaster.set(new Vector3(x, 10, z), new Vector3(0, -1, 0));
    return raycaster;
};

const wetAcrossM = (node, alongM) => {
    for (let acrossM = -12; acrossM <= 12; acrossM += 0.05) if (node.strip.shoreDistanceM(acrossM, alongM) < 0) return acrossM;
    return null;
};

test('a river slides its track so a stop comes to the front', () => {
    const { node, track } = river();
    assert.equal(node.panM, 0);
    assert.equal(node.positionAt(10).z, 15);
    assert.equal(node.positionAt(99).z, 25);
    track.position.copy(node.positionAt(10));
    assert.equal(node.panM, 10);
});

test('a river keeps the stretch at the front centred on its course', () => {
    const { node } = river();
    for (const alongM of [0, 5, 10, 17]) assert.ok(Math.abs(node.positionAt(alongM).x + riverOffset(alongM, node.shape)) < 1e-9);
    assert.notEqual(node.positionAt(5).x, node.positionAt(17).x);
});

test('a river has water all along it, doubling back in bends and taking in streams', () => {
    const { node } = river();
    let split = 0;
    for (let alongM = -5; alongM <= 23; alongM += 0.25) {
        let channels = 0;
        let wet = false;
        for (let acrossM = -12; acrossM <= 12; acrossM += 0.05) {
            const here = node.strip.shoreDistanceM(acrossM, alongM) < 0;
            if (here && !wet) channels++;
            wet = here;
        }
        assert.ok(channels >= 1);
        if (channels > 1) split++;
    }
    assert.ok(split > 20);
});

test('dragging a river moves the track with the pointer and release settles on the nearest stop', (t) => {
    let nowMs = 1000;
    t.mock.method(performance, 'now', () => nowMs);
    const { node, track, render } = river();
    const wetM = wetAcrossM(node, 5) + 0.1;
    assert.equal(node.hit(down(14, 0)), null);
    const grabbed = node.hit(down(wetM, 0));
    assert.ok(grabbed);
    assert.ok(Math.abs(grabbed.alongM - 5) < 1e-9);
    node.grab();
    nowMs += 500;
    const moved = node.angleAt(down(wetM, 4));
    node.turn(moved.angleRad - grabbed.angleRad);
    assert.ok(Math.abs(track.position.z - 9) < 1e-9);
    nowMs += 500;
    node.release();
    for (let i = 0; i < 400; i++) {
        nowMs += 16;
        render();
    }
    assert.ok(Math.abs(node.panM - 0) < 0.05);
    node.grab();
    nowMs += 500;
    node.turn(node.angleAt(down(wetM, 6)).angleRad - node.angleAt(down(wetM, 0)).angleRad);
    nowMs += 500;
    node.release();
    for (let i = 0; i < 400; i++) {
        nowMs += 16;
        render();
    }
    assert.ok(Math.abs(node.panM - 10) < 0.05);
});

test('a river dims far stops while playing and shows them all while authoring', () => {
    const lit = (authoring) => {
        const label = { material: { opacity: 1 } };
        const target = { visible: true };
        const far = { def: { position: [0, 0, -20] }, label, target };
        const node = createNode({ id: 'river', type: 'River', props: { target: 'track', stops: ['far'], lengthM: 20, mistNearM: 2, mistFarM: 10 } }, { options: {}, authoring });
        const track = createNode({ id: 'track', type: 'Group' }, {});
        node.render((id) => ({ track, far })[id]);
        return [label.material.opacity, target.visible];
    };
    assert.deepEqual(lit(false), [0, false]);
    assert.deepEqual(lit(true), [1, true]);
});
