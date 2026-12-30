import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSplashes, writeSplashes } from '../src/scene/splashes.js';

const look = { strength: 1, sizeMul: 1, col: '#ffffff', opa: 1, count: 10, size: 1, life: 0.5, speed: 1, spread: 30, gravity: 1, drift: 0, rise: 0, ring: 1, ringSpeed: 0.3, ringLife: 1, fwd: 0, water_height_m: 0 };
const splashes = buildSplashes({ events: [{ f: 10, p: [1, 0, 2], s: 1 }], look, loopS: 3, fps: 10, place: (p) => p, facing: [0, 0, 1], seed: 1 });
const opacities = (timeS) => {
    const points = new Float32Array(splashes.drops.length * 4);
    writeSplashes(splashes, timeS, [0, 0, 0], points, new Uint32Array(points.buffer), 0);
    const packed = new Uint32Array(points.buffer);
    return splashes.drops.map((_, i) => packed[i * 4 + 3] >>> 24);
};

test('a splash holds its drops and one ring', () => {
    assert.equal(splashes.drops.filter((drop) => !drop.ring).length, 10);
    assert.equal(splashes.drops.filter((drop) => drop.ring).length, 24);
});

test('nothing shows before the foot lands, drops show after it and everything is gone before the next loop', () => {
    assert.ok(opacities(0.9).every((alpha) => alpha === 0));
    assert.ok(opacities(1.05).some((alpha) => alpha > 0));
    assert.ok(opacities(2.9).every((alpha) => alpha === 0));
});

test('the same moment of every loop looks the same', () => {
    assert.deepEqual(opacities(1.1), opacities(4.1));
});

test('drops never show below the water', () => {
    const points = new Float32Array(splashes.drops.length * 4);
    const packed = new Uint32Array(points.buffer);
    for (let timeS = 1; timeS < 2; timeS += 0.02) {
        writeSplashes(splashes, timeS, [0, 0, 0], points, packed, 0);
        splashes.drops.forEach((_, i) => assert.ok(packed[i * 4 + 3] >>> 24 === 0 || points[i * 4 + 1] >= 0));
    }
});
