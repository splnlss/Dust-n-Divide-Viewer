import assert from 'node:assert/strict';
import test from 'node:test';
import { clipSpan, parsePointSequence, pathBounds, placePoint, poseInPlace, poseOnPath, writeColors } from '../src/scene/pointSequence.js';

const HALF = { 0: 0x0000, 1: 0x3c00, 2: 0x4000, 3: 0x4200, 4: 0x4400 };

function sequence({ frames, colors = [[255, 0, 0]], header = {} }) {
    const pointCount = frames[0].length;
    const buffer = new ArrayBuffer(frames.length * pointCount * 6 + pointCount * 3);
    const positions = new Uint16Array(buffer, 0, frames.length * pointCount * 3);
    frames.forEach((points, f) => points.forEach((point, p) => point.forEach((value, axis) => (positions[(f * pointCount + p) * 3 + axis] = HALF[value]))));
    new Uint8Array(buffer, frames.length * pointCount * 6).set(colors.flat());
    return parsePointSequence({ format: 'point_sequence', name: 'clip', fps: 10, frame_count: frames.length, point_count: pointCount, loop: true, frame: 'placed', colour_mode: 'rgb', point_size: 0.1, opacity: 1, bbox: { min: [0, 0, 0], max: [4, 4, 4] }, ...header }, buffer);
}

const row = (x, clip, clipFrame, fade = [null, null, null]) => [0, x, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2, clip, clipFrame, ...fade];

test('a file whose size does not match its header is refused', () => {
    assert.throws(() => parsePointSequence({ format: 'point_sequence', name: 'short', frame_count: 2, point_count: 4, colour_mode: 'rgb' }, new ArrayBuffer(10)), /holds 10 bytes/);
});

test('a closing duplicate frame is not played twice', () => {
    const closed = sequence({ frames: [[[0, 0, 0]], [[1, 0, 0]], [[2, 0, 0]], [[0, 0, 0]]] });
    const seamless = sequence({ frames: [[[0, 0, 0]], [[1, 0, 0]], [[2, 0, 0]], [[1, 0, 0]]] });
    assert.equal(closed.playFrames, 3);
    assert.equal(seamless.playFrames, 4);
});

test('a loop blends between frames and wraps', () => {
    const loop = sequence({ frames: [[[0, 0, 0]], [[2, 0, 0]], [[4, 0, 0]], [[2, 0, 0]]] });
    assert.deepEqual(clipSpan(loop, 0.5), { from: 0, to: 3, share: 0.5 });
    assert.deepEqual(clipSpan(loop, 3.5), { from: 9, to: 0, share: 0.5 });
    assert.deepEqual(clipSpan(loop, 4), { from: 0, to: 3, share: 0 });
});

test('a figure in place is moved, turned and scaled', () => {
    const turned = { position_m: [1, 2, 3], quaternion_xyzw: [0, Math.SQRT1_2, 0, Math.SQRT1_2], scale_m: 2, clip: 'play' };
    const [x, y, z] = placePoint(turned, [1, 1, 0]);
    assert.ok(Math.hypot(x - 1, y - 4, z - 1) < 1e-6);
    assert.equal(poseInPlace(turned, 0.5, 30).clipFrame(), 15);
});

test('colours are packed as red, green, blue, opacity in one word', () => {
    const packed = new Uint32Array(4);
    writeColors(sequence({ frames: [[[0, 0, 0]]], colors: [[1, 2, 3]] }), packed, 0);
    assert.equal(packed[3], 0xff030201);
});

test('a figure on a path is moved, scaled and keeps its clip gliding across the loop seam', () => {
    const walk = sequence({ frames: [[[0, 0, 1]], [[0, 0, 2]], [[0, 0, 3]], [[0, 0, 4]]], header: { name: 'walk', frame: 'local' } });
    const path = { track_fps: 10, rows: [row(10, 'walk', 3), row(20, 'walk', 0)] };
    const pose = poseOnPath(path, 0.05);
    assert.deepEqual(pose.position, [15, 0, 0]);
    assert.equal(pose.clipFrame(4), 3.5);
    const bounds = pathBounds(path, { walk });
    assert.ok(bounds.min[0] <= 2 && bounds.max[0] >= 28);
});

test('after a clip switch the old clip fades out by the cross-fade share', () => {
    const path = { track_fps: 10, rows: [row(0, 'new', 0, ['old', 0, 0.25]), row(0, 'new', 0, ['old', 0, 0.75])] };
    const pose = poseOnPath(path, 0.05);
    assert.equal(pose.fadeClip, 'old');
    assert.equal(pose.clipShare, 0.5);
});
