// the road ribbon: a strip of quads down the centreline, sitting on the same height function
// the ground uses, so it is flush with the terrain by construction.
import * as THREE from 'three';
import { MATS } from '../materials.js';
import { roadPoints, branchPoints, ROAD_HALF } from './road.js?v=20261225m';
import { heightAt } from './terrain.js';
import { latitude } from './ground.js';
import { vnoise, smoothstep } from './noise.js';

export function buildRoadMesh() {
  const pos = [], col = [], idx = [];
  const c = new THREE.Color();
  const tar = new THREE.Color(0.94, 0.945, 0.95);   // a NEUTRAL multiplier: the asphalt albedo map already owns the tone
  const tarWorn = new THREE.Color(0.80, 0.80, 0.79);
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
    // tarmac town to town, dirt only in the mountains at the very top of the map. this is a
    // z rule, not the latitude() ramp: latitude also drives ground colour and vegetation, so
    // widening it there would have turned the whole north green. the road keeps its own line.
    // z 4300 is the north edge; by z 2900 it is tarmac, so the northernmost town (z ~4040) is
    // the one dirt town and every other town is paved.
    const paved = smoothstep(4300, 2900, p.z);
    for (let s = -1; s <= 1; s += 2) {
      const w = (ROAD_HALF + SH) * s;
      const x = p.x + nx * w, z = p.z + nz * w;
      pos.push(x, heightAt(x, z) + 0.06, z);
      // the outer edge takes the ground tone, the inner is road
      // feathered edge: the pavement crumbles into the dirt with noise, so the paved line is
      // not a ruled edge, and the road takes patches of repair along its length
      const edge = 0.30 + 0.26 * vnoise(p.x * 0.21, p.z * 0.21);
      const n = vnoise(p.x * 0.08, p.z * 0.08);
      if (paved > 0.5) {
        c.copy(tar).lerp(tarWorn, 0.35 * n);
        const patch = vnoise(p.x * 0.045 + 11.3, p.z * 0.045 - 7.7);
        if (patch > 0.62) c.lerp(tarWorn, 0.55);          // a patched strip, darker and smoother
        c.lerp(dirt, (1 - paved) * 0.85 + edge * 0.22);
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
  // uv: across the road 0..1, along it in 14 m tiles, so the tarmac can carry grain, cracks
  // and patch repairs instead of a smooth gradient
  const uvs = new Float32Array(rows * 3 * 2);
  let dist = 0;
  for (let i = 0; i < rows; i++) {
    if (i > 0) {
      const a = roadPoints[i - 1], b = roadPoints[i];
      dist += Math.hypot(b.x - a.x, b.z - a.z);
    }
    const o = i * 6, v = dist / 30;
    uvs[o] = 0; uvs[o + 1] = v;        // left edge
    uvs[o + 2] = 1; uvs[o + 3] = v;    // right edge
    uvs[o + 4] = 0.5; uvs[o + 5] = v;  // centre strip
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();

  // tarmac skin: white-based so it multiplies the vertex colour without darkening it, with
  // grain, a crack net and a couple of filled patches
  const rc = document.createElement('canvas'); rc.width = rc.height = 256;
  const rg = rc.getContext('2d');
  rg.fillStyle = '#f7f7f7'; rg.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 12000; i++) {
    const v = 205 + Math.random() * 50;
    rg.fillStyle = `rgba(${v},${v},${v},${0.06 + Math.random() * 0.16})`;
    rg.fillRect(Math.random() * 256, Math.random() * 256, 1 + Math.random() * 2, 1 + Math.random() * 2);
  }
  rg.strokeStyle = 'rgba(120,118,114,0.20)'; rg.lineWidth = 0.9;
  for (let c = 0; c < 4; c++) {
    let x = Math.random() * 256, y = Math.random() * 256;
    rg.beginPath(); rg.moveTo(x, y);
    for (let k = 0; k < 9; k++) { x += (Math.random() - 0.5) * 26; y += 8 + Math.random() * 14; rg.lineTo(x, y); }
    rg.stroke();
  }
  for (let q = 0; q < 4; q++) {
    rg.fillStyle = `rgba(${180 + Math.random() * 30},${178 + Math.random() * 28},${172 + Math.random() * 26},0.16)`;
    rg.fillRect(Math.random() * 200, Math.random() * 200, 26 + Math.random() * 60, 18 + Math.random() * 44);
  }
  const roadTex = new THREE.CanvasTexture(rc);
  roadTex.wrapS = roadTex.wrapT = THREE.RepeatWrapping;
  roadTex.colorSpace = THREE.SRGBColorSpace;
  roadTex.anisotropy = 4;
  const asp = MATS.asphalt || {};
  // tiling: the uv runs 0..1 across the road and one unit per 30 m along it, so the two axes
  // need different repeats to land on a square patch of ground. 3 across and 10 along puts a
  // tile every ~2.5 m each way: fine enough that the aggregate reads at the wheel, coarse
  // enough that it does not shimmer at distance. The old 6 x 1 stretched one tile over 30 m of
  // road, which is why the tarmac was a flat wash with no surface in it.
  const rep = (t) => { if (!t) return null; const c = t.clone(); c.wrapS = c.wrapT = THREE.RepeatWrapping; c.repeat.set(3, 10); c.needsUpdate = true; return c; };
  const aspMap = rep(asp.map), aspNrm = rep(asp.normalMap), aspRgh = rep(asp.roughnessMap);
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true, map: aspMap || roadTex, roughness: 0.92, metalness: 0, side: THREE.DoubleSide,
    envMapIntensity: 0.10,
    normalMap: aspNrm || null, normalScale: new THREE.Vector2(2.1, 2.1),
    roughnessMap: aspRgh || null,
    color: new THREE.Color(1.0, 1.0, 1.0),
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.name = 'road';

  // wheel tracks in the dirt each side of the pavement: two darker ribbons per side, so the
  // shoulder reads as a used road and not a strip of flat sand
  const tpos = [], tcol = [], tidx = [];
  const tracks = [1.10, 2.55];
  const HALF_TRACK = 0.22;
  const tc = new THREE.Color();
  let base = 0;
  for (const s of [-1, 1]) {
    for (const off of tracks) {
      for (let i = 0; i < rows; i++) {
        const p = roadPoints[i];
        const q = roadPoints[Math.min(i + 1, rows - 1)];
        const dx = q.x - p.x, dz = q.z - p.z;
        const len = Math.hypot(dx, dz) || 1;
        const nx = -dz / len, nz = dx / len;
        const d = ROAD_HALF + off;
        // three vertices across: two edges and a centre sunk 4 cm, so the rut catches light
        // like a depression instead of reading as a painted stripe
        for (const e of [-HALF_TRACK, 0, HALF_TRACK]) {
          const x = p.x + nx * (d + e) * s, z = p.z + nz * (d + e) * s;
          const dip = e === 0 ? -0.04 : 0;
          tpos.push(x, heightAt(x, z) + 0.055 + dip, z);
          const n = vnoise(x * 0.11, z * 0.11);
          tc.copy(dirt).multiplyScalar((e === 0 ? 0.55 : 0.72) + 0.12 * n);
          tcol.push(tc.r, tc.g, tc.b);
        }
      }
      for (let i = 0; i < rows - 1; i++) {
        const a = base + i * 3, b = base + (i + 1) * 3;
        tidx.push(a, a + 1, b, a + 1, b + 1, b);
        tidx.push(a + 1, a + 2, b + 1, a + 2, b + 2, b + 1);
      }
      base += rows * 3;
    }
  }
  const tgeo = new THREE.BufferGeometry();
  tgeo.setAttribute('position', new THREE.Float32BufferAttribute(tpos, 3));
  tgeo.setAttribute('color', new THREE.Float32BufferAttribute(tcol, 3));
  tgeo.setIndex(tidx);
  tgeo.computeVertexNormals();
  const tmesh = new THREE.Mesh(tgeo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1.0, metalness: 0, side: THREE.DoubleSide, envMapIntensity: 0.04 }));
  tmesh.receiveShadow = true; tmesh.name = 'tracks';
  mesh.add(tmesh);
  return mesh;
}

// the branch is a graded earth track, not tarmac: it leaves the trunk, crosses the plain and
// rejoins it. a plain strip with a worn centre and darker wheel ruts, so it reads as a track
// somebody drives every day rather than a second highway.
function buildTrack(pts) {
  const pos = [], col = [], idx = [];
  const c = new THREE.Color();
  const W = ROAD_HALF + 1.1;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[Math.min(i + 1, pts.length - 1)];
    const dx = q.x - p.x, dz = q.z - p.z, len = Math.hypot(dx, dz) || 1;
    const nx = -dz / len, nz = dx / len;
    for (const s of [-1, -0.45, 0, 0.45, 1]) {
      const x = p.x + nx * W * s, z = p.z + nz * W * s;
      pos.push(x, heightAt(x, z) + 0.045, z);
      const rut = Math.abs(Math.abs(s) - 0.45) < 0.2 ? 0.62 : (s === 0 ? 0.86 : 1.0);
      c.setRGB(0.225 * rut, 0.165 * rut, 0.105 * rut);
      col.push(c.r, c.g, c.b);
    }
  }
  const per = 5;
  for (let i = 0; i < pts.length - 1; i++) {
    for (let k = 0; k < per - 1; k++) {
      const a = i * per + k, b = (i + 1) * per + k;
      idx.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1.0, metalness: 0, side: THREE.DoubleSide, envMapIntensity: 0.05 }));
  m.receiveShadow = true; m.name = 'branchTrack';
  return m;
}

export function buildBranch(pts = branchPoints, name = 'branch') {
  const g = new THREE.Group();
  g.name = name;
  g.add(buildTrack(pts));
  return g;
}
