import assert from 'node:assert/strict';
import test from 'node:test';
import { PerspectiveCamera } from 'three/webgpu';
import { World } from '../src/story/World.js';

test('setting one value leaves a running fade of the other values alone', () => {
    const scene = {nodes:[{id:'track',type:'Group'},{id:'river',type:'River',props:{target:'track',stops:[]}}],graph:{rules:[
        {when:{node:'scene',event:'fade'},then:[{node:'river',do:'set',args:{uniforms:{opacity:0,reach:0}}},{node:'river',do:'set',args:{uniforms:{opacity:1,reach:1},durationS:2}}]},
        {when:{node:'scene',event:'arrive'},then:[{node:'river',do:'set',args:{uniforms:{opacity:0.25}}}]}
    ]}};
    const camera = new PerspectiveCamera();
    const world = new World({story:{scenes:[scene]},scene,renderer:{xr:{}},camera});
    try {
        let strip;
        world.actorObject('river').traverse((object) => { if ('reach' in object && 'frontM' in object) strip = object; });
        world.emit('scene','fade');
        world.update(1,camera);
        world.emit('scene','arrive');
        world.update(3,camera);
        assert.equal(strip.reach, 1);
        assert.equal(strip.opacity, 0.25);
    } finally { world.dispose(); }
});
