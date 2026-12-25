// the pickup body: a CC0 model (Elbolilloduro, poly.pizza, public domain) converted offline into
// flat buffers so the game needs no glTF loader. geometry is already in model space with the
// wheels touching y = 0, so the caller only has to scale and sit it on the chassis.
import * as THREE from 'three';

export const TRUCK_WHEELBASE = 3.29;   // metres between the model's own axles
export const TRUCK_TYRE_NODES = ['Tire', 'Tire.001', 'Tire.002', 'Tire.003'];

export async function loadTruckModel(base = './assets/') {
  const [hdr, bin, exTex, inTex, tyreTex] = await Promise.all([
    fetch(base + 'truck.json').then(r => r.json()),
    fetch(base + 'truck.bin').then(r => r.arrayBuffer()),
    new THREE.TextureLoader().loadAsync(base + 'tex_ex.jpg'),
    new THREE.TextureLoader().loadAsync(base + 'tex_in.jpg'),
    new THREE.TextureLoader().loadAsync(base + 'tex_tire.jpg'),
  ]);
  for (const t of [exTex, inTex, tyreTex]) {
    t.colorSpace = THREE.SRGBColorSpace;
    t.flipY = false;
    t.anisotropy = 4;
  }
  const maps = [exTex, inTex, tyreTex];
  const mats = maps.map((map, i) => new THREE.MeshStandardMaterial({
    map, roughness: i === 2 ? 0.95 : 0.62, metalness: i === 2 ? 0.0 : 0.18,
    envMapIntensity: 0.8,
  }));
  const group = new THREE.Group();
  group.name = 'truckModel';
  const byName = {};
  for (const m of hdr.meshes) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(bin, m.pos, m.nv * 3), 3));
    if (m.nrm) geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(bin, m.nrm, m.nv * 3), 3));
    if (m.uv) geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(bin, m.uv, m.nv * 2), 2));
    geo.setIndex(new THREE.BufferAttribute(m.i32 ? new Uint32Array(bin, m.idx, m.ni) : new Uint16Array(bin, m.idx, m.ni), 1));
    const mesh = new THREE.Mesh(geo, mats[m.mat] || mats[0]);
    mesh.name = m.name;
    mesh.castShadow = true; mesh.receiveShadow = true;
    group.add(mesh);
    (byName[m.name] = byName[m.name] || []).push(mesh);
  }
  // the model's own tyres stay: they are the ones with arches over them. the solver wheels are
  // hidden by the caller and re-shown only if the model fails to load.
  for (const n of TRUCK_TYRE_NODES) for (const mesh of byName[n] || []) mesh.userData.tyre = true;
  return { group, byName, mats };
}
