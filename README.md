# Dust-n-Divide-Viewer

A WebGPU viewer for gaussian splats, built to run fast in VR on a Quest 3 as well as on desktop.

It streams PlayCanvas SOG scenes, loading the detail you need as you move around, and also
opens `.sog` and `.ply` files. Plain JavaScript modules, no framework and no build step.

## Install

The package is published to GitHub Packages. Add this `.npmrc` to the repo that uses it, with a
GitHub token that can read packages:

```
@splnlss:registry=https://npm.pkg.github.com/
//npm.pkg.github.com/:_authToken=${GITHUB_TOKEN}
```

```sh
pnpm add @splnlss/dust-n-divide-viewer
```

## Use

Import the modules you need by path:

```js
import { createBackend } from '@splnlss/dust-n-divide-viewer/webgpu/backend.js';
import { SplatScene } from '@splnlss/dust-n-divide-viewer/scene/SplatScene.js';
```

`src/main.js` is a complete example app that puts the pieces together: loading a scene, camera
controls, VR and the HUD.

### With three.js

`GaussianSplats` is a three.js object: three.js draws it in its own passes, sorted with the scene's
other transparent objects, and meshes in front of it hide it. Sorting and level of detail run on the
GPU before three.js draws.
All `GaussianSplats` on one renderer share one splat pool, one depth sort and one draw call, so
overlapping splat scenes blend in the right order. Up to 16 can be visible at once.
three.js 0.187 is a peer dependency, so install it in your app:

```js
import { GaussianSplats, createWebGPURenderer } from '@splnlss/dust-n-divide-viewer/three/GaussianSplats.js';

const renderer = await createWebGPURenderer();
const splats = new GaussianSplats(renderer);
await splats.load('https://…/lod-meta.json');
scene.add(splats);

renderer.setAnimationLoop(() => renderer.render(scene, camera));

const point = await splats.hitTest(raycaster.ray);
```

For VR, `three/navigation.js` has `XRNavigation`, which moves a camera rig with the controllers,
and `applyFlyControls` for the desktop camera. Set its `startFloorY` option to put the visitor's real floor at that world
height; without it, the head starts exactly at `startPosition`. `src/main.js` uses both. `budget` and `finestLod` can be changed while it runs: `finestLod` is the finest LOD level loaded (0 is full detail), so a small
preview stays on coarse levels. The coarsest level always stays loaded, so `budget` cannot go below it. Splats are blended in three.js's linear colour space, so
faint overlapping splats look slightly hazier than in the standalone viewer, which blends in display
colour space.

`Tileset` streams a 3D Tiles tileset (glTF content, meshopt allowed) next to the splats. It needs
`3d-tiles-renderer` 0.5 installed in your app. Tilesets are Z up, so `Tileset` turns them Y up; place
it like any three.js object. Call `update(camera)` each frame before rendering, with the XR camera in
VR. Its `errorTarget` (pixels) sets how fine the tiles load, and `hitTest(ray)` finds the ground:

```js
import { Tileset } from '@splnlss/dust-n-divide-viewer/three/Tileset.js';

const ground = await new Tileset(renderer).load('https://…/tileset.json');
scene.add(ground);
renderer.setAnimationLoop(() => {
    ground.update(renderer.xr.isPresenting ? renderer.xr.getCamera() : camera);
    renderer.render(scene, camera);
});
```

Tiles use lit glTF materials, so the scene needs lights. A tileset can be revealed, crumbled and faded:
`reveal` (0–1) grows it outwards from `revealCenter` (world) and `opacity` fades it into the sky behind it, staying
solid, so nothing behind a part-faded tileset shows through it.

`dissolve` (0–1 over `dissolveDurationS`) crumbles it from the rim inwards, around `dissolveCenter` (world): a crack
front travels from the outermost tile to the centre over three quarters of the duration, splitting the surface into
plates of about 6 m, 2.4 m pieces and 1 m crumbs. Plates and pieces only settle a few centimetres and tilt slightly;
right behind the front each crumb breaks loose on its own and tumbles, drifts and falls, until it turns to dust. Set `dust = { count, windMps, lifeS, into }` for that dust: grains
in sizes from 6 cm to 70 cm, taken from the surface with its colours and released where their crumb crumbles, then
blown by the wind with gravity and turbulence. When the crumble starts the surface is rendered once from above
(`surfaceCapture.js`; after the tiles settle it is warmed up a few tiles per frame, so the start does not stall) for the grains' places and colours and the pieces' pivot heights; `crumble.js` holds the
fracture maths that the tiles and the grains share. Every crumb also gets a body under the surface
(`CrumbleBodies.js`): cut walls down to `dissolveThicknessM` (default 1 m, varied per crumb) and an underside,
shaped from the same cracks and moved with the same motion, so the pieces read as solid lumps of mud. Once every crumb has turned to dust the tileset stops drawing and streaming tiles, and the grains stop once they have faded, so a crumbled tileset costs nothing even while it is shown. Pieces and grains keep falling after `dissolve` reaches 1;
setting it back to 0 makes the tileset whole again.

With `into`, a list of `{ splats, origin, radius, height }` (world space), every grain is drawn into one of those splats from the
moment it is released: it picks one of the splat's own Gaussians as its landing spot, spirals down a funnel over the splat's
`origin` and lands as that Gaussian appears. The splat is built point by point through its `materialize` effect, which the
tileset drives so grains and Gaussians share one landing time per point. A splat builds from its side nearest the tileset
to its far side, and from the ground up. With `course`, `{ origin, forward, side, swayM, swayLengthM, hoverM, reachM }` (world space), the grains join that
swaying line, ride `hoverM` above it and leave it beside their splat, grains with no splat to land in ride it for `reachM` and fade, and each splat builds from its side on the line to its far side; a story `Particles` node gets it from the `River` it names as `along`, and raises that river's `reach` in step with the leading grains (`tileset.dustLead`, 0 to 1). `GaussianSplats.prepare(camera)` decodes a hidden
splat's coarsest level, which the grains need to aim at it. A haze of large, faint puffs rides along with every 60th grain and billows out as it falls, so the
streams read as a dust cloud without simulating anything extra.

`GaussianSplats` has three effects of its own: `reveal = { progress, center }` grows the splats in from `center`,
`vignette = { center, radius, feather }` fades them out beyond `radius` metres, `glow` multiplies their exposure, `nearFade = { clearM, fadeM }` hides them within `clearM` metres of the camera and fades them in over
the next `fadeM`, and
`focus = { matrix, feather, outsideOpacity, outsideDust, everywhere, dustColor, driftShare, driftOpacity, windMps, amount }` marks a zone of
interest (`amount` 0–1 blends it in, default 1): `matrix` (world) turns a unit sphere into an ellipsoid, splats inside keep their colours, and splats outside
turn to dust: `dustColor` (sRGB, default [0.66, 0.56, 0.44]) shaded a little by their own brightness, at `outsideOpacity`
(default 0.1), blending over `feather` (a share of the radius, default 0.15). A `driftShare` of the dust (default 0.08)
blows downwind with `windMps` (world, m/s) for a few seconds at half size and up to `driftOpacity` (default 0.5), fades
out and comes back home to go again after a pause; with no wind it stays put. `outsideDust` (0–1, default 1) is how
far the outside turns dust colour, while drifting splats always do, and `everywhere` (0–1, default 0) counts the whole
splat as outside, so with `outsideOpacity` 1 and `outsideDust` 0 the scene looks whole while some of it blows away. They move in the vertex shader, so the sort
still uses their home places.
`gather = { progress, from, to, radiusM, scale, spread }` pulls the splats into a model: `from` (world) moves to `to`
(world) first and everything within `radiusM` follows by distance, `spread` setting how far behind the edges trail, while
shrinking by `scale`; splats beyond `radiusM` fade out. Each splat eases out into the model as `progress` rises, and
retraces the same path as it falls. The sort and culling use the pulled places too.
`fog = { color, nearM, farM }` fades splats into `color` (sRGB) between `nearM` and `farM` metres from the eye; three.js's
own `scene.fog` does the same for meshes, and is kept off the splats, which blend premultiplied.
Positions are in world space; `null` turns an effect off.

Supported scenes:

- `lod-meta.json`: streamed SOG
- `meta.json` or `.sog`: a single SOG
- `.ply`: a standard 3D Gaussian Splatting file

## Browser support

Works in any browser with WebGPU. When WebGPU is off, the viewer shows how to enable it.

VR needs WebGPU inside WebXR, which so far only Quest Browser 146+ has, behind the
**WebXR experimental features** flag in `chrome://flags`.

A WebGL backend is planned; `src/webgl/backend.js` is a placeholder for it.

## Run the demo

```sh
pnpm install
pnpm dev
```

Open the printed `https://` URL (accept the self-signed certificate warning). Add
`?scene=<url>` to load another scene, or drop a `.ply` or `.sog` file onto the page.
`M`, the Diorama button or the right controller's grip switches to diorama mode: the scene is pulled into a model about a
metre across just below your eyes, the sky turns to dark space and a dot grid appears on the floor; switching back
reverses it. Settings are in `src/config.js`; `fog` and `haze` there fade the scene into the dusty horizon and put dust on two shells
around it (`src/three/DustHaze.js`) that the `wind` carries, so the dust has depth in VR and the far shell moves slower. Add `?focus` to try the zone of interest: drag the yellow ellipsoid's handles to move, rotate
or stretch it (keys `1`, `2`, `3` switch between them) and set how the splats outside it look with the sliders.

| Device            | Look            | Move                                                                                                                                                                       |
| ----------------- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mouse + keyboard  | left drag       | `WASD` / arrows, `Q`/`E` down/up, wheel, right drag pans, `Shift` faster, `[`/`]` speed, `+`/`-` splat budget, double-click to jump there                                  |
| Touch             | one-finger drag | two fingers pan and pinch                                                                                                                                                  |
| Quest controllers | your head       | left stick moves, right stick turns and flies, hold the trigger to aim the arc and release to jump, right `B`/`A` raise/lower the splat budget, right grip toggles diorama |

`demo/standalone.html` is the viewer without three.js, kept as the performance reference.

## Release

Every push to `main` is published by GitHub Actions as `<major>.<minor>.<run number>`, the major and minor taken from
`version` in `package.json`. Bump those there for a breaking change.

## Story runtime

`src/story/World.js` plays one scene of a story (`dnd.schema.json` in Dust-n-Divide-Data): it builds the node tree
(`src/story/nodes.js`), runs the graph's rules, steps through story points and drives the transitions below. The App and
the Editor both play stories through it, so authoring previews exactly what visitors see.

```js
import { World } from '@splnlss/dust-n-divide-viewer/story/World.js';

const world = new World({ renderer, story, scene, camera, onNavigate: (slug, entry) => {}, options: { budget: 1_000_000 } });
three.add(world);
await world.load({ onProgress: (share) => {} });
world.start();
// every frame: world.update(dtS, camera); apply world.cameraPose to the camera while it is set
// input: world.next(), world.back(), world.goToStoryPoint(id), world.select(world.pick(raycaster)); world.steps lists the sequence
```

`load` waits for the nodes that are shown and those with `props.preload`, with `waitForTiles` (true) for the shown
tilesets' detail too, then compiles the shaders of what is shown, so the first frames after `start` do not stall.

Each `GaussianSplat` node keeps GPU room for twice its largest draw budget (the higher of `options.budget`,
`options.xrBudget` and its own `props.budget`), not the standalone viewer's fixed pool, so a story with several splats
fits in Firefox and on a Quest. `props.maxBudget` sets that largest budget instead, for a small splat such as a proxy.

A story point's `props.wind = { direction, minMps, maxMps, gustsHz }` is the scene wind there: it blows along
`direction` and gusts between `minMps` and `maxMps`, a few times a minute by default (`gustsHz` 0.15), and eases in from
the last story point's wind over `props.windChangeS` (3 s by default); a story point without it is calm. The gusting
speed is added along that direction to the `windMps` of every `Particles` node and of the `focus` and `disperse`
effects, and `world.windSpeedMps` gives it, e.g. for a wind sound. `src/story/gusts.js` makes the gusts.

A story point with `props.diorama` naming a `GaussianSplat` node offers diorama mode there: while `world.canDiorama`,
`world.toggleDiorama(floorY)` pulls that splat into a model in front of the camera (`options.diorama`, as in the demo)
and back, and `world.pickDiorama(raycaster)` tells whether a ray hits the model. `world.dioramaShare` (0–1) is for the
app's own background and floor grid. A `focus` `ShaderEffect` on a splat is a zone of interest: the effect node's
position, rotation and scale are the ellipsoid's centre, orientation and radii, so `transform` moves it, and its
uniforms are `amount`, `feather`, `outsideOpacity`, `outsideDust`, `everywhere`, `driftShare`, `driftOpacity` and
`windMps`; it fades out in diorama
mode. On a `Model`, such as far mountains, the parts outside turn to dust colour and fade the same way, without drifting. A `nearfade` `ShaderEffect` (uniforms `clearM`, `fadeM`, in the effect node's units) clears the splats around the camera,
outside diorama mode. A `waterline` `ShaderEffect` (uniform `depthM`, 0.12) fades out the splats under a water surface, gone `depthM` below it, so the
surface doesn't cut them along straight lines: its node lies on the water and its scale holds half the reach's length (x) and half its
width (z), with y 1; tilt it to follow a falling level. A splat takes up to two reaches. A `transform` action can take `keys`, a list of `{ atS, position, quaternion, scale }`, instead of
one end pose, to follow a path. A story point with `space = { floorY, gridScale }` gives it the diorama look: `world.spaceShare` blends the app's
sky to dark space and in the dot grid, `world.floor` says where the grid lies (`y` is null without `floorY`, for the
viewer's own floor) and how much to scale it, and tilesets fade into that background instead of the scene's sky. A `Flight` with `open = { splat, entry, radiusM }` and `target` set to the splat's group unfolds a splat shown
small, as a diorama, into the full-size scene around the camera: the group is scaled to full size and placed so the
`entry` node is where the camera is, and the `gather` blend runs backwards from the diorama over `durationS`; it never
moves the camera; `radiusM` is the share of the scene that unfolds, around the group's origin. It opens where the
group stands, once the splat has loaded: the open flight loads it if needed and waits for its coarsest level. While it waits,
the proxy (or the splat) pulses brighter and a pulsing "Loading…" label floats above it. With
`proxy` naming a small splat in the same group, drawn in the splat's place while it is small, the proxy stays shown
while the splat loads and is swapped for it when the scene unfolds; back in diorama mode the proxy takes over again
once the scene has shrunk into its spot, and opening another site frees the splat. With `with` naming other nodes
of the scene (a far splat, a terrain model), they are shown and hidden together with the splat: a splat among them unfolds and
gathers with it, a model fades in as the unfold ends and out as the gather starts, and none of them is drawn while the proxy stands in. Diorama mode afterwards shrinks the scene back to the spot and scale it opened from; with `wheel` naming
a group the splat's group sits on, the wheel is turned so that spot is the one nearest the viewer, and each toggle emits `diorama`
or `scene` on the story point for rules to show or hide the rest of the model. An `Annotation` with
`style: "dust"` is a title: its text, in the `font` family the app loads before the story starts, floats `textOffsetM`
in front of a dust smudge (`src/three/DustSmudge.js`), a shader whose edge slowly billows;
placed in the world it floats there in VR too. `Video3D` with `src` naming a packed relief video's JSON (colour, matte and depth in one H.264 file, as made in the
dust-divide repo) plays filmed people as a moving 3D surface (`src/three/VideoRelief.js`): each pixel sits on its
camera ray at its depth, `squash` (0.35) compresses that depth around the people's centre, and triangles that jump more
than `tearM` (0.08) or fall outside the matte are dropped. The node's origin is the people's median point; `play` and
`stop` start and pause it, and it loops unless `loop` is false. Without `src` it draws a placeholder plane of `sizeM` with
its `placeholder` text. Either way it is hidden in diorama mode. With `audio` it plays that sound from the node, kept
within 0.15 s of the video; it fires `ended` when a video that doesn't loop finishes, and `resume` plays it again only if
it was playing when last stopped. `squash` (0.35) scales its depth about the pack's pivot (1 keeps the measured depth).
`ghost` (true, or an object that overrides `GHOST_DEFAULTS` in `src/three/videoGhost.js`) shows the filmed people solid (`opacity`) down to `legsTopM`, their legs fading out to nothing at the feet (`floorM`), with fine dust
drifting through them (`bodyDust`, thicker in the legs with `legsDust` and from `feetTopM` down with `feetDust`) and low `feetClouds`,
turning to `dustColor` (`edgeDust`) and fading out over the last `edgePx` of the downwind outline, with a plain soft blur of `softEdgePx` on the upwind one, weaker on faces. Round `grains` of `dustColor` come off the downwind outline, drift up to `travelM`, hidden over the people and faded in away from their outline, and fall `fallM` towards
the ground. `fallingGrains` trickle down from the legs to the floor over about `fallingLifeS` seconds, drifting `fallingDriftM` downwind. It is drawn after the splats, so it fades out between the two distances of `seenWithinM` instead of showing through walls. While a ghost plays, the scene wind turns to blow from right to
left as seen from the visitor's place, for the scans' loose dust too.
A `PointSequence` plays baked figures (animals, people) as splats, sorted with the scan they stand in
(`src/three/PointFigures.js`). Each figure is a point sequence from the dust-divide repo: a `.json` header beside a `.bin`
of positions per frame and one colour per point. `loops` lists sequences already placed in the world, all playing in
phase; `paths` names a path file that moves, turns and scales each of its figures per frame and picks its clip, with the
clips read from the folder `clips`; `placements` names a file of figures that stay in place (position, turn, scale, start
time), each looping the clip beside that file and throwing water drops and a ring at every `splash` event of the clip. `unitM` is the length of one unit of the placed sequences in metres (7.5 for the flip
world). With `on` set to a `GaussianSplat` the figures share that splat's place, show only while it shows, load when it
has loaded and follow it into its diorama and flip; without `on` they stand at the node. `speed` (1) scales the clock and
`playing: false` holds it.
`Sprinklers` is an irrigation arm's water (`src/three/Sprinklers.js`): `count` nozzles `spacingM` apart along the node's x axis, hanging over the
ground profile `groundM` ([along, height] pairs), each opening when the water reaches it (`startsS`, `waterMps`), with an optional end `gun`. The drops are splats moved in a compute pass, dense
near `viewerAtM` and thinned away from it, and soft cards of `mist` stand in for the far ones. Its uniform `timeS` is the clock: `set` it to 35 over 35 s to play 35 seconds. A `grow` `ShaderEffect` makes a crop
splat grow out of the ground plane it lies on: `water` names the `Sprinklers` whose clock it follows, `growS` the seconds it grows between (or `set` the water's uniform `grown`, 0 to 1, to hold or grow the crop apart from the clock), `stage` how grown the scan itself is (0 to 1), `arrives` and `leaves` when it takes over from
another stage or hands over, spreading `spreadM` outwards from the node, and `soil: false` hides the scan's own bare soil. A `sway` `ShaderEffect` moves plants in the scene's wind: the node stands on
their ground and its scale holds half the region's width and depth and the height of the tallest plant, higher splats swing more, and only green ones move unless `leavesOnly` is false (uniforms `amount`, `leanPerM` 0.044 at 4 m/s, `windMps`). A `brush`
`ShaderEffect` (uniform `amount`) cuts each splat into a dry brush stroke; it opens small holes where a scan is thin.
A `Model` loads a `.glb` (meshopt-compressed ones too); `look: "dark"` repaints every surface in dark earth tones by its
brightness and makes glass nearly clear; `look: "black"` makes every surface unlit black, with glass a faint see-through black. It is hidden in diorama mode. `backdrop: true` always draws it behind every other node, for far scenery such as mountains. `look: "unlit"` shows the file's own colours without lights, times `brightness`, with `haze` (`nearM`, `farM`, `strength`, `color`) fading it into the horizon. `field` makes a mesh the ground under a growing crop:
bare `soil` (a picture) turning into the mesh's own green over `growS`, darker where the `Sprinklers` named by `water` has wetted it, with an optional baked `shadow` (`src`, `alongM`, `acrossM` in the arm's frame). `mirrors` (`src`, `eyeM`) plays a video baked for the viewer's eye on a
truck's mirror glass (`src/three/mirrors.js`), with `play`, `pause`, `resume` and `stop`. `water` turns a mesh into flowing
water (`src/three/waterSurface.js`), drawn before the splats so the banks stay in front of it: the mesh lies level, 1 unit to a metre, and carries `_BANK`, each vertex's metres in from the water's edge.
Its settings are `deep` and `shallows` (sRGB colours), `clear` (how solid the water is at its very edge), `flowMps` (x, z in the mesh's frame), `wind`, `reflection`, `panorama` (an equirect picture to
reflect) and `panoramaBlur`, `caustics`, `stones`, and `bankOffsetM`, added to `_BANK` where the water stands higher than the mesh was made for. A `CollisionMap` loads a `.glb` that is never drawn in a playthrough and drawn as a wireframe while authoring; `World.walkableHit(ray)` gives the point on its mesh named `ground`, or nothing when another of its meshes is hit first. `Audio` streams `src` from the first `play`: with
`placement: "camera"` it is heard as is, otherwise from the node, `refDistanceM` and `rolloff` setting how it fades with
distance; `pause` holds its place, `resume` plays it again only if it was playing when last paused, `stop` rewinds it (once it has ended, only after `stop` does `play` start it again), it fires `ended` when done, and `volume` and `loop` apply.
A `VideoPlane` is the same with a picture: a flat screen `widthM` wide (and `heightM`, or the video's aspect) showing
`src`, its sound coming from the screen unless `muted`; it is hidden in diorama mode. A `Trigger` (`shape` `sphere` with `radiusM`, or `box` with
`sizeM`) fires `enter` when the viewer's feet (the eye less `options.eyeHeight`) come inside it and `exit` when they
leave, only while it is shown and not in diorama mode, and with `once` only the first time; `look: "ring"` turns a
sphere into a circle of `radiusM` lying flat at its centre, so put that on the ground, and the viewer is inside while over it at any
height. A `Turntable` draws a flat ring of `radiusM` (and `widthM`, 0.5% of that) lying at its origin, faded by its `opacity` uniform;
`world.pickTurntable(raycaster)` gives the nearest shown one the ray hits (within 5% of `radiusM` of the ring, or 3° as seen
from the ray's start, while its `opacity` is at least 0.5) and where, as `{ node, at }`,
`node.angleAt(raycaster)` gives the angle the ray points to around it, `node.turn(deltaRad)` turns its `target` node (or
each of a list of them) by that much about the vertical of its parent, and `node.hovered` lights it up. Call `node.grab()` when a drag starts and `node.release()` when it ends: the ring keeps turning at
the speed it was dragged at and slows to a stop over about `dampS` (0.6) seconds, unless it was held still before letting go. A `River` is dragged the same way and answers the same calls, but slides where a `Turntable` turns: it draws a strip `widthM` wide
running `lengthM` away along -z from its origin (plus `leadM` at both ends), shaped by six miles of the Colorado River's meanders above Kremmling, Colorado, with the rivers and streams that join it there (course from
OpenStreetMap contributors, ODbL, baked into `src/three/riverReach.js` by `node scripts/bake-river-reach.mjs`, scaled to the strip's length and nudged sideways to pass the story's sites), banked by `bankRadM`
times the bend's curvature, up to 17°, in `color`, faded by its `opacity` uniform. Dragging moves its `target` node (or each of a list) along the strip, never past either
end, so that the stretch being looked at lies at `front` in the target's parent; let go, it comes to rest on the nearest of its `stops`, the nodes placed
along it inside the target. Stops within `mistNearM` of the front are clear, and from there to `mistFarM` their splats darken to black and their `Hotspot`
labels fade out; raising its `reach` uniform from 0 to 1 sweeps the river and its stops into view one way only, from its near end, behind the viewer, away into the distance; a world made with `trackTransforms`, the view an editor edits in, shows the whole river with no mist. A `Flight` that opens a site names the river's target as its `wheel`, and the site then slides to the front where a turntable would turn it there. A `Hotspot`'s `label` is `options.linkLabelHeight` (0.16) tall in the hotspot's own units, so it shrinks with a diorama, but never
less than `options.linkLabelMinDeg` (1.5°) as seen from the camera, so it stays readable from afar and in diorama mode.

A `Placeholder` stands in for something still to come: a crossed-out ground plane `sizeM` wide with a crossed-out card
standing on it, both carrying its `text`, and with `boxM` (width, height, depth) a red box outline standing on it, such as
a vehicle still to come; without `under` it is hidden in diorama mode. With `under` set to a splat it is that splat's underside: placed upside down
beneath it, it follows the splat into diorama mode. There `world.canFlip` is true, and `world.flip()` turns the diorama
over about a level axis across the view, in `options.diorama.turnS` (2) seconds, so the underside comes up; called again
it turns back, and leaving diorama mode turns it back too. `world.flipped` says which way up it is, the story point gets
`flip` and `unflip` events, and while flipped `pickDiorama` gives nothing. A `GaussianSplat` with `under` set to
another splat is that splat's underside too: place it upside down beneath it. It is loaded and drawn only in that
splat's diorama, cropped to a disc and cut at the seam between the two worlds (`options.diorama.islandOverlapM`), and the
flip waits until it has loaded. While any diorama on a wheel or river is flipping or flipped it is an island: it shows
the full splat in place of the proxy and grows to `options.diorama.islandScale` (2) times the size.

## Transitions

`src/transitions/` holds the transitions as plain modules, so the App and the Editor play them the same way:

- `moves.js`: poses sampled over time (`done(elapsedS)`, `sample(elapsedS)`).
    - `FlightPath`: key poses.
    - `CameraMove`: one zoom-and-pan from the current view to a pose or a framing, optionally scaling a world node so the viewer shrinks into a diorama.
    - `OrbitMove`: circles the camera around a point.
    - `FlipMove`: turns a node over around a pivot.
    - `FadeCut`: fades out, cuts to a pose and fades back in.
- `ScreenFade.js`: a camera-locked quad for fading to a colour and closing an iris; it works the same in VR.
- `BoxParticles.js`: snow, rain, air dust and wind streaks, wrapping inside a box on the GPU. With `radiusM` the particles fill a
  dome of that radius over the box's floor and fade out towards its rim; `soft` draws them as soft round flakes.
- `LineReveal.js`: polylines drawn on by `progress`, with a bright head, for rivers.

The splat and tileset classes carry the shader side:

- `GaussianSplats.disperse = { origin, radius, progress, durationS, wind, gravity, mode }` breaks a splat apart. In `crumble` mode the edges go first and fall; in `wind` mode the points blow away downwind.
- `GaussianSplats.grade = { tint, exposure }` and `Tileset.tint` / `Tileset.exposure` colour the scene, for example day to night.
- `Tileset.setOverlay({ texture, bounds, opacity })` lays an image over the tiles from above.
- A tileset's crumble (cracks, falling pieces, dust and its wind) is sized for the story's own metres: shrink the group
  holding a `Tileset` node and the crumble shrinks with it (`Tileset.unitFrame`).
- `Tileset.rivers` (0–1) flows the rivers baked into the tiles (materials named like "river") in from the highest ground
  down as rippling water with a pale front; until then they show as dry riverbeds. `Tileset.snow` (0–1, the `snowcover`
  `ShaderEffect` with uniform `cover`) lays snow on the tiles from the peaks down as it rises, thinner on steep
  faces, and melts it back up to the peaks as it falls. Its height is the relief above the smooth dome the tiles sit on,
  not world height: 0.5 brings the snow line down to the mean elevation, 1 covers everything. `Tileset.setEdgeFade({ center, radius, feather })` fades the tiles out
  beyond a horizontal radius.
- `BoxParticles` that fall (wind with a downward part) enter their box from the top after `restart()`, so snow and rain
  begin falling when they start instead of appearing everywhere at once.
