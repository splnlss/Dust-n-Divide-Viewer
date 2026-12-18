import { Vector3 } from 'three/webgpu';

export class ModeSwitch {
    mode = 'scene';
    progress = 0;
    floorY = 0;
    #from = new Vector3();
    #to = new Vector3();
    #radiusM = 1;
    #scale = null;
    #turnShare = 0;
    turnTarget = 0;
    turnAxis = new Vector3(1, 0, 0);

    constructor({ radiusM = 0.5, distanceM = 0.9, belowEyeM = 0.65, durationS = 2, spread = 1.5, turnS = 2, cutBelowM = 2, islandScale = 2, islandOverlapM = 0.5 } = {}) {
        this.options = { radiusM, distanceM, belowEyeM, durationS, spread, turnS, cutBelowM, islandScale, islandOverlapM };
    }

    get diorama() {
        return this.mode === 'diorama';
    }

    get share() {
        return 1 - (1 - this.progress) ** 3;
    }

    toggle({ camera, center, sceneRadiusM, floorY, to = null, scale = null }) {
        this.mode = this.diorama ? 'scene' : 'diorama';
        this.turnTarget = 0;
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

    reset() {
        this.mode = 'scene';
        this.progress = 0;
        this.turnTarget = 0;
        this.#turnShare = 0;
    }

    get inTransition() {
        return this.progress !== (this.diorama ? 1 : 0) || this.#turnShare !== this.turnTarget;
    }

    get turning() {
        return this.turnTarget === 1 || this.#turnShare > 0;
    }

    get turnRad() {
        const t = this.#turnShare;
        return Math.PI * t * t * (3 - 2 * t);
    }

    follow({ to, scale }) {
        this.#to.copy(to);
        this.#scale = scale;
    }

    update(dtS) {
        const step = dtS / this.options.durationS;
        this.progress = this.diorama ? Math.min(1, this.progress + step) : Math.max(0, this.progress - step);
        const turnStep = dtS / this.options.turnS;
        this.#turnShare = this.turnTarget > this.#turnShare ? Math.min(this.turnTarget, this.#turnShare + turnStep) : Math.max(this.turnTarget, this.#turnShare - turnStep);
    }

    get gather() {
        if (this.progress <= 0) return null;
        return { progress: this.progress, from: this.#from, to: this.#to, radiusM: this.#radiusM, scale: this.#scale ?? this.options.radiusM / this.#radiusM, spread: this.options.spread, turnRad: this.turnRad, turnAxis: this.turnAxis };
    }
}
