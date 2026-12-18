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

test('an asset still loading when a visitor left stays a proxy during recorded replay', async t => {
    const {GaussianSplats}=await import('../src/three/GaussianSplats.js');
    t.mock.method(GaussianSplats.prototype,'load',async function(){Object.defineProperty(this,'ready',{value:true});});
    const scene={nodes:[{id:'site',type:'Group',children:[
        {id:'full',type:'GaussianSplat',visible:false,props:{src:'model'}},{id:'entry',type:'EntryPoint'}]},
        {id:'proxy',type:'Group'},{id:'open',type:'Flight',props:{target:'site',durationS:.1,open:{splat:'full',proxy:'proxy',entry:'entry'}}}
    ],graph:{rules:[{when:{node:'scene',event:'start'},then:[{node:'open',do:'play'}]}]}};
    for(const openings of [[],[{id:'open',at:.25}],undefined]){
        const world=new World({scene,story:{},camera:new PerspectiveCamera(),assetUrl:()=> 'model',
            renderer:{backend:{isWebGPUBackend:true},xr:{}}});
        try{
            world.start();
            await world.replayPassage(.5,openings);
            assert.equal(world.actorObject('full').visible,openings?.length !== 0);
        }finally{world.dispose();}
    }
});
