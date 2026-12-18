import { Matrix4, Quaternion, Vector3 } from 'three/webgpu';

const EASINGS = { linear: (t) => t, in: (t) => t * t, smooth: (t) => t * t * (3 - 2 * t) };

export const easingNames = Object.freeze(Object.keys(EASINGS));

// Versioned document fields use distinct names from the original transform-path presets.
export function readCurveV1(curve) {
    if (curve === undefined) return undefined;
    if (!curve || curve.version !== 1 || Object.keys(curve).length !== 2) throw new Error('Unsupported curve version or fields.');
    switch (curve.preset) {
        case 'linear': return EASINGS.linear;
        case 'ease-in': return EASINGS.in;
        case 'smooth': return EASINGS.smooth;
        default: throw new Error('Unsupported curve preset.');
    }
}

function fill(keys, name) {
    const values = keys.map((key) => key[name] ?? null);
    const first = values.find(Boolean);
    if (!first) return null;
    let last = first;
    return values.map((value) => (last = value ?? last));
}

export function zoomAxis(p0, p1, s0, s1, t) {
    const s = s0 > 0 && s1 > 0 ? s0 * (s1 / s0) ** t : s0 + (s1 - s0) * t;
    if (Math.abs(s1 - s0) < 1e-9) return [p0 + (p1 - p0) * t, s];
    const pivot = (p0 - p1) / (s1 - s0);
    const w0 = p0 + s0 * pivot;
    const w1 = p1 + s1 * pivot;
    return [w0 + (w1 - w0) * t - s * pivot, s];
}

export class FlightPath {
    constructor({ keys, easing = 'smooth', loop = false }) {
        const sorted = [...keys].sort((a, b) => a.atS - b.atS);
        this.times = sorted.map((key) => key.atS);
        this.positions = fill(sorted, 'position');
        this.quaternions = fill(sorted, 'quaternion')?.map((q) => new Quaternion().fromArray(q));
        this.scales = fill(sorted, 'scale');
        this.durationS = this.times.at(-1);
        this.ease = EASINGS[easing] ?? EASINGS.smooth;
        this.loop = loop;
    }

    done(elapsedS) {
        return !this.loop && elapsedS >= this.durationS;
    }

    sample(elapsedS, out = { position: new Vector3(), quaternion: new Quaternion(), scale: new Vector3() }) {
        const { times, durationS } = this;
        const t = this.loop && durationS > 0 ? elapsedS % durationS : Math.min(elapsedS, durationS);
        const u = durationS > 0 ? this.ease(t / durationS) * durationS : durationS;
        let i = 0;
        while (i < times.length - 2 && u > times[i + 1]) i++;
        const span = times[i + 1] - times[i];
        const f = span > 0 ? Math.min(1, Math.max(0, (u - times[i]) / span)) : 1;

        out.hasPosition = !!this.positions;
        out.hasQuaternion = !!this.quaternions;
        out.hasScale = !!this.scales;
        if (this.quaternions) out.quaternion.slerpQuaternions(this.quaternions[i], this.quaternions[i + 1], f);
        if (this.positions && this.scales) {
            for (let a = 0; a < 3; a++) {
                const [p, s] = zoomAxis(this.positions[i][a], this.positions[i + 1][a], this.scales[i][a], this.scales[i + 1][a], f);
                out.position.setComponent(a, p);
                out.scale.setComponent(a, s);
            }
        } else {
            if (this.positions) out.position.fromArray(this.positions[i]).lerp(new Vector3().fromArray(this.positions[i + 1]), f);
            if (this.scales) for (let a = 0; a < 3; a++) out.scale.setComponent(a, zoomAxis(0, 0, this.scales[i][a], this.scales[i + 1][a], f)[1]);
        }
        return out;
    }
}

const RHO = Math.SQRT2;
const UP = new Vector3(0, 1, 0);
export const smootherstep = (t) => t * t * t * (t * (t * 6 - 15) + 10);

function zoomPath(c0, w0, c1, w1) {
    const delta = c1.clone().sub(c0);
    const d = delta.length();
    if (d < 1e-6) {
        const S = Math.log(w1 / w0) / RHO;
        return { S: Math.abs(S), at: (s) => ({ u: 0, w: w0 * Math.exp(RHO * s * Math.sign(S)) }), delta };
    }
    const b0 = (w1 * w1 - w0 * w0 + RHO ** 4 * d * d) / (2 * w0 * RHO ** 2 * d);
    const b1 = (w1 * w1 - w0 * w0 - RHO ** 4 * d * d) / (2 * w1 * RHO ** 2 * d);
    const r0 = Math.log(Math.sqrt(b0 * b0 + 1) - b0);
    const r1 = Math.log(Math.sqrt(b1 * b1 + 1) - b1);
    const S = (r1 - r0) / RHO;
    const at = (s) => ({
        u: (w0 / (RHO ** 2 * d)) * (Math.cosh(r0) * Math.tanh(RHO * s + r0) - Math.sinh(r0)),
        w: (w0 * Math.cosh(r0)) / Math.cosh(RHO * s + r0),
    });
    return { S, at, delta };
}

function levelLook(direction, out = new Quaternion()) {
    return out.setFromRotationMatrix(new Matrix4().lookAt(new Vector3(), direction, UP));
}

export class CameraMove {
    constructor({ start, end, from = null, focus, world = null, durationS = null, secondsPerZoom = 1.2, minS = 3, maxS = 7, progress = smootherstep }) {
        this.progress = progress;
        this.world = world;
        const forward0 = new Vector3(0, 0, -1).applyQuaternion(start.quaternion);
        const forward1 = new Vector3(0, 0, -1).applyQuaternion(end.quaternion);
        const w0 = Math.max((from ?? focus).distanceTo(start.position), 1e-3);
        const w1 = Math.max(focus.distanceTo(end.position), 1e-3);
        this.forward0 = forward0;
        this.forward1 = forward1;
        this.c0 = start.position.clone().addScaledVector(forward0, w0);
        this.path = zoomPath(this.c0, w0, end.position.clone().addScaledVector(forward1, w1), w1);
        this.end = end;
        this.durationS = durationS ?? Math.min(maxS, Math.max(minS, minS * 0.4 + secondsPerZoom * this.path.S));
    }

    done(elapsedS) {
        return elapsedS >= this.durationS;
    }

    sample(elapsedS, out = { position: new Vector3(), quaternion: new Quaternion(), scale: new Vector3() }) {
        const e = this.progress(Math.min(1, elapsedS / this.durationS));
        const { u, w } = this.path.at(e * this.path.S);
        const direction = this.forward0.clone().lerp(this.forward1, e);
        if (direction.lengthSq() < 1e-8) direction.copy(this.forward1);
        direction.normalize();
        const look = this.c0.clone().addScaledVector(this.path.delta, u);
        const local = e >= 1 ? this.end.position.clone() : look.addScaledVector(direction, -w);
        levelLook(direction, out.quaternion);
        if (e >= 1) out.quaternion.copy(this.end.quaternion);
        out.hasPosition = out.hasQuaternion = true;
        out.hasScale = false;
        if (this.world) {
            const { p0, s0, p1, s1 } = this.world;
            const scale = s0 * (s1 / s0) ** e;
            out.worldScale = scale;
            out.worldPosition ??= new Vector3();
            for (let a = 0; a < 3; a++) out.worldPosition.setComponent(a, zoomAxis(p0.getComponent(a), p1.getComponent(a), s0, s1, e)[0]);
            out.position.copy(local).multiplyScalar(scale).add(out.worldPosition);
        } else {
            out.position.copy(local);
        }
        return out;
    }
}

export class OrbitMove {
    constructor({ start, center, angleRad, durationS = 6, easing = 'smooth' }) {
        this.start = { position: start.position.clone(), quaternion: start.quaternion.clone() };
        this.center = center.clone();
        this.angleRad = angleRad;
        this.durationS = durationS;
        this.ease = easing === 'linear' ? EASINGS.linear : smootherstep;
    }

    done(elapsedS) {
        return elapsedS >= this.durationS;
    }

    sample(elapsedS, out = { position: new Vector3(), quaternion: new Quaternion(), scale: new Vector3() }) {
        const turn = new Quaternion().setFromAxisAngle(UP, this.angleRad * this.ease(Math.min(1, elapsedS / this.durationS)));
        out.position.copy(this.start.position).sub(this.center).applyQuaternion(turn).add(this.center);
        out.quaternion.copy(turn).multiply(this.start.quaternion);
        out.hasPosition = out.hasQuaternion = true;
        out.hasScale = false;
        return out;
    }
}

export class FlipMove {
    constructor({ position, quaternion, pivot, axis = new Vector3(1, 0, 0), angleRad = Math.PI, liftM = 0, durationS = 3 }) {
        this.position = position.clone();
        this.quaternion = quaternion.clone();
        this.pivot = pivot.clone();
        this.axis = axis.clone().normalize();
        this.angleRad = angleRad;
        this.liftM = liftM;
        this.durationS = durationS;
    }

    done(elapsedS) {
        return elapsedS >= this.durationS;
    }

    sample(elapsedS, out = { position: new Vector3(), quaternion: new Quaternion(), scale: new Vector3() }) {
        const e = smootherstep(Math.min(1, elapsedS / this.durationS));
        const turn = new Quaternion().setFromAxisAngle(this.axis, this.angleRad * e);
        out.position.copy(this.position).sub(this.pivot).applyQuaternion(turn).add(this.pivot);
        out.position.y += this.liftM * Math.sin(Math.PI * e);
        out.quaternion.copy(turn).multiply(this.quaternion);
        out.hasPosition = out.hasQuaternion = true;
        out.hasScale = false;
        return out;
    }
}

export class FadeCut {
    constructor({ end, durationS = 1.2, progress, start }) {
        this.start = start;
        this.progress = progress;
        this.end = { position: end.position.clone(), quaternion: end.quaternion.clone() };
        this.durationS = durationS;
    }

    done(elapsedS) {
        return elapsedS >= this.durationS;
    }

    sample(elapsedS, out = { position: new Vector3(), quaternion: new Quaternion(), scale: new Vector3() }) {
        const elapsed = Math.min(1, elapsedS / this.durationS);
        const k = this.progress ? this.progress(elapsed) : elapsed;
        const cut = k >= 0.5;
        const fade = cut ? (1 - k) * 2 : k * 2;
        out.fade = this.progress ? fade : smootherstep(fade);
        const pose = cut ? this.end : this.start;
        out.hasPosition = out.hasQuaternion = Boolean(pose);
        out.hasScale = false;
        if (pose) {
            out.position.copy(pose.position);
            out.quaternion.copy(pose.quaternion);
        }
        return out;
    }
}
