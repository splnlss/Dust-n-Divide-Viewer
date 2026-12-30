import { Color, DoubleSide, MeshBasicNodeMaterial, SRGBColorSpace, Vector3 } from 'three/webgpu';
import { attribute, cameraPosition, materialOpacity, mix, positionWorld, smoothstep, texture, vec3 } from 'three/tsl';

const HORIZON = [0.7, 0.6, 0.47];
const linear = (color) => vec3(new Vector3(...new Color().setRGB(...color, SRGBColorSpace).toArray()));

export function makeUnlit(model, { haze = null, brightness = 1 } = {}) {
    const meshes = [];
    model.traverse((part) => part.isMesh && meshes.push(part));
    for (const mesh of meshes) {
        const { color, map, transparent, opacity, side } = mesh.material;
        const vertexColor = mesh.geometry.attributes.color;
        const material = new MeshBasicNodeMaterial({ transparent, opacity, side: transparent ? DoubleSide : side, depthWrite: !transparent });
        let shade = vec3(color.r, color.g, color.b).mul(brightness);
        if (map) shade = shade.mul(texture(map).rgb);
        if (vertexColor) shade = shade.mul(vertexColor.itemSize === 4 ? attribute('color', 'vec4').rgb : attribute('color', 'vec3'));
        if (haze) {
            const { nearM, farM, strength = 1, color: hazeColor = HORIZON } = haze;
            shade = mix(shade, linear(hazeColor), smoothstep(nearM, farM, positionWorld.distance(cameraPosition)).mul(strength));
        }
        material.colorNode = shade;
        if (transparent && vertexColor?.itemSize === 4) material.opacityNode = attribute('color', 'vec4').a.mul(materialOpacity);
        mesh.material.dispose();
        mesh.material = material;
    }
}
