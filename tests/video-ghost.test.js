import assert from 'node:assert/strict';
import test from 'node:test';
import { Vector3 } from 'three/webgpu';
import { noiseTexels } from '../src/three/noiseTexture.js';
import { GHOST_DEFAULTS, acrossView, advanceGhost, ghostLook, ghostUniforms, polygonAroundUnitCircle, turnWindToward } from '../src/three/videoGhost.js';

test('a video is only a ghost when asked, and settings override the defaults', () => {
    assert.equal(ghostLook(undefined), null);
    assert.deepEqual(ghostLook(true), GHOST_DEFAULTS);
    assert.deepEqual(ghostLook({ grains: 0 }), { ...GHOST_DEFAULTS, grains: 0 });
});

test('the wind blows level from the right to the left of whoever looks at the video', () => {
    const close = (wind, expected) => assert.ok(wind.distanceTo(new Vector3(...expected)) < 1e-6, wind.toArray().join());
    close(acrossView(new Vector3(0, 1.6, 0), new Vector3(0, 0, -5)), [-1, 0, 0]);
    close(acrossView(new Vector3(0, 1.6, 0), new Vector3(0, 3, 5)), [1, 0, 0]);
    close(acrossView(new Vector3(0, 1.6, 0), new Vector3(5, 0, 0)), [0, 0, -1]);
    assert.equal(acrossView(new Vector3(1, 0, 1), new Vector3(1, 4, 1)), null);
});

test('the wind turns evenly to its new side, even when it has to turn right round', () => {
    const wanted = new Vector3(-1, 0, 0);
    const turn = { direction: new Vector3(1, 0, 0), radPerS: 0 };
    const before = turn.direction.clone();
    for (let i = 0; i < 40 * 72; i++) {
        turnWindToward(turn, wanted, 1 / 72);
        assert.ok(turn.direction.angleTo(before) <= 0.36 / 72);
        before.copy(turn.direction);
    }
    assert.ok(turn.direction.distanceTo(wanted) < 0.02);
});

test('turning the wind after an hour does not make the dust in the people jump', () => {
    const live = ghostUniforms(GHOST_DEFAULTS);
    live.wind.value.set(-1, 0, 0);
    for (let i = 0; i < 36000; i++) advanceGhost(live, 0.1);
    const before = live.drifted.value.clone();
    live.wind.value.set(0, 0, 1);
    advanceGhost(live, 1 / 72);
    assert.ok(live.drifted.value.distanceTo(before) < 0.01);
    advanceGhost(live, 60);
    assert.ok(live.drifted.value.distanceTo(before) < 0.02);
});

test('the noise repeats without a seam and is spread around the middle', () => {
    const texels = 32;
    const noise = noiseTexels(texels, 8);
    const at = (x, y, z) => noise[(z * texels + y) * texels + x];
    let inside = 0, seam = 0;
    for (let z = 0; z < texels; z++) for (let y = 0; y < texels; y++) {
        seam = Math.max(seam, Math.abs(at(texels - 1, y, z) - at(0, y, z)));
        inside = Math.max(inside, Math.abs(at(4, y, z) - at(3, y, z)));
    }
    assert.ok(seam <= inside * 1.5);
    const mean = noise.reduce((sum, v) => sum + v, 0) / noise.length;
    assert.ok(Math.abs(mean - 127.5) < 6);
});

test('dust shapes always contain the whole soft circle', () => {
    for (const sides of [3, 6]) {
        const p = polygonAroundUnitCircle(sides);
        assert.equal(p.length, (sides - 2) * 9);
        const next = (2 * Math.PI) / sides;
        assert.ok(Math.abs(Math.hypot(p[0] + p[3], p[1] + p[4]) / 2 - 1) < 1e-6 && next > 0);
    }
});
