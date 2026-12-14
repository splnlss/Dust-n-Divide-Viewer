import assert from 'node:assert/strict';
import test from 'node:test';
import { PerspectiveCamera } from 'three/webgpu';
import { World } from '../src/story/World.js';

test('editing leaf Groups preserves retained actor identities and updates their World registry', () => {
    const capture = {id:'capture',type:'GaussianSplat'};
    const rig = {id:'rig',type:'Group',children:[capture]};
    const nodes = [rig, {id:'removed',type:'Group'}];
    const world = new World({story:{},scene:{nodes},trackTransforms:true,renderer:{xr:{}},camera:new PerspectiveCamera()});
    const original = world.actorObject('capture');
    const removed = world.actorObject('removed');
    const added = {id:'new',type:'Group',position:[3,0,0]};
    const next = [{...rig,children:[capture,added]}];
    try {
        assert.equal(world.reconcileGroupLeaves(next), true);
        assert.equal(world.actorObject('capture'), original);
        assert.equal(world.actorObject('removed'), undefined);
        assert.equal(removed.parent, null);
        assert.equal(world.actorObject('new').parent, world.actorObject('rig'));
        assert.equal(world.actorObject('new').position.x, 3);
        assert.equal(world.reconcileGroupLeaves([added]), false);
        assert.equal(world.actorObject('capture'), original);
        assert.equal(world.reconcileGroupLeaves([{...rig,children:[{...capture,visible:false}]}]), false);
        assert.equal(world.actorObject('new').parent, world.actorObject('rig'));
    } finally { world.dispose(); }
});
