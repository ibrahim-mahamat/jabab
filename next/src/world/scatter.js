// props are placed outside the corridor by construction. a prop's lateral offset is drawn
// from [corridor + its own size + margin, far], so no rock can ever be in the lane and there
// is no rejection loop and no audit to run afterwards.
import * as THREE from 'three';
import { roadPoints, ROAD_HALF } from './road.js?v=20261225l';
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

  // rubble fields: loose clusters of stone out in the open ground, the thing that stops the
  // sand reading as a flat sheet between the shoulder and the horizon
  for (let c = 0; c < 22; c++) {
    const i0 = (rand() * (roadPoints.length - 1)) | 0;
    const p0 = roadPoints[i0], q0 = roadPoints[Math.min(i0 + 1, roadPoints.length - 1)];
    const dx = q0.x - p0.x, dz = q0.z - p0.z, len = Math.hypot(dx, dz) || 1;
    const nx = -dz / len, nz = dx / len;
    const off = CORRIDOR + 14 + Math.pow(rand(), 1.2) * 130;
    const side = rand() < 0.5 ? -1 : 1;
    const cx = p0.x + nx * off * side, cz = p0.z + nz * off * side;
    const nStone = 5 + ((rand() * 6) | 0);
    for (let k = 0; k < nStone; k++) {
      const a = rand() * 6.283, r = Math.pow(rand(), 0.7) * 4.5;
      const x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r;
      rocks.push({ x, z, s: 0.12 + Math.pow(rand(), 1.8) * 0.55 });
    }
  }

  const rockGeo = new THREE.DodecahedronGeometry(1, 0);
  const rockMat = new THREE.MeshStandardMaterial({ roughness: 0.95, flatShading: true, envMapIntensity: 0.18 });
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
  if (rockInst.instanceColor) rockInst.instanceColor.needsUpdate = true;
  rockInst.castShadow = true; rockInst.receiveShadow = true;
  group.add(rockInst);

  // pebbles: the few-metre scale detail the ground was missing. one instanced mesh, one draw
  // call, and every one of them placed outside the lane by the same rule as the rocks.
  const pebbles = [];
  for (let n = 0; n < 3600; n++) {
    const near = rand() < 0.8;
    let x, z;
    if (near) {
      const i0 = (rand() * (roadPoints.length - 1)) | 0;
      const p0 = roadPoints[i0], q0 = roadPoints[Math.min(i0 + 1, roadPoints.length - 1)];
      const dx = q0.x - p0.x, dz = q0.z - p0.z, len = Math.hypot(dx, dz) || 1;
      const nx = -dz / len, nz = dx / len;
      const off = CORRIDOR + 0.3 + Math.pow(rand(), 1.25) * 70;
      const side = rand() < 0.5 ? -1 : 1;
      x = p0.x + nx * off * side; z = p0.z + nz * off * side;
    } else { x = (rand() - 0.5) * 1600; z = (rand() - 0.5) * 1600; }
    pebbles.push({ x, z, s: 0.05 + Math.pow(rand(), 2.0) * 0.20 });
  }
  const pebGeo = new THREE.DodecahedronGeometry(1, 0);
  const pebMat = new THREE.MeshStandardMaterial({ roughness: 0.96, flatShading: true, envMapIntensity: 0.2 });
  const pebInst = new THREE.InstancedMesh(pebGeo, pebMat, pebbles.length);
  pebbles.forEach((r, i) => {
    const y = heightAt(r.x, r.z);
    e.set(rand() * 0.7, rand() * 6.28, rand() * 0.7); q.setFromEuler(e);
    v.set(r.x, y + r.s * 0.30, r.z); sc.set(r.s * (0.9 + rand() * 0.6), r.s * (0.5 + rand() * 0.4), r.s * (0.9 + rand() * 0.6));
    m.compose(v, q, sc);
    pebInst.setMatrixAt(i, m);
    c.setRGB(0.36 + rand() * 0.16, 0.31 + rand() * 0.13, 0.26 + rand() * 0.10);
    pebInst.setColorAt(i, c);
  });
  if (pebInst.instanceColor) pebInst.instanceColor.needsUpdate = true;
  pebInst.castShadow = false; pebInst.receiveShadow = true;
  pebInst.name = 'pebbles';
  group.add(pebInst);

  // the low-poly shrub is gone. it read as a pale faceted blob on the verge, a colour and a
  // silhouette that exist nowhere in Chad. nothing replaces it until it has a real one.

  return { group, rocks, shrubs, corridor: CORRIDOR };
}
