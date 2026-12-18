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
        assert.deepEqual(world.transformSources('box'), [first,delayed,nested]);
        world.back();
        assert.deepEqual(world.transformSources('box'), [delayed,first,nested]);
    } finally { world.dispose(); }
});

test('the host sees every entered point before its rules can enter another point', () => {
    const scene = {nodes:['one','two','three'].map(id=>({id,type:'StoryPoint',props:{transition:'none'}})),
        graph:{sequence:['one','two','three'],rules:[{when:{node:'two',event:'enter'},
            then:[{node:'scene',do:'goToStoryPoint',args:{point:'three'}}]}]}};
    const visits = [];
    const world = new World({story:{scenes:[scene]},scene,renderer:{xr:{}},camera:new PerspectiveCamera(),
        onStoryPoint:id => visits.push(id)});
    try {
        world.start();
        world.next();
        world.back();
        assert.deepEqual(visits, ['one','two','three','two','three']);
    } finally { world.dispose(); }
});

test('an author can distinguish queued, interpolating and looping transforms from a finished placement', () => {
    const move = {node:'box',do:'transform',delayS:1,args:{durationS:1,position:[2,0,0]}};
    const loop = {node:'box',do:'transform',args:{loop:true,keys:[{atS:1,position:[1,0,0]}]}};
    const scene = {nodes:[{id:'one',type:'StoryPoint',props:{transition:'none'}},{id:'box',type:'Group'}],
        graph:{sequence:['one'],rules:[
            {when:{node:'one',event:'enter'},then:[move]},
            {when:{node:'box',event:'loop'},then:[loop]}]}};
    const camera = new PerspectiveCamera();
    const world = new World({story:{scenes:[scene]},scene,renderer:{xr:{}},camera,trackTransforms:true});
    try {
        world.start();
        assert.deepEqual(world.transformActivity('box'), {state:'pending',action:move});
        world.update(0.5, camera);
        world.update(0.5, camera);
        assert.deepEqual(world.transformActivity('box'), {state:'moving',action:move});
        world.update(0.6, camera);
        assert.equal(world.transformActivity('box'), undefined);
        world.emit('box','loop');
        assert.deepEqual(world.transformActivity('box'), {state:'looping',action:loop});
    } finally { world.dispose(); }
});
