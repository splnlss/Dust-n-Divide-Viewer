import assert from 'node:assert/strict';
import test from 'node:test';
import { FlyControls } from '../src/controls.js';

test('the host may own keyboard input while the canvas always receives pointer and wheel input', (t) => {
    const outside = new EventTarget(), host = new EventTarget(), canvas = new EventTarget();
    globalThis.addEventListener = outside.addEventListener.bind(outside);
    t.after(() => { delete globalThis.addEventListener; });
    const lifetime = new AbortController();
    const controls = new FlyControls(canvas, { keyboardTarget: host, signal: lifetime.signal });
    const key = () => Object.assign(new Event('keydown'), { code: 'KeyW' });
    outside.dispatchEvent(key());
    assert.equal(controls.keys.size, 0);
    host.dispatchEvent(key());
    assert.equal(controls.keys.has('KeyW'), true);
    host.dispatchEvent(new Event('focusout'));
    assert.equal(controls.keys.size, 0);
    const previous = [...controls.position];
    canvas.dispatchEvent(Object.assign(new Event('wheel'), { deltaY: -100 }));
    assert.notDeepEqual(controls.position, previous);
    canvas.setPointerCapture = () => {};
    canvas.dispatchEvent(Object.assign(new Event('pointerdown'), { button: 0, pointerId: 1, clientX: 0, clientY: 0 }));
    canvas.dispatchEvent(Object.assign(new Event('pointermove'), { pointerId: 1, clientX: 20, clientY: 0 }));
    assert.notEqual(controls.yaw, 0);
    lifetime.abort();
    host.dispatchEvent(key());
    assert.equal(controls.keys.size, 0);
});
