// the road ribbon: a strip of quads down the centreline, sitting on the same height function
// the ground uses, so it is flush with the terrain by construction.
import * as THREE from 'three';
import { roadPoints, ROAD_HALF } from './road.js';
import { heightAt } from './terrain.js';
import { latitude } from './ground.js';
import { vnoise, smoothstep } from './noise.js';

export function buildRoadMesh() {
  const pos = [], col = [], idx = [];
  const c = new THREE.Color();
  const tar = new THREE.Color(0.085, 0.085, 0.095);
  const tarWorn = new THREE.Color(0.19, 0.185, 0.19);
  const dirt = new THREE.Color(0.60, 0.485, 0.35);
  const SH = 0.75;  // shoulder width each side, narrow so the paved edge is the road edge
  const rows = roadPoints.length;
  for (let i = 0; i < rows; i++) {
    const p = roadPoints[i];
    const q = roadPoints[Math.min(i + 1, rows - 1)];
    const dx = q.x - p.x, dz = q.z - p.z;
    const len = Math.hypot(dx, dz) || 1;
    const nx = -dz / len, nz = dx / len;          // across the road
    const lat = latitude(p.z);
    const paved = smoothstep(0.05, 0.13, lat);     // only the far north stays dirt, per his rule
    for (let s = -1; s <= 1; s += 2) {
      const w = (ROAD_HALF + SH) * s;
      const x = p.x + nx * w, z = p.z + nz * w;
      pos.push(x, heightAt(x, z) + 0.06, z);
      // the outer edge takes the ground tone, the inner is road
      const edge = 0.0;
      const n = vnoise(p.x * 0.08, p.z * 0.08);
      if (paved > 0.5) {
        c.copy(tar).lerp(tarWorn, 0.35 * n);
        c.lerp(dirt, (1 - paved) * 0.85 + edge * 0.35);
      } else {
        c.copy(dirt).multiplyScalar(0.92 + 0.16 * n);
      }
      col.push(c.r, c.g, c.b);
    }
    // centre strip
    pos.push(p.x, heightAt(p.x, p.z) + 0.075, p.z);
    if (paved > 0.5) c.copy(tar).lerp(tarWorn, 0.5 * vnoise(p.z * 0.05, 3.1));
    else c.copy(dirt).multiplyScalar(1.02);
    col.push(c.r, c.g, c.b);
  }
  // vertices per row: [left, right, centre]
  for (let i = 0; i < rows - 1; i++) {
    const a = i * 3, b = (i + 1) * 3;
    idx.push(a, a + 2, b, a + 2, b + 2, b);          // left half
    idx.push(a + 2, a + 1, b + 2, a + 1, b + 1, b + 2); // right half
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.93, metalness: 0, side: THREE.DoubleSide });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.name = 'road';
  return mesh;
}
