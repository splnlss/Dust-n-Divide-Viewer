import { httpError } from '../scene/sog.js';
import { packNozzles } from '../scene/sprinklers.js';
import { HASH_WGSL, PRESSURE_WGSL } from './pressure.js';

const SPRAY_BYTES = 48;
const WORKGROUP_DROPS = 64;

export class SprayPlayer {
    #renderer;
    #pipeline = null;
    #uniforms;
    #nozzles;
    #drops;
    #group = null;
    #splats = null;
    #count;
    #data = new ArrayBuffer(SPRAY_BYTES);
    #floats = new Float32Array(this.#data);
    #words = new Uint32Array(this.#data);

    constructor(renderer, { nozzles, drops }) {
        this.#renderer = renderer;
        this.#count = drops.length;
        const { device } = renderer;
        const upload = (label, data) => {
            const buffer = device.createBuffer({ label, size: data.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
            device.queue.writeBuffer(buffer, 0, data);
            return buffer;
        };
        this.#nozzles = upload('nozzles', packNozzles(nozzles));
        this.#drops = upload('drops', Uint32Array.from(drops, ({ nozzle, kind }) => (nozzle << 2) | kind));
        this.#uniforms = device.createBuffer({ label: 'spray', size: SPRAY_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    }

    async load() {
        const url = new URL('./shaders/sprinklers.wgsl', import.meta.url);
        const response = await fetch(url);
        if (!response.ok) throw httpError(response, url.href);
        const { device } = this.#renderer;
        const code = `${HASH_WGSL}\n${PRESSURE_WGSL}\n${await response.text()}`;
        this.#pipeline = await device.createComputePipelineAsync({ label: 'sprinklers', layout: 'auto', compute: { module: device.createShaderModule({ label: 'sprinklers', code }), entryPoint: 'main' } });
    }

    play({ base, timeS, windMps, color }) {
        const { device, splatA, splatB } = this.#renderer;
        if (this.#splats !== splatA) {
            this.#splats = splatA;
            const buffers = [this.#uniforms, this.#nozzles, this.#drops, splatA, splatB];
            this.#group = device.createBindGroup({ layout: this.#pipeline.getBindGroupLayout(0), entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })) });
        }
        this.#floats.set([...windMps, timeS, ...color]);
        this.#words.set([base, this.#count], 7);
        device.queue.writeBuffer(this.#uniforms, 0, this.#data);
        const encoder = device.createCommandEncoder({ label: 'sprinklers' });
        const pass = encoder.beginComputePass({ label: 'sprinklers' });
        pass.setPipeline(this.#pipeline);
        pass.setBindGroup(0, this.#group);
        pass.dispatchWorkgroups(Math.ceil(this.#count / WORKGROUP_DROPS));
        pass.end();
        device.queue.submit([encoder.finish()]);
    }

    dispose() {
        for (const buffer of [this.#uniforms, this.#nozzles, this.#drops]) buffer.destroy();
    }
}
