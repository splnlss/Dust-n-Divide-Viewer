import test from 'node:test';
import assert from 'node:assert/strict';
import { Matrix4, MeshStandardMaterial } from 'three/webgpu';
import { FocusZone } from '../src/three/focusZone.js';

const matrix = new Matrix4().makeScale(4, 3, 4);

test('a model outside the zone of interest fades by the blended amount', () => {
    const zone = new FocusZone();
    zone.set({ matrix, amount: 1, outsideOpacity: 0.1, outsideDust: 1 });
    assert.deepEqual(zone.outside, { opacity: 0.1, dust: 1 });
    assert.equal(zone.fades, true);
    zone.set({ matrix, amount: 0, outsideOpacity: 0.1, outsideDust: 1 });
    assert.deepEqual(zone.outside, { opacity: 1, dust: 0 });
    assert.equal(zone.fades, false);
});

test('the zone changes a material after its own lighting', () => {
    const material = new MeshStandardMaterial();
    new FocusZone().applyTo(material);
    assert.ok(material.outputNode);
});
