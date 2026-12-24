// a town is a street with houses on it, a market, and people. it exists before anything else
// in this build, and it is placed on the road rather than beside it.
import * as THREE from 'three';
import { roadPoints, ROAD_HALF } from './road.js';
import { heightAt } from './terrain.js';
import { latitude } from './ground.js';
import { rng, smoothstep } from './noise.js';

// north towns are pale bleached brick, the middle is ochre, the south is dark red-brown mud
// one procedural mud-brick texture, generated in the browser: no asset download, same on every
// device, and it gives the walls grain, brick courses and patches of repair.
function makeMudTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#d8d0c0'; g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 5200; i++) {
    const x = Math.random() * 256, y = Math.random() * 256;
    const v = 150 + Math.random() * 90;
    g.fillStyle = `rgba(${v},${v - 12},${v - 30},${0.10 + Math.random() * 0.22})`;
    g.fillRect(x, y, 1 + Math.random() * 4, 1 + Math.random() * 3);
  }
  // brick courses
  g.strokeStyle = 'rgba(120,100,80,0.20)'; g.lineWidth = 1;
  for (let y = 0; y < 256; y += 16) {
    g.beginPath(); g.moveTo(0, y); g.lineTo(256, y); g.stroke();
    for (let x = (y / 16) % 2 ? 0 : 16; x < 256; x += 32) {
      g.beginPath(); g.moveTo(x, y); g.lineTo(x, y + 16); g.stroke();
    }
  }
  // a few plaster patches
  for (let i = 0; i < 26; i++) {
    g.fillStyle = `rgba(238,232,220,${0.10 + Math.random() * 0.18})`;
    g.fillRect(Math.random() * 256, Math.random() * 256, 10 + Math.random() * 40, 8 + Math.random() * 26);
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
const MUD_TEX = makeMudTexture();

const MUD = [
  [0xd8c6a6, 0xbda684],
  [0xc9a985, 0xa98a69],
  [0xa8825d, 0x87654a],
];

import { mergeProps } from '../merge.js';

export function buildTown(t, opts = {}) {
  const rand = rng(opts.seed || 12345);
  const group = new THREE.Group();
  group.name = 'town';
  const i0 = Math.max(2, Math.min(roadPoints.length - 2, Math.round(t * (roadPoints.length - 1))));
  const lat = latitude(roadPoints[i0].z);
  const pal = MUD[lat < 0.34 ? 0 : lat < 0.7 ? 1 : 2];
  const span = opts.span || 46;          // road samples of street, 8 m apart
  const half = Math.floor(span / 2);

  // one instanced box carries every wall in the town: one draw call for the whole town
  const unit = new THREE.BoxGeometry(1, 1, 1);
  const walls = [];
  const roofs = [];

  const at = (i, side, offset) => {
    const p = roadPoints[i], q = roadPoints[Math.min(i + 1, roadPoints.length - 1)];
    const dx = q.x - p.x, dz = q.z - p.z, len = Math.hypot(dx, dz) || 1;
    const nx = -dz / len, nz = dx / len;
    return { x: p.x + nx * offset * side, z: p.z + nz * offset * side, p };
  };

  // street frontage: two rows of houses facing the road, tight to the shoulder
  for (let side = -1; side <= 1; side += 2) {
    for (let k = -half; k <= half; k++) {
      const i = i0 + k;
      if (i < 2 || i > roadPoints.length - 3) continue;
      if (rand() < 0.12) continue;                       // gaps in the frontage
      const off = 11.5 + rand() * 4.0;
      const s = at(i, side, off);
      const w = 6.5 + rand() * 4.0, d = 5.5 + rand() * 3.5;
      const h = 2.6 + rand() * 1.3;
      const y = heightAt(s.x, s.z);
      const rot = Math.atan2(roadPoints[i + 1].x - s.p.x, roadPoints[i + 1].z - s.p.z);
      const col = pal[rand() < 0.5 ? 0 : 1];
      walls.push({ x: s.x, y: y + h / 2, z: s.z, w, h, d, rot, col });
      // a courtyard wall round the compound, split at the front to leave a gate gap
      if (rand() < 0.75) {
        const yw = 1.45, tw = 0.3;
        const W2 = w + 3.2, D2 = d + 3.0;
        const co = Math.cos(rot), si = Math.sin(rot);
        const put = (ox, oz, ww, dd) => walls.push({
          x: s.x + ox * co + oz * si, z: s.z - ox * si + oz * co,
          y: y + yw / 2, w: ww, h: yw, d: dd, rot, col: pal[rand() < 0.5 ? 0 : 1]
        });
        put(0, -D2 / 2, W2, tw);                       // back
        put(-W2 / 2, 0, tw, D2);                       // left
        put(W2 / 2, 0, tw, D2);                        // right
        put(-W2 * 0.32, D2 / 2, W2 * 0.32, tw);        // front, left of the gate
        put(W2 * 0.32, D2 / 2, W2 * 0.32, tw);         // front, right of the gate
      }
      // a parapet lip and a roof room on some of them, so the roofline is not flat
      roofs.push({ x: s.x, y: y + h + 0.10, z: s.z, w: w * 1.06, h: 0.22, d: d * 1.06, rot, col });
      if (rand() < 0.4) {
        walls.push({ x: s.x, y: y + h + 0.9, z: s.z, w: w * 0.5, h: 1.6, d: d * 0.5, rot, col: pal[1] });
      }
    }
  }

  const mkInst = (list, mat) => {
    const inst = new THREE.InstancedMesh(unit, mat, list.length);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), v = new THREE.Vector3(), sc = new THREE.Vector3();
    const c = new THREE.Color();
    list.forEach((b, i) => {
      e.set(0, b.rot || 0, 0); q.setFromEuler(e);
      v.set(b.x, b.y, b.z); sc.set(b.w, b.h, b.d);
      m.compose(v, q, sc);
      inst.setMatrixAt(i, m);
      c.setHex(b.col);
      inst.setColorAt(i, c);
    });
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    inst.castShadow = true; inst.receiveShadow = true;
    return inst;
  };
  const wallMat = new THREE.MeshStandardMaterial({ map: MUD_TEX, roughness: 0.96, metalness: 0 });
  group.add(mkInst(walls, wallMat));
  group.add(mkInst(roofs, new THREE.MeshStandardMaterial({ roughness: 0.9 })));

  // a big town has a mosque with a minaret on the far side of the street
  if (opts.big) {
    const i = i0 + Math.round(span * 0.12);
    const s2 = at(i, -1, 22);
    const y = heightAt(s2.x, s2.z);
    const wallM = new THREE.MeshStandardMaterial({ color: pal[0], roughness: 0.95 });
    const hall = new THREE.Mesh(new THREE.BoxGeometry(14, 5.2, 10), wallM);
    hall.position.set(s2.x, y + 2.6, s2.z);
    hall.castShadow = true; hall.receiveShadow = true;
    const minaret = new THREE.Mesh(new THREE.BoxGeometry(2.6, 13, 2.6), wallM);
    minaret.position.set(s2.x + 7.5, y + 6.5, s2.z + 3.5);
    minaret.castShadow = true;
    const cap = new THREE.Mesh(new THREE.ConeGeometry(1.9, 2.2, 8), new THREE.MeshStandardMaterial({ color: 0x3f6b52, roughness: 0.8 }));
    cap.position.set(s2.x + 7.5, y + 14.1, s2.z + 3.5);
    const dome = new THREE.Mesh(new THREE.SphereGeometry(3.4, 14, 10, 0, Math.PI * 2, 0, Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x4a7a5c, roughness: 0.7 }));
    dome.position.set(s2.x, y + 5.2, s2.z);
    group.add(hall, minaret, cap, dome);
  }

  // barrels and sacks outside the frontages, the way a street actually looks
  const barrelMat = new THREE.MeshStandardMaterial({ color: 0x2f4a2a, roughness: 0.7, metalness: 0.25 });
  const sackMat = new THREE.MeshStandardMaterial({ color: 0xb09a6a, roughness: 0.98 });
  for (let k = 0; k < 26; k++) {
    const i = i0 + Math.round((rand() - 0.5) * span * 0.9);
    if (i < 2 || i > roadPoints.length - 3) continue;
    const s3 = at(i, rand() < 0.5 ? -1 : 1, 7.5 + rand() * 3.5);
    const y = heightAt(s3.x, s3.z);
    if (rand() < 0.5) {
      const b = new THREE.Mesh(new THREE.CylinderGeometry(0.30, 0.30, 0.88, 10), barrelMat);
      b.position.set(s3.x, y + 0.44, s3.z); b.castShadow = true; group.add(b);
    } else {
      const b = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.55, 0.5), sackMat);
      b.position.set(s3.x, y + 0.28, s3.z); b.rotation.y = rand() * 3; b.castShadow = true; group.add(b);
    }
  }

  // the market: awnings on posts down one side of the street
  const awningMat = new THREE.MeshStandardMaterial({ color: 0x9c8d72, roughness: 0.95 });
  const clothMat = new THREE.MeshStandardMaterial({ color: 0x8a4b2a, roughness: 0.9, side: THREE.DoubleSide });
  for (let k = -6; k <= 6; k++) {
    const i = i0 + k * 3;
    if (i < 2 || i > roadPoints.length - 3) continue;
    const s = at(i, 1, 9.0);
    const y = heightAt(s.x, s.z);
    const g = new THREE.Group();
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.12, 2.1, 0.12), awningMat);
    post.position.set(s.x - 1.6, y + 1.05, s.z);
    const post2 = post.clone(); post2.position.x = s.x + 1.6;
    const top = new THREE.Mesh(new THREE.BoxGeometry(3.6, 0.08, 3.0), clothMat);
    top.position.set(s.x, y + 2.15, s.z);
    top.castShadow = true;
    g.add(post, post2, top);
    group.add(g);
  }

  // cloth hanging off the frontages: a line, and a few dyed sheets on it
  const clothCols = [0x1d4356, 0x6d2c1e, 0x2a422e, 0x7a5f2c, 0xb7a98d];
  for (let k = 0; k < 14; k++) {
    const i = i0 + Math.round((rand() - 0.5) * span * 0.9);
    if (i < 2 || i > roadPoints.length - 3) continue;
    const s4 = at(i, rand() < 0.5 ? -1 : 1, 9.5 + rand() * 2.5);
    const y = heightAt(s4.x, s4.z);
    const w = 1.2 + rand() * 1.4, h = 1.1 + rand() * 0.9;
    const sheet = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshStandardMaterial({ color: clothCols[(rand() * clothCols.length) | 0], roughness: 0.95, side: THREE.DoubleSide })
    );
    sheet.position.set(s4.x, y + 2.15 - h / 2, s4.z);
    sheet.rotation.y = rand() * 6.28;
    sheet.castShadow = true;
    group.add(sheet);
  }

  // people at the market: a handful of standing figures, cheap boxes
  const skin = new THREE.MeshStandardMaterial({ color: 0x5a3a26, roughness: 0.9 });
  const robe = [0xd8cdb8, 0x33506f, 0xa04a32, 0x6f7551].map(c => new THREE.MeshStandardMaterial({ color: c, roughness: 0.95 }));
  for (let k = 0; k < 10; k++) {
    const i = i0 + Math.round((rand() - 0.5) * span * 0.8);
    if (i < 2 || i > roadPoints.length - 3) continue;
    const s = at(i, rand() < 0.5 ? -1 : 1, 7.5 + rand() * 4);
    const y = heightAt(s.x, s.z);
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.42, 1.15, 0.26), robe[(rand() * robe.length) | 0]);
    body.position.set(s.x, y + 0.85, s.z);
    body.rotation.y = rand() * 6.28;
    body.castShadow = true;
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.24, 0.2), skin);
    head.position.set(s.x, y + 1.55, s.z);
    group.add(body, head);
  }

  // the street inside a paved town IS the road ribbon: no separate surface, so a town cannot
  // show packed earth while the road twenty metres away is asphalt. northern towns keep the
  // packed-earth widening, because there the road is dirt too.
  const p0 = roadPoints[Math.max(0, i0 - half)], p1 = roadPoints[Math.min(roadPoints.length - 1, i0 + half)];
  const cx = (p0.x + p1.x) / 2, cz = (p0.z + p1.z) / 2;
  if (latitude(cz) < 0.13) {
    const street = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshStandardMaterial({ color: 0x9a8663, roughness: 1 })
    );
    street.position.set(cx, heightAt(cx, cz) + 0.03, cz);
    street.rotation.x = -Math.PI / 2;
    street.scale.set((ROAD_HALF + 9) * 2, span * 8 * 0.5, 1);
    street.rotation.z = Math.atan2(p1.x - p0.x, p1.z - p0.z);
    group.add(street);
  }

  const centre = roadPoints[i0];
  group.position.set(0, 0, 0);
  mergeProps(group);
  return { group, x: centre.x, z: centre.z, y: heightAt(centre.x, centre.z), t, i0 };
}
