const OCTAVES = [
    { rate: 1, weight: 0.7 },
    { rate: 3.1, weight: 0.3 },
];

const hash = (n) => {
    const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
    return x - Math.floor(x);
};

const smoothNoise = (at) => {
    const index = Math.floor(at);
    const blend = (1 - Math.cos((at - index) * Math.PI)) / 2;
    return hash(index) * (1 - blend) + hash(index + 1) * blend;
};

export function gustShare(phase) {
    return OCTAVES.reduce((sum, { rate, weight }) => sum + weight * smoothNoise(phase * rate), 0);
}

export function windSpeed({ minMps, maxMps }, phase) {
    return minMps + (maxMps - minMps) * gustShare(phase);
}
