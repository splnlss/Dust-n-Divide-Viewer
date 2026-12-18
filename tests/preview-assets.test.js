import assert from 'node:assert/strict';
import test from 'node:test';
import { Group, Mesh, MeshBasicMaterial, PlaneGeometry, PerspectiveCamera } from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { World } from '../src/story/World.js';

const actor={id:'model',type:'Model',props:{src:'mesh.glb'}};
const scene={nodes:[{id:'parent',type:'Group',children:[actor]}]};
const renderer={xr:{},compileAsync:async()=>{}};
function world(url='https://example.test/'){
    return new World({story:{},scene,renderer,camera:new PerspectiveCamera(),assetUrl:(_,path)=>new URL(path,url).href});
}

for(const dispose of ['release','preview','owner'])test('preview leases loaded model geometry until '+dispose,async t=>{
    const geometry=new PlaneGeometry();
    const payload=new Group().add(new Mesh(geometry,new MeshBasicMaterial()));
    const released=t.mock.method(geometry,'dispose');
    let previewRenderObjectsFreed=0;
    payload.children[0].addEventListener('dispose',()=>{previewRenderObjectsFreed++});
    const load=t.mock.method(GLTFLoader.prototype,'loadAsync',async()=>({scene:payload}));
    const owner=world(),preview=world();
    await owner.load();
    assert.equal(owner.actorObject('model').children[0],payload);
    const release=preview.borrowLoadedAssets(owner);
    await preview.load();
    assert.equal(load.mock.callCount(),1);
    assert.equal(preview.actorObject('model').children[0],payload);
    if(dispose==='owner'){
        owner.dispose();
        assert.notEqual(payload.parent,preview.actorObject('model'));
    }else{
        if(dispose==='preview')preview.dispose();
        else release();
        assert.equal(owner.actorObject('model').children[0],payload);
        assert.equal(released.mock.callCount(),0);
        owner.dispose();
    }
    assert.equal(previewRenderObjectsFreed,1);
    release();
    if(dispose!=='preview')preview.dispose();
});

test('previews with another asset root load their own model',async t=>{
    const load=t.mock.method(GLTFLoader.prototype,'loadAsync',async()=>({scene:new Group()}));
    const owner=world(),preview=world('https://other.test/');
    await owner.load();
    const release=preview.borrowLoadedAssets(owner);
    await preview.load();
    assert.equal(load.mock.callCount(),2);
    release();preview.dispose();owner.dispose();
});

test('preview reuses the streaming tile renderer and isolates its effects',async t=>{
    const {TilesRenderer}=await import('3d-tiles-renderer');
    const load=t.mock.method(TilesRenderer.prototype,'update',function(){this.dispatchEvent({type:'load-root-tileset'});});
    const options={renderer,camera:new PerspectiveCamera(),story:{},scene:{nodes:[{id:'tiles',type:'Tileset',props:{src:'tiles.json'}}]},assetUrl:(_,src)=>src};
    const owner=new World(options), preview=new World(options);
    await owner.load({waitForTiles:false});
    owner.tilesets[0].opacity=.37;
    const original=owner.tilesets[0].tiles;
    const release=preview.borrowLoadedAssets(owner);
    await preview.load({waitForTiles:false});
    assert.equal(load.mock.callCount(),1);
    assert.equal(preview.tilesets[0].tiles,original);
    assert.equal(preview.tilesets[0].opacity,1);
    preview.tilesets[0].opacity=.8;
    release();
    preview.dispose();
    assert.equal(owner.tilesets[0].tiles,original);
    assert.equal(owner.tilesets[0].opacity,.37);
    owner.dispose();
});

test('preview borrows loaded media with its handlers, restores playback position and keeps the source',async t=>{
    const {createNode}=await import('../src/story/nodes.js');
    const ctx={assetUrl:s=>s,emit(){}};
    const def={id:'clip',type:'Audio',props:{src:'clip.mp3'}};
    const owner=createNode(def,ctx), preview=createNode(def,{...ctx});
    const element={src:'clip.mp3',currentTime:12,paused:true,pause(){this.paused=true;}};
    owner.element=element;
    owner.sound=new Group();
    owner.object.add(owner.sound);
    const release=owner.lendMediaTo(preview);
    assert.equal(owner.ctx,preview.ctx);
    assert.equal(element.currentTime,0);
    assert.equal(owner.sound.parent,preview.object);
    element.currentTime=7;
    release();
    assert.equal(owner.ctx,ctx);
    assert.equal(element.currentTime,12);
    assert.equal(owner.sound.parent,owner.object);
    assert.equal(element.src,'clip.mp3');
});

test('splat lease pins its pool across preview unloads and restores effects and budgets',async t=>{
    const {createNode}=await import('../src/story/nodes.js');
    const ctx={xr:()=>false,options:{budget:32,xrBudget:16}};
    const def={id:'capture',type:'GaussianSplat',props:{src:'capture.json'}};
    const owner=createNode(def,ctx), preview=createNode(def,ctx);
    const effect={radius:5};
    const splats=Object.assign(new Group(),{budget:17,finestLod:3,gather:effect,glow:2,dispose:t.mock.fn()});
    owner.splats=splats;
    owner.object.add(splats);
    const release=preview.borrowAsset(owner);
    assert.equal(preview.splats,splats);
    assert.equal(splats.gather,null);
    assert.equal(splats.budget,32);
    preview.unload();
    assert.equal(splats.dispose.mock.callCount(),0);
    assert.equal(preview.splats,splats);
    splats.gather={radius:2};
    release();
    preview.dispose();
    assert.equal(splats.dispose.mock.callCount(),0);
    assert.equal(splats.gather,effect);
    assert.equal(splats.glow,2);
    assert.equal(splats.budget,17);
    assert.equal(splats.finestLod,3);
    owner.dispose();
    assert.equal(splats.dispose.mock.callCount(),1);
});

test('dataset and loaded overlay share their payload and restore the edited view',async t=>{
    const {createNode}=await import('../src/story/nodes.js');
    const ctx={assetUrl:s=>s};
    const dataset={id:'lines',type:'Dataset',props:{src:'lines.json',crs:'local',view:'lines'}};
    const owner=createNode(dataset,ctx), preview=createNode(dataset,ctx);
    const fetch=t.mock.method(globalThis,'fetch',async()=>Response.json({features:[{geometry:{type:'LineString',coordinates:[[0,0,0],[1,1,1]]}}]}));
    await owner.load();
    owner.lines.progress=.62;
    const release=preview.borrowAsset(owner);
    assert.equal(fetch.mock.callCount(),1);
    assert.equal(preview.lines,owner.lines);
    assert.equal(preview.lines.progress,1);
    preview.lines.progress=.3;
    release();
    preview.dispose();
    assert.equal(owner.lines.progress,.62);
    owner.dispose();
    const overlay={id:'overlay',type:'ShaderEffect',props:{effect:'overlay',src:'map.png'}};
    const source=createNode(overlay,ctx), copy=createNode(overlay,ctx);
    source.texture={};
    const giveBack=copy.borrowAsset(source);
    assert.equal(copy.texture,source.texture);
    giveBack();
    assert.equal(copy.texture,undefined);
});

test('Video3D lease reuses the pack and element, routes ended to preview, then restores the saved frame',async t=>{
    const {VideoRelief}=await import('../src/three/VideoRelief.js');
    const video=Object.assign(new EventTarget(),{currentTime:4,paused:true,pause(){this.paused=true;}});
    const relief=Object.assign(new Group(),{video,play(){video.paused=false;},pause(){video.pause();},dispose:t.mock.fn()});
    const load=t.mock.method(VideoRelief,'load',async()=>relief);
    const scene={nodes:[{id:'film',type:'Video3D',props:{src:'pack.json'}},{id:'signal',type:'Group',visible:false}],
        graph:{rules:[{when:{node:'film',event:'ended'},then:[{node:'signal',do:'show'}]}]}};
    const options={scene,renderer,story:{},camera:new PerspectiveCamera(),assetUrl:(_,src)=>src};
    const owner=new World(options), preview=new World(options);
    await owner.load();
    const release=preview.borrowLoadedAssets(owner);
    await preview.load();
    assert.equal(load.mock.callCount(),1);
    video.currentTime=9;
    video.dispatchEvent(new Event('ended'));
    assert.equal(preview.actorObject('signal').visible,true);
    assert.equal(owner.actorObject('signal').visible,false);
    release();preview.dispose();
    assert.equal(relief.dispose.mock.callCount(),0);
    assert.equal(video.currentTime,4);
    owner.dispose();
    assert.equal(relief.dispose.mock.callCount(),1);
});
