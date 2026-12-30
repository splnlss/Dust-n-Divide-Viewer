import { Matrix4, Vector3 } from 'three/webgpu';
import { GaussianSplats } from './GaussianSplats.js';
import { clipSpan, parsePointSequence, pathBounds, placePoint, poseInPlace, poseOnPath, writeColors } from '../scene/pointSequence.js';
import { buildSplashes, writeSplashes } from '../scene/splashes.js';
import { FigurePlayer } from '../webgpu/FigurePlayer.js';

// Tuned by eye: at 1 the pigs show gaps between points from close by.
const SIGMA_PER_POINT_SIZE = 1.4;
const SIGMA_PER_DROP_SIZE = 0.65;
const SPLASH_REACH_M = 2;
const FLOATS_PER_POINT = 4;
const UPRIGHT = [0, 0, 0, 1];
const HERE = [0, 0, 0];

async function fetchJson(url, signal) {
    const response = await fetch(url, { signal });
    if (!response.ok) throw new Error(`${url}: ${response.status}`);
    return response.json();
}

async function fetchPlacements(url, signal) {
    const { kids, figures = kids } = await fetchJson(url, signal);
    const beside = (name) => new URL(name, new URL(url, location.href)).href;
    return Promise.all(
        figures.map(async (placement) => {
            const [sequence, events] = await Promise.all([fetchSequence(beside(`${placement.clip}.json`), signal), placement.splash?.on ? fetchJson(beside(`${placement.clip}_events.json`), signal) : null]);
            return { placement, sequence, events: events?.events.filter((event) => event.type === 'splash') ?? [] };
        }),
    );
}

async function fetchSequence(url, signal) {
    const header = await fetchJson(url, signal);
    const response = await fetch(new URL(header.bin, new URL(url, location.href)), { signal });
    if (!response.ok) throw new Error(`${header.bin}: ${response.status}`);
    return parsePointSequence(header, await response.arrayBuffer());
}

export class PointFigures extends GaussianSplats {
    timeS = 0;
    #figures = [];
    #splashes = [];
    #player = null;
    #wind = new Vector3();
    #toLocal = new Matrix4();
    #abort = new AbortController();

    async loadFigures({ loops = [], paths = null, clips = '', placements = null, unitM = 1 }) {
        const signal = this.#abort.signal;
        const pathFile = paths ? await fetchJson(paths, signal) : null;
        const walkerPaths = Object.values(pathFile?.figures ?? pathFile?.pigs ?? {});
        const clipNames = [...new Set(walkerPaths.flatMap((path) => Object.values(path.clips)))];
        const [standing, placed, clipList] = await Promise.all([placements ? fetchPlacements(placements, signal) : [], Promise.all(loops.map((url) => fetchSequence(url, signal))), Promise.all(clipNames.map((name) => fetchSequence(`${clips.replace(/\/$/, '')}/${name}.json`, signal)))]);
        const clipByName = Object.fromEntries(clipList.map((clip) => [clip.name, clip]));
        let count = 0;
        const min = [Infinity, Infinity, Infinity];
        const max = [-Infinity, -Infinity, -Infinity];
        const widen = (lo, hi) => {
            for (let axis = 0; axis < 3; axis++) {
                min[axis] = Math.min(min[axis], lo[axis]);
                max[axis] = Math.max(max[axis], hi[axis]);
            }
        };
        const addFigure = ({ sequences, pointSizeM, shade, poseAt }) => {
            this.#figures.push({ clips: Object.fromEntries(sequences.map((sequence) => [sequence.name, sequence])), looks: sequences[0], firstPoint: count, sigmaM: pointSizeM * SIGMA_PER_POINT_SIZE, shade, poseAt });
            count += sequences[0].pointCount;
        };
        for (const sequence of placed) {
            addFigure({ sequences: [sequence], pointSizeM: sequence.pointSize * unitM, poseAt: (timeS) => poseInPlace({ position_m: HERE, quaternion_xyzw: UPRIGHT, scale_m: unitM, clip: sequence.name }, timeS, sequence.fps) });
            widen(sequence.boundsMin.map((v) => v * unitM), sequence.boundsMax.map((v) => v * unitM));
        }
        for (const path of walkerPaths) {
            const own = Object.fromEntries(Object.values(path.clips).map((name) => [name, clipByName[name]]));
            const sequences = Object.values(own);
            addFigure({ sequences, pointSizeM: sequences[0].pointSize * Math.max(...path.rows.map((row) => row[11])), poseAt: (timeS) => poseOnPath(path, timeS) });
            const bounds = pathBounds(path, own);
            widen(bounds.min, bounds.max);
        }
        standing.forEach(({ placement, sequence, events }, index) => {
            const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => placePoint(placement, sequence.boundsMin.map((lo, axis) => (i & (1 << axis) ? sequence.boundsMax[axis] : lo))));
            for (const corner of corners) widen(corner, corner);
            const clipTimeS = (timeS) => (placement.start_time_s ?? 0) + timeS * (placement.speed ?? 1);
            addFigure({ sequences: [sequence], pointSizeM: placement.point_radius_m, shade: placement.figure_colour?.multiply_rgb_by, poseAt: (timeS) => poseInPlace(placement, clipTimeS(timeS), sequence.fps) });
            if (!events.length) return;
            const place = (point) => placePoint(placement, point);
            const facing = placePoint({ ...placement, position_m: HERE, scale_m: 1 }, sequence.facing);
            const splashes = buildSplashes({ events, look: placement.splash, loopS: sequence.playFrames / sequence.fps, fps: sequence.fps, place, facing, seed: index * 65521 });
            const points = new Float32Array(splashes.drops.length * FLOATS_PER_POINT);
            this.#splashes.push({ splashes, clipTimeS, firstPoint: count, points, packedColors: new Uint32Array(points.buffer) });
            count += splashes.drops.length;
            for (const { p } of events) widen(place(p).map((v) => v - SPLASH_REACH_M), place(p).map((v) => v + SPLASH_REACH_M));
        });
        if (count === 0) throw new Error('No point sequences to draw');
        await this.loadPoints(count);
        if (!this.scene) return this;
        const player = new FigurePlayer(this.splatRenderer);
        await player.load();
        if (!this.scene || signal.aborted) return this;
        this.scene.setBounds(min, max);
        const points = new Float32Array(count * FLOATS_PER_POINT);
        const packedColors = new Uint32Array(points.buffer);
        const sigmasM = new Float32Array(count);
        for (const figure of this.#figures) {
            const { looks, firstPoint, sigmaM, shade } = figure;
            writeColors(looks, packedColors, firstPoint, shade);
            sigmasM.fill(sigmaM, firstPoint, firstPoint + looks.pointCount);
            figure.gpu = player.add({ sequences: Object.values(figure.clips), base: this.scene.base + firstPoint, count: looks.pointCount });
        }
        for (const { splashes, firstPoint } of this.#splashes) splashes.drops.forEach((drop, i) => (sigmasM[firstPoint + i] = drop.sizeM * SIGMA_PER_DROP_SIZE));
        this.writePointSizes(sigmasM);
        this.writePoints(points);
        this.#player = player;
        this.step(0);
        return this;
    }

    step(dtS, windMps = HERE) {
        if (!this.#player) return;
        this.timeS += dtS;
        this.#player.play(
            this.#figures.map(({ gpu, clips, poseAt }) => {
                const pose = poseAt(this.timeS);
                const clip = clips[pose.clip];
                const fadeClip = pose.fadeClip ? clips[pose.fadeClip] : null;
                return { figure: gpu, position: pose.position, quaternion: pose.quaternion, scale: pose.scale, clip, span: clipSpan(clip, pose.clipFrame(clip.playFrames)), fadeClip, fadeSpan: fadeClip && clipSpan(fadeClip, pose.fadeClipFrame(fadeClip.playFrames)), clipShare: pose.clipShare };
            }),
        );
        if (!this.#splashes.length) return;
        const { x, y, z } = this.#wind.fromArray(windMps).applyMatrix4(this.#toLocal.copy(this.matrixWorld).setPosition(0, 0, 0).invert());
        for (const { splashes, clipTimeS, firstPoint, points, packedColors } of this.#splashes) {
            writeSplashes(splashes, clipTimeS(this.timeS), [x, y, z], points, packedColors, 0);
            this.writePoints(points, firstPoint);
        }
    }

    dispose() {
        this.#abort.abort();
        this.#player?.dispose();
        this.#player = null;
        super.dispose();
    }
}
