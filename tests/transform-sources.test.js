import assert from 'node:assert/strict';
import test from 'node:test';
import { PerspectiveCamera } from 'three/webgpu';
import { World } from '../src/story/World.js';

test('a point reports its dispatched actor transforms in order, including emitted and delayed actions', () => {
    const first = {node:'box',do:'transform',args:{position:[1,0,0]}};
    const nested = {node:'box',do:'transform',args:{scale:[2,2,2]}};
    const delayed = {node:'box',do:'transform',args:{position:[3,0,0]},delayS:0.5};
    const scene = {nodes:[
        {id:'one',type:'StoryPoint',props:{transition:'none'}},
        {id:'two',type:'StoryPoint',props:{transition:'none'}},
        {id:'box',type:'Group'}
    ],graph:{sequence:['one','two'],rules:[
        {when:{node:'one',event:'enter'},then:[first,{node:'scene',do:'emit',args:{node:'box',event:'move'}},delayed]},
        {when:{node:'box',event:'move'},then:[nested]},
    ]}};
    const camera = new PerspectiveCamera();
    const world = new World({story:{scenes:[scene]},scene,renderer:{xr:{}},camera,trackTransforms:true});
    try {
        world.start();
        assert.deepEqual(world.transformSources('box'), [first,nested]);
        world.update(0.6, camera);
        assert.equal(world.actorObject('box').position.x, 3);
        assert.equal(world.transformSources('box')[2], delayed);
        world.emit('box','move');
        assert.deepEqual(world.transformSources('box'), [first,delayed,nested]);
        world.next();
        assert.deepEqual(world.transformSources('box'), []);
        world.back();
        assert.deepEqual(world.transformSources('box'), [first,nested]);
    } finally { world.dispose(); }
});
