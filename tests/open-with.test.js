import assert from 'node:assert/strict';
import test from 'node:test';
import {PerspectiveCamera} from 'three/webgpu';
import {World} from '../src/story/World.js';

test('nodes an open flight names in with appear with the splat and hide with it', async t => {
    const {GaussianSplats}=await import('../src/three/GaussianSplats.js');
    t.mock.method(GaussianSplats.prototype,'load',async function(){Object.defineProperty(this,'ready',{value:true});});
    const scene={nodes:[{id:'site',type:'Group',children:[
        {id:'full',type:'GaussianSplat',visible:false,props:{src:'model'}},
        {id:'far',type:'GaussianSplat',visible:false,props:{src:'model'}},
        {id:'hills',type:'Group',visible:false},
        {id:'entry',type:'EntryPoint'}]},
        {id:'flag',type:'Group'},{id:'proxy',type:'Group'},
        {id:'open',type:'Flight',props:{target:'site',durationS:1,open:{splat:'full',proxy:'proxy',entry:'entry',with:['far','hills']}}}
    ],graph:{rules:[
        {when:{node:'scene',event:'start'},then:[{node:'open',do:'play'}]},
        {when:{node:'flag',event:'leave'},then:[{node:'full',do:'hide'}]},
    ]}};
    const world=new World({scene,story:{},camera:new PerspectiveCamera(),assetUrl:()=> 'model',renderer:{backend:{isWebGPUBackend:true},xr:{}}});
    try{
        world.start();
        assert.equal(world.actorObject('far').visible,false);
        await world.replayPassage(.5,[{id:'open',at:.1}]);
        assert.equal(world.actorObject('far').visible,true);
        assert.equal(world.actorObject('hills').visible,true);
        world.emitTracked('flag','leave');
        world.advancePassage(.1);
        assert.equal(world.actorObject('far').visible,false);
        assert.equal(world.actorObject('hills').visible,false);
    }finally{world.dispose();}
});
