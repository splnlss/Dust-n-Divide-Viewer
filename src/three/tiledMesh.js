import { BufferAttribute, BufferGeometry, Group, Mesh, Sphere, Vector3 } from 'three/webgpu';

const TILES_ACROSS = 8;
const WORTH_TILING_TRIANGLES = 100_000;

export function tiled(mesh, across = TILES_ACROSS) {
    const { geometry } = mesh;
    const position = geometry.attributes.position;
    const index = geometry.index.array;
    geometry.computeBoundingBox();
    const { min, max } = geometry.boundingBox;
    const extents = ['x', 'y', 'z'].map((axis) => [axis, max[axis] - min[axis]]).sort((a, b) => b[1] - a[1]);
    const [[axisU, sizeU], [axisV, sizeV]] = extents;
    const component = { x: 'getX', y: 'getY', z: 'getZ' };
    const cellOf = new Uint8Array(position.count);
    const cellAlong = (axis, size, i) => Math.min(across - 1, Math.floor(((position[component[axis]](i) - min[axis]) / Math.max(size, 1e-9)) * across));
    for (let i = 0; i < position.count; i++) cellOf[i] = cellAlong(axisU, sizeU, i) * across + cellAlong(axisV, sizeV, i);
    const counts = new Uint32Array(across * across);
    for (let i = 0; i < index.length; i += 3) counts[cellOf[index[i]]] += 3;
    const indices = Array.from(counts, (count) => new index.constructor(count));
    const filled = new Uint32Array(counts.length);
    for (let i = 0; i < index.length; i += 3) {
        const cell = cellOf[index[i]];
        for (let k = 0; k < 3; k++) indices[cell][filled[cell]++] = index[i + k];
    }
    const group = new Group();
    group.name = mesh.name;
    group.position.copy(mesh.position);
    group.quaternion.copy(mesh.quaternion);
    group.scale.copy(mesh.scale);
    group.userData = mesh.userData;
    group.visible = mesh.visible;
    const point = new Vector3();
    for (const tileIndex of indices) {
        if (!tileIndex.length) continue;
        const tile = new BufferGeometry();
        for (const [name, attribute] of Object.entries(geometry.attributes)) tile.setAttribute(name, attribute);
        tile.setIndex(new BufferAttribute(tileIndex, 1));
        const lo = new Vector3(Infinity, Infinity, Infinity);
        const hi = lo.clone().negate();
        for (const vertex of tileIndex) {
            point.fromBufferAttribute(position, vertex);
            lo.min(point);
            hi.max(point);
        }
        tile.boundingSphere = new Sphere(lo.clone().add(hi).multiplyScalar(0.5), lo.distanceTo(hi) / 2);
        const part = new Mesh(tile, mesh.material);
        part.name = mesh.name;
        part.userData = mesh.userData;
        part.renderOrder = mesh.renderOrder;
        group.add(part);
    }
    return group;
}

export function tileLargeMeshes(model) {
    const large = [];
    model.traverse((o) => {
        if (o.isMesh && !o.isInstancedMesh && !o.isSkinnedMesh && !o.children.length && !Array.isArray(o.material) && o.geometry.index?.count / 3 >= WORTH_TILING_TRIANGLES) large.push(o);
    });
    for (const mesh of large) {
        const group = tiled(mesh);
        if (mesh === model) model = group;
        else mesh.parent.children[mesh.parent.children.indexOf(mesh)] = Object.assign(group, { parent: mesh.parent });
        mesh.parent = null;
    }
    return model;
}
