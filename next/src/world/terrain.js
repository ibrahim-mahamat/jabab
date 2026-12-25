// the ground you see and the ground you drive on are the same buffers. the mesh is built
// once here, and the collider is handed the identical position and index arrays.
import * as THREE from 'three';
import { baseHeight, WORLD, HALF, GRID, latitude } from './ground.js';
import { nearestRoad, ROAD_HALF } from './road.js?v=20261225n';
import { clamp, smoothstep, vnoise, fbm } from './noise.js';
import { MATS } from '../materials.js';

export const CORRIDOR_FLAT = ROAD_HALF + 0.35;  // fully flat out to here - a 1.6 m flat apron
                                                 // beside the tarmac was the pale cream band
export const CORRIDOR_BLEND = 26;               // then it eases back to open ground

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
  // four scales, each doing one job: the 3 km band changes the country, 350 m changes the
  // field, 60 m changes the patch, 12 m changes the ground under the wheels. one scale alone
  // is what reads as a texture.
  const big = fbm(x * 0.00033 + 3.7, z * 0.00033 - 8.1, 3);
  const n = fbm(x * 0.0030, z * 0.0030, 3);
  const mid = fbm(x * 0.016 + 5.7, z * 0.016 - 2.3, 2);
  const fine = vnoise(x * 0.085, z * 0.085);
  const north = new THREE.Color(0.735, 0.615, 0.445);
  const dust = new THREE.Color(0.575, 0.460, 0.315);
  const south = new THREE.Color(0.395, 0.365, 0.245);
  let c;
  if (lat < 0.45) c = north.clone().lerp(dust, smoothstep(0.02, 0.45, lat));
  else c = dust.clone().lerp(south, smoothstep(0.45, 0.95, lat));
  // the big band shifts the hue as well as the value: pale yellow sand, redder dust, grey-green
  // soil. this is what stops the plain reading as one sheet from the camera to the horizon
  c.offsetHSL((big - 0.5) * 0.10, (big - 0.5) * 0.28, 0);
  // fbm sits in a narrow band round 0.5, so each term is gained up before it is used: a raw
  // (n - 0.5) is a few percent and reads as nothing at all
  const k = 0.74 + 1.5 * (big - 0.5) + 1.1 * (n - 0.5) + 0.65 * (mid - 0.5) + 0.30 * (fine - 0.5);
  c.multiplyScalar(k);
  // gravel patches: sparse, soft-edged, and not at one size
  const g = mid * 0.65 + n * 0.35;
  const gravel = new THREE.Color(0.395, 0.368, 0.322);
  c.lerp(gravel, smoothstep(0.52, 0.86, g) * 0.45);
  // water channels: the ground is cut by shallow wadis that hold the darker, damper soil
  const wr = Math.abs(vnoise(x * 0.00085 + 21.3, z * 0.00085 - 4.4) - 0.5);
  const wadi = 1 - smoothstep(0.0, 0.045, wr);
  if (wadi > 0) c.lerp(new THREE.Color(0.30, 0.255, 0.185), wadi * 0.55);
  // wear where vehicles leave the tarmac and where feet cross: darker, dustier bands beside the
  // road, fading out within a few metres
  const dRoad = Math.abs(nearestRoad(x, z).d);
  const wear = (1 - smoothstep(ROAD_HALF + 0.4, ROAD_HALF + 7.5, dRoad)) * smoothstep(ROAD_HALF - 0.2, ROAD_HALF + 0.4, dRoad);
  if (wear > 0) c.lerp(new THREE.Color(0.335, 0.278, 0.205), wear * 0.45);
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
      // the levelled corridor faces the sun square on and renders brighter than the sloped
      // desert past it, which reads as a pale band along the tarmac. take that brightness back
      // out here, where the ground colour is baked, keyed to how flat the ground actually is.
      const cw = 1 - smoothstep(CORRIDOR_FLAT, CORRIDOR_BLEND, nearestRoad(x, z).d);
      if (cw > 0) c.multiplyScalar(1 - 0.14 * cw);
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

  // a grain map on the ground, sampled every 18 metres, so the surface has gravel and dust
  // up close instead of one flat colour from the camera to the horizon
  const gc = document.createElement('canvas'); gc.width = gc.height = 256;
  const gg = gc.getContext('2d');
  gg.fillStyle = '#d8d8d8'; gg.fillRect(0, 0, 256, 256);
  // no big oval pebbles in here: at one tile size they become the repeating dark speckle that
  // gives the whole ground away. two scales of fine grain, low contrast, nothing that reads as
  // an object.
  for (let i = 0; i < 14000; i++) {
    const v = 168 + Math.random() * 80;
    gg.fillStyle = `rgba(${v},${v},${v},${0.03 + Math.random() * 0.09})`;
    const s2 = 1 + Math.random() * 2;
    gg.fillRect(Math.random() * 256, Math.random() * 256, s2, s2);
  }
  for (let i = 0; i < 900; i++) {
    const v = 140 + Math.random() * 70;
    gg.fillStyle = `rgba(${v},${v - 4},${v - 9},${0.05 + Math.random() * 0.10})`;
    gg.fillRect(Math.random() * 256, Math.random() * 256, 1 + Math.random() * 5, 1 + Math.random() * 5);
  }
  const grain = new THREE.CanvasTexture(gc);
  grain.wrapS = grain.wrapT = THREE.RepeatWrapping;
  grain.colorSpace = THREE.SRGBColorSpace;
  grain.anisotropy = 4;

  const uv = new Float32Array(n * n * 2);
  const TILE = 26;
  for (let r = 0; r < n; r++) {
    for (let i = 0; i < n; i++) {
      const o = (r * n + i) * 2;
      uv[o] = (-HALF + i * step) / TILE;
      uv[o + 1] = (-HALF + r * step) / TILE;
    }
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));

  // the sand set: albedo for grain, normal for the surface catching the low sun, roughness so
  // the wet-looking patches and the dry ones do not answer the light the same way. the canvas
  // grain stays as the fine detail on top of it.
  // the ground keeps its own grain as albedo: a photographic sand albedo tiled every 18 m
  // streaks into long bands at a grazing angle and reads as corduroy, not ground. the CC0 sand
  // set goes on the surface response instead, normal and roughness, which is where it belongs.
  const sand = MATS.sand || {};
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true, map: grain, roughness: 1.0, metalness: 0, envMapIntensity: 0.15,
    roughnessMap: sand.roughnessMap || null,
  });

  // a detail layer that survives distance. the grain map tiles every 26 m and is gone by 200 m;
  // this one is sampled at 470 m and 118 m off the same uv, so the plain keeps patches and
  // streaks all the way to the range instead of turning into one sheet of colour.
  {
    const dc = document.createElement('canvas'); dc.width = dc.height = 512;
    const dg = dc.getContext('2d');
    dg.fillStyle = '#b4b4b4'; dg.fillRect(0, 0, 512, 512);
    for (let i = 0; i < 420; i++) {
      const v = 120 + Math.random() * 130;
      dg.fillStyle = `rgba(${v},${v},${v},${0.05 + Math.random() * 0.14})`;
      const rr = 20 + Math.random() * 90;
      dg.beginPath(); dg.arc(Math.random() * 512, Math.random() * 512, rr, 0, 7); dg.fill();
    }
    for (let i = 0; i < 900; i++) {
      const v = 130 + Math.random() * 120;
      dg.fillStyle = `rgba(${v},${v},${v},${0.04 + Math.random() * 0.10})`;
      const w2 = 8 + Math.random() * 70, h2 = 3 + Math.random() * 16;
      dg.save(); dg.translate(Math.random() * 512, Math.random() * 512); dg.rotate(Math.random() * 3.14);
      dg.fillRect(-w2 / 2, -h2 / 2, w2, h2); dg.restore();
    }
    const dtex = new THREE.CanvasTexture(dc);
    dtex.wrapS = dtex.wrapT = THREE.RepeatWrapping;
    dtex.anisotropy = 4;
    mat.onBeforeCompile = (sh) => {
      sh.uniforms.uDetail = { value: dtex };
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform sampler2D uDetail;')
        .replace('#include <map_fragment>', `#include <map_fragment>
          float dA = texture2D(uDetail, vMapUv * 0.055).r;
          float dB = texture2D(uDetail, vMapUv * 0.22 + vec2(0.37, 0.11)).g;
          diffuseColor.rgb *= (0.62 + 0.80 * dA) * (0.74 + 0.46 * dB);`);
    };
    mat.customProgramCacheKey = () => 'groundDetail1';
  }
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.name = 'ground';

  // the collider gets the same arrays the mesh got. not a resampled or smoothed copy.
  const collider = { positions: pos, indices: idx };
  return { mesh, collider, step };
}
