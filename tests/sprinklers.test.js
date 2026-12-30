import assert from 'node:assert/strict';
import test from 'node:test';
import { groundAt, layOutSprinklers, packNozzles, NOZZLE_FLOATS } from '../src/scene/sprinklers.js';
import { growthGone } from '../src/three/growth.js';

const arm = { count: 10, spacingM: 2, waterMps: 10, startsS: 1, startJitterS: 0, viewerAtM: 4, drops: [[3, 5], [8, 1]], weak: { 3: 0.2 } };

test('ground height is read between the measured points and held past the ends', () => {
    const profile = [[0, 0], [10, 2], [20, 1]];
    assert.deepEqual([-5, 5, 15, 40].map((at) => groundAt(profile, at)), [0, 1, 1.5, 1]);
});

test('nozzles open as the water passes them', () => {
    const { nozzles } = layOutSprinklers(arm);
    assert.equal(nozzles[0].opensS, 1.2);
    assert.equal(nozzles[9].opensS, 3);
    assert.equal(nozzles[3].strength, 0.2);
});

test('drops thin out away from the viewer', () => {
    const { drops } = layOutSprinklers(arm);
    const at = (n) => drops.filter(({ nozzle }) => nozzle === n).length;
    assert.deepEqual([0, 1, 2, 3, 9].map(at), [5, 5, 5, 1, 0]);
});

test('an end gun is one more nozzle at the tip', () => {
    const { nozzles, drops } = layOutSprinklers({ ...arm, lengthM: 25, gun: { drops: [2, 3] } });
    assert.equal(nozzles.at(-1).alongM, 25);
    assert.equal(drops.filter(({ nozzle }) => nozzle === 10).length, 5);
    assert.equal(packNozzles(nozzles).length, 11 * NOZZLE_FLOATS);
});

test('a crop stage is only drawn while some of its plants can show', () => {
    const young = { amount: 0, variation: 0.1, leaves: [0.3, 0.5] };
    const full = { variation: 0.1, arrives: [0.3, 0.5] };
    assert.equal(growthGone({ ...young, amount: -0.2 }), true);
    assert.equal(growthGone({ ...young, amount: 0.4 }), false);
    assert.equal(growthGone({ ...young, amount: 1 }), true);
    assert.equal(growthGone({ ...full, amount: 0.1 }), true);
    assert.equal(growthGone({ ...full, amount: 1 }), false);
});
