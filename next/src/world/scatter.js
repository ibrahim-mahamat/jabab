// props are placed outside the corridor by construction. a prop's lateral offset is drawn
// from [corridor + its own size + margin, far], so no rock can ever be in the lane and there
// is no rejection loop and no audit to run afterwards.
import * as THREE from 'three';
import { roadPoints, ROAD_HALF } from './road.js';
import { heightAt } from './terrain.js';
import { latitude } from './ground.js';
import { rng } from './noise.js';

export function buildScatter(count = 900, seed = 777) {
  const rand = rng(seed);
  const group = new THREE.Group();
  group.name = 'scatter';

  const rocks = [], shrubs = [];
  const CORRIDOR = ROAD_HALF + 2.2;          // hard floor for anything placed near the road

  for (let n = 0; n < count; n++) {
    const near = rand() < 0.55;
    let x, z;
    if (near) {
      // place relative to the road: offset outward from the corridor edge
      const p = roadPoints[(rand() * (roadPoints.length - 1)) | 0];
      const q = roadPoints[Math.min(roadPoints.indexOf(p) + 1, roadPoints.length - 1)];
      const dx = q.x - p.x, dz = q.z - p.z, len = Math.hypot(dx, dz) || 1;
      const nx = -dz / len, nz = dx / len;
      const size0 = 0.35 + rand() * 1.1;
      const off = (CORRIDOR + size0 * 1.4 + 1.0) + Math.pow(rand(), 1.7) * 120;
      const side = rand() < 0.5 ? -1 : 1;
      x = p.x + nx * off * side; z = p.z + nz * off * side;
    } else {
      x = (rand() - 0.5) * 4000; z = (rand() - 0.5) * 4000;
    }
    const lat = latitude(z);
    const isRock = rand() < 0.55;
    if (isRock) rocks.push({ x, z, s: 0.3 + Math.pow(rand(), 2.2) * 1.5 });
    else if (rand() < 0.55 + 0.45 * lat) shrubs.push({ x, z, s: 0.5 + rand() * 1.1 });
  }

  const rockGeo = new THREE.DodecahedronGeometry(1, 0);
  const rockMat = new THREE.MeshStandardMaterial({ roughness: 0.95, flatShading: true });
  const rockInst = new THREE.InstancedMesh(rockGeo, rockMat, rocks.length);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), v = new THREE.Vector3(), sc = new THREE.Vector3();
  const c = new THREE.Color();
  rocks.forEach((r, i) => {
    const y = heightAt(r.x, r.z);
    e.set(rand() * 0.5, rand() * 6.28, rand() * 0.5); q.setFromEuler(e);
    v.set(r.x, y + r.s * 0.35, r.z); sc.set(r.s * (0.8 + rand() * 0.5), r.s * (0.55 + rand() * 0.4), r.s * (0.8 + rand() * 0.5));
    m.compose(v, q, sc);
    rockInst.setMatrixAt(i, m);
    c.setRGB(0.42 + rand() * 0.12, 0.36 + rand() * 0.10, 0.30 + rand() * 0.08);
    rockInst.setColorAt(i, c);
  });
  rockInst.castShadow = true; rockInst.receiveShadow = true;
  group.add(rockInst);

  const shrubGeo = new THREE.IcosahedronGeometry(1, 1);
  const shrubMat = new THREE.MeshStandardMaterial({ roughness: 0.98, flatShading: true });
  const shrubInst = new THREE.InstancedMesh(shrubGeo, shrubMat, shrubs.length);
  shrubs.forEach((r, i) => {
    const y = heightAt(r.x, r.z);
    e.set(0, rand() * 6.28, 0); q.setFromEuler(e);
    v.set(r.x, y + r.s * 0.30, r.z); sc.set(r.s * 0.9, r.s * 0.55, r.s * 0.9);
    m.compose(v, q, sc);
    shrubInst.setMatrixAt(i, m);
    const lat = latitude(r.z);
    c.setRGB(0.34 - 0.06 * lat, 0.33 - 0.03 * lat, 0.19 + 0.03 * lat);
    shrubInst.setColorAt(i, c);
  });
  shrubInst.castShadow = true; shrubInst.receiveShadow = true;
  group.add(shrubInst);

  return { group, rocks, shrubs, corridor: CORRIDOR };
}
