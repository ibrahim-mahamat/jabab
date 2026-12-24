// merge the loose props of a group into one mesh per material, so a town costs a handful of
// draw calls instead of one per barrel. instanced meshes are left alone: they are already cheap.
import * as THREE from 'three';

function bake(mesh, root) {
  const g = mesh.geometry.clone();
  g.applyMatrix4(mesh.matrixWorld.clone().premultiply(new THREE.Matrix4().copy(root.matrixWorld).invert()));
  if (!g.attributes.uv) {
    const n = g.attributes.position.count;
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 2), 2));
  }
  return g.index ? g.toNonIndexed() : g;
}

export function mergeProps(root) {
  root.updateMatrixWorld(true);
  const buckets = new Map();
  const loose = [];
  root.traverse((o) => {
    if (!o.isMesh || o.isInstancedMesh) return;
    if (o.userData.noMerge) return;
    loose.push(o);
  });
  for (const m of loose) {
    const key = m.material.uuid;
    if (!buckets.has(key)) buckets.set(key, { material: m.material, geos: [], cast: false });
    const b = buckets.get(key);
    b.geos.push(bake(m, root));
    b.cast = b.cast || m.castShadow;
  }
  for (const m of loose) m.parent && m.parent.remove(m);
  for (const b of buckets.values()) {
    if (!b.geos.length) continue;
    const total = b.geos.reduce((s, g) => s + g.attributes.position.count, 0);
    const pos = new Float32Array(total * 3), nor = new Float32Array(total * 3), uv = new Float32Array(total * 2);
    let o3 = 0, o2 = 0;
    for (const g of b.geos) {
      pos.set(g.attributes.position.array, o3);
      nor.set(g.attributes.normal.array, o3);
      uv.set(g.attributes.uv.array, o2);
      o3 += g.attributes.position.count * 3;
      o2 += g.attributes.position.count * 2;
      g.dispose();
    }
    const merged = new THREE.BufferGeometry();
    merged.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    merged.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    merged.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    merged.computeBoundingSphere();
    const mesh = new THREE.Mesh(merged, b.material);
    mesh.castShadow = b.cast; mesh.receiveShadow = true;
    mesh.userData.noMerge = true;
    root.add(mesh);
  }
  return buckets.size;
}
