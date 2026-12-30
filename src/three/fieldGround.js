import { DoubleSide, Matrix4, MeshBasicNodeMaterial, RepeatWrapping, SRGBColorSpace, Texture, TextureLoader, Vector4 } from 'three/webgpu';
import { attribute, materialOpacity, mix, positionWorld, smoothstep, texture, uniform, vec2, vec3, vec4, wgslFn } from 'three/tsl';
import { WETTING_WGSL, writeWetting } from './growth.js';

const BEFORE_SPLATS = -3;
const WET_TINT = [0.3, 0.325, 0.375];
const GREEN_AT_GROWTH = 0.6;
const SHADOW_STRENGTH = 0.72;
const SOIL_TEXTURE_PX = 2048;
const wettingFn = wgslFn(WETTING_WGSL);
const WORLD = new Matrix4();

async function soilTexture(url) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url}: ${response.status}`);
    const image = await createImageBitmap(await response.blob(), { resizeWidth: SOIL_TEXTURE_PX, resizeHeight: SOIL_TEXTURE_PX, resizeQuality: 'high' });
    const map = new Texture(image);
    map.flipY = false;
    map.colorSpace = SRGBColorSpace;
    map.anisotropy = 8;
    map.needsUpdate = true;
    return map;
}

async function shadowTexture(url) {
    const map = await new TextureLoader().loadAsync(url);
    map.flipY = false;
    return map;
}

export class FieldGround {
    #along = uniform(new Vector4());
    #across = uniform(new Vector4());
    #water = uniform(new Vector4());
    #growth = uniform(0);
    #owned = [];

    static async create(model, { soil = null, shadow = null, order = 0 } = {}) {
        const ground = new FieldGround();
        const soilMap = soil ? await soilTexture(soil) : null;
        if (soilMap) ground.#owned.push(soilMap);
        const wet = wettingFn({ p: positionWorld, along: ground.#along, across: ground.#across, water: ground.#water });
        let light = mix(vec3(1), vec3(...WET_TINT), wet);
        if (shadow) {
            const map = await shadowTexture(shadow.src);
            ground.#owned.push(map);
            const { alongM, acrossM, strength = SHADOW_STRENGTH } = shadow;
            const onArm = vec2(ground.#along.dot(vec4(positionWorld, 1)), ground.#across.dot(vec4(positionWorld, 1)));
            const at = onArm.sub(vec2(alongM[0], acrossM[0])).div(vec2(alongM[1] - alongM[0], acrossM[1] - acrossM[0]));
            light = light.mul(texture(map, at).r.mul(strength).oneMinus());
        }
        const meshes = [];
        model.traverse((part) => part.isMesh && meshes.push(part));
        for (const mesh of meshes) {
            const { map } = mesh.material;
            if (map) {
                map.anisotropy = 8;
                map.wrapS = map.wrapT = RepeatWrapping;
            }
            const grown = texture(map).rgb;
            const bare = soilMap ? mix(texture(soilMap).rgb, grown, smoothstep(0, GREEN_AT_GROWTH, ground.#growth)) : grown;
            const material = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: DoubleSide });
            material.colorNode = bare.mul(light);
            const hasEdge = mesh.geometry.attributes.color?.itemSize === 4;
            material.opacityNode = hasEdge ? attribute('color', 'vec4').a.mul(materialOpacity) : materialOpacity;
            mesh.material.dispose();
            mesh.material = material;
            mesh.renderOrder = BEFORE_SPLATS + order;
            ground.#owned.push(material);
        }
        return ground;
    }

    update({ wetting, growth }) {
        writeWetting(wetting, WORLD, this.#along.value, this.#across.value, this.#water.value);
        this.#growth.value = growth;
    }

    dispose() {
        for (const thing of this.#owned) thing.dispose();
    }
}
