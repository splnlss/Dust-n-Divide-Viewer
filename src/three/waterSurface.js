import { Color, DoubleSide, MeshBasicNodeMaterial, NoColorSpace, RepeatWrapping, TextureLoader, Vector2 } from 'three/webgpu';
import { atan, attribute, cameraPosition, float, fwidth, length, materialOpacity, modelWorldMatrix, positionGeometry, positionWorld, smoothstep, texture, time, uniform, vec2, vec4, wgslFn } from 'three/tsl';

const BEFORE_SPLATS = -1;
const DEFAULTS = { deep: [0.255, 0.353, 0.267], shallows: [0.49, 0.416, 0.298], clear: 0.07, flowMps: [0.1, 0], wind: 0.15, reflection: 0.8, panorama: null, panoramaBlur: 5, caustics: 0.5, stones: 1, bankOffsetM: 0 };
const PLAIN_SKY = [0.91, 0.94, 0.95];

const hash = wgslFn(`
fn waterHash(p: vec2f) -> vec2f {
  var v = vec2u(vec2i(p)) * 1664525u + 1013904223u;
  v.x += v.y * 1664525u;
  v.y += v.x * 1664525u;
  v = v ^ (v >> vec2u(16u));
  v.x += v.y * 1664525u;
  v.y += v.x * 1664525u;
  v = v ^ (v >> vec2u(16u));
  return vec2f(v) / 2147483648.0 - 1.0;
}`);

const noise = wgslFn(
    `
fn waterNoise(p: vec2f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let near = mix(dot(waterHash(i), f), dot(waterHash(i + vec2f(1.0, 0.0)), f - vec2f(1.0, 0.0)), u.x);
  let far = mix(dot(waterHash(i + vec2f(0.0, 1.0)), f - vec2f(0.0, 1.0)), dot(waterHash(i + vec2f(1.0, 1.0)), f - vec2f(1.0, 1.0)), u.x);
  return mix(near, far, u.y) * 1.6;
}`,
    [hash],
);

const height = wgslFn(
    `
fn waterHeight(p: vec2f, flow: vec2f, timeS: f32, wind: f32, gust: f32) -> f32 {
  let drift = flow * timeS;
  let along = vec2f(0.7648, 0.6442);
  let q = vec2f(dot(p, along), dot(p, vec2f(-along.y, along.x)));
  let swell = waterNoise((p - drift) / 1.7) * 0.04 + waterNoise((p - drift * 0.6) / 0.6 + 13.1) * 0.016;
  let ripple = waterNoise(vec2f(q.x / 0.16 - timeS * 0.78, q.y / 0.45)) * 0.004;
  return swell + ripple * (0.3 + 3.2 * gust) * (0.3 + wind);
}`,
    [noise],
);

const surface = wgslFn(
    `
fn waterNormal(p: vec2f, flow: vec2f, timeS: f32, wind: f32) -> vec4f {
  let e = 0.04;
  let gust = smoothstep(0.45, 0.75, waterNoise((p - vec2f(0.7648, 0.6442) * timeS * 0.3) / 22.0) * 0.5 + 0.5) * wind;
  let h = waterHeight(p, flow, timeS, wind, gust);
  let dx = waterHeight(p + vec2f(e, 0.0), flow, timeS, wind, gust) - h;
  let dz = waterHeight(p + vec2f(0.0, e), flow, timeS, wind, gust) - h;
  return vec4f(normalize(vec3f(-dx / e, 1.0, -dz / e)), gust);
}`,
    [height],
);

const shade = wgslFn(
    `
fn waterShade(p: vec2f, bank: f32, normalGust: vec4f, facing: f32, reflected: vec3f, stoneFade: f32, timeS: f32, flow: vec2f, deep: vec3f, shallows: vec3f, look: vec4f, stones: f32) -> vec4f {
  let gust = normalGust.w;
  let edge = smoothstep(-0.02, 0.25, bank);
  let fresnel = (0.02 + 0.98 * pow(1.0 - facing, 5.0)) * look.y * edge * (1.0 - 0.4 * gust);
  let bodyAlpha = mix(look.x, 0.96, smoothstep(0.05, 1.2, bank)) * smoothstep(-0.02, 0.2, bank);
  let cell = (p + vec2f(waterNoise(p * 2.7), waterNoise(p * 2.7 + 7.3)) * 0.05) / 0.14;
  let home = floor(cell);
  let inCell = fract(cell);
  var nearest = 9.0;
  var second = 9.0;
  var tone = 0.0;
  for (var j = -1; j <= 1; j++) {
    for (var i = -1; i <= 1; i++) {
      let g = vec2f(f32(i), f32(j));
      let seed = waterHash(home + g);
      let r = g + 0.5 + 0.4 * seed - inCell;
      let d = dot(r, r);
      if (d < nearest) { second = nearest; nearest = d; tone = seed.x; } else if (d < second) { second = d; }
    }
  }
  let stone = smoothstep(0.0, 0.4, sqrt(second) - sqrt(nearest));
  let stoneShown = (1.0 - smoothstep(0.15, 1.0, bank)) * 0.8 * stones * stoneFade;
  let bed = shallows * (0.92 + 0.12 * waterNoise(p * 0.8)) * mix(1.0, mix(0.6, 1.0 + 0.2 * tone, stone), stoneShown) * (1.0 - gust * 0.15);
  var body = mix(bed, deep * (1.0 - gust * 0.12), smoothstep(0.7, 1.7, bank)) * clamp(1.0 + 5.0 * dot(normalGust.xz, vec2f(0.6, -0.4)), 0.8, 1.2);
  let c = p * 2.2 + flow * timeS * 0.7;
  let caustic = pow(1.0 - min(abs(waterNoise(c)), 1.0), 7.0) * pow(1.0 - min(abs(waterNoise(c * 1.7 + 5.3 + timeS * 0.15)), 1.0), 3.0);
  body += vec3f(1.0, 0.93, 0.75) * caustic * (1.0 - smoothstep(0.2, 1.2, bank)) * smoothstep(0.0, 0.15, bank) * look.z * 0.5;
  let alpha = bodyAlpha * (1.0 - fresnel) + fresnel;
  let srgb = clamp((body * bodyAlpha * (1.0 - fresnel) + reflected * fresnel) / max(alpha, 1e-4), vec3f(0.0), vec3f(1.0));
  return vec4f(select(pow((srgb + 0.055) / 1.055, vec3f(2.4)), srgb / 12.92, srgb <= vec3f(0.04045)), alpha);
}`,
    [noise, hash],
);

const srgb = (rgb) => uniform(new Color().setRGB(...rgb));

export async function createWaterSurface(settings = {}) {
    const s = { ...DEFAULTS, ...settings };
    const panorama = s.panorama ? await new TextureLoader().loadAsync(s.panorama) : null;
    if (panorama) {
        panorama.colorSpace = NoColorSpace;
        panorama.wrapS = RepeatWrapping;
    }
    const flow = uniform(new Vector2(...s.flowMps));
    const wind = uniform(s.wind);
    const p = positionGeometry.xz;
    const bank = attribute('_bank', 'float').add(s.bankOffsetM);
    const waves = surface({ p, flow, timeS: time, wind }).toVar();
    const view = vec4(positionWorld.sub(cameraPosition), 0).mul(modelWorldMatrix).xyz.normalize();
    const facing = view.negate().dot(waves.xyz).max(0);
    const mirrored = view.reflect(waves.xyz);
    const up = mirrored.y.abs();
    const across = atan(mirrored.x, mirrored.z.negate()).div(2 * Math.PI).add(0.5);
    const above = float(1).sub(up.clamp(0, 1).acos().div(Math.PI));
    const blur = float(1).sub(smoothstep(0, 0.3, up)).mul(s.panoramaBlur);
    const reflected = panorama ? texture(panorama, vec2(across, above)).level(blur).rgb : srgb(PLAIN_SKY);
    const stoneFade = float(1).sub(smoothstep(0.12, 0.45, length(fwidth(p.div(0.14)))));
    const water = shade({ p, bank, normalGust: waves, facing, reflected, stoneFade, timeS: time, flow, deep: srgb(s.deep), shallows: srgb(s.shallows), look: vec4(s.clear, s.reflection, s.caustics, 0), stones: float(s.stones) }).toVar();
    const material = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: DoubleSide });
    material.colorNode = water.rgb;
    material.opacityNode = water.a.mul(materialOpacity);
    if (panorama) material.addEventListener('dispose', () => panorama.dispose());
    return material;
}

export async function makeWater(model, settings) {
    const material = await createWaterSurface(settings);
    model.traverse((part) => {
        if (!part.isMesh) return;
        for (const old of [part.material].flat()) {
            old.map?.dispose();
            old.dispose();
        }
        part.material = material;
        part.renderOrder = BEFORE_SPLATS;
    });
}
