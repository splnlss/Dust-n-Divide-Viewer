//   node scripts/bake-river-reach.mjs   (writes src/three/riverReach.js from OpenStreetMap)
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const REACH_NAME = 'Colorado River above Kremmling, Colorado';
// Tuned so the story's six sites stay at least 20 m from the water.
const NEAR_END = [-106.26277356027755, 40.0586778282064];
const FAR_END = [-106.37025180740052, 40.04476774466564];
const MIRRORED = false;
const NUDGES = [0, 0.01103, -0.01103, 0.00276, 0, 0];
const EARTH_RADIUS_M = 6371000;
const BBOX_MARGIN_DEG = 0.035;
const ALONG_MARGIN = 0.1;
const ACROSS_LIMIT = 0.17;
const GUIDE_SAMPLES = 97;
const GUIDE_MAX_SLOPE = 0.6;
const DECIMALS = 5;
const STREAM_REACH = 0.16;
const STREAM_JOIN = 0.006;
const STREAM_MIN_LENGTH = 0.012;
// The story's sites, as shares of the reach: side rivers and streams stop short of them, and the river is nudged sideways by NUDGES there.
const KEEP_CLEAR = [
    [0.14483, 0.05241],
    [0.29655, -0.05241],
    [0.44828, 0.05241],
    [0.6, -0.05241],
    [0.75172, 0.05241],
    [0.90345, -0.05241],
];
const KEEP_CLEAR_RADIUS = 0.0331;

const nudgeAt = (along) => {
    const i = Math.min(
        Math.max(
            KEEP_CLEAR.findLastIndex((spot) => spot[0] <= along),
            0,
        ),
        KEEP_CLEAR.length - 2,
    );
    const share = Math.min(Math.max((along - KEEP_CLEAR[i][0]) / (KEEP_CLEAR[i + 1][0] - KEEP_CLEAR[i][0]), 0), 1);
    return NUDGES[i] + (NUDGES[i + 1] - NUDGES[i]) * share * share * (3 - 2 * share);
};
const midLatRad = (((NEAR_END[1] + FAR_END[1]) / 2) * Math.PI) / 180;
const metres = ([lon, lat]) => [(((lon - NEAR_END[0]) * Math.PI) / 180) * EARTH_RADIUS_M * Math.cos(midLatRad), (((lat - NEAR_END[1]) * Math.PI) / 180) * EARTH_RADIUS_M];
const [endX, endY] = metres(FAR_END);
const reachM = Math.hypot(endX, endY);
const axis = [endX / reachM, endY / reachM];
const project = (lonLat) => {
    const [x, y] = metres(lonLat);
    const along = (x * axis[0] + y * axis[1]) / reachM;
    return [along, ((-x * axis[1] + y * axis[0]) / reachM) * (MIRRORED ? -1 : 1) + nudgeAt(along)];
};

const south = Math.min(NEAR_END[1], FAR_END[1]) - BBOX_MARGIN_DEG;
const north = Math.max(NEAR_END[1], FAR_END[1]) + BBOX_MARGIN_DEG;
const west = Math.min(NEAR_END[0], FAR_END[0]) - BBOX_MARGIN_DEG;
const east = Math.max(NEAR_END[0], FAR_END[0]) + BBOX_MARGIN_DEG;
const bbox = `(${south},${west},${north},${east})`;
const query = `[out:json][timeout:120];(relation["natural"="water"]["water"="river"]${bbox};way["waterway"="river"]${bbox};way["waterway"="stream"]${bbox};);out geom;`;
const response = await fetch('https://overpass-api.de/api/interpreter', { method: 'POST', headers: { 'User-Agent': 'river-reach-bake/1.0', 'Content-Type': 'application/x-www-form-urlencoded' }, body: `data=${encodeURIComponent(query)}` });
if (!response.ok) throw new Error(`Overpass answered ${response.status}`);
const { elements } = await response.json();

const lonLats = (geometry) => geometry.map((point) => [point.lon, point.lat]);
const same = (a, b) => a[0] === b[0] && a[1] === b[1];

function joinEnds(lines, closing) {
    const pool = lines.map((line) => [...line]);
    const joined = [];
    while (pool.length) {
        const line = pool.shift();
        for (let grew = true; grew && !(closing && same(line[0], line.at(-1)));) {
            grew = false;
            for (let i = 0; i < pool.length; i++) {
                const next = pool[i];
                if (same(next[0], line.at(-1))) line.push(...next.slice(1));
                else if (closing && same(next.at(-1), line.at(-1))) line.push(...next.reverse().slice(1));
                else if (!closing && same(next.at(-1), line[0])) line.unshift(...next.slice(0, -1));
                else continue;
                pool.splice(i, 1);
                grew = true;
                break;
            }
        }
        joined.push(line);
    }
    return joined;
}

function clip(ring, keeps, cross) {
    const kept = [];
    for (let i = 0; i < ring.length; i++) {
        const here = ring[i];
        const next = ring[(i + 1) % ring.length];
        if (keeps(here)) kept.push(here);
        if (keeps(here) !== keeps(next)) kept.push(cross(here, next));
    }
    return kept;
}

function clipToReach(ring) {
    const edges = [
        [0, -ALONG_MARGIN, 1],
        [0, 1 + ALONG_MARGIN, -1],
        [1, -ACROSS_LIMIT, 1],
        [1, ACROSS_LIMIT, -1],
    ];
    let kept = ring;
    for (const [coordinate, limit, sign] of edges) {
        const keeps = (point) => (point[coordinate] - limit) * sign >= 0;
        const cross = (a, b) => {
            const share = (limit - a[coordinate]) / (b[coordinate] - a[coordinate]);
            return [a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share];
        };
        kept = clip(kept, keeps, cross);
        if (kept.length < 3) return [];
    }
    return kept;
}

const inReach = ([along, across]) => along >= -ALONG_MARGIN && along <= 1 + ALONG_MARGIN && Math.abs(across) <= ACROSS_LIMIT;
const flat = (points) => points.flatMap(([along, across]) => [Number(along.toFixed(DECIMALS)), Number(across.toFixed(DECIMALS))]);

const bankWays = elements.filter((element) => element.type === 'relation').flatMap((relation) => relation.members.filter((member) => member.type === 'way' && member.geometry).map((member) => lonLats(member.geometry)));
const banks = joinEnds(bankWays, true)
    .map((ring) => clipToReach(ring.slice(0, -1).map(project)))
    .filter((ring) => ring.length >= 3 && ring.every((point) => KEEP_CLEAR.every((spot) => Math.hypot(point[0] - spot[0], point[1] - spot[1]) > KEEP_CLEAR_RADIUS)));

const ways = elements.filter((element) => element.type === 'way');
const rivers = joinEnds(
    ways.filter((way) => way.tags.waterway === 'river').map((way) => lonLats(way.geometry)),
    false,
).map((line) => line.map(project));
const within = (line) => {
    const pieces = [[]];
    for (const point of line) {
        if (inReach(point)) pieces.at(-1).push(point);
        else if (pieces.at(-1).length) pieces.push([]);
    }
    return pieces.filter((piece) => piece.length >= 2);
};
const lengthOf = (line) => line.slice(1).reduce((sum, point, i) => sum + Math.hypot(point[0] - line[i][0], point[1] - line[i][1]), 0);
const lengthWithin = (line) => within(line).reduce((sum, piece) => sum + lengthOf(piece), 0);
const main = rivers.reduce((best, line) => (lengthWithin(line) > lengthWithin(best) ? line : best));

const crossingsAt = (along) => main.slice(1).flatMap((b, i) => (main[i][0] <= along !== b[0] <= along ? [main[i][1] + ((along - main[i][0]) / (b[0] - main[i][0])) * (b[1] - main[i][1])] : []));
const raw = [];
for (let i = 0; i < GUIDE_SAMPLES; i++) {
    const before = raw.at(-1) ?? 0;
    raw.push(crossingsAt(i / (GUIDE_SAMPLES - 1)).reduce((nearest, across) => (Math.abs(across - before) < Math.abs(nearest - before) ? across : nearest), Infinity));
    if (!Number.isFinite(raw.at(-1))) raw[raw.length - 1] = before;
}
const smoothed = (spread) =>
    raw.map((_, i) => {
        let sum = 0;
        let weights = 0;
        for (let j = -3 * spread; j <= 3 * spread; j++) {
            const weight = Math.exp(-(j * j) / (2 * spread * spread));
            sum += raw[Math.min(Math.max(i + j, 0), raw.length - 1)] * weight;
            weights += weight;
        }
        return sum / weights;
    });
const steepest = (line) => Math.max(...line.slice(1).map((across, i) => Math.abs(across - line[i]) * (GUIDE_SAMPLES - 1)));
let guide = raw;
for (let spread = 1; steepest(guide) > GUIDE_MAX_SLOPE; spread++) guide = smoothed(spread);

const sideRivers = rivers
    .filter((line) => line !== main)
    .flatMap(within)
    .map((line) => line.slice(line.findLastIndex((point) => !allowed(point)) + 1))
    .filter((line) => line.length >= 2);
const channels = within(main);
function allowed([along, across]) {
    return along >= 0 && along <= 1 && Math.abs(across) <= STREAM_REACH && KEEP_CLEAR.every((spot) => Math.hypot(along - spot[0], across - spot[1]) > KEEP_CLEAR_RADIUS);
}
const toSegment = (point, a, b) => {
    const share = Math.min(Math.max(((point[0] - a[0]) * (b[0] - a[0]) + (point[1] - a[1]) * (b[1] - a[1])) / ((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2 || 1), 0), 1);
    return Math.hypot(point[0] - a[0] - (b[0] - a[0]) * share, point[1] - a[1] - (b[1] - a[1]) * share);
};
const toLine = (point, line, closed) => Math.min(...line.slice(closed ? 0 : 1).map((b, i) => toSegment(point, closed ? line.at(i - 1) : line[i], b)));
const inWater = (point) => banks.reduce((inside, ring) => ring.reduce((flips, b, i) => (b[1] > point[1] !== ring.at(i - 1)[1] > point[1] && point[0] < ring.at(i - 1)[0] + ((point[1] - ring.at(i - 1)[1]) / (b[1] - ring.at(i - 1)[1])) * (b[0] - ring.at(i - 1)[0]) ? !flips : flips), inside), false);
const candidates = ways
    .filter((way) => way.tags.waterway === 'stream')
    .map((way) => lonLats(way.geometry).map(project))
    .map((line) => line.slice(line.findLastIndex((point) => !allowed(point)) + 1))
    .filter((line) => line.length >= 2);
const streams = [];
for (let grew = true; grew;) {
    grew = false;
    for (const line of candidates) {
        if (streams.includes(line)) continue;
        const mouth = line.at(-1);
        if (!inWater(mouth) && !banks.some((ring) => toLine(mouth, ring, true) < STREAM_JOIN) && ![...channels, ...sideRivers].some((channel) => toLine(mouth, channel, false) < STREAM_JOIN) && !streams.some((other) => toLine(mouth, other, false) < STREAM_JOIN)) continue;
        streams.push(line);
        grew = true;
    }
}
const drawn = streams.filter((line) => lengthOf(line) >= STREAM_MIN_LENGTH || streams.some((other) => other !== line && toLine(other.at(-1), line, false) < STREAM_JOIN));

const lines = (rows) => rows.map((row) => `        [${flat(row).join(', ')}],`).join('\n');
const source = `export const RIVER_REACH = {
    name: '${REACH_NAME}',
    source: 'OpenStreetMap contributors, ODbL',
    lengthM: ${Math.round(reachM)},
    guide: [${guide.map((across) => Number(across.toFixed(DECIMALS))).join(', ')}],
    channels: [
${lines(channels)}
    ],
    tributaries: [
${lines(sideRivers)}
    ],
    banks: [
${lines(banks)}
    ],
    streams: [
${lines(drawn)}
    ],
};
`;
writeFileSync(fileURLToPath(new URL('../src/three/riverReach.js', import.meta.url)), source);
console.log(`${REACH_NAME}: ${Math.round(reachM)} m, ${channels.length} channels, ${sideRivers.length} tributaries, ${banks.length} bank rings, ${drawn.length} streams, guide slope ${steepest(guide).toFixed(2)}`);
