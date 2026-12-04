import { Vector3 } from 'three/webgpu';
import { Fn, cos, cross, dot, float, hash, max, min, mix, normalize, select, sin, smoothstep, uniform, vec2, vec3, vec4 } from 'three/tsl';

const CELL_M = [6, 2.4, 1];
const SEED_OFFSET = 1000;
const CRACK_FRONT = 0.75;

export function crumbleUniforms() {
    return {
        time: uniform(0),
        durationS: uniform(3),
        center: uniform(new Vector3()),
        radius: uniform(1),
        wind: uniform(new Vector3()),
        gravity: uniform(9.8),
        unit: uniform(1),
    };
}

const cellSeed = (cell, level) =>
    cell.x
        .add(SEED_OFFSET)
        .mul(2003)
        .add(cell.y.add(SEED_OFFSET))
        .add(level * 7919);
const random = (seed, k) => hash(seed.add(k * 104729));

const siteOf = (cell, level) => {
    const seed = cellSeed(cell, level);
    return vec3(cell.add(vec2(random(seed, 1), random(seed, 2)).mul(0.8).add(0.1)).mul(CELL_M[level]), seed);
};

export const CRUMB_M = CELL_M[2];
export const crumbSite = (cell, unit) => {
    const site = siteOf(cell, 2);
    return vec3(site.xy.mul(unit), site.z);
};
export { random as crumbRandom };

const cellOf = (level) =>
    Fn(([xz]) => {
        const base = xz.div(CELL_M[level]).floor();
        let best = null;
        for (let i = -1; i <= 1; i++) {
            for (let j = -1; j <= 1; j++) {
                const site = siteOf(base.add(vec2(i, j)), level);
                const d = xz.sub(site.xy).length();
                const candidate = vec4(site, d);
                best = best ? select(d.lessThan(best.w), candidate, best) : candidate;
            }
        }
        return best;
    });

const cellFns = CELL_M.map((_, level) => cellOf(level));

export function crumblePiece(xz, unit) {
    const c2 = cellFns[2](xz.div(unit));
    const c1 = cellFns[1](c2.xy);
    const c0 = cellFns[0](c1.xy);
    const scaled = (c) => vec4(c.xy.mul(unit), c.z, c.w.mul(unit));
    return { c0: scaled(c0), c1: scaled(c1), c2: scaled(c2) };
}

export const crumbleTimes = Fn(([c0, c1, c2, center, radius, durationS]) => {
    const r = min(c0.xy.sub(center.xz).length().div(radius), 1);
    const t0 = float(1).sub(r).mul(CRACK_FRONT).add(random(c0.z, 3).mul(0.04)).mul(durationS);
    const t1 = t0.add(random(c1.z, 3).mul(0.02).add(0.015).mul(durationS));
    const fall = t1.add(random(c2.z, 3).mul(0.06).add(0.02).mul(durationS));
    const dust = fall.add(random(c2.z, 4).mul(0.04).add(0.07).mul(durationS));
    return vec4(t0, t1, fall, dust);
});

export const crumbSeamS = (times) => mix(times.y, times.z, 0.3);

const rotateAbout = (v, axis, angle) =>
    v
        .mul(cos(angle))
        .add(cross(axis, v).mul(sin(angle)))
        .add(axis.mul(dot(axis, v).mul(float(1).sub(cos(angle)))));

const SETTLE_S = 0.4;
const SETTLE_M = [0.08, 0.05];
const TILT_RAD = [0.025, 0.035];
const SPIN = 0.8;
const SPIN_EXTRA = 1.6;
const DRIFT = 0.3;
const DRIFT_EXTRA = 0.6;
const WIND_SHARE = 0.5;

function settleMotion(level, cell, time, startS, unit) {
    const seed = cell.z;
    const ease = smoothstep(0, SETTLE_S, time.sub(startS));
    const axis = normalize(vec3(random(seed, 5).sub(0.5), 0, random(seed, 7).sub(0.5)).add(vec3(1e-4, 0, 0)));
    const angle = random(seed, 8).mul(0.5).add(0.5).mul(TILT_RAD[level]).mul(ease);
    return { axis, angle, shift: vec3(0, -SETTLE_M[level], 0).mul(unit).mul(ease) };
}

function fallMotion(cell, time, startS, center, wind, gravity, unit) {
    const seed = cell.z;
    const dt = max(time.sub(startS), 0);
    const axis = normalize(vec3(random(seed, 5).sub(0.5), random(seed, 6).sub(0.5).mul(0.3), random(seed, 7).sub(0.5)));
    const angle = random(seed, 8).mul(SPIN_EXTRA).add(SPIN).mul(dt);
    const outward = normalize(vec3(cell.x.sub(center.x), 0, cell.y.sub(center.z)).add(vec3(1e-4, 0, 0)));
    const sideways = vec3(random(seed, 9).sub(0.5), 0, random(seed, 10).sub(0.5));
    const speed = random(seed, 11).mul(DRIFT_EXTRA).add(DRIFT);
    const shift = outward
        .add(sideways)
        .mul(speed)
        .add(vec3(0, 0.2, 0))
        .mul(unit)
        .add(wind.mul(WIND_SHARE))
        .mul(dt)
        .add(vec3(0, gravity.mul(dt).mul(dt).mul(-0.5), 0));
    return { axis, angle, shift };
}

const moveLevel = (point, pivot, motion) => pivot.add(rotateAbout(point.sub(pivot), motion.axis, motion.angle)).add(motion.shift);

export function crumbleHeights(capture, { c0, c1, c2 }, fallbackY) {
    return vec3(capture.heightAt(c0.xy, fallbackY), capture.heightAt(c1.xy, fallbackY), capture.heightAt(c2.xy, fallbackY));
}

export const crumbleMove = Fn(([rest, time, c0, c1, c2, times, heights, center, wind, gravity, unit]) => {
    const starts = [times.x, times.y, times.z];
    const pivotHeights = [heights.x, heights.y, heights.z];
    const motions = [settleMotion(0, c0, time, starts[0], unit), settleMotion(1, c1, time, starts[1], unit), fallMotion(c2, time, starts[2], center, wind, gravity, unit)];
    const moved = [];
    for (const [level, c] of [c0, c1, c2].entries()) {
        let pivot = vec3(c.x, pivotHeights[level], c.y);
        for (let parent = 0; parent < level; parent++) pivot = moveLevel(pivot, moved[parent], motions[parent]);
        moved.push(pivot);
    }
    let point = rest;
    for (let level = 0; level < 3; level++) point = moveLevel(point, moved[level], motions[level]);
    return point;
});
