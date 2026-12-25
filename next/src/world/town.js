// a town is a street with houses on it, a market, and people. it exists before anything else
// in this build, and it is placed on the road rather than beside it.
import * as THREE from 'three';
import { MATS } from '../materials.js';
import { roadPoints as trunkPoints, ROAD_HALF } from './road.js?v=20261225n';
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

// a window and a door, drawn once into a texture: dark glass in a pale frame with a cross
// mullion, and a plank door with a lintel. cheap, but it puts a hole in the wall instead of a
// flat brick face, which is what made the houses read as boxes.
function makeWindowTexture(shutter) {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = '#c9bda6'; g.fillRect(0, 0, 128, 128);            // frame
  g.fillStyle = shutter ? '#5a4a33' : '#1b232c'; g.fillRect(10, 10, 108, 108);
  if (!shutter) {
    const grd = g.createLinearGradient(0, 10, 0, 118);
    grd.addColorStop(0, 'rgba(150,175,200,0.55)'); grd.addColorStop(0.45, 'rgba(60,80,100,0.15)');
    grd.addColorStop(1, 'rgba(10,14,18,0.2)');
    g.fillStyle = grd; g.fillRect(10, 10, 108, 108);
  } else {
    g.strokeStyle = 'rgba(30,22,14,0.55)'; g.lineWidth = 3;
    for (let x = 12; x < 118; x += 12) { g.beginPath(); g.moveTo(x, 10); g.lineTo(x, 118); g.stroke(); }
  }
  g.fillStyle = '#c9bda6'; g.fillRect(58, 10, 12, 108); g.fillRect(10, 58, 108, 12);
  g.strokeStyle = 'rgba(80,66,48,0.5)'; g.lineWidth = 4; g.strokeRect(2, 2, 124, 124);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
function makeDoorTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = '#8d7355'; g.fillRect(0, 0, 128, 128);            // frame and lintel
  g.fillStyle = '#3b2a1c'; g.fillRect(9, 12, 110, 116);           // the dark opening
  g.fillStyle = '#5b4227'; g.fillRect(14, 20, 100, 108);          // the plank door
  g.strokeStyle = 'rgba(28,18,10,0.6)'; g.lineWidth = 2;
  for (let x = 14; x < 114; x += 14) { g.beginPath(); g.moveTo(x, 20); g.lineTo(x, 128); g.stroke(); }
  g.fillStyle = 'rgba(20,14,10,0.55)'; g.fillRect(14, 20, 100, 8);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
const WIN_TEX = makeWindowTexture(false), SHUT_TEX = makeWindowTexture(true), DOOR_TEX = makeDoorTexture();

// value contrast between the belts, not just hue: the north is bleached straw, the middle is
// ochre, the south is dark red-brown. against pale sand that is what separates a wall from the
// ground it stands on.
const MUD = [
  [0xf0e3c6, 0xd9c9a6],
  [0xd6ae82, 0xad8760],
  [0xb08055, 0x8d6440],
];
const WHITEWASH = 0xf4f1e6;

import { mergeProps } from '../merge.js';

const POLE_GEO = new THREE.CylinderGeometry(0.085, 0.12, 1, 6);
const TYRE_GEO = new THREE.TorusGeometry(0.34, 0.14, 6, 12);
const DISH_GEO = new THREE.CylinderGeometry(0.55, 0.42, 0.10, 14);
const STOOL_GEO = new THREE.CylinderGeometry(0.5, 0.42, 1, 8);

export function buildTown(t, opts = {}) {
  const rand = rng(opts.seed || 12345);
  const group = new THREE.Group();
  group.name = 'town';
  // a town is built along whichever road it sits on - the trunk or the branch track - so some
  // towns stand off the main line
  const roadPoints = opts.pts || trunkPoints;
  const i0 = Math.max(2, Math.min(roadPoints.length - 2, Math.round(t * (roadPoints.length - 1))));
  const lat = latitude(roadPoints[i0].z);
  const belt = lat < 0.34 ? 0 : lat < 0.7 ? 1 : 2;
  const pal = MUD[belt];
  // a town is not painted in one tin: each household plasters on its own day, so the street
  // runs a range of values. the belt still dominates, its neighbours supply the rest.
  const near = (d) => MUD[Math.max(0, Math.min(2, belt + d))];
  const pickWall = () => {
    const r = rand();
    if (r < 0.13) return WHITEWASH;
    if (r < 0.30) return near(-1)[rand() < 0.5 ? 0 : 1];   // a lighter plaster
    if (r < 0.42) return near(1)[rand() < 0.5 ? 0 : 1];    // a darker one
    return pal[rand() < 0.5 ? 0 : 1];
  };
  const span = opts.span || 46;          // road samples of street, 8 m apart
  const half = Math.floor(span / 2);

  // one instanced box carries every wall in the town: one draw call for the whole town
  const unit = new THREE.BoxGeometry(1, 1, 1);
  const walls = [];
  const roofs = [];
  const wins = [], shutters = [], doors = [], metal = [], rims = [], wood = [], eaves = [], sills = [], contact = [];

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
      const off = 10.5 + rand() * 7.0;
      const s = at(i, side, off);
      const w = 6.5 + rand() * 4.0, d = 5.5 + rand() * 3.5;
      // heights vary, and about one in eight is a two-storey house, so the skyline is not a
      // row of boxes of the same height
      const tall2 = rand() < 0.13;
      const h = tall2 ? 4.8 + rand() * 1.5 : 2.5 + rand() * 1.9;
      const y = heightAt(s.x, s.z);
      const rot = Math.atan2(roadPoints[i + 1].x - s.p.x, roadPoints[i + 1].z - s.p.z);
      const col = pickWall();
      walls.push({ x: s.x, y: y + h / 2, z: s.z, w, h, d, rot, col });
      // a courtyard wall round the compound, split at the front to leave a gate gap
      if (rand() < 0.75) {
        const yw = 1.45, tw = 0.3;
        const W2 = w + 3.2, D2 = d + 3.0;
        const co = Math.cos(rot), si = Math.sin(rot);
        const put = (ox, oz, ww, dd) => walls.push({
          x: s.x + ox * co + oz * si, z: s.z - ox * si + oz * co,
          y: y + yw / 2, w: ww, h: yw, d: dd, rot, col: pickWall()
        });
        if (rand() < 0.30) {
          // a second block at the back of the compound: an L-shaped mass instead of one box
          const bh = 2.2 + rand() * 1.1;
          walls.push({ x: s.x + (0) * co + (-D2 * 0.30) * si, z: s.z - (0) * si + (-D2 * 0.30) * co,
            y: y + bh / 2, w: w * 0.62, h: bh, d: d * 0.45, rot, col: pickWall() });
        }
        put(0, -D2 / 2, W2, tw);                       // back
        put(-W2 / 2, 0, tw, D2);                       // left
        put(W2 / 2, 0, tw, D2);                        // right
        put(-W2 * 0.32, D2 / 2, W2 * 0.32, tw);        // front, left of the gate
        put(W2 * 0.32, D2 / 2, W2 * 0.32, tw);         // front, right of the gate
      }
      // a parapet lip and a roof room on some of them, so the roofline is not flat
      if (rand() < 0.56) {
        // a sheet-metal roof, tilted a few degrees, rusted in patches: the roofline stops being flat
        const mc = [0x8a4a32, 0x7a5a44, 0x6b4a3a, 0x93603f][(rand() * 4) | 0];
        const tiltMag = rand() < 0.45 ? 0.14 + rand() * 0.10 : 0.05 + rand() * 0.06;
        metal.push({ x: s.x, y: y + h + 0.16, z: s.z, w: w * 1.16, h: 0.07, d: d * 1.16, rot, tilt: (rand() < 0.5 ? -1 : 1) * tiltMag, col: mc });
        // the frame the sheet sits on: two purlins under it and a rafter each side, so the roof
        // is a roof and not a slab lying on a box
        for (const u of [-0.28, 0.28]) {
          wood.push({ x: s.x + Math.cos(rot) * u * d, y: y + h + 0.10, z: s.z - Math.sin(rot) * u * d,
            w: w * 1.10, h: 0.08, d: 0.09, rot, col: 0x4a3826 });
        }
        for (const u of [-1, 1]) {
          wood.push({ x: s.x + Math.cos(rot) * 0 + Math.sin(rot) * u * w * 0.52, y: y + h + 0.10,
            z: s.z - Math.sin(rot) * 0 + Math.cos(rot) * u * w * 0.52, w: 0.09, h: 0.08, d: d * 1.10, rot, col: 0x4a3826 });
        }
      } else {
        // a flat roof with a real thickness and a fascia round its edge. the old slab was 22 cm
        // of nothing sitting on the wall with daylight under its overhang, which is what made
        // every house look like it was wearing a tray.
        const rth = 0.26 + rand() * 0.12;
        // the deck is mud plaster, a good deal darker than the wall: at this sun a wall-coloured
        // roof deck blows out to white and the house reads as a slab of paper on a box
        const deck = new THREE.Color(col).multiplyScalar(0.34).getHex();
        roofs.push({ x: s.x, y: y + h + rth * 0.5, z: s.z, w: w * 1.06, h: rth, d: d * 1.06, rot, col: deck });
        const co2 = Math.cos(rot), si2 = Math.sin(rot);
        const rimAt = (ox, oz, ww, dd, yy, hh, cc) => rims.push({ x: s.x + ox * co2 + oz * si2, z: s.z - ox * si2 + oz * co2, y: yy, w: ww, h: hh, d: dd, rot, col: cc });
        // fascia: a darker band hanging off the slab's edge, so the roof has a lip you can see
        // from the street and the overhang casts its own line
        const fc = new THREE.Color(col).multiplyScalar(0.66).getHex();
        const fy = y + h + 0.03, fh = 0.20, fw = 0.11;
        rimAt(0, -d * 0.53, w * 1.06, fw, fy, fh, fc); rimAt(0, d * 0.53, w * 1.06, fw, fy, fh, fc);
        rimAt(-w * 0.53, 0, fw, d * 1.06, fy, fh, fc); rimAt(w * 0.53, 0, fw, d * 1.06, fy, fh, fc);
        // parapet rim, height varied house to house, so the top edge of the street is ragged
        const rt = 0.12 + rand() * 0.16, rr = 0.14;
        const ry = y + h + rth + rt * 0.5;
        const rc = new THREE.Color(col).multiplyScalar(0.42).getHex();
        rimAt(0, -d * 0.53, w * 1.06, rr, ry, rt, rc); rimAt(0, d * 0.53, w * 1.06, rr, ry, rt, rc);
        rimAt(-w * 0.53, 0, rr, d * 1.06, ry, rt, rc); rimAt(w * 0.53, 0, rr, d * 1.06, ry, rt, rc);
        // a stair-head on some roofs: the one thing that reliably breaks a row of level tops
        if (rand() < 0.26) {
          const shH = 0.85 + rand() * 0.55, shW = 1.05 + rand() * 0.5, shD = 0.95 + rand() * 0.4;
          walls.push({ x: s.x + co2 * (w * 0.16) + si2 * (d * 0.10), z: s.z - si2 * (w * 0.16) + co2 * (d * 0.10),
            y: y + h + rth + shH * 0.5, w: shW, h: shH, d: shD, rot,
            col: new THREE.Color(col).multiplyScalar(0.92).getHex() });
        }
      }
      // contact shadow: a soft dark decal on the ground round the footprint. without it the
      // walls meet the ground on a clean line and every house floats.
      contact.push({ x: s.x, y: y + 0.05, z: s.z, w: w + 1.3, d: d + 1.3, rot });
      // eave shadow: a darker band just under the roof edge, so the roof meets the wall with
      // shade under it instead of a clean join. cheap, and it is the line the eye looks for.
      eaves.push({ x: s.x, y: y + h - 0.12, z: s.z, w: w * 1.06, h: 0.26, d: d * 1.06, rot,
                   col: new THREE.Color(col).multiplyScalar(0.44).getHex() });
      // the wall that faces the road, and the openings punched into it
      {
        const fx = Math.cos(rot) * side, fz = -Math.sin(rot) * side;
        const fl = Math.hypot(fx, fz) || 1;
        const nx = fx / fl, nz = fz / fl;               // unit normal, pointing at the street
        const tx = -nz, tz = nx;                        // along the wall
        const halfW = w / 2, face = 0.035;
        const put = (arr, u, yy, uw, uh) => arr.push({
          x: s.x + nx * (halfW + face) + tx * u, y: yy, z: s.z + nz * (halfW + face) + tz * u,
          w: uw, h: uh, rot: Math.atan2(nx, nz)
        });
        put(doors, (rand() - 0.5) * (d * 0.45), y + 1.02, 1.05, 2.05);
        // a veranda over some doors: a slab on two posts, which throws shade on the wall and
        // breaks the flat frontage. this is most of what makes a street read as lived in.
        if (rand() < 0.45) {
          const fpx = s.x + nx * (halfW + 0.9), fpz = s.z + nz * (halfW + 0.9);
          metal.push({ x: fpx, y: y + 2.45, z: fpz, w: 3.0, h: 0.09, d: 2.0, rot: Math.atan2(nx, nz), tilt: -0.06, col: [0x8a4a32, 0x7a5a44, 0x6b4a3a][(rand() * 3) | 0] });
          for (const u of [-1.35, 1.35]) {
            wood.push({ x: fpx + tx * u + nx * 0.85, y: y + 1.2, z: fpz + tz * u + nz * 0.85, w: 0.13, h: 2.4, d: 0.13, rot: Math.atan2(nx, nz), col: 0x5b4227 });
          }
        }
        const nWin = 1 + ((rand() * 3) | 0);
        for (let k = 0; k < nWin; k++) {
          const u = (rand() - 0.5) * (d * 0.8);
          const yy = y + 1.55 + rand() * 0.55;
          put(rand() < 0.35 ? shutters : wins, u, yy, 0.82, 0.92);
          // a projecting sill under each window and a lintel over it: 5 cm of relief is what
          // makes an opening sit in a wall instead of being painted on it
          const sx2 = s.x + nx * (halfW + face + 0.05) + tx * u;
          const sz2 = s.z + nz * (halfW + face + 0.05) + tz * u;
          sills.push({ x: sx2, y: yy - 0.52, z: sz2, w: 1.02, h: 0.07, d: 0.16,
                       rot: Math.atan2(nx, nz), col: new THREE.Color(col).multiplyScalar(0.90).getHex() });
          sills.push({ x: sx2, y: yy + 0.52, z: sz2, w: 0.96, h: 0.06, d: 0.13,
                       rot: Math.atan2(nx, nz), col: new THREE.Color(col).multiplyScalar(0.80).getHex() });
        }
      }
      // side walls: without openings a house seen down the street is a blank box, which is
      // exactly the complaint. one or two small windows per side, set high like a Chadian house.
      {
        const co = Math.cos(rot), si = Math.sin(rot);
        const tx = -si, tz = co;                        // along the wall, i.e. the house's depth axis
        const halfD = d / 2;
        for (const sgn of [-1, 1]) {
          if (rand() > 0.72) continue;
          const nW = 1 + ((rand() * 2) | 0);
          for (let k = 0; k < nW; k++) {
            const u = (rand() - 0.5) * (w * 0.62);
            const wx = s.x + tx * (halfD + 0.035) * sgn + co * u;
            const wz = s.z + tz * (halfD + 0.035) * sgn - si * u;
            (rand() < 0.3 ? shutters : wins).push({ x: wx, y: y + 1.62 + rand() * 0.5, z: wz, w: 0.62, h: 0.72, rot: Math.atan2(tx * sgn, tz * sgn) });
          }
        }
      }
      if (rand() < 0.4) {
        walls.push({ x: s.x, y: y + h + 0.9, z: s.z, w: w * 0.5, h: 1.6, d: d * 0.5, rot, col: pal[1] });
      }
    }
  }


  // ---------------------------------------------------------------- street clutter
  // a Chadian street is full of things: poles with wire, sheet-metal fences, tyres, jerrycans,
  // satellite dishes, tea tables, kiosks. it is the cheapest realism in the whole build and
  // without it the street is a road between boxes.
  const poles = [], wires = [], tyres = [], cans = [], dishes = [], tables = [], stools = [], kiosks = [];
  {
    const nP = Math.max(4, (half * 2 + 1) >> 1);
    for (let side = -1; side <= 1; side += 2) {
      const tops = [];
      for (let k = 0; k < nP; k++) {
        const i = i0 - half + ((k + 0.15 + rand() * 0.7) * (half * 2)) / nP | 0;
        if (i < 2 || i > roadPoints.length - 3) continue;
        const s2 = at(i, side, 8.4 + rand() * 1.6);
        const y = heightAt(s2.x, s2.z);
        const h = 6.2 + rand() * 3.0;
        poles.push({ x: s2.x, y: y + h / 2, z: s2.z, w: 1, h, d: 1, rot: rand() * 6.28, rx: (rand() - 0.5) * 0.12, rz: (rand() - 0.5) * 0.20 });
        tops.push({ x: s2.x, y: y + h - 0.25, z: s2.z });
        // a crossarm and its insulators
        metal.push({ x: s2.x, y: y + h - 0.5, z: s2.z, w: 1.5, h: 0.07, d: 0.07, rot: Math.atan2(s2.p.x - roadPoints[i].x, s2.p.z - roadPoints[i].z), col: 0x5a4632 });
      }
      for (let k = 0; k + 1 < tops.length; k++) {
        const a = tops[k], b = tops[k + 1];
        for (let t = 0; t < 8; t++) {
          const t0 = t / 8, t1 = (t + 1) / 8;
          const sag = (u) => -Math.sin(u * Math.PI) * 0.55;
          wires.push(a.x + (b.x - a.x) * t0, a.y + (b.y - a.y) * t0 + sag(t0), a.z + (b.z - a.z) * t0);
          wires.push(a.x + (b.x - a.x) * t1, a.y + (b.y - a.y) * t1 + sag(t1), a.z + (b.z - a.z) * t1);
        }
      }
    }
    // things on the shoulder, in ones and twos
    for (let n = 0; n < 150; n++) {
      const i = i0 - half + ((rand() * (half * 2)) | 0);
      if (i < 2 || i > roadPoints.length - 3) continue;
      const side = rand() < 0.5 ? -1 : 1;
      const s2 = at(i, side, 6.4 + Math.pow(rand(), 1.4) * 5.0);
      const y = heightAt(s2.x, s2.z);
      const rot = rand() * 6.28;
      const kind = rand();
      if (kind < 0.22) tyres.push({ x: s2.x, y: y + 0.32, z: s2.z, w: 1, h: 1, d: 1, rot, rx: 0.1 * rand(), col: 0x1a1a1c });
      else if (kind < 0.46) cans.push({ x: s2.x, y: y + 0.22, z: s2.z, w: 0.30, h: 0.44, d: 0.20, rot, col: [0x2f5d8a, 0xb8a13a, 0x8a3a2a, 0xcfcfc4][(rand() * 4) | 0] });
      else if (kind < 0.60) dishes.push({ x: s2.x, y: y + 1.5 + rand() * 0.8, z: s2.z, w: 1, h: 1, d: 1, rot, rx: -0.5 - rand() * 0.5, col: 0xc9c6bd });
      else if (kind < 0.74) {
        tables.push({ x: s2.x, y: y + 0.36, z: s2.z, w: 0.72, h: 0.06, d: 0.72, rot, col: 0x8a6a45 });
        for (const [ox, oz] of [[-0.85, 0], [0.85, 0], [0, 0.85], [0, -0.85]]) {
          stools.push({ x: s2.x + ox, y: y + 0.22, z: s2.z + oz, w: 0.26, h: 0.44, d: 0.26, rot, col: 0x6b5233 });
        }
      } else if (kind < 0.86) {
        // a sheet-metal fence panel leaning against nothing in particular
        metal.push({ x: s2.x, y: y + 0.85, z: s2.z, w: 2.6 + rand() * 1.6, h: 1.7, d: 0.05, rot, tilt: (rand() - 0.5) * 0.10, col: [0x7a6a58, 0x6b5a48, 0x8a7050][(rand() * 3) | 0] });
      } else {
        // a kiosk: a small box with an awning, painted a colour that is not mud
        kiosks.push({ x: s2.x, y: y + 0.85, z: s2.z, w: 1.6, h: 1.7, d: 1.3, rot, col: [0x2f6b52, 0x8a3a2a, 0x2f5d8a][(rand() * 3) | 0] });
        metal.push({ x: s2.x, y: y + 1.78, z: s2.z, w: 2.0, h: 0.06, d: 1.7, rot, tilt: 0.08, col: 0x7a6a58 });
      }
    }
  }

  const mkInst = (list, mat, geo) => {
    const inst = new THREE.InstancedMesh(geo || unit, mat, list.length);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), v = new THREE.Vector3(), sc = new THREE.Vector3();
    const c = new THREE.Color();
    const qy = new THREE.Quaternion(), qt = new THREE.Quaternion();
    list.forEach((b, i) => {
      qy.setFromEuler(e.set(0, b.rot || 0, 0));
      qt.setFromEuler(new THREE.Euler(b.rx || 0, 0, b.tilt || 0));
      q.copy(qy).multiply(qt);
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
  // soft contact decal: one instanced plane per house, a blurred dark rectangle that fades out
  if (contact.length) {
    const cc = document.createElement('canvas'); cc.width = cc.height = 128;
    const cg = cc.getContext('2d');
    cg.clearRect(0, 0, 128, 128);
    cg.shadowColor = 'rgba(0,0,0,0.85)'; cg.shadowBlur = 22;
    cg.fillStyle = 'rgba(0,0,0,0.55)';
    cg.fillRect(22, 22, 84, 84);
    cg.shadowBlur = 0; cg.fillStyle = 'rgba(0,0,0,0.35)';
    cg.fillRect(26, 26, 76, 76);
    const ctex = new THREE.CanvasTexture(cc);
    const plane = new THREE.PlaneGeometry(1, 1);
    plane.rotateX(-Math.PI / 2);
    const cmat = new THREE.MeshBasicMaterial({ map: ctex, transparent: true, depthWrite: false, opacity: 0.85 });
    const cinst = new THREE.InstancedMesh(plane, cmat, contact.length);
    const m2 = new THREE.Matrix4(), q2 = new THREE.Quaternion(), v2 = new THREE.Vector3(), s2 = new THREE.Vector3();
    contact.forEach((b, i) => {
      q2.setFromEuler(new THREE.Euler(0, b.rot || 0, 0));
      v2.set(b.x, b.y, b.z); s2.set(b.w, 1, b.d);
      m2.compose(v2, q2, s2);
      cinst.setMatrixAt(i, m2);
    });
    cinst.instanceMatrix.needsUpdate = true;
    cinst.receiveShadow = false; cinst.castShadow = false;
    cinst.renderOrder = 1;
    group.add(cinst);
  }

  // shared geometries, created once for the whole world: per-town geometries give every town a
  // different uuid and stop the merge pass from collapsing them into one draw call
  // the clutter sets
  if (poles.length) {
    const pg = POLE_GEO;
    group.add(mkInst(poles, new THREE.MeshStandardMaterial({ color: 0x6b5236, roughness: 0.95 }), pg));
  }
  if (wires.length) {
    const wg = new THREE.BufferGeometry();
    wg.setAttribute('position', new THREE.Float32BufferAttribute(wires, 3));
    const wl = new THREE.LineSegments(wg, new THREE.LineBasicMaterial({ color: 0x2b2b2b, transparent: true, opacity: 0.75 }));
    wl.name = 'wires';
    group.add(wl);
  }
  if (tyres.length) group.add(mkInst(tyres, new THREE.MeshStandardMaterial({ color: 0x1b1b1d, roughness: 0.95 }), TYRE_GEO));
  if (cans.length) group.add(mkInst(cans, new THREE.MeshStandardMaterial({ roughness: 0.7, metalness: 0.15 })));
  if (dishes.length) group.add(mkInst(dishes, new THREE.MeshStandardMaterial({ color: 0xd0cdc4, roughness: 0.6, metalness: 0.1 }), DISH_GEO));
  if (tables.length) group.add(mkInst(tables, new THREE.MeshStandardMaterial({ color: 0x8a6a45, roughness: 0.9 })));
  if (stools.length) group.add(mkInst(stools, new THREE.MeshStandardMaterial({ color: 0x6b5233, roughness: 0.95 }), STOOL_GEO));
  if (kiosks.length) group.add(mkInst(kiosks, new THREE.MeshStandardMaterial({ roughness: 0.9 })));

  const mud = MATS.mud || {};
  if (mud.map) mud.map.repeat.set(2, 2);
  const wallMat = new THREE.MeshStandardMaterial({
    map: mud.map || MUD_TEX, roughness: 1.0, metalness: 0, envMapIntensity: 0.25,
    color: new THREE.Color(2.60, 2.46, 2.24),
    normalMap: mud.normalMap || null, normalScale: new THREE.Vector2(1.0, 1.0),
    roughnessMap: mud.roughnessMap || null,
  });
  group.add(mkInst(walls, wallMat));
  group.add(mkInst(roofs, new THREE.MeshStandardMaterial({ roughness: 0.9 })));
  if (eaves.length) {
    const ev = mkInst(eaves, new THREE.MeshStandardMaterial({ roughness: 1.0, transparent: true, opacity: 0.55, depthWrite: false }));
    ev.castShadow = false; ev.name = 'eaves';
    group.add(ev);
  }
  if (rims.length) group.add(mkInst(rims, new THREE.MeshStandardMaterial({ map: MUD_TEX, roughness: 0.95 })));
  if (metal.length) {
    const met = MATS.metal || {};
    if (met.map) met.map.repeat.set(3, 3);
    group.add(mkInst(metal, new THREE.MeshStandardMaterial({
      map: met.map || null, roughness: 1.0, metalness: 0.45,
      normalMap: met.normalMap || null, normalScale: new THREE.Vector2(1.0, 1.0),
      roughnessMap: met.roughnessMap || null,
    })));
  }
  if (wood.length) group.add(mkInst(wood, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9 })));
  if (sills.length) group.add(mkInst(sills, new THREE.MeshStandardMaterial({ map: MUD_TEX, roughness: 0.95, envMapIntensity: 0.2 })));
  // openings: flat quads a few centimetres proud of the wall, each one drawn with its frame,
  // glass and mullion, so a facade has doors and windows instead of a bare brick face
  const plane = new THREE.PlaneGeometry(1, 1);
  const mkFace = (list, tex) => {
    if (!list.length) return;
    const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.82, metalness: 0.05 });
    const inst = new THREE.InstancedMesh(plane, mat, list.length);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), v = new THREE.Vector3(), sc = new THREE.Vector3();
    list.forEach((b, i) => {
      e.set(0, b.rot, 0); q.setFromEuler(e);
      v.set(b.x, b.y, b.z); sc.set(b.w, b.h, 1);
      m.compose(v, q, sc); inst.setMatrixAt(i, m);
    });
    inst.instanceMatrix.needsUpdate = true;
    inst.castShadow = false; inst.receiveShadow = true;
    group.add(inst);
  };
  mkFace(wins, WIN_TEX); mkFace(shutters, SHUT_TEX); mkFace(doors, DOOR_TEX);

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
