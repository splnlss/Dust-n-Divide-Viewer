import { httpError } from '../scene/sog.js';

const FIGURE_BYTES = 80;
const WORKGROUP_POINTS = 64;
const pipelines = new WeakMap();

async function createPipeline(device) {
    const url = new URL('./shaders/figures.wgsl', import.meta.url);
    const response = await fetch(url);
    if (!response.ok) throw httpError(response, url.href);
    return device.createComputePipelineAsync({ label: 'figures', layout: 'auto', compute: { module: device.createShaderModule({ label: 'figures', code: await response.text() }), entryPoint: 'main' } });
}

function pipelineFor(device) {
    if (!pipelines.has(device)) pipelines.set(device, createPipeline(device));
    return pipelines.get(device);
}

export class FigurePlayer {
    #renderer;
    #pipeline = null;
    #clips = new Map();
    #figures = [];
    #data = new ArrayBuffer(FIGURE_BYTES);
    #floats = new Float32Array(this.#data);
    #words = new Uint32Array(this.#data);

    constructor(renderer) {
        this.#renderer = renderer;
    }

    async load() {
        this.#pipeline = await pipelineFor(this.#renderer.device);
    }

    #clipBuffer(sequence) {
        if (!this.#clips.has(sequence)) {
            const { positions } = sequence;
            const buffer = this.#renderer.device.createBuffer({ label: `figure ${sequence.name}`, size: Math.ceil(positions.byteLength / 4) * 4, usage: GPUBufferUsage.STORAGE, mappedAtCreation: true });
            new Uint16Array(buffer.getMappedRange()).set(positions);
            buffer.unmap();
            sequence.positions = null;
            this.#clips.set(sequence, buffer);
        }
        return this.#clips.get(sequence);
    }

    add({ sequences, base, count }) {
        const uniforms = this.#renderer.device.createBuffer({ label: 'figure', size: FIGURE_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
        for (const sequence of sequences) this.#clipBuffer(sequence);
        const figure = { uniforms, base, count, groups: new Map(), splats: null };
        this.#figures.push(figure);
        return figure;
    }

    #group(figure, clip, fadeClip) {
        const splats = this.#renderer.splatA;
        if (figure.splats !== splats) {
            figure.splats = splats;
            figure.groups.clear();
        }
        const key = `${clip.name}|${fadeClip.name}`;
        if (!figure.groups.has(key)) {
            const buffers = [figure.uniforms, this.#clips.get(clip), this.#clips.get(fadeClip), splats];
            figure.groups.set(key, this.#renderer.device.createBindGroup({ layout: this.#pipeline.getBindGroupLayout(0), entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })) }));
        }
        return figure.groups.get(key);
    }

    play(poses) {
        const { device } = this.#renderer;
        const encoder = device.createCommandEncoder({ label: 'figures' });
        const pass = encoder.beginComputePass({ label: 'figures' });
        pass.setPipeline(this.#pipeline);
        for (const { figure, position, quaternion, scale, clip, span, fadeClip = null, fadeSpan = null, clipShare = 1 } of poses) {
            this.#floats.set([...position, scale, ...quaternion]);
            this.#words.set([span.from, span.to], 8);
            this.#floats.set([span.share, fadeClip ? clipShare : 1], 10);
            this.#words.set([fadeSpan?.from ?? 0, fadeSpan?.to ?? 0], 12);
            this.#floats[14] = fadeSpan?.share ?? 0;
            this.#words.set([figure.count, figure.base], 15);
            device.queue.writeBuffer(figure.uniforms, 0, this.#data);
            pass.setBindGroup(0, this.#group(figure, clip, fadeClip ?? clip));
            pass.dispatchWorkgroups(Math.ceil(figure.count / WORKGROUP_POINTS));
        }
        pass.end();
        device.queue.submit([encoder.finish()]);
    }

    dispose() {
        for (const { uniforms } of this.#figures) uniforms.destroy();
        for (const buffer of this.#clips.values()) buffer.destroy();
        this.#figures = [];
        this.#clips.clear();
    }
}
