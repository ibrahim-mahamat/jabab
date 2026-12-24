// the ground you see and the ground you drive on are the same buffers. the mesh is built
// once here, and the collider is handed the identical position and index arrays.
import * as THREE from 'three';
import { baseHeight, WORLD, HALF, GRID, latitude } from './ground.js';
import { nearestRoad, ROAD_HALF } from './road.js';
import { clamp, smoothstep, vnoise, fbm } from './noise.js';

export const CORRIDOR_FLAT = ROAD_HALF + 1.6;   // fully flat out to here
export const CORRIDOR_BLEND = 34;               // then it eases back to open ground

// the town pad: the street the houses stand on is flat too
export let townPads = [];
export function addTownPad(x, z, y, rx, rz) { townPads.push({ x, z, y, rx, rz }); }

export function heightAt(x, z) {
  const b = baseHeight(x, z);
  const r = nearestRoad(x, z);
  let h = b;
  if (r.d < CORRIDOR_BLEND) {
    const w = 1 - smoothstep(CORRIDOR_FLAT, CORRIDOR_BLEND, r.d);
    h = b + (r.y - b) * w;
  }
  for (const p of townPads) {
    const dx = Math.abs(x - p.x), dz = Math.abs(z - p.z);
    if (dx < p.rx + 26 && dz < p.rz + 26) {
      const w = (1 - smoothstep(p.rx, p.rx + 26, dx)) * (1 - smoothstep(p.rz, p.rz + 26, dz));
      h = h + (p.y - h) * w;
    }
  }
  return h;
}

// ground colour: pale desert sand in the north, a warmer dust through the middle, darker and
// greener soil in the south. the band is applied once, at the source, so every material that
// reads it stays in step.
export function groundColor(x, z, out = new THREE.Color()) {
  const lat = latitude(z);
  const n = fbm(x * 0.004, z * 0.004, 3);
  const n2 = vnoise(x * 0.05, z * 0.05);
  const north = new THREE.Color(0.62, 0.50, 0.345);
  const dust = new THREE.Color(0.455, 0.355, 0.235);
  const south = new THREE.Color(0.315, 0.30, 0.195);
  let c;
  if (lat < 0.45) c = north.clone().lerp(dust, smoothstep(0.02, 0.45, lat));
  else c = dust.clone().lerp(south, smoothstep(0.45, 0.95, lat));
  const k = 0.86 + 0.28 * n + 0.06 * (n2 - 0.5);
  c.multiplyScalar(k);
  return out.copy(c);
}

export function buildTerrain() {
  const n = GRID;
  const step = WORLD / (n - 1);
  const pos = new Float32Array(n * n * 3);
  const col = new Float32Array(n * n * 3);
  const c = new THREE.Color();
  for (let r = 0; r < n; r++) {
    const z = -HALF + r * step;
    for (let i = 0; i < n; i++) {
      const x = -HALF + i * step;
      const y = heightAt(x, z);
      const o = (r * n + i) * 3;
      pos[o] = x; pos[o + 1] = y; pos[o + 2] = z;
      groundColor(x, z, c);
      col[o] = c.r; col[o + 1] = c.g; col[o + 2] = c.b;
    }
  }
  const idx = new Uint32Array((n - 1) * (n - 1) * 6);
  let k = 0;
  for (let r = 0; r < n - 1; r++) {
    for (let i = 0; i < n - 1; i++) {
      const a = r * n + i, b = a + 1, cc = a + n, d = cc + 1;
      idx[k++] = a; idx[k++] = cc; idx[k++] = b;
      idx[k++] = b; idx[k++] = cc; idx[k++] = d;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeVertexNormals();

  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.97, metalness: 0 });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.name = 'ground';

  // the collider gets the same arrays the mesh got. not a resampled or smoothed copy.
  const collider = { positions: pos, indices: idx };
  return { mesh, collider, step };
}
