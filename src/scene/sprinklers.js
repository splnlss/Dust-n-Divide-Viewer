const DROP = 0;
const GUN_CORE = 1;
const GUN_SPRAY = 2;
export const NOZZLE_FLOATS = 12;

const DEFAULTS = {
    count: 136,
    spacingM: 2.8,
    groundM: [[0, 0]],
    padM: [1.2, 1.8],
    throwM: [2.3, 3.8],
    strength: [0.78, 1.1],
    weak: {},
    waterMps: 20.7,
    startsS: 0,
    startJitterS: 3,
    sputterS: [1.8, 4.2],
    rampS: [3, 7],
    viewerAtM: 0,
    drops: [
        [14, 420],
        [30, 150],
        [60, 50],
    ],
    gun: null,
};
const GUN_DEFAULTS = { delayS: 3, sputterS: 2, rampS: 9, reachM: 30, heightM: 4.35, drops: [120, 480] };

export const hash = (n, k) => {
    let x = (Math.imul(n, 1597334677) + Math.imul(k, 3812015801) + 12345) >>> 0;
    x ^= x >>> 16;
    x = Math.imul(x, 0x7feb352d) >>> 0;
    x ^= x >>> 15;
    x = Math.imul(x, 0x846ca68b) >>> 0;
    return ((x ^ (x >>> 16)) >>> 0) / 4294967295;
};

export function groundAt(profile, alongM) {
    const next = profile.findIndex(([atM]) => atM > alongM);
    if (next === 0) return profile[0][1];
    if (next < 0) return profile.at(-1)[1];
    const [fromM, fromY] = profile[next - 1];
    const [toM, toY] = profile[next];
    return fromY + ((toY - fromY) * (alongM - fromM)) / (toM - fromM);
}

export function layOutSprinklers(settings) {
    const s = { ...DEFAULTS, ...settings };
    const within = ([lo, hi], share) => lo + (hi - lo) * share;
    const nozzles = Array.from({ length: s.count }, (_, n) => {
        const alongM = (n + 1) * s.spacingM;
        return {
            alongM,
            groundY: groundAt(s.groundM, alongM),
            padM: within(s.padM, hash(n, 6)),
            throwM: within(s.throwM, hash(n, 5)),
            opensS: s.startsS + alongM / s.waterMps + s.startJitterS * hash(n, 1),
            sputterS: within(s.sputterS, hash(n, 2)),
            rampS: within(s.rampS, hash(n, 3)),
            strength: s.weak[n] ?? within(s.strength, hash(n, 4)),
            fromViewerM: Math.abs(alongM - s.viewerAtM),
        };
    });
    const lengthM = s.lengthM ?? s.count * s.spacingM;
    const drops = [];
    nozzles.forEach((nozzle, n) => {
        const count = s.drops.find(([withinM]) => nozzle.fromViewerM < withinM)?.[1] ?? 0;
        for (let i = 0; i < count; i++) drops.push({ nozzle: n, kind: DROP });
    });
    if (s.gun) {
        const gun = { ...GUN_DEFAULTS, ...s.gun };
        const nozzle = nozzles.push({ alongM: lengthM, groundY: groundAt(s.groundM, lengthM), padM: gun.heightM, throwM: gun.reachM, opensS: s.startsS + lengthM / s.waterMps + gun.delayS, sputterS: gun.sputterS, rampS: gun.rampS, strength: 1, fromViewerM: Math.abs(lengthM - s.viewerAtM) }) - 1;
        gun.drops.forEach((count, i) => {
            for (let k = 0; k < count; k++) drops.push({ nozzle, kind: [GUN_CORE, GUN_SPRAY][i] });
        });
    }
    return { nozzles, drops, lengthM, waterMps: s.waterMps, startsS: s.startsS, throwM: s.throwM };
}

export function packNozzles(nozzles) {
    const packed = new Float32Array(nozzles.length * NOZZLE_FLOATS);
    nozzles.forEach((n, i) => packed.set([n.alongM, n.groundY, n.padM, n.throwM, n.opensS, n.sputterS, n.rampS, n.strength, n.fromViewerM], i * NOZZLE_FLOATS));
    return packed;
}
