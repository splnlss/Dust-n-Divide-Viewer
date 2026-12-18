import { standalone } from './platform.js';
import { DIORAMA_SKY, SCENE_SKY } from './skies.js';

export { standalone };
const pick = (desktop, headset) => (standalone ? headset : desktop);

export const config = {
    // default scene; ?scene=<url> overrides it
    scene: 'https://pub-dd92ae5131ec49f1bbd411b51a858249.r2.dev/01_SLV_RondaJoseph/20260820_RondaLobato/web/lod/lod-meta.json',
    budget: pick(3_000_000, 1_000_000),
    xrBudget: 1_000_000,
    budgetRange: pick([3_000_000, 6_000_000], [1_000_000, 2_000_000]),
    budgetStep: pick(250_000, 100_000),
    xrBudgetRange: [500_000, 3_000_000],
    xrBudgetStep: 100_000,
    capacity: pick(12_000_000, 0),
    lodBase: 5,
    lodMult: 3,
    gazePenalty: 3,
    minPixel: pick(0.2, 1),
    splatCut: 1,
    maxSigma: 1.7,
    // splats fainter than this opacity (0–1) are not drawn; 0 draws all
    minOpacity: 0.05,
    f16: true,
    sortBits: 0,
    sortSkip: pick(0, 1),
    tieBreak: pick(32, 0),
    rot: null,
    scale: 1,
    pos: null,
    yaw: null,
    pitch: null,
    speed: null,
    fov: 60,
    maxDpr: pick(2, 1),
    xrScale: 1,
    xrMinScale: 1,
    foveation: 1,
    xrFrameRate: pick(0, 72),
    xrSpeed: 2.5,
    smoothTurn: false,
    auto: 'vr',
    xrBudgetReadout: { show: true, x: -0.3, y: 0.24, distance: 1, size: 0.03 },
    teleport: true,
    teleportSpeed: 7.5,
    teleportCancel: 60,
    // splats grow in from the camera start position on load (front at speed·t + ½·acceleration·t² metres; lift scales the wobble); null disables
    reveal: { speed: 3, acceleration: 8, lift: 1 },
    sky: SCENE_SKY,
    // moving dust on shells radiiM metres around the scene, for depth in VR, carried by wind: strength 0–1, height above the horizon (0 level, 1 straight up); null turns it off
    haze: { radiiM: [35, 70], strength: 0.7, height: 0.4 },
    // diorama mode (M, the Diorama button or the right grip): the scene is pulled, centre first, into a model radiusM metres across, distanceM ahead and belowEyeM under the eyes, over durationS; spread sets how far behind the centre the edges follow; cutBelowM hides an island's splats more than that many island metres below its ground; a flipping or flipped island is islandScale times as big, and its two worlds overlap by islandOverlapM island metres at the seam
    diorama: { radiusM: 0.5, distanceM: 0.9, belowEyeM: 0.65, durationS: 2, spread: 1.5, cutBelowM: 2, islandScale: 2, islandOverlapM: 0.5 },
    // background in diorama mode, in place of sky
    space: DIORAMA_SKY,
    // dot grid on the floor in diorama mode, for steady reference points: dot spacing and radius in metres, fading out over fadeM
    dotGrid: { spacingM: 0.5, dotM: 0.008, fadeM: 4, color: [0.55, 0.6, 0.7] },
    // wind in m/s (world x, y, z): carries the dust on the haze shells and the drifting dust of a zone of interest
    wind: [1.5, 0, 0.4],
    // splats and meshes fade into the sky's horizon colour between nearM and farM metres from the eye; null turns it off
    fog: { nearM: 15, farM: 90 },
    background: [0.04, 0.04, 0.05],
    stereo: false,
    log: false,
    wander: 0,
    // adds a red cube and a spinning blue knot to the scene, for checking occlusion between meshes and splats
    testObjects: true,
    // shows a movable ellipsoid zone of interest with sliders for how the splats outside it look; ?focus turns it on
    focusTest: false,
};

const q = new URLSearchParams(location.search);
export const backendChoice = ['webgpu', 'webgl'].includes(q.get('backend')) ? q.get('backend') : null;
if (q.get('scene')) config.scene = q.get('scene');
if (q.has('focus')) config.focusTest = true;
const xrBudget = Number(q.get('xrbudget'));
if (q.get('xrbudget') && Number.isFinite(xrBudget) && xrBudget > 0) config.xrBudget = Math.round(xrBudget);
for (const [param, key] of [
    ['maxsigma', 'maxSigma'],
    ['minopacity', 'minOpacity'],
]) {
    const v = Number(q.get(param));
    if (q.get(param) && Number.isFinite(v) && v >= 0) config[key] = v;
}
