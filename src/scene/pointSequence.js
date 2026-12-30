const HALF_FLOATS = new Float32Array(65536);
for (let bits = 0; bits < 65536; bits++) {
    const sign = bits & 0x8000 ? -1 : 1;
    const exponent = (bits >> 10) & 31;
    const fraction = bits & 1023;
    HALF_FLOATS[bits] = sign * (exponent === 0 ? fraction * 2 ** -24 : exponent === 31 ? (fraction ? NaN : Infinity) : (1 + fraction / 1024) * 2 ** (exponent - 15));
}

const SEAM_SAMPLE_POINTS = 256;
const CLOSING_DUPLICATE_SHARE = 0.1;
const FLOATS_PER_POINT = 4;

function meanMove(positions, pointCount, fromFrame, toFrame) {
    const stride = Math.max(1, Math.floor(pointCount / SEAM_SAMPLE_POINTS));
    let sum = 0;
    let n = 0;
    for (let p = 0; p < pointCount; p += stride, n++) {
        const a = (fromFrame * pointCount + p) * 3;
        const b = (toFrame * pointCount + p) * 3;
        sum += Math.hypot(HALF_FLOATS[positions[a]] - HALF_FLOATS[positions[b]], HALF_FLOATS[positions[a + 1]] - HALF_FLOATS[positions[b + 1]], HALF_FLOATS[positions[a + 2]] - HALF_FLOATS[positions[b + 2]]);
    }
    return sum / n;
}

function framesToPlay(positions, pointCount, frameCount, loop) {
    if (!loop || frameCount < 3) return frameCount;
    const steps = Array.from({ length: frameCount - 1 }, (_, frame) => meanMove(positions, pointCount, frame, frame + 1)).sort((a, b) => a - b);
    const medianStep = steps[steps.length >> 1];
    return meanMove(positions, pointCount, frameCount - 1, 0) < CLOSING_DUPLICATE_SHARE * medianStep ? frameCount - 1 : frameCount;
}

export function parsePointSequence(header, buffer) {
    if (header.format !== 'point_sequence') throw new Error(`${header.name ?? 'Sequence'} is not a point sequence`);
    const { frame_count: frameCount, point_count: pointCount } = header;
    const positionBytes = frameCount * pointCount * 6;
    const hasColors = header.colour_mode === 'rgb';
    const expectedBytes = positionBytes + (hasColors ? pointCount * 3 : 0);
    if (buffer.byteLength !== expectedBytes) throw new Error(`${header.name} holds ${buffer.byteLength} bytes, its header asks for ${expectedBytes}`);
    const positions = new Uint16Array(buffer, 0, frameCount * pointCount * 3);
    return {
        name: header.name,
        fps: header.fps,
        loop: !!header.loop,
        placed: header.frame === 'placed',
        pointCount,
        frameCount,
        playFrames: framesToPlay(positions, pointCount, frameCount, !!header.loop),
        pointSize: header.point_size,
        opacity: header.opacity ?? 1,
        boundsMin: header.bbox?.min ?? null,
        boundsMax: header.bbox?.max ?? null,
        facing: header.facing_local ?? [0, 0, 1],
        positions,
        colors: hasColors ? new Uint8Array(buffer, positionBytes, pointCount * 3) : null,
    };
}

export function writeColors(sequence, packedColors, firstPoint, shade = 1) {
    const shaded = (channel) => Math.min(255, Math.round(channel * shade));
    const alpha = Math.round(Math.min(Math.max(sequence.opacity, 0), 1) * 255);
    for (let p = 0; p < sequence.pointCount; p++) {
        const c = sequence.colors;
        packedColors[(firstPoint + p) * FLOATS_PER_POINT + 3] = c ? (shaded(c[p * 3]) | (shaded(c[p * 3 + 1]) << 8) | (shaded(c[p * 3 + 2]) << 16) | (alpha << 24)) >>> 0 : (0xffffff | (alpha << 24)) >>> 0;
    }
}

export function clipSpan(sequence, frame) {
    const frames = sequence.playFrames;
    const wrapped = sequence.loop ? ((frame % frames) + frames) % frames : Math.min(Math.max(frame, 0), frames - 1);
    const from = Math.floor(wrapped);
    const to = sequence.loop ? (from + 1) % frames : Math.min(from + 1, frames - 1);
    return { from: from * sequence.pointCount * 3, to: to * sequence.pointCount * 3, share: wrapped - from };
}

const PATH = { x: 1, quaternion: 7, scale: 11, clip: 12, clipFrame: 13, fadeClip: 14, fadeClipFrame: 15, fadeShare: 16 };

function glide(fromFrame, toFrame, share, playFrames) {
    let step = toFrame - fromFrame;
    if (step < 0) step += playFrames;
    return fromFrame + step * share;
}

export function poseOnPath(path, timeS) {
    const rows = path.rows;
    const at = (((timeS * path.track_fps) % rows.length) + rows.length) % rows.length;
    const index = Math.floor(at);
    const row = rows[index];
    const next = rows[path.loop === false ? Math.min(index + 1, rows.length - 1) : (index + 1) % rows.length];
    const share = at - index;
    const mix = (column) => row[column] + (next[column] - row[column]) * share;
    const turnsTogether = row[PATH.quaternion] * next[PATH.quaternion] + row[PATH.quaternion + 1] * next[PATH.quaternion + 1] + row[PATH.quaternion + 2] * next[PATH.quaternion + 2] + row[PATH.quaternion + 3] * next[PATH.quaternion + 3] < 0 ? -1 : 1;
    const quaternion = [0, 1, 2, 3].map((k) => row[PATH.quaternion + k] + (next[PATH.quaternion + k] * turnsTogether - row[PATH.quaternion + k]) * share);
    const length = Math.hypot(...quaternion);
    const sameClip = next[PATH.clip] === row[PATH.clip];
    const pose = {
        position: [mix(PATH.x), mix(PATH.x + 1), mix(PATH.x + 2)],
        quaternion: quaternion.map((q) => q / length),
        scale: mix(PATH.scale),
        clip: row[PATH.clip],
        clipFrame: (frames) => (sameClip ? glide(row[PATH.clipFrame], next[PATH.clipFrame], share, frames) : row[PATH.clipFrame]),
        fadeClip: row[PATH.fadeClip],
        fadeClipFrame: null,
        clipShare: 1,
    };
    if (pose.fadeClip) {
        const fadesOn = sameClip && next[PATH.fadeClip] === pose.fadeClip;
        pose.fadeClipFrame = (frames) => (fadesOn ? glide(row[PATH.fadeClipFrame], next[PATH.fadeClipFrame], share, frames) : row[PATH.fadeClipFrame]);
        pose.clipShare = row[PATH.fadeShare] + ((fadesOn ? next[PATH.fadeShare] : 1) - row[PATH.fadeShare]) * share;
    }
    return pose;
}

export function poseInPlace({ position_m, quaternion_xyzw, scale_m, clip }, clipTimeS, fps) {
    return { position: position_m, quaternion: quaternion_xyzw, scale: scale_m, clip, clipFrame: () => clipTimeS * fps, fadeClip: null };
}

export function placePoint({ position_m, quaternion_xyzw, scale_m }, [px, py, pz]) {
    const [qx, qy, qz, qw] = quaternion_xyzw;
    const tx = 2 * (qy * pz - qz * py);
    const ty = 2 * (qz * px - qx * pz);
    const tz = 2 * (qx * py - qy * px);
    return [position_m[0] + scale_m * (px + qw * tx + qy * tz - qz * ty), position_m[1] + scale_m * (py + qw * ty + qz * tx - qx * tz), position_m[2] + scale_m * (pz + qw * tz + qx * ty - qy * tx)];
}

export function pathBounds(path, clips, marginM = 0) {
    const reachM = Math.max(...Object.values(clips).map((clip) => Math.hypot(...clip.boundsMin.map((lo, axis) => Math.max(Math.abs(lo), Math.abs(clip.boundsMax[axis])))))) * Math.max(...path.rows.map((row) => row[PATH.scale])) + marginM;
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (const row of path.rows) {
        for (let axis = 0; axis < 3; axis++) {
            min[axis] = Math.min(min[axis], row[PATH.x + axis] - reachM);
            max[axis] = Math.max(max[axis], row[PATH.x + axis] + reachM);
        }
    }
    return { min, max };
}
