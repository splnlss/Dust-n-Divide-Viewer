const RING_DROPS = 24;
const MAX_DROPS = 72;
const GRAVITY_MPS2 = 9.81;
const FLOATS_PER_POINT = 4;
const FADE_FROM = 0.65;

const hash = (seed, k) => {
    let x = (Math.imul(seed, 747796405) + Math.imul(k, 2891336453) + 1) >>> 0;
    x = Math.imul((x >>> ((x >>> 28) + 4)) ^ x, 277803737) >>> 0;
    return (((x >>> 22) ^ x) >>> 0) / 4294967295;
};

const smoothstep = (from, to, x) => {
    const t = Math.min(Math.max((x - from) / (to - from), 0), 1);
    return t * t * (3 - 2 * t);
};

const channels = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));

export function buildSplashes({ events, look, loopS, fps, place, facing, seed }) {
    const [red, green, blue] = channels(look.col);
    const drops = [];
    events.forEach((event, e) => {
        const strength = event.s * (look.strength ?? 1);
        const origin = place(event.p);
        const bornS = event.f / fps;
        const count = Math.min(MAX_DROPS, Math.max(0, Math.round(look.count * strength)));
        const tint = (id) => 0.85 + 0.3 * hash(id, 8);
        const add = (id, drop) => {
            const shade = tint(id);
            const rgb = [red, green, blue].map((c) => Math.min(255, Math.round(c * shade)));
            drops.push({ ...drop, bornS, origin, colorBits: rgb[0] | (rgb[1] << 8) | (rgb[2] << 16) });
        };
        for (let k = 0; k < count; k++) {
            const id = (seed + e * 131 + k * 7919) >>> 0;
            const lean = look.fwd ?? 0;
            const axis = [lean * facing[0], 1, lean * facing[2]];
            const axisLength = Math.hypot(...axis);
            const [ax, ay, az] = axis.map((v) => v / axisLength);
            const side = Math.hypot(ax, az) > 0.14 ? [-az / Math.hypot(ax, az), 0, ax / Math.hypot(ax, az)] : [1, 0, 0];
            const other = [ay * side[2] - az * side[1], az * side[0] - ax * side[2], ax * side[1] - ay * side[0]];
            const tilt = ((look.spread * Math.PI) / 180) * Math.sqrt(hash(id, 4));
            const turn = 2 * Math.PI * hash(id, 5);
            const speedMps = look.speed * (0.45 + 0.9 * hash(id, 6)) * Math.max(strength, 0.05) ** 0.3;
            const across = Math.sin(tilt) * speedMps;
            const velocity = [ax, ay, az].map((v, i) => v * Math.cos(tilt) * speedMps + (side[i] * Math.cos(turn) + other[i] * Math.sin(turn)) * across);
            velocity[1] += (look.rise ?? 0) / 100;
            add(id, {
                velocity,
                fallMps2: GRAVITY_MPS2 * look.gravity,
                lifeS: Math.min(look.life * (0.6 + 0.8 * hash(id, 3)), loopS),
                sizeM: (look.size / 100) * (look.sizeMul ?? 1) * (0.6 + 0.8 * hash(id, 7)),
            });
        }
        if (!look.ring) return;
        for (let k = 0; k < RING_DROPS; k++) {
            const id = (seed + e * 131 + (count + k) * 7919) >>> 0;
            const angle = (2 * Math.PI * (k + hash(id, 1))) / RING_DROPS;
            const reach = Math.sqrt(Math.max(strength, 0.05));
            add(id, {
                ring: true,
                direction: [Math.cos(angle) * reach, Math.sin(angle) * reach],
                spreadMps: look.ringSpeed * (0.85 + 0.3 * hash(id, 2)),
                lifeS: Math.min(look.ringLife, loopS),
                sizeM: (look.size / 100) * (look.sizeMul ?? 1) * 0.8,
            });
        }
    });
    return { drops, loopS, opacity: look.opa, drift: look.drift ?? 0, waterHeightM: look.water_height_m };
}

export function writeSplashes(splashes, timeS, windMps, out, packedColors, firstPoint) {
    const { drops, loopS, opacity, drift, waterHeightM } = splashes;
    for (let i = 0; i < drops.length; i++) {
        const drop = drops[i];
        const o = (firstPoint + i) * FLOATS_PER_POINT;
        const ageS = (((timeS - drop.bornS) % loopS) + loopS) % loopS;
        const share = ageS / drop.lifeS;
        let alpha = 0;
        if (timeS >= drop.bornS && share < 1) {
            if (drop.ring) {
                const reachM = 0.02 + drop.spreadMps * ageS;
                out[o] = drop.origin[0] + drop.direction[0] * reachM;
                out[o + 1] = waterHeightM + 0.002;
                out[o + 2] = drop.origin[2] + drop.direction[1] * reachM;
                alpha = opacity * 0.7 * (1 - share) * smoothstep(0, 0.06, share);
            } else {
                out[o] = drop.origin[0] + (drop.velocity[0] + windMps[0] * drift) * ageS;
                out[o + 1] = drop.origin[1] + drop.velocity[1] * ageS - 0.5 * drop.fallMps2 * ageS * ageS;
                out[o + 2] = drop.origin[2] + (drop.velocity[2] + windMps[2] * drift) * ageS;
                if (out[o + 1] >= waterHeightM) alpha = opacity * (1 - smoothstep(FADE_FROM, 1, share));
            }
        }
        packedColors[o + 3] = (drop.colorBits | (Math.round(alpha * 255) << 24)) >>> 0;
    }
}
