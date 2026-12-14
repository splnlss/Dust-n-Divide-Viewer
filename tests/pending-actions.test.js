import assert from 'node:assert/strict';
import test from 'node:test';
import { PerspectiveCamera } from 'three/webgpu';
import { World } from '../src/story/World.js';

test('pending actions span delayed dispatch and the tween it starts', () => {
    const scene = {nodes:[{id:'box',type:'Group'}],graph:{rules:[
        {when:{node:'box',event:'move'},then:[{node:'box',do:'transform',delayS:1,args:{position:[2,0,0],durationS:2}}]}
    ]}};
    const camera = new PerspectiveCamera();
    const world = new World({story:{scenes:[scene]},scene,renderer:{xr:{}},camera});
    try {
        assert.equal(world.hasPendingActions(), false);
        world.emit('box','move');
        assert.equal(world.hasPendingActions(), true);
        world.update(1,camera);
        assert.equal(world.hasPendingActions(), true);
        world.update(3,camera);
        assert.equal(world.hasPendingActions(), false);
    } finally { world.dispose(); }
});
