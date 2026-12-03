import { BufferGeometry, Float32BufferAttribute, LineBasicMaterial, LineSegments, Vector3 } from 'three/webgpu';
import { TransformControls } from 'three/addons/controls/TransformControls.js';

const CIRCLE_SEGMENTS = 64;
const MODES = [
    ['Digit1', 'translate', 'Move'],
    ['Digit2', 'rotate', 'Rotate'],
    ['Digit3', 'scale', 'Scale'],
];
const SLIDERS = [
    ['outsideOpacity', 'Outside opacity', 0, 1, 0.01, 0.1],
    ['feather', 'Feather (× radius)', 0, 1, 0.01, 0.15],
    ['driftShare', 'Drifting share', 0, 0.3, 0.005, 0.08],
    ['driftOpacity', 'Drifting opacity', 0, 1, 0.01, 0.5],
];
const WIND_SLIDERS = [
    ['windSpeedMps', 'Wind (m/s)', 0, 10, 0.1],
    ['windDirectionDeg', 'Wind towards (°, 0 is -z)', 0, 360, 1],
];
const DUST_HEX = '#a88f70';

function hexToRgb(hex) {
    return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
}

function threeCircles() {
    const points = [];
    const onCircle = (axis, angle) => {
        const point = [Math.cos(angle), Math.sin(angle)];
        point.splice(axis, 0, 0);
        return point;
    };
    for (let axis = 0; axis < 3; axis++) {
        for (let k = 0; k < CIRCLE_SEGMENTS; k++) {
            points.push(...onCircle(axis, (k / CIRCLE_SEGMENTS) * 2 * Math.PI), ...onCircle(axis, ((k + 1) / CIRCLE_SEGMENTS) * 2 * Math.PI));
        }
    }
    return new BufferGeometry().setAttribute('position', new Float32BufferAttribute(points, 3));
}

export class FocusTester {
    #look = { ...Object.fromEntries(SLIDERS.map(([key, , , , , value]) => [key, value])), dustColor: hexToRgb(DUST_HEX) };
    #wind;
    #on = true;

    constructor({ scene, camera, canvas, controls, windMps = [0, 0, 0] }) {
        const [x, , z] = windMps;
        this.#wind = { windSpeedMps: Math.hypot(x, z), windDirectionDeg: ((Math.atan2(x, -z) * 180) / Math.PI + 360) % 360 };
        this.ellipsoid = new LineSegments(threeCircles(), new LineBasicMaterial({ color: 0xffd060, fog: false }));
        scene.add(this.ellipsoid);
        this.gizmo = new TransformControls(camera, canvas);
        this.gizmo.attach(this.ellipsoid);
        scene.add(this.gizmo.getHelper());
        canvas.addEventListener('pointerdown', () => (controls.enabled = this.gizmo.axis === null), { capture: true });
        canvas.addEventListener('pointerup', () => (controls.enabled = true));
        addEventListener('keydown', (e) => {
            const mode = MODES.find(([code]) => code === e.code);
            if (mode) this.#setMode(mode[1]);
        });
        this.#buildPanel();
    }

    placeAround(splats) {
        const s = splats.scene;
        splats.updateMatrixWorld();
        this.ellipsoid.position.copy(splats.localToWorld(new Vector3(...s.center)));
        this.ellipsoid.quaternion.identity();
        this.ellipsoid.scale.setScalar(s.radius * splats.matrixWorld.getMaxScaleOnAxis() * 0.35);
    }

    apply(splats, { hidden = false, amount = 1 } = {}) {
        this.ellipsoid.updateMatrixWorld();
        this.ellipsoid.visible = this.#on && !hidden;
        this.gizmo.enabled = this.#on && !hidden;
        this.gizmo.getHelper().visible = this.#on && !hidden;
        if (splats) splats.focus = this.#on && amount > 0 ? { matrix: this.ellipsoid.matrixWorld, ...this.#look, windMps: this.windMps, amount } : null;
    }

    get windMps() {
        const directionRad = (this.#wind.windDirectionDeg * Math.PI) / 180;
        const speed = this.#wind.windSpeedMps;
        return [Math.sin(directionRad) * speed, 0, -Math.cos(directionRad) * speed];
    }

    #setMode(mode) {
        this.gizmo.setMode(mode);
        for (const button of this.panel.querySelectorAll('[data-mode]')) button.classList.toggle('active', button.dataset.mode === mode);
    }

    #buildPanel() {
        const panel = (this.panel = document.createElement('div'));
        panel.id = 'focus';
        panel.innerHTML = `
            <label><input type="checkbox" checked data-on> Zone of interest</label>
            <label>Dust colour <input type="color" value="${DUST_HEX}" data-dust></label>
            <div class="modes">${MODES.map(([code, mode, label]) => `<button data-mode="${mode}" title="key ${code.slice(-1)}">${label}</button>`).join('')}</div>
            ${SLIDERS.map(([key, label, min, max, step, value]) => `<label>${label} <output>${value}</output><input type="range" data-key="${key}" min="${min}" max="${max}" step="${step}" value="${value}"></label>`).join('')}
            ${WIND_SLIDERS.map(([key, label, min, max, step]) => `<label>${label} <output>${this.#wind[key].toFixed(1)}</output><input type="range" data-wind="${key}" min="${min}" max="${max}" step="${step}" value="${this.#wind[key]}"></label>`).join('')}
            <button data-reset>Reset to scene</button>`;
        panel.querySelector('[data-on]').addEventListener('change', (e) => (this.#on = e.target.checked));
        panel.querySelector('[data-dust]').addEventListener('input', (e) => (this.#look.dustColor = hexToRgb(e.target.value)));
        for (const button of panel.querySelectorAll('[data-mode]')) button.addEventListener('click', () => this.#setMode(button.dataset.mode));
        for (const input of panel.querySelectorAll('[data-key]')) {
            input.addEventListener('input', () => {
                this.#look[input.dataset.key] = Number(input.value);
                input.previousElementSibling.value = input.value;
            });
        }
        for (const input of panel.querySelectorAll('[data-wind]')) {
            input.addEventListener('input', () => {
                this.#wind[input.dataset.wind] = Number(input.value);
                input.previousElementSibling.value = input.value;
            });
        }
        panel.querySelector('[data-reset]').addEventListener('click', () => this.onReset?.());
        document.body.append(panel);
        this.#setMode('translate');
    }
}
