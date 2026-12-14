import test from 'node:test';
import assert from 'node:assert/strict';
import { Group } from 'three/webgpu';
import { TilesRenderer } from '3d-tiles-renderer';
import { Tileset } from '../src/three/Tileset.js';
import { TileEffects } from '../src/three/tileEffects.js';

test('retiring a tileset disconnects its model listener from the tile renderer', async t => {
    const apply = t.mock.method(TileEffects.prototype, 'apply', () => {});
    t.mock.method(TilesRenderer.prototype, 'update', function () {
        this.dispatchEvent({type:'load-root-tileset'});
    });
    const view = new Tileset({});
    await view.load('https://example.test/tileset.json');
    const retired = view.tiles;
    const model = {type:'load-model', scene:new Group()};
    retired.dispatchEvent(model);
    assert.equal(apply.mock.callCount(), 1);
    view.dispose();
    retired.dispatchEvent(model);
    assert.equal(apply.mock.callCount(), 1);
});

test('disposing a tileset during root loading settles the pending load', async t => {
    t.mock.method(TilesRenderer.prototype, 'update', () => {});
    const view = new Tileset({});
    const pending = view.load('https://example.test/tileset.json');
    view.dispose();
    await assert.rejects(pending, {name:'AbortError'});
});
