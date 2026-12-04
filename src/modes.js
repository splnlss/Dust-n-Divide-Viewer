import { Vector3 } from 'three/webgpu';

export class ModeSwitch {
    mode = 'scene';
    progress = 0;
    floorY = 0;
    #from = new Vector3();
    #to = new Vector3();
    #radiusM = 1;
    #scale = null;

    constructor({ radiusM = 0.5, distanceM = 0.9, belowEyeM = 0.65, durationS = 2, spread = 1.5 } = {}) {
        this.options = { radiusM, distanceM, belowEyeM, durationS, spread };
    }

    get diorama() {
        return this.mode === 'diorama';
    }

    get share() {
        return 1 - (1 - this.progress) ** 3;
    }

    toggle({ camera, center, sceneRadiusM, floorY, to = null, scale = null }) {
        this.mode = this.diorama ? 'scene' : 'diorama';
        if (!this.diorama || this.progress > 0) return;
        this.#from.copy(center);
        this.#radiusM = sceneRadiusM;
        this.#scale = scale;
        this.floorY = floorY;
        if (to) return void this.#to.copy(to);
        const { distanceM, belowEyeM } = this.options;
        const eye = camera.getWorldPosition(new Vector3());
        const forward = camera.getWorldDirection(new Vector3()).setY(0);
        if (forward.lengthSq() < 1e-6) forward.set(0, 0, -1);
        this.#to.copy(eye).addScaledVector(forward.normalize(), distanceM);
        this.#to.y = eye.y - belowEyeM;
    }

    follow({ to, scale }) {
        this.#to.copy(to);
        this.#scale = scale;
    }

    update(dtS) {
        const step = dtS / this.options.durationS;
        this.progress = this.diorama ? Math.min(1, this.progress + step) : Math.max(0, this.progress - step);
    }

    get gather() {
        if (this.progress <= 0) return null;
        return { progress: this.progress, from: this.#from, to: this.#to, radiusM: this.#radiusM, scale: this.#scale ?? this.options.radiusM / this.#radiusM, spread: this.options.spread };
    }
}
