import assert from 'node:assert/strict';
import test from 'node:test';
import { Matrix4, StorageInstancedBufferAttribute, Vector3 } from 'three/webgpu';
import { createNode } from '../src/story/nodes.js';
import { CrumbleBodies } from '../src/three/CrumbleBodies.js';
import { CrumbleDust } from '../src/three/CrumbleDust.js';
import { SurfaceCapture } from '../src/three/surfaceCapture.js';
import { TileEffects } from '../src/three/tileEffects.js';

// Observe the same public dispose events as the WebGPU renderer.
function observeDisposal(t) {
    const attributes = t.mock.method(StorageInstancedBufferAttribute.prototype, 'dispose');
    const active = new Set();
    const renderer = { compute(kernel) {
        active.add(kernel);
        kernel.addEventListener('dispose', () => active.delete(kernel));
    } };
    return { renderer, active, attributes };
}

test('disposing a Particles actor releases its position buffer and both compute pipelines', t => {
    const { renderer, active, attributes } = observeDisposal(t);
    const node = createNode({ id:'snow', type:'Particles', props:{count:16} }, {renderer});
    node.box.step(1/30);
    assert.equal(active.size, 2);
    node.dispose();
    assert.equal(active.size, 0);
    assert.equal(attributes.mock.callCount(), 1);
});

test('disposing crumble bodies releases all three buffers and pipelines', t => {
    const { renderer, active, attributes } = observeDisposal(t);
    const capture = new SurfaceCapture();
    const bodies = new CrumbleBodies(renderer, new TileEffects(capture), capture, 2);
    bodies.start(0.1);
    bodies.step();
    assert.equal(active.size, 3);
    bodies.dispose();
    assert.equal(active.size, 0);
    assert.equal(attributes.mock.callCount(), 3);
    capture.dispose();
});

test('disposing crumble dust releases eight buffers and each site assignment pipeline', t => {
    const { renderer, active, attributes } = observeDisposal(t);
    const capture = new SurfaceCapture();
    const site = { origin:new Vector3(), toward:new Vector3(), source:{matrixWorld:new Matrix4(), ranges:[]}};
    const dust = new CrumbleDust(renderer, new TileEffects(capture).crumble, capture, {count:16, sites:[site, site]});
    dust.start({startS:0, endS:1, minFlightS:0.1});
    dust.step(1/30);
    assert.equal(active.size, 5);
    dust.dispose();
    assert.equal(active.size, 0);
    assert.equal(attributes.mock.callCount(), 8);
    capture.dispose();
});
