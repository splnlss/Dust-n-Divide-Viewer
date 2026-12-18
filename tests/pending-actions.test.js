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

test('a selected event tracks delayed descendants and their ended events independently of background loops', () => {
    const move = {node:'box',do:'transform',args:{position:[2,0,0],durationS:1}};
    const scene = {nodes:['box','background','marker'].map(id=>({id,type:'Group'})),graph:{rules:[
        {when:{node:'scene',event:'ambient'},then:[
            {node:'background',do:'transform',args:{loop:true,keys:[{atS:1,position:[1,0,0]}]}},
            {node:'scene',do:'emit',args:{node:'scene',event:'ambient'},delayS:.4}
        ]},
        {when:{node:'scene',event:'selected'},then:[{node:'scene',do:'emit',args:{node:'box',event:'move'},delayS:.5}]},
        {when:{node:'box',event:'move'},then:[move]},
        {when:{node:'box',event:'ended'},then:[{node:'marker',do:'hide',delayS:.5}]}
    ]}};
    const camera = new PerspectiveCamera();
    const world = new World({story:{scenes:[scene]},scene,renderer:{xr:{}},camera});
    try {
        world.emit('scene','ambient');
        const pending = world.emitTracked('scene','selected');
        assert.equal(pending(), true);
        world.update(.5,camera);
        assert.equal(pending(), true);
        world.update(.6,camera);
        assert.equal(pending(), true);
        assert.equal(world.actorObject('marker').visible, true);
        world.update(.5,camera);
        assert.equal(world.actorObject('marker').visible, false);
        assert.equal(pending(), false);
        assert.equal(world.hasPendingActions(), true);
    } finally { world.dispose(); }
});
