import { BufferAttribute, BufferGeometry, DataTexture, DoubleSide, LinearFilter, LinearMipmapLinearFilter, Mesh, MeshBasicNodeMaterial, RedFormat, RepeatWrapping, UnsignedByteType } from 'three/webgpu';
import { float, mix, smoothstep, texture, time, uniform, uniformArray, uv, vec2, vec3 } from 'three/tsl';
import { RIVER_REACH } from './riverReach.js';

const CELLS_PER_WIDTH = 4;
const TEXELS_PER_WIDTH = 32;
const SHORE_WOBBLE_WIDTHS = 0.025;
const SHORE_SOFT_WIDTHS = 0.02;
const CHANNEL_WIDTHS = 0.8;
const CHANNEL_WIDTH_SWELL = 0.28;
const CHANNEL_SWELLS = 23;
const TRIBUTARY_WIDTHS = 0.5;
const TRIBUTARY_SOURCE_SHARE = 0.3;
const STREAM_WIDTHS = 0.22;
const MAX_ROLL_RAD = 0.3;
const STREAM_SOURCE_SHARE = 0.4;
const STREAM_BANK_SHARE = 0.35;
const SHORE_SMOOTHING_PASSES = 2;
const DEEP_FROM_WIDTHS = 0.28;
const FIELD_INSIDE_WIDTHS = 0.6;
const FIELD_OUTSIDE_BANKS = 1.05;
const FOAM_STRENGTH = 0.22;
const GRASS_PATCH_THRESHOLD = 0.38;
const NOISE_CELLS = 64;
const NOISE_TEXELS_PER_CELL = 8;
const NOISE_SPREAD = 0.7;
const FAR = 1e20;

let sharedNoise = null;

function noiseTexture() {
    if (sharedNoise) return sharedNoise;
    const size = NOISE_CELLS * NOISE_TEXELS_PER_CELL;
    const data = new Uint8Array(size * size * 4);
    let seed = 0x2f6e2b1;
    const random = () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 4294967296;
    };
    for (let channel = 0; channel < 4; channel++) {
        const lattice = Float32Array.from({ length: NOISE_CELLS * NOISE_CELLS }, random);
        const at = (x, y) => lattice[(y % NOISE_CELLS) * NOISE_CELLS + (x % NOISE_CELLS)];
        for (let y = 0; y < size; y++) {
            const cellY = Math.floor(y / NOISE_TEXELS_PER_CELL);
            const fy = smooth(0, 1, (y % NOISE_TEXELS_PER_CELL) / NOISE_TEXELS_PER_CELL);
            for (let x = 0; x < size; x++) {
                const cellX = Math.floor(x / NOISE_TEXELS_PER_CELL);
                const fx = smooth(0, 1, (x % NOISE_TEXELS_PER_CELL) / NOISE_TEXELS_PER_CELL);
                const top = at(cellX, cellY) + (at(cellX + 1, cellY) - at(cellX, cellY)) * fx;
                const bottom = at(cellX, cellY + 1) + (at(cellX + 1, cellY + 1) - at(cellX, cellY + 1)) * fx;
                data[(y * size + x) * 4 + channel] = Math.round((top + (bottom - top) * fy) * 255);
            }
        }
    }
    sharedNoise = new DataTexture(data, size, size);
    sharedNoise.wrapS = sharedNoise.wrapT = RepeatWrapping;
    sharedNoise.magFilter = LinearFilter;
    sharedNoise.minFilter = LinearMipmapLinearFilter;
    sharedNoise.generateMipmaps = true;
    sharedNoise.needsUpdate = true;
    return sharedNoise;
}

function noise(point, channel) {
    const sample = texture(noiseTexture(), point.div(NOISE_CELLS));
    return sample[channel].sub(0.5).mul(2 * NOISE_SPREAD);
}

export function riverOffset(alongM, { fromM = 0, toM = 1 }) {
    const guide = RIVER_REACH.guide;
    const at = Math.min(Math.max((alongM - fromM) / (toM - fromM), 0), 1) * (guide.length - 1);
    const i = Math.min(Math.floor(at), guide.length - 2);
    return (guide[i] + (guide[i + 1] - guide[i]) * (at - i)) * (toM - fromM);
}

export function riverOffsetNode(alongM, fromM, spanM) {
    const guide = uniformArray(RIVER_REACH.guide);
    const last = RIVER_REACH.guide.length - 1;
    const at = alongM.sub(fromM).div(spanM).clamp(0, 1).mul(last);
    const i = at.floor().min(last - 1);
    return mix(guide.element(i.toInt()), guide.element(i.toInt().add(1)), at.sub(i)).mul(spanM);
}

function smooth(from, to, value) {
    const t = Math.min(Math.max((value - from) / (to - from), 0), 1);
    return t * t * (3 - 2 * t);
}

function pairs(flat) {
    return Array.from({ length: flat.length / 2 }, (_, i) => [flat[i * 2], flat[i * 2 + 1]]);
}

function rounded(ring) {
    return ring.flatMap((point, i) => {
        const next = ring[(i + 1) % ring.length];
        return [
            [point[0] * 0.75 + next[0] * 0.25, point[1] * 0.75 + next[1] * 0.25],
            [point[0] * 0.25 + next[0] * 0.75, point[1] * 0.25 + next[1] * 0.75],
        ];
    });
}

function squaredDistances(columns, rows, seeded) {
    const squared = new Float32Array(columns * rows);
    const longest = Math.max(columns, rows);
    const line = new Float32Array(longest);
    const hulls = new Int32Array(longest);
    const bounds = new Float32Array(longest + 1);
    const sweep = (length, read, write) => {
        let k = 0;
        hulls[0] = 0;
        bounds[0] = -FAR;
        bounds[1] = FAR;
        for (let q = 0; q < length; q++) line[q] = read(q);
        for (let q = 1; q < length; q++) {
            let meet;
            do {
                const p = hulls[k];
                meet = (line[q] + q * q - (line[p] + p * p)) / (2 * q - 2 * p);
            } while (meet <= bounds[k] && --k >= 0);
            k++;
            hulls[k] = q;
            bounds[k] = meet;
            bounds[k + 1] = FAR;
        }
        k = 0;
        for (let q = 0; q < length; q++) {
            while (bounds[k + 1] < q) k++;
            const p = hulls[k];
            write(q, (q - p) * (q - p) + line[p]);
        }
    };
    for (let row = 0; row < rows; row++)
        sweep(
            columns,
            (column) => (seeded[row * columns + column] ? 0 : FAR),
            (column, value) => (squared[row * columns + column] = value),
        );
    for (let column = 0; column < columns; column++)
        sweep(
            rows,
            (row) => squared[row * columns + column],
            (row, value) => (squared[row * columns + column] = value),
        );
    return squared;
}

function shoreField({ fromM, toM, widthM, bankWidthM }) {
    const spanM = toM - fromM;
    const texelM = widthM / TEXELS_PER_WIDTH;
    const outsideM = bankWidthM * FIELD_OUTSIDE_BANKS;
    const insideM = widthM * FIELD_INSIDE_WIDTHS;
    const rings = RIVER_REACH.banks.map((ring) => rounded(rounded(pairs(ring))));
    const streams = RIVER_REACH.streams.map(pairs);
    const channels = RIVER_REACH.channels.map(pairs);
    const tributaries = RIVER_REACH.tributaries.map(pairs);
    const widest = Math.max(...[...rings, ...streams, ...channels, ...tributaries].flat().map(([, across]) => Math.abs(across)));
    const columns = Math.ceil(spanM / texelM);
    const rows = 2 * Math.ceil((widest * spanM + outsideM) / texelM + 2);
    const perTexel = spanM / texelM;
    const wet = new Uint8Array(columns * rows);
    const river = new Uint8Array(columns * rows);
    const crossings = Array.from({ length: rows }, () => []);
    for (const ring of rings) {
        for (let i = 0; i < ring.length; i++) {
            const [ax, ay] = [ring[i][0] * perTexel, ring[i][1] * perTexel + rows / 2];
            const next = ring[(i + 1) % ring.length];
            const [bx, by] = [next[0] * perTexel, next[1] * perTexel + rows / 2];
            if (ay === by) continue;
            const first = Math.max(Math.ceil(Math.min(ay, by) - 0.5), 0);
            const last = Math.min(Math.ceil(Math.max(ay, by) - 0.5) - 1, rows - 1);
            for (let row = first; row <= last; row++) crossings[row].push(ax + ((row + 0.5 - ay) / (by - ay)) * (bx - ax));
        }
    }
    crossings.forEach((row, r) => {
        row.sort((a, b) => a - b);
        for (let i = 0; i + 1 < row.length; i += 2) river.fill(1, r * columns + Math.min(Math.max(Math.ceil(row[i] - 0.5), 0), columns), r * columns + Math.min(Math.max(Math.ceil(row[i + 1] - 0.5), 0), columns));
    });
    wet.set(river);
    const stamp = (line, radiusAt) => {
        const lengths = line.map((point, i) => (i ? Math.hypot(point[0] - line[i - 1][0], point[1] - line[i - 1][1]) * perTexel : 0));
        const total = lengths.reduce((sum, length) => sum + length, 0);
        let run = 0;
        for (let i = 1; i < line.length; i++) {
            for (let step = 0; step < lengths[i]; step += 0.5) {
                const share = step / lengths[i];
                const x = (line[i - 1][0] + (line[i][0] - line[i - 1][0]) * share) * perTexel;
                const y = (line[i - 1][1] + (line[i][1] - line[i - 1][1]) * share) * perTexel + rows / 2;
                const radius = radiusAt((run + step) / total);
                for (let row = Math.max(Math.floor(y - radius), 0); row <= Math.min(Math.ceil(y + radius), rows - 1); row++)
                    for (let column = Math.max(Math.floor(x - radius), 0); column <= Math.min(Math.ceil(x + radius), columns - 1); column++) if ((column + 0.5 - x) ** 2 + (row + 0.5 - y) ** 2 <= radius * radius) wet[row * columns + column] = 1;
            }
            run += lengths[i];
        }
    };
    const channelRadius = (widthM * CHANNEL_WIDTHS) / 2 / texelM;
    for (const channel of channels) stamp(channel, (share) => channelRadius * (1 + CHANNEL_WIDTH_SWELL * (0.6 * Math.sin(share * CHANNEL_SWELLS) + 0.4 * Math.sin(share * CHANNEL_SWELLS * 2.7 + 1.3))));
    const tributaryRadius = (widthM * TRIBUTARY_WIDTHS) / 2 / texelM;
    for (const tributary of tributaries) stamp(tributary, (share) => tributaryRadius * (TRIBUTARY_SOURCE_SHARE + (1 - TRIBUTARY_SOURCE_SHARE) * share));
    river.set(wet);
    const mouthRadius = (widthM * STREAM_WIDTHS) / 2 / texelM;
    for (const stream of streams) stamp(stream, (share) => mouthRadius * (STREAM_SOURCE_SHARE + (1 - STREAM_SOURCE_SHARE) * share));
    const toWater = squaredDistances(columns, rows, wet);
    const toRiver = squaredDistances(columns, rows, river);
    const toLand = squaredDistances(
        columns,
        rows,
        wet.map((texel) => 1 - texel),
    );
    let shoreM = new Float32Array(columns * rows);
    for (let i = 0; i < shoreM.length; i++) {
        const outside = Math.min(Math.sqrt(toRiver[i]) - 0.5, (Math.sqrt(toWater[i]) - 0.5) / STREAM_BANK_SHARE);
        shoreM[i] = (wet[i] ? 0.5 - Math.sqrt(toLand[i]) : outside) * texelM;
    }
    for (let pass = 0; pass < SHORE_SMOOTHING_PASSES; pass++) {
        for (const stride of [1, columns]) {
            const blurred = new Float32Array(shoreM.length);
            for (let i = 0; i < shoreM.length; i++) blurred[i] = (shoreM[Math.max(i - stride, 0)] + 2 * shoreM[i] + shoreM[Math.min(i + stride, shoreM.length - 1)]) / 4;
            shoreM = blurred;
        }
    }
    const bytes = Uint8Array.from(shoreM, (distanceM) => Math.round(Math.min(Math.max((distanceM + insideM) / (insideM + outsideM), 0), 1) * 255));
    const map = new DataTexture(bytes, columns, rows, RedFormat, UnsignedByteType);
    map.magFilter = map.minFilter = LinearFilter;
    map.needsUpdate = true;
    const shoreAt = (acrossM, alongM) => {
        const column = Math.min(Math.max(Math.floor((alongM - fromM) / texelM), 0), columns - 1);
        const row = Math.min(Math.max(Math.floor(acrossM / texelM + rows / 2), 0), rows - 1);
        return shoreM[row * columns + column];
    };
    return { map, shoreAt, columns, rows, texelM, insideM, outsideM };
}

function channelBends({ fromM, toM, stepM, smoothingM }) {
    const spanM = toM - fromM;
    const bends = [];
    for (const channel of RIVER_REACH.channels.map(pairs)) {
        const points = [];
        for (let i = 1; i < channel.length; i++) {
            const lengthM = Math.hypot(channel[i][0] - channel[i - 1][0], channel[i][1] - channel[i - 1][1]) * spanM;
            for (let atM = 0; atM < lengthM; atM += stepM) {
                const share = atM / lengthM;
                points.push({ alongM: fromM + (channel[i - 1][0] + (channel[i][0] - channel[i - 1][0]) * share) * spanM, acrossM: (channel[i - 1][1] + (channel[i][1] - channel[i - 1][1]) * share) * spanM });
            }
        }
        const yaws = points.map((point, i) => {
            const [before, after] = [points[Math.max(i - 1, 0)], points[Math.min(i + 1, points.length - 1)]];
            return Math.atan2(after.acrossM - before.acrossM, after.alongM - before.alongM);
        });
        const turns = yaws.map((yaw, i) => Math.atan2(Math.sin(yaws[Math.min(i + 1, yaws.length - 1)] - yaw), Math.cos(yaws[Math.min(i + 1, yaws.length - 1)] - yaw)) / stepM);
        const reach = Math.round(smoothingM / stepM);
        points.forEach((point, i) => {
            const window = turns.slice(Math.max(i - reach, 0), i + reach + 1);
            bends.push({ ...point, yaw: yaws[i], turnPerM: window.reduce((sum, turn) => sum + turn, 0) / window.length });
        });
    }
    return bends;
}

export class RiverStrip extends Mesh {
    #front;
    #mist;
    #reach;
    #opacity;
    #shoreAt;

    constructor({
        widthM,
        fromM,
        toM,
        bankRadM = 0,
        bankWidthM = widthM * 0.7,
        bankLiftM = widthM * 0.06,
        edgeFeather = 0.22,
        color = [0.03, 0.2, 0.3],
        shallowColor = [0.22, 0.4, 0.38],
        dustColor = [0.5, 0.37, 0.23],
        dampColor = [0.2, 0.14, 0.09],
        grassColor = [0.16, 0.26, 0.07],
        flowMPerS = widthM * 0.3,
        startFadeM = widthM * 1.5,
        mistNearM,
        mistFarM,
    }) {
        const halfWidthM = widthM / 2;
        const field = shoreField({ fromM, toM, widthM, bankWidthM });
        const cellM = widthM / CELLS_PER_WIDTH;
        const outerM = halfWidthM + bankWidthM;
        const bends = bankRadM ? channelBends({ fromM, toM, stepM: cellM, smoothingM: widthM }) : [];
        const alongCells = Math.ceil((toM - fromM) / cellM);
        const acrossCells = 2 * Math.ceil((field.rows * field.texelM) / 2 / cellM);
        const positions = [];
        const uvs = [];
        const indices = [];
        const vertices = new Map();
        const vertex = (i, c) => {
            const key = i * (acrossCells + 1) + c;
            if (vertices.has(key)) return vertices.get(key);
            const alongM = Math.min(fromM + i * cellM, toM);
            const acrossM = (c - acrossCells / 2) * cellM;
            const bend = bends.reduce((nearest, here) => ((here.alongM - alongM) ** 2 + (here.acrossM - acrossM) ** 2 < (nearest.alongM - alongM) ** 2 + (nearest.acrossM - acrossM) ** 2 ? here : nearest), bends[0]);
            const besideM = bend ? (acrossM - bend.acrossM) * Math.cos(bend.yaw) - (alongM - bend.alongM) * Math.sin(bend.yaw) : 0;
            const roll = bend ? Math.min(Math.max(-bend.turnPerM * bankRadM, -MAX_ROLL_RAD), MAX_ROLL_RAD) : 0;
            const leanM = besideM * Math.sin(roll) * (1 - smooth(halfWidthM, outerM, Math.abs(besideM)));
            positions.push(acrossM, leanM + bankLiftM * smooth(0, bankWidthM * 0.6, field.shoreAt(acrossM, alongM)), -alongM);
            uvs.push(acrossM, alongM);
            vertices.set(key, vertices.size);
            return vertices.size - 1;
        };
        const shown = (i, c) => field.shoreAt((c - acrossCells / 2) * cellM, fromM + i * cellM) < bankWidthM + cellM * 1.5;
        for (let i = 0; i < alongCells; i++) {
            for (let c = 0; c < acrossCells; c++) {
                if (!shown(i, c) && !shown(i + 1, c) && !shown(i, c + 1) && !shown(i + 1, c + 1)) continue;
                const [a, b, d, e] = [vertex(i, c), vertex(i, c + 1), vertex(i + 1, c), vertex(i + 1, c + 1)];
                indices.push(a, b, d, b, e, d);
            }
        }
        const geometry = new BufferGeometry();
        geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
        geometry.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
        geometry.setIndex(indices);
        const material = new MeshBasicNodeMaterial({ transparent: true, side: DoubleSide, depthWrite: false });
        const front = uniform(0);
        const opacity = uniform(1);
        const mist = uniform(1);
        const reach = uniform(1);

        const acrossM = uv().x;
        const alongM = uv().y;
        const ahead = alongM.sub(front);
        const ground = vec2(acrossM, alongM).div(halfWidthM);
        const fieldUv = vec2(alongM.sub(fromM).div(field.columns * field.texelM), acrossM.div(field.rows * field.texelM).add(0.5));

        const wobble = noise(ground.mul(0.6).add(vec2(17.3, 3.9)), 'r')
            .add(noise(ground.mul(2.2), 'g').mul(0.4))
            .mul(widthM * SHORE_WOBBLE_WIDTHS);
        const shoreM = texture(field.map, fieldUv)
            .r.mul(field.insideM + field.outsideM)
            .sub(field.insideM)
            .add(wobble);
        const depthM = shoreM.negate();
        const water = smoothstep(-widthM * SHORE_SOFT_WIDTHS, widthM * SHORE_SOFT_WIDTHS, shoreM).oneMinus();

        const shallow = smoothstep(0, widthM * DEEP_FROM_WIDTHS, depthM).oneMinus();
        const drift = time.mul(flowMPerS / halfWidthM);
        const streaks = noise(vec2(ground.x.mul(5), ground.y.mul(0.7).sub(drift)), 'b')
            .mul(0.6)
            .add(noise(vec2(ground.x.mul(11), ground.y.mul(1.9).sub(drift.mul(1.6))), 'a').mul(0.4));
        const foamBand = smoothstep(halfWidthM * 0.02, halfWidthM * 0.18, depthM).oneMinus();
        const foam = foamBand.mul(smoothstep(0.1, 0.6, noise(vec2(ground.x.mul(14), ground.y.mul(6).sub(drift.mul(2))), 'r'))).mul(FOAM_STRENGTH);
        const waterColor = mix(vec3(...color), vec3(...shallowColor), shallow)
            .mul(streaks.mul(0.18).add(1))
            .add(foam);

        const grain = noise(ground.mul(2.3), 'g')
            .mul(0.6)
            .add(noise(ground.mul(19), 'b').mul(0.4));
        const drifts = noise(ground.mul(0.55).add(vec2(5.2, 71.9)), 'a');
        const dust = vec3(...dustColor).mul(grain.mul(0.22).add(drifts.mul(0.16)).add(1));
        const damp = smoothstep(0, bankWidthM * 0.45, shoreM).oneMinus();
        const bankColor = mix(dust, vec3(...dampColor), damp.mul(damp).mul(0.9));
        const patchNoise = noise(ground.mul(0.9).add(vec2(31.7, 12.4)), 'r').add(noise(ground.mul(3.3).add(vec2(8.1, 47.3)), 'g').mul(0.3));
        const patches = smoothstep(GRASS_PATCH_THRESHOLD, GRASS_PATCH_THRESHOLD + 0.18, patchNoise);
        const tufts = smoothstep(-0.15, 0.35, noise(vec2(ground.x.mul(34), ground.y.mul(21)), 'b'));
        const offShore = smoothstep(bankWidthM * 0.08, bankWidthM * 0.3, shoreM);
        const grass = patches.mul(tufts).mul(offShore);
        const grassShade = noise(ground.mul(6), 'a').mul(0.3).add(1);
        const landColor = mix(bankColor, vec3(...grassColor).mul(grassShade), grass);

        const ragged = noise(ground.mul(0.8).add(vec2(2.7, 44.1)), 'r').mul(bankWidthM * 0.18);
        const fadeStartM = float(bankWidthM * (1 - Math.min(Math.max(edgeFeather * 2, 0.2), 0.9))).add(ragged);
        const edge = smoothstep(fadeStartM.min(bankWidthM - 1e-4), float(bankWidthM), shoreM).oneMinus();

        material.colorNode = mix(landColor, waterColor, water);
        const sweptM = mix(float(fromM).sub(front), float(mistFarM + mistNearM), reach);
        const start = smoothstep(fromM, fromM + Math.max(startFadeM, 1e-4), alongM);
        material.opacityNode = edge
            .mul(start)
            .mul(
                smoothstep(mistFarM, mistNearM, ahead.abs())
                    .mul(smoothstep(sweptM.sub(mistNearM), sweptM, ahead).oneMinus())
                    .mul(mist)
                    .add(mist.oneMinus()),
            )
            .mul(opacity);
        super(geometry, material);
        this.#front = front;
        this.#opacity = opacity;
        this.#mist = mist;
        this.#reach = reach;
        this.#shoreAt = field.shoreAt;
        this.frustumCulled = false;
    }

    shoreDistanceM(acrossM, alongM) {
        return this.#shoreAt(acrossM, alongM);
    }

    set frontM(alongM) {
        this.#front.value = alongM;
    }

    set mist(on) {
        this.#mist.value = on ? 1 : 0;
    }

    get reach() {
        return this.#reach.value;
    }

    set reach(share) {
        this.#reach.value = share;
    }

    get opacity() {
        return this.#opacity.value;
    }

    set opacity(value) {
        this.#opacity.value = value;
    }
}
