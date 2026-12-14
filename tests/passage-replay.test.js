import assert from 'node:assert/strict';
import test from 'node:test';
import {PerspectiveCamera} from 'three/webgpu';
import {World} from '../src/story/World.js';

test('advancing a passage runs timed and emitted actions on the World clock while looping motion can continue', () => {
    const scene = {nodes:['flag','loop'].map(id=>({id,type:'Group'})),graph:{rules:[
        {when:{node:'scene',event:'start'},then:[
            {node:'loop',do:'transform',args:{loop:true,keys:[{atS:1,position:[1,0,0]}]}},
            {node:'scene',do:'emit',args:{node:'flag',event:'later'},delayS:.7}
        ]},
        {when:{node:'flag',event:'later'},then:[{node:'flag',do:'hide',delayS:.4}]},
    ]}};
    const world = new World({story:{},scene,renderer:{xr:{}},camera:new PerspectiveCamera()});
    try {
        world.start();
        world.advancePassage(.5);
        assert.equal(world.actorObject('flag').visible,true);
        world.advancePassage();
        assert.equal(world.actorObject('flag').visible,false);
        assert.equal(world.hasPendingActions(),true);
    } finally { world.dispose(); }
});
