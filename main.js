import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { TRUCK_B64 } from './truckdata.js';
import { TERRAIN, FAR } from './data.js';
import RAPIER from 'rapier';
// the solver is a real one: a dynamic body with raycast wheels against the visible geometry
await RAPIER.init();
window.__tInit = performance.now();

// ============================================================ helpers
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const smoothstep = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };
const setProgress = (p) => { const b = document.getElementById('bar'); if (b) b.style.width = (p * 100).toFixed(0) + '%'; };

function decodeHeights(blob, n) {
  const bin = atob(blob);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const u16 = new Uint16Array(bytes.buffer);
  const out = new Float32Array(n * n);
  for (let i = 0; i < n * n; i++) out[i] = u16[i] / 65535;
  return out;
}
// near field
// open world: the baked height fields were authored over 4 km. the whole world is stretched
// by KS and the near field is resampled to a finer grid, so the corridor carve, the roadside
// and the towns still have detail at 20 km out instead of 4.
const KS = 5;
const N = 384, SIZE = TERRAIN.size * KS, HALF = SIZE / 2;
const hRaw0 = decodeHeights(TERRAIN.heights, TERRAIN.grid);
const hRaw = (() => {
  const n0 = TERRAIN.grid, out = new Float32Array(N * N);
  for (let r = 0; r < N; r++) {
    const fz = r / (N - 1) * (n0 - 1), cz = Math.min(n0 - 2, Math.floor(fz)), tz = fz - cz;
    for (let c = 0; c < N; c++) {
      const fx = c / (N - 1) * (n0 - 1), cx2 = Math.min(n0 - 2, Math.floor(fx)), tx = fx - cx2;
      const a = hRaw0[cz * n0 + cx2], b = hRaw0[cz * n0 + cx2 + 1];
      const cc = hRaw0[(cz + 1) * n0 + cx2], d = hRaw0[(cz + 1) * n0 + cx2 + 1];
      out[r * N + c] = (a * (1 - tx) + b * tx) * (1 - tz) + (cc * (1 - tx) + d * tx) * tz;
    }
  }
  return out;
})();
const heights = new Float32Array(N * N);
for (let i = 0; i < hRaw.length; i++) heights[i] = hRaw[i] * TERRAIN.heightMax;
// far field
const FN = FAR.grid, FSIZE = FAR.size * KS, FHALF = FSIZE / 2;
const fRaw = decodeHeights(FAR.heights, FN);
const fHeights = fRaw.map(v => v * FAR.heightMax);

function sampleGrid(arr, n, size, x, z) {
  const fx = (x + size / 2) / size * (n - 1), fz = (z + size / 2) / size * (n - 1);
  const cx = clamp(Math.floor(fx), 0, n - 2), cz = clamp(Math.floor(fz), 0, n - 2);
  const tx = clamp(fx - cx, 0, 1), tz = clamp(fz - cz, 0, 1);
  const a = arr[cz * n + cx], b = arr[cz * n + cx + 1], c = arr[(cz + 1) * n + cx], d = arr[(cz + 1) * n + cx + 1];
  return (a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + d * tx) * tz;
}
// past the near field the far field takes over, blended, so the ground never ends at an edge
const NEAR_EDGE = HALF * 0.88, EDGE_BLEND = HALF * 0.12;
const terrainH = (x, z) => {
  const m = Math.max(0, Math.min(1, (Math.max(Math.abs(x), Math.abs(z)) - NEAR_EDGE) / EDGE_BLEND));
  const nx = x < -HALF ? -HALF : (x > HALF ? HALF : x), nz = z < -HALF ? -HALF : (z > HALF ? HALF : z);
  const near = sampleGrid(heights, N, SIZE, nx, nz);
  if (m <= 0) return near;
  const far = sampleGrid(fHeights, FN, FSIZE, x, z) - 2.2;
  return near * (1 - m) + far * m;
};

// ============================================================ regional relief
const ROUTE_PTS = [[-330, 1780], [-190, 1190], [-40, 620], [70, 120], [120, -440], [40, -1000], [-110, -1440], [-280, -1800]];
function routeDist2(x, z) {
  let best = 1e9;
  for (let i = 0; i < ROUTE_PTS.length - 1; i++) {
    const ax = ROUTE_PTS[i][0], az = ROUTE_PTS[i][1], bx = ROUTE_PTS[i + 1][0], bz = ROUTE_PTS[i + 1][1];
    const vx = bx - ax, vz = bz - az;
    const t = clamp(((x - ax) * vx + (z - az) * vz) / (vx * vx + vz * vz), 0, 1);
    const dx = x - (ax + vx * t), dz = z - (az + vz * t);
    const d = dx * dx + dz * dz;
    if (d < best) best = d;
  }
  return Math.sqrt(best);
}
const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const bandW = (x, lo, hi, f) => sstep(lo - f, lo, x) * (1 - sstep(hi, hi + f, x));

const REGION_FEATS = (() => {
  let sd = 771223;
  const rnd = () => { sd = (sd * 1664525 + 1013904223) % 4294967296; return sd / 4294967296; };
  const out = [];
  // ---- Tibesti: the massif the road runs into. Modelled on Trou au Natron:
  // a flat-topped stratified rim wall, split by the pass the track climbs through,
  // with the dark cone standing off it and lava mounds on the plain.
  const MX = -140, MZ = 985;              // road position where the wall crosses
  const WX = 0.966, WZ = 0.259;           // wall direction (across the road)
  const wallSpec = [
    [-560, 250, 100], [-380, 215, 118], [-212, 180, 112],
    [212, 186, 108], [378, 220, 122], [560, 246, 104]
  ];
  for (let i = 0; i < wallSpec.length; i++) {
    const off = wallSpec[i][0];
    out.push({
      x: MX + WX * off, z: MZ + WZ * off + (i % 2 ? 42 : -30),
      r: wallSpec[i][1] * 1.25, h: wallSpec[i][2] * 0.72, k: 3.4, type: 'mesa', rot: 0.6 + i * 0.4
    });
  }
  // a second rim behind it, so the massif reads deep instead of as one flat wall
  for (let i = 0; i < 4; i++) {
    const off = i < 2 ? -300 - i * 230 : 300 + (i - 2) * 230;
    out.push({ x: MX + WX * off - 60, z: MZ + WZ * off + 240, r: 200 + (i % 2) * 70, h: 128 + (i % 3) * 30, k: 4.6, type: 'mesa', rot: 0.3 * i });
  }
  // the dark cone (Toussidé) off the east flank, and a lesser one west
  out.push({ x: MX + 585, z: MZ + 235, r: 620, h: 168, k: 1.45, type: 'cone', crater: true });
  out.push({ x: MX - 720, z: MZ + 330, r: 460, h: 124, k: 1.60, type: 'cone', crater: false });
  // lava mounds and small cones scattered over the plain either side of the pass
  for (let i = 0; i < 16; i++) {
    const x = MX + (rnd() - 0.5) * 1600, z = MZ - 160 + rnd() * 700;
    const r = 38 + rnd() * 95, h = 14 + rnd() * 52;
    if (routeDist2(x, z) < r + 55) continue;
    out.push({ x, z, r, h, k: 2.6 + rnd() * 1.4, type: 'cone', crater: rnd() < 0.35 });
  }
  for (let i = 0; i < 16; i++) {
    const x = (rnd() - 0.5) * 3800, z = 140 + rnd() * 480;
    const r = 170 + rnd() * 330, h = 38 + rnd() * 85;
    if (routeDist2(x, z) < r + 80) continue;
    out.push({ x, z, r, h, k: 5.0, type: 'mesa', rot: rnd() * 3.14 });
  }
  for (let i = 0; i < 26; i++) {
    const x = (rnd() - 0.5) * 3900, z = 120 + rnd() * 520;
    const r = 18 + rnd() * 34, h = 26 + rnd() * 55;
    if (routeDist2(x, z) < r + 40) continue;
    out.push({ x, z, r, h, k: 3.4, type: 'tower' });
  }
  for (let i = 0; i < 26; i++) {
    const x = (rnd() - 0.5) * 3800, z = -900 - rnd() * 950;
    const r = 180 + rnd() * 380, h = 6 + rnd() * 16;
    if (routeDist2(x, z) < r + 60) continue;
    out.push({ x, z, r, h, k: 1.6, type: 'swell' });
  }
  out.forEach(f => { f.x *= KS; f.z *= KS; f.r *= KS; });
  return out;
})();

function addRelief(arr, n, size, farScale, maskFn) {
  const half = size / 2;
  const step = size / (n - 1);
  for (let cz = 0; cz < n; cz++) {
    const z = -half + cz * step;
    for (let cx = 0; cx < n; cx++) {
      const x = -half + cx * step;
      let add = 0;
      for (let fi = 0; fi < REGION_FEATS.length; fi++) {
        const f = REGION_FEATS[fi];
        const dx = x - f.x, dz = z - f.z;
        const rr = f.r * farScale;
        if (Math.abs(dx) > rr * 2.2 || Math.abs(dz) > rr * 2.2) continue;
        const d = Math.sqrt(dx * dx + dz * dz) / rr;
        if (d > 1.9) continue;
        if (f.type === 'mesa') {
          const sm = 1 - sstep(0.55, 0.92, d);
          // the road threads a pass through the rim instead of skirting it
          add += f.h * sm * (0.75 + 0.25 * Math.sin(dx * 0.02 + f.rot)) * sstep(95, 250, routeDist2(x, z));
        } else if (f.type === 'tower') {
          add += f.h * Math.exp(-Math.pow(d * f.k, 2));
        } else if (f.type === 'swell') {
          const rt = f.rot || 0;
          const u = (dx * Math.cos(rt) + dz * Math.sin(rt)) / rr;
          const v = (-dx * Math.sin(rt) + dz * Math.cos(rt)) / rr;
          const ridge = Math.exp(-Math.pow(u * 0.80, 2)) * Math.exp(-Math.pow(v * 2.15, 2));
          const wob = 0.80 + 0.16 * Math.sin(u * 6.4 + rt * 3.1) + 0.10 * Math.sin(v * 10.7 - rt);
          const skirt = 1 - 0.35 * Math.exp(-Math.pow(v * 6.0, 2)) * Math.exp(-Math.pow(u * 1.6, 2));
          add += f.h * ridge * wob * skirt * (1 - 0.80 * bandW(z, -980, -40, 150));
        } else {
          const ang = Math.atan2(dz, dx);
          const lobes = 1 + 0.17 * Math.sin(ang * 3 + (f.rot || 0) * 2.1)
                          + 0.10 * Math.sin(ang * 7 - (f.rot || 0))
                          + 0.06 * Math.sin(ang * 13 + 1.7);
          let prof = f.h * Math.exp(-Math.pow(d * f.k, 2)) * lobes;
          // break the facets: two octaves of low-frequency roughness on the flanks
          prof *= 1 + 0.055 * Math.sin(x * 0.031 + z * 0.017) + 0.032 * Math.sin(x * 0.012 - z * 0.043);
          add += prof;
          if (f.crater && d < 0.26) add -= f.h * 0.42 * (1 - d / 0.26) * lobes;
        }
      }
      if (z > 620 * KS) {
        const lava = Math.sin(x * 0.014 + z * 0.011) * Math.sin(z * 0.019 - x * 0.007);
        add += Math.max(0, lava) * 9.0 * sstep(620 * KS, 900 * KS, z);
      }
      if (maskFn) add *= maskFn(x, z);
      if (add !== 0) arr[cz * n + cx] += add;
    }
  }
}
addRelief(heights, N, SIZE, 1.0, (x, z) => (1 - 0.94 * bandW(z, -140 * KS, 2600 * KS, 340 * KS)) * (1 - 0.99 * bandW(z, -4200 * KS, -60 * KS, 200 * KS)));
addRelief(fHeights, FN, FSIZE, 1.9, (x, z) => (1 - 0.94 * bandW(z, -140 * KS, 2600 * KS, 340 * KS)) * (1 - 0.99 * bandW(z, -4200 * KS, -60 * KS, 200 * KS)));

// dunes, wadis and broad gravel swells over the whole map. without this the desert is a dead
// flat plane to the horizon and the road looks like a carpet laid on sand.
{
  const half = SIZE / 2, cell = SIZE / (N - 1);
  const swell = (x, z) => {
    let v = 0, a = 0.5, f = 1;
    for (let o = 0; o < 4; o++) {
      v += a * Math.sin(x * f * 0.0017 + Math.cos(z * f * 0.0012 + o) * 2.2) * Math.cos(z * f * 0.0014 - o * 1.7);
      a *= 0.52; f *= 2.09;
    }
    return v;
  };
  for (let r = 0; r < N; r++) {
    const z = -half + r * cell;
    for (let c = 0; c < N; c++) {
      const x = -half + c * cell;
      // long dunes, crests running roughly east-west, and shallow wadi cuts between the swells
      const dune = Math.sin(x * 0.0021 + Math.sin(z * 0.0016) * 1.9) * Math.exp(-Math.pow(Math.sin(z * 0.0030), 2) * 0.7);
      const wadi = -Math.max(0, Math.sin(z * 0.00085 + x * 0.00042) - 0.52) * 11.0;
      // sand ridges at 150-350 m, the scale that reads from the cab
      const ridge = Math.sin(x * 0.019 + z * 0.006 + Math.sin(z * 0.011) * 1.6) * 0.6
                  + Math.sin(x * 0.008 - z * 0.014 + 1.3) * 0.4;
      heights[r * N + c] += dune * 2.8 + swell(x, z) * 7.2 + wadi + ridge * 3.4;
    }
  }
}

function regionAt(z) {
  const basalt = sstep(700 * KS, 940 * KS, z);
  const sand = bandW(z, 40 * KS, 640 * KS, 230 * KS) * (1 - basalt);
  const south = 1 - sstep(-1080 * KS, -820 * KS, z);
  return [basalt, sand, south];
}


// ============================================================ renderer
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.92;
renderer.setClearColor(0xe8d3b6, 1);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
document.getElementById('app').appendChild(renderer.domElement);
const maxAniso = renderer.capabilities.getMaxAnisotropy();

const scene = new THREE.Scene();
window.__scene = scene;
const camera = new THREE.PerspectiveCamera(58, innerWidth / innerHeight, 0.5, 160000);
window.__cam = camera;

// ============================================================ sun + sky
// a 19.5 degree sun is late afternoon: the frontages shade the whole street and Chad reads as
// dusk. Chad is 8 to 23 north, so the sun is high most of the day. 58 degrees lights the street
// and the disc in the sky is now the light that is actually doing the lighting.
const SUN_EL = 58 * Math.PI / 180, SUN_AZ = 205 * Math.PI / 180;
const sunDir = new THREE.Vector3(
  Math.cos(SUN_EL) * Math.sin(SUN_AZ), Math.sin(SUN_EL), -Math.cos(SUN_EL) * Math.cos(SUN_AZ)
).normalize();

const LITE = new URLSearchParams(location.search).has('lite');
const CAPMODE = new URLSearchParams(location.search).has('cap');
const skyUniforms = {
  uSun: { value: sunDir },
  uZenith: { value: new THREE.Color(0x2c6bb0) },
  uHorizon: { value: new THREE.Color(0xd8d2c2) },
  uGround: { value: new THREE.Color(0xc2a37a) },
  uTime: { value: 0 },
  uNoCloud: { value: 0 }
};
const skyMat = new THREE.ShaderMaterial({
  side: THREE.BackSide, depthWrite: false, fog: false, uniforms: skyUniforms,
  vertexShader: `varying vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
  fragmentShader: `
  varying vec3 vDir; uniform vec3 uSun, uZenith, uHorizon, uGround; uniform float uTime; uniform float uNoCloud;
  float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7))) * 43758.5453); }
  float vn(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
    return mix(mix(hash(i),hash(i+vec2(1,0)),f.x), mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x), f.y); }
  float fbm(vec2 p){ float v=0.0,a=0.5; for(int i=0;i<6;i++){ v+=a*vn(p); p*=2.07; a*=0.5; } return v; }
  void main(){
    vec3 d = normalize(vDir);
    float up = d.y;
    vec3 col = mix(uHorizon, uZenith, pow(clamp(up,0.0,1.0), 0.42));
    col = mix(col, uGround, smoothstep(0.02, -0.10, up));
    float sd = max(dot(d, uSun), 0.0);
    col += vec3(1.0,0.58,0.26) * pow(sd, 22.0) * 0.13;
    col += vec3(1.0,0.76,0.48) * pow(sd, 260.0) * 0.10;
    col += vec3(1.0,0.90,0.74) * smoothstep(0.99990, 0.99997, sd) * 0.85;
    col += vec3(1.0,0.80,0.55) * pow(sd, 3000.0) * 0.5;
    vec2 cp = d.xz / max(up, 0.22) * 0.42 + vec2(uTime * 0.0035, uTime * 0.0012);
    float c = mix(fbm(cp * 1.35), 0.35, uNoCloud);
    c = smoothstep(0.58, 0.9, c) * smoothstep(0.10, 0.34, up);
    vec3 cloudCol = mix(vec3(0.99,0.90,0.80), vec3(1.0,0.74,0.52), pow(sd, 1.6));
    col = mix(col, cloudCol, c * 0.5);
    float haze = exp(-abs(up) * 11.0);
    col = mix(col, vec3(0.90,0.88,0.84), haze * 0.10);
    gl_FragColor = vec4(col, 1.0);
  }`
});
const sky = new THREE.Mesh(new THREE.SphereGeometry(60000, 40, 24), skyMat);
sky.frustumCulled = false;
scene.add(sky);
if (new URLSearchParams(location.search).has('nosky')) sky.visible = false;

scene.fog = new THREE.FogExp2(0xcdb58f, 0.00009);

const sun = new THREE.DirectionalLight(0xffd0a0, 4.20);
sun.castShadow = true;
const SM = CAPMODE ? 1024 : 4096;
sun.shadow.mapSize.set(SM, SM);
sun.shadow.camera.near = 1;
sun.shadow.camera.far = 360;
const SH = 118;
Object.assign(sun.shadow.camera, { left: -SH, right: SH, top: SH, bottom: -SH });
sun.shadow.bias = -0.0014;
sun.shadow.normalBias = 0.022;
sun.shadow.camera.updateProjectionMatrix();
scene.add(sun, sun.target);
scene.add(new THREE.HemisphereLight(0xd8c49a, 0xa4713c, 1.02));
scene.add(new THREE.AmbientLight(0xb98a52, 0.52));
// sky fill from the shaded side: keeps shadows dark brown instead of black, which is what
// made a flush street still read as a trench
scene.add(new THREE.AmbientLight(0x9fb4cc, 0.12));

{
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  envScene.add(new THREE.Mesh(new THREE.SphereGeometry(100, 32, 16), skyMat.clone()));
  scene.environment = pmrem.fromScene(envScene, 0, 0.1, 200).texture;
  pmrem.dispose();
}

// ============================================================ road
const roadCurve = new THREE.CatmullRomCurve3([
  new THREE.Vector3(-330, 0, 1780),
  new THREE.Vector3(-190, 0, 1190),
  new THREE.Vector3(-40, 0, 620),
  new THREE.Vector3(70, 0, 120),
  new THREE.Vector3(120, 0, -440),
  new THREE.Vector3(40, 0, -1000),
  new THREE.Vector3(-110, 0, -1440),
  new THREE.Vector3(-280, 0, -1800)
], false, 'catmullrom', 0.5);
roadCurve.points.forEach(pt => { pt.x *= KS; pt.z *= KS; });
const RP = 1400;
const roadSamples = [];
{
  const pts = [];
  for (let i = 0; i < RP; i++) {
    const p = roadCurve.getPoint(i / (RP - 1));
    pts.push({ x: p.x, z: p.z, y: 0 });
  }
  const raw = pts.map(p => terrainH(p.x, p.z));
  for (let i = 0; i < pts.length; i++) {
    let sum = 0, n = 0;
    for (let k = -11; k <= 11; k++) { const j = i + k; if (j >= 0 && j < raw.length) { sum += raw[j]; n++; } }
    pts[i].y = sum / n;
  }
  roadSamples.push(...pts);
  // surface model: alternating stretches of sand/dirt track (0) and worn tarmac (1)
  {
    const SEG = 130;
    const allTar = new URLSearchParams(location.search).has('tarmac');
    const allDirt = new URLSearchParams(location.search).has('dirtonly');
    for (let i = 0; i < roadSamples.length; i++) {
      const z = roadSamples[i].z;
      // his rule: town to town it is all tarmac, except the north, which is desert and mountains
      // and stays a dirt track. no alternation, and no band thresholds written in the old
      // 4 km coordinates (those were the reason the capital's highway came out unsurfaced).
      const frac = i / roadSamples.length;
      const north = frac < 0.30;
      let tar = north ? 0 : 1;
      if (allTar) tar = 1;
      else if (allDirt) tar = 0;
      roadSamples[i].surf = tar;
    }
  }
}

// the ground never humps through the road: stamp the smoothed road profile into the height
// field along the corridor, full width inside 12 m, blended out to 26 m. without this a dune
// between the camera and the truck hid the truck, and the truck itself sank into the sand.
{
  const half = SIZE / 2, cell = SIZE / (N - 1);
  const R = Math.ceil(34 / cell);
  for (let i = 0; i < roadSamples.length; i++) {
    const rs = roadSamples[i];
    const cx = Math.round((rs.x + half) / cell), cz = Math.round((rs.z + half) / cell);
    for (let ix = cx - R; ix <= cx + R; ix++) {
      if (ix < 0 || ix >= N) continue;
      const wx = ix * cell - half;
      for (let iz = cz - R; iz <= cz + R; iz++) {
        if (iz < 0 || iz >= N) continue;
        const wz = iz * cell - half;
        const d = Math.hypot(wx - rs.x, wz - rs.z);
        if (d > 34) continue;
        const t = d <= 13 ? 1 : 1 - (d - 13) / 21;
        const k = iz * N + ix;
        heights[k] = heights[k] * (1 - t) + rs.y * t;
      }
    }
  }
}
function roadDistance(x, z) {
  let best = 1e12, bi = 0;
  for (let i = 0; i < roadSamples.length; i += 2) {
    const dx = x - roadSamples[i].x, dz = z - roadSamples[i].z;
    const d = dx * dx + dz * dz;
    if (d < best) { best = d; bi = i; }
  }
  return { d: Math.sqrt(best), i: bi };
}

// THE DRIVING SURFACE. the visible ground carries dunes, ridges and wadi cuts. the truck must
// never sink into them, so the surface it rides is a separate, heavily smoothed field: the same
// country at the scale of a few hundred metres, with the detail removed. relief is decoration
// around the wheels, not something they can fall into.
const SN = 48;
const smoothH = new Float32Array(SN * SN);
{
  const half = SIZE / 2, cell = SIZE / (SN - 1);
  for (let r = 0; r < SN; r++) {
    const z = -half + r * cell;
    for (let c = 0; c < SN; c++) {
      const x = -half + c * cell;
      let sum = 0, wsum = 0;
      for (let dz = -2; dz <= 2; dz++) {
        for (let dx = -2; dx <= 2; dx++) {
          const w = 1 / (1 + Math.abs(dx) + Math.abs(dz));
          sum += terrainH(x + dx * 210, z + dz * 210) * w;
          wsum += w;
        }
      }
      smoothH[r * SN + c] = sum / wsum;
    }
  }
}

// the truck has to ride the road surface, not the ground grid: the grid is 52 m cells and it
// interpolates across the carved corridor, so sampling it alone put the wheels under the tarmac
// on the crown and on the diagonal crossings. near the centreline the road profile wins.
function groundY(x, z) {
  const g = sampleGrid(smoothH, SN, SIZE, x, z);
  const rd = roadDistance(x, z);
  if (rd.d > 11) return g;
  const ry = roadSamples[rd.i].y;
  const t = rd.d < 3.5 ? 1 : 1 - (rd.d - 3.5) / 7.5;
  return g * (1 - t) + ry * t;
}

// ============================================================ detail textures
function makeNoise(size) {
  const out = new Float32Array(size * size);
  const octaves = [[4, 0.5], [8, 0.28], [16, 0.15], [48, 0.09], [128, 0.05]];
  for (const [freq, amp] of octaves) {
    const g = new Float32Array((freq + 1) * (freq + 1));
    for (let i = 0; i < g.length; i++) g[i] = Math.random();
    for (let y = 0; y < size; y++) {
      const fy = y / size * freq, iy = Math.floor(fy), ty = fy - iy;
      const sy = ty * ty * (3 - 2 * ty);
      for (let x = 0; x < size; x++) {
        const fx = x / size * freq, ix = Math.floor(fx), tx = fx - ix;
        const sx = tx * tx * (3 - 2 * tx);
        const a = g[iy * (freq + 1) + ix], b = g[iy * (freq + 1) + ix + 1];
        const c = g[(iy + 1) * (freq + 1) + ix], d = g[(iy + 1) * (freq + 1) + ix + 1];
        const v = (a * (1 - sx) + b * sx) * (1 - sy) + (c * (1 - sx) + d * sx) * sy;
        out[y * size + x] += v * amp;
      }
    }
  }
  let mn = 1e9, mx = -1e9;
  for (const v of out) { if (v < mn) mn = v; if (v > mx) mx = v; }
  for (let i = 0; i < out.length; i++) out[i] = (out[i] - mn) / (mx - mn);
  return out;
}
function makeDetailPack(size = 512) {
  const n1 = makeNoise(size), n2 = makeNoise(size), n3 = makeNoise(size);
  const cv = document.createElement('canvas'); cv.width = cv.height = size;
  const ctx = cv.getContext('2d');
  const img = ctx.createImageData(size, size);
  for (let i = 0; i < size * size; i++) {
    img.data[i * 4] = n1[i] * 255;
    img.data[i * 4 + 1] = n2[i] * 255;
    img.data[i * 4 + 2] = n3[i] * 255;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.anisotropy = maxAniso;
  // normal map from n3
  const ncv = document.createElement('canvas'); ncv.width = ncv.height = size;
  const nctx = ncv.getContext('2d');
  const nimg = nctx.createImageData(size, size);
  const str = 2.2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const xl = n3[y * size + ((x - 1 + size) % size)], xr = n3[y * size + ((x + 1) % size)];
      const yu = n3[((y - 1 + size) % size) * size + x], yd = n3[((y + 1) % size) * size + x];
      let nx = (xl - xr) * str, ny = (yu - yd) * str, nz = 1;
      const l = Math.hypot(nx, ny, nz);
      nimg.data[i * 4] = (nx / l * 0.5 + 0.5) * 255;
      nimg.data[i * 4 + 1] = (ny / l * 0.5 + 0.5) * 255;
      nimg.data[i * 4 + 2] = (nz / l * 0.5 + 0.5) * 255;
      nimg.data[i * 4 + 3] = 255;
    }
  }
  nctx.putImageData(nimg, 0, 0);
  const ntex = new THREE.CanvasTexture(ncv);
  ntex.wrapS = ntex.wrapT = THREE.RepeatWrapping;
  ntex.anisotropy = maxAniso;
  return { detail: tex, normal: ntex };
}
setProgress(0.18);
const detailPack = makeDetailPack(512);
const sandTex = (() => {
  const t = new THREE.TextureLoader().load('./mat/sand_diff_1k.jpg');
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = maxAniso;
  return t;
})();

// ============================================================ Ennedi canyon
// Not a wall: a row of separate sandstone towers and buttresses either side of
// the track, sky visible in the gaps, hard vertical jointing on the faces,
// strata stepping at several heights, dark varnish streaks off the rims.
function canyonWalls() {
  const Z_HI = 660 * KS, Z_LO = 110 * KS;
  const idx = [];
  for (let i = 0; i < roadSamples.length; i++) {
    const z = roadSamples[i].z;
    if (z <= Z_HI && z >= Z_LO) idx.push(i);
  }
  if (idx.length < 30) return;
  const rows = idx.length;
  const cx = [], cz = [];
  for (let r = 0; r < rows; r++) {
    let sx = 0, sz = 0, w = 0;
    for (let k = -8; k <= 8; k++) {
      const j = idx[Math.min(rows - 1, Math.max(0, r + k))];
      const ww = 1 - Math.abs(k) / 9;
      sx += roadSamples[j].x * ww; sz += roadSamples[j].z * ww; w += ww;
    }
    cx.push(sx / w); cz.push(sz / w);
  }
  // arc length and per-row frame
  const U = [0], NX = [], NZ = [];
  for (let r = 0; r < rows; r++) {
    const rp = Math.max(0, r - 1), rn = Math.min(rows - 1, r + 1);
    let tx = cx[rn] - cx[rp], tz = cz[rn] - cz[rp];
    const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
    NX.push(tz); NZ.push(-tx);
    if (r > 0) U.push(U[r - 1] + Math.hypot(cx[r] - cx[r - 1], cz[r] - cz[r - 1]));
  }
  const totalU = U[rows - 1];
  const rowAt = (u) => {
    let lo = 0, hi = rows - 1;
    while (lo < hi - 1) { const m = (lo + hi) >> 1; if (U[m] <= u) lo = m; else hi = m; }
    return lo;
  };
  const rnd2 = (a, b) => { const v = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return v - Math.floor(v); };
  // ledge profile, resampled finer so noise displacement can break the silhouette
  const LV0 = [0, 0.02, 0.05, 0.10, 0.16, 0.23, 0.30, 0.38, 0.46, 0.55, 0.64, 0.73, 0.82, 0.90, 0.96, 1.0];
  const TA0 = [22, 17, 12, 6.5, 2.4, 4.6, 1.4, 3.8, 0.8, 3.2, 0.2, 2.6, 0.4, 2.0, 1.0, 0];
  const LV = [], TAL = [];
  for (let i = 0; i < LV0.length - 1; i++) {
    for (let k = 0; k < 2; k++) {
      const t = k / 2;
      LV.push(LV0[i] + (LV0[i + 1] - LV0[i]) * t);
      TAL.push(TA0[i] + (TA0[i + 1] - TA0[i]) * t);
    }
  }
  LV.push(1.0); TAL.push(0);
  const fbm2 = (a, b) => {
    let v = 0, amp = 0.5, fa = 1, fb = 1;
    for (let i = 0; i < 4; i++) {
      v += amp * Math.sin(a * fa * 1.7 + i * 2.3) * Math.cos(b * fb * 1.3 - i * 1.7);
      amp *= 0.55; fa *= 2.1; fb *= 1.9;
    }
    return v;
  };
  const NL = LV.length;
  const pos = [], aU = [], aV = [], ind = [];
  let vbase = 0;
  for (const side of [-1, 1]) {
    let u0 = 0, seg = 0;
    while (u0 < totalU - 12) {
      const r1 = rnd2(seg, side * 3.1), r2 = rnd2(seg * 2.7 + 5.0, side * 1.7);
      const r3 = rnd2(seg * 4.3 + 11.0, side * 5.3);
      // a butte, not a wall: short blocks with wide open ground between them
      const segLen = 13 + r1 * 21;
      const gapLen = 45 + r2 * 155;
      const uA = u0, uB = Math.min(totalU, u0 + segLen);
      u0 = uB + gapLen; seg++;
      if (uB - uA < 10) continue;
      const rA = rowAt(uA), rB = rowAt(uB);
      if (rB - rA < 2) continue;
      const dBase = 62 + 250 * r3 * r3;      // 62 m to 310 m off the track
      const depth = 13 + r2 * 19;
      const Htop = 22 + r1 * 46;
      const start = vbase;
      const nRows = rB - rA + 1;
      for (let rr = 0; rr < nRows; rr++) {
        const r = rA + rr;
        const t = rr / (nRows - 1);
        // the tower tapers and leans a little, and its top steps down at the ends
        const taper = 1.0 - 0.10 * Math.sin(t * 3.1416);
        const endFall = Math.min(1, Math.min(t, 1 - t) * 5.0);
        const H = Htop * taper * (0.74 + 0.26 * endFall);
        const nx = NX[r] * side, nz = NZ[r] * side;
        const d = dBase + 2.2 * Math.sin(U[r] * 0.21);
        const fx = cx[r] + nx * d, fz = cz[r] + nz * d;
        const by = terrainH(fx, fz) - 2.0;
        const seed = r3 * 37.0;
        // a few towers lean, and their tops are broken off
        const lean = (r3 - 0.42) * 26.0;
        const rimCut = 0.5 + 0.5 * fbm2(U[r] * 0.19 + seed * 5.3, 1.7);
        for (let j = 0; j < NL; j++) {
          const lvj = LV[j];
          const hy = by + H * lvj * (1.0 - 0.30 * rimCut * Math.pow(lvj, 4.0));
          const mush = r3 < 0.34 ? (0.42 + 0.80 * sstep(0.16, 0.70, lvj)) : 1.0;
          let off = d - TAL[j] * mush * (0.6 + 0.4 * Math.sin(U[r] * 0.13 + j * 1.7));
          off -= lean * lvj * lvj;
          // erode the face: several octaves, different scale per tower
          off += 2.6 * fbm2(U[r] * 0.085 + seed, hy * 0.115 + seed * 0.7);
          off += 1.1 * fbm2(U[r] * 0.31 + seed * 2.1, hy * 0.42);
          const yj = 1.6 * fbm2(U[r] * 0.12 + seed * 1.7, hy * 0.06 + 3.1);
          pos.push(cx[r] + nx * off, hy + yj, cz[r] + nz * off);
          aU.push(U[r]); aV.push(LV[j]);
        }
        vbase += NL;
      }
      // front faces
      for (let rr = 0; rr < nRows - 1; rr++) {
        for (let j = 0; j < NL - 1; j++) {
          const a = start + rr * NL + j, b = a + 1, c = a + NL, e = c + 1;
          if (side > 0) ind.push(a, c, b, b, c, e); else ind.push(a, b, c, b, e, c);
        }
      }
      // side caps at both ends, so the gaps show rock thickness, not paper
      for (const rr of [0, nRows - 1]) {
        const r = rA + rr;
        const nx = NX[r] * side, nz = NZ[r] * side;
        const t = rr === 0 ? 0 : 1;
        const endFall = Math.min(1, Math.min(t, 1 - t) * 5.0);
        const H = Htop * (1.0 - 0.10 * Math.sin(t * 3.1416)) * (0.74 + 0.26 * endFall);
        const d = dBase + 2.2 * Math.sin(U[r] * 0.21);
        const fx = cx[r] + nx * d, fz = cz[r] + nz * d;
        const by = terrainH(fx, fz) - 2.0;
        const bStart = vbase;
        const leanC = (r3 - 0.42) * 26.0;
        const rimCutC = 0.5 + 0.5 * fbm2(U[r] * 0.19 + r3 * 196.1, 1.7);
        for (let j = 0; j < NL; j++) {
          const lvj = LV[j];
          const hyc = by + H * lvj * (1.0 - 0.30 * rimCutC * Math.pow(lvj, 4.0));
          const off = d - TAL[j] * (0.6 + 0.4 * Math.sin(U[r] * 0.13 + j * 1.7)) - leanC * lvj * lvj;
          pos.push(cx[r] + nx * off, hyc, cz[r] + nz * off);
          aU.push(U[r] + 3.0); aV.push(lvj);
          pos.push(cx[r] + nx * (off + depth), by + (hyc - by) * 0.94, cz[r] + nz * (off + depth));
          aU.push(U[r] + 3.0); aV.push(lvj);
        }
        vbase += NL * 2;
        for (let j = 0; j < NL - 1; j++) {
          const a = bStart + j * 2, b = a + 1, c = a + 2, e = a + 3;
          if (rr === 0) ind.push(a, b, c, b, e, c); else ind.push(a, c, b, b, c, e);
        }
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('aU', new THREE.Float32BufferAttribute(aU, 1));
  geo.setAttribute('aV', new THREE.Float32BufferAttribute(aV, 1));
  geo.setIndex(ind);
  geo.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.96, metalness: 0.0, side: THREE.DoubleSide, flatShading: true });
  const ld = (u) => { const t = new THREE.TextureLoader().load(u); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = maxAniso; return t; };
  const ldL = (u) => { const t = new THREE.TextureLoader().load(u); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = maxAniso; return t; };
  const rockD = ld('./mat/rock_diff_1k.jpg');
  const rockAO = ldL('./mat/rock_ao_1k.jpg');
  const rockR = ldL('./mat/rock_rough_1k.jpg');
  const rockN = ldL('./mat/rock_nor_gl_1k.jpg');
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uDetail = { value: detailPack.detail };
    sh.uniforms.uRockD = { value: rockD };
    sh.uniforms.uRockAO = { value: rockAO };
    sh.uniforms.uRockR = { value: rockR };
    sh.uniforms.uRockN = { value: rockN };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;\nvarying vec2 vUV2;\nvarying vec3 vWN;\nattribute float aU;\nattribute float aV;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvWPos = (modelMatrix * vec4(transformed,1.0)).xyz;\nvUV2 = vec2(aU, aV);\nvWN = normalize(mat3(modelMatrix) * objectNormal);');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;\nvarying vec2 vUV2;\nvarying vec3 vWN;\nuniform sampler2D uDetail;\nuniform sampler2D uRockD;\nuniform sampler2D uRockAO;\nuniform sampler2D uRockR;\nuniform sampler2D uRockN;')
      .replace('#include <map_fragment>', `
        float wy = vWPos.y;
        // triplanar sandstone: no stretching up a vertical face
        vec3 bw = pow(abs(vWN), vec3(5.0));
        bw /= (bw.x + bw.y + bw.z + 1e-5);
        const float SC = 0.052;
        vec3 rX = texture2D(uRockD, vWPos.zy * SC).rgb;
        vec3 rY = texture2D(uRockD, vWPos.xz * SC).rgb;
        vec3 rZ = texture2D(uRockD, vWPos.xy * SC).rgb;
        vec3 rock = rX * bw.x + rY * bw.y + rZ * bw.z;
        float aX = texture2D(uRockAO, vWPos.zy * SC).r;
        float aY = texture2D(uRockAO, vWPos.xz * SC).r;
        float aZ = texture2D(uRockAO, vWPos.xy * SC).r;
        float ao = aX * bw.x + aY * bw.y + aZ * bw.z;
        // a second, larger read of the same beds breaks the tiling
        vec3 rX2 = texture2D(uRockD, vWPos.zy * SC * 0.31 + vec2(0.37, 0.11)).rgb;
        vec3 rZ2 = texture2D(uRockD, vWPos.xy * SC * 0.31 + vec2(0.37, 0.11)).rgb;
        rock = mix(rock, rX2 * bw.x + rZ2 * bw.z + rock * bw.y, 0.34);
        vec3 c = rock * vec3(1.02, 0.96, 0.92);
        c *= mix(0.55, 1.06, ao);
        // desert varnish: long dark streaks off the rim
        float st = texture2D(uDetail, vec2(vUV2.x * 0.085, wy * 0.004)).r;
        float streak = smoothstep(0.52, 0.66, st) * smoothstep(0.10, 0.55, vUV2.y);
        c = mix(c, vec3(0.075, 0.052, 0.042), streak * 0.80);
        // sand apron at the foot
        c = mix(vec3(0.520, 0.410, 0.300), c, smoothstep(0.0, 0.06, vUV2.y));
        c *= mix(0.84, 1.0, smoothstep(0.0, 0.13, vUV2.y));
        diffuseColor.rgb *= c;
        diffuseColor.rgb = min(diffuseColor.rgb, vec3(0.72, 0.60, 0.46));
        {
          float g0 = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
          diffuseColor.rgb = mix(vec3(g0 * 1.06, g0 * 0.97, g0 * 0.82), diffuseColor.rgb, 0.38);
        }
        totalEmissiveRadiance += c * 0.13;
      `)
      .replace('#include <normal_fragment_maps>', `
        #include <normal_fragment_maps>
        {
          vec3 bwN = pow(abs(vWN), vec3(5.0));
          bwN /= (bwN.x + bwN.y + bwN.z + 1e-5);
          const float SCN = 0.052;
          vec3 nX = texture2D(uRockN, vWPos.zy * SCN).xyz * 2.0 - 1.0;
          vec3 nY = texture2D(uRockN, vWPos.xz * SCN).xyz * 2.0 - 1.0;
          vec3 nZ = texture2D(uRockN, vWPos.xy * SCN).xyz * 2.0 - 1.0;
          vec3 wX = vec3(nX.z, nX.y, nX.x);
          vec3 wY = vec3(nY.x, nY.z, nY.y);
          vec3 wZ = vec3(nZ.x, nZ.y, nZ.z);
          vec3 wn2 = normalize(wX * bwN.x + wY * bwN.y + wZ * bwN.z);
          vec3 wnV = normalize((viewMatrix * vec4(wn2, 0.0)).xyz);
          normal = normalize(normal + wnV * 0.65);
        }
      `);
  };
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'canyonWalls';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  scene.add(mesh);
}
canyonWalls();
setProgress(0.35);

// ============================================================ terrain
function buildTerrainGrid(gridN, size, hArr, colorSrc, roadFlatten, detailScale, opts) {
  opts = opts || {};
  const SANDK = opts.rock ? '0.0' : '1.0';
  const rockLine = opts.rock ? 'base = mix(base, vec3(0.40, 0.29, 0.21) * (0.75 + 0.5 * luma), 0.78); base *= vec3(0.94, 0.80, 0.66); base = mix(base, vec3(0.58, 0.50, 0.42), 0.30);' : '';
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(gridN * gridN * 3);
  const uv = new Float32Array(gridN * gridN * 2);
  const rd = new Float32Array(gridN * gridN);
  const reg = new Float32Array(gridN * gridN * 3);
  for (let r = 0; r < gridN; r++) {
    for (let c = 0; c < gridN; c++) {
      const i = r * gridN + c;
      const x = -size / 2 + (c / (gridN - 1)) * size;
      const z = -size / 2 + (r / (gridN - 1)) * size;
      let y = sampleGrid(hArr, gridN, size, x, z);
      let dist = 99;
      if (roadFlatten) {
        const nr = roadDistance(x, z);
        dist = nr.d;
        if (nr.d < 18) {
          const w = Math.pow(1 - Math.min(1, nr.d / 18), 1.7);
          y = y * (1 - w) + (roadSamples[nr.i].y - 0.04) * w;
        }
      }
      pos[i * 3] = x; pos[i * 3 + 1] = y; pos[i * 3 + 2] = z;
      uv[i * 2] = c / (gridN - 1); uv[i * 2 + 1] = 1 - r / (gridN - 1);
      rd[i] = Math.min(dist, 40);
      const rw = regionAt(z);
      reg[i * 3] = rw[0]; reg[i * 3 + 1] = rw[1]; reg[i * 3 + 2] = rw[2];
    }
  }
  const idx = new Uint32Array((gridN - 1) * (gridN - 1) * 6);
  let k = 0;
  for (let r = 0; r < gridN - 1; r++) {
    for (let c = 0; c < gridN - 1; c++) {
      const a = r * gridN + c, b = a + 1, d = a + gridN, e = d + 1;
      idx[k++] = a; idx[k++] = d; idx[k++] = b;
      idx[k++] = b; idx[k++] = d; idx[k++] = e;
    }
  }
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setAttribute('aRoad', new THREE.BufferAttribute(rd, 1));
  geo.setAttribute('aReg', new THREE.BufferAttribute(reg, 3));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeVertexNormals();

  const dirt = new THREE.TextureLoader().load('./dirt.jpg');
  dirt.wrapS = dirt.wrapT = THREE.RepeatWrapping;
  dirt.colorSpace = THREE.SRGBColorSpace;
  dirt.anisotropy = maxAniso;
  const tex = new THREE.TextureLoader().load(colorSrc);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAniso;
  const nrm = detailPack.normal.clone();
  nrm.needsUpdate = true;
  nrm.repeat.set(detailScale, detailScale);
  nrm.wrapS = nrm.wrapT = THREE.RepeatWrapping;

  const mat = new THREE.MeshStandardMaterial({
    map: tex, roughness: 0.96, metalness: 0.0,
    normalMap: nrm, normalScale: new THREE.Vector2(0.85, 0.85)
  });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uDetail = { value: detailPack.detail };
    shader.uniforms.uDirt = { value: dirt };
    shader.uniforms.uSand = { value: sandTex };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;\nattribute float aRoad;\nvarying float vRoad;\nattribute vec3 aReg;\nvarying vec3 vReg;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvWPos = (modelMatrix * vec4(transformed,1.0)).xyz;\nvRoad = aRoad;\nvReg = aReg;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vWPos; varying float vRoad; varying vec3 vReg; uniform sampler2D uDetail; uniform sampler2D uDirt; uniform sampler2D uSand;`)
      .replace('#include <map_fragment>', `
        vec3 base = texture2D(map, vMapUv).rgb;
        // latitude bands over kilometres, not at a line: pale sand in the north, clay Sahel
        // through the middle, darker and greener soil in the south
        float latN = smoothstep(1500.0, 5600.0, vWPos.z);
        float latS = smoothstep(-1500.0, -5600.0, vWPos.z);
        base *= mix(vec3(1.0), vec3(1.12, 1.05, 0.90), latN);
        base *= mix(vec3(1.0), vec3(0.90, 0.97, 0.90), latS);
        vec3 alt = texture2D(map, vec2(vMapUv.x * 0.37 + 0.21, vMapUv.y * 1.63 + 0.43)).rgb;
        base = mix(base, alt, 0.38);
        base = mix(vec3(dot(base, vec3(0.299,0.587,0.114))) * vec3(1.10, 1.00, 0.86), base, 0.30);
        float sandM = clamp(vReg.y, 0.0, 1.0) * ${SANDK};
        vec3 d1 = texture2D(uDirt, vWPos.xz * 0.155).rgb;
        vec3 d2 = texture2D(uDirt, vWPos.xz * 0.052 + vec2(0.37, 0.11)).rgb;
        vec3 photo = mix(d1, d2, 0.45) * vec3(1.06, 1.0, 0.90);
        float nearW = smoothstep(150.0, 26.0, length(vViewPosition));
        base = mix(base, photo * mix(0.92, 1.12, texture2D(uDetail, vWPos.xz * 0.0055).r), nearW * 0.42);
        float crust = smoothstep(0.46, 0.74, texture2D(uDetail, vWPos.xz * 0.0090 + vec2(0.21, 0.63)).r);
        float damp = smoothstep(0.55, 0.30, texture2D(uDetail, vWPos.xz * 0.0075 + vec2(0.71, 0.19)).g);
        float luma = dot(base, vec3(0.299, 0.587, 0.114));
        base = vec3(0.41, 0.30, 0.21) * (0.42 + 0.62 * luma);
        // the band has to be laid down AFTER the palette collapse above, or the single brown
        // hue it writes overwrites it and the whole 18 000 m drive reads as one colour.
        {
          vec3 northSoil = vec3(0.640, 0.530, 0.370);
          vec3 southSoil = vec3(0.315, 0.295, 0.185);
          vec3 bandC = mix(vec3(0.470, 0.330, 0.215), northSoil, latN);
          bandC = mix(bandC, southSoil, latS);
          base = mix(base, bandC * (0.55 + 0.85 * luma), 0.72);
        }
        {
          float rw = clamp(vReg.x + sandM + vReg.z, 0.0, 1.0);
          vec3 regC = vec3(0.0);
          float wt = 0.0;
          if (vReg.x > 0.001) { regC += vec3(0.235, 0.212, 0.196) * vReg.x; wt += vReg.x; }
          if (sandM > 0.001) { regC += vec3(0.575, 0.462, 0.342) * sandM; wt += sandM; }
          if (vReg.z > 0.001) { regC += vec3(0.33, 0.32, 0.20) * vReg.z; wt += vReg.z; }
          if (wt > 0.001) base = mix(base, (regC / wt) * (0.55 + 0.85 * luma), rw * 0.92);
          if (vReg.x > 0.001) base = mix(base, vec3(0.245, 0.222, 0.205) * (0.80 + 0.40 * luma), vReg.x * 0.55);
        }
        base = mix(base, vec3(0.40, 0.32, 0.24), smoothstep(0.35, 0.75, texture2D(uDetail, vWPos.xz * 0.016 + vec2(0.55, 0.29)).r) * 0.26);
        // canyon floor: real sand material, warm, not a flat tint
        if (sandM > 0.001) {
          vec3 s1 = texture2D(uSand, vWPos.xz * 0.075).rgb;
          vec3 s2 = texture2D(uSand, vWPos.xz * 0.021 + vec2(0.41, 0.63)).rgb;
          vec3 sandCol = mix(s1, s2, 0.45) * vec3(0.98, 0.855, 0.70);
          sandCol *= 0.94 + 0.10 * texture2D(uDetail, vWPos.xz * 0.004).r;
          base = mix(base, sandCol, clamp(sandM * 1.45, 0.0, 1.0));
          base.b *= 0.95;
        }
        float crustK = 1.0 - sandM * 0.92;
        base = mix(base, vec3(0.50, 0.45, 0.39), crust * 0.20 * crustK);
        base = mix(base, base * vec3(1.04, 1.00, 0.94), crust * 0.30 * crustK);
        base = mix(base, base * vec3(0.78, 0.72, 0.68), damp * 0.60);
        vec3 fadeC = mix(vec3(0.56, 0.44, 0.30), vec3(0.72, 0.57, 0.38), sandM);
        fadeC = mix(fadeC, vec3(0.70, 0.585, 0.42), latN * 0.85);
        fadeC = mix(fadeC, vec3(0.45, 0.37, 0.25), smoothstep(0.10, 0.55, latS) * 0.85);
        fadeC = mix(fadeC, vec3(0.40, 0.39, 0.26), smoothstep(0.45, 0.95, latS) * 0.85);
        base = mix(base, fadeC, smoothstep(85.0, 360.0, length(vViewPosition)) * mix(0.34, 0.46, sandM));
        float dA = texture2D(uDetail, vWPos.xz * 0.0055).r;
        float dB = texture2D(uDetail, vWPos.xz * 0.031).g;
        float dC = texture2D(uDetail, vWPos.xz * 0.22).b;
        float dR = texture2D(uDetail, vec2(vWPos.z, -vWPos.x) * 0.061).r;
        float dR2 = texture2D(uDetail, vec2(vWPos.x, -vWPos.z) * 0.017 + vec2(0.29, 0.77)).g;
        base *= mix(0.93, 1.07, dR);
        base *= mix(0.95, 1.05, dR2);
        base *= mix(0.90, 1.10, dA);
        base *= mix(0.93, 1.07, dB);
        base *= mix(0.86, 1.15, dC);
        float sp = smoothstep(0.62, 0.95, texture2D(uDetail, vWPos.xz * 0.75).r);
        base *= mix(1.0, 0.72, sp * smoothstep(60.0, 8.0, length(vViewPosition)));
        float cr = abs(texture2D(uDetail, vWPos.xz * 0.048 + vec2(0.13, 0.71)).b - 0.5);
        base *= mix(0.86, 1.03, smoothstep(0.0, 0.055, cr));
        float cr2 = abs(texture2D(uDetail, vWPos.xz * 0.115 + vec2(0.44, 0.07)).b - 0.5);
        float cr3 = abs(texture2D(uDetail, vWPos.xz * 0.055 + vec2(0.62, 0.41)).b - 0.5);
        float crackMask = mix(mix(1.0, 0.58, crust), 1.0, smoothstep(0.0, 0.026, cr2));
        crackMask *= mix(mix(1.0, 0.72, crust), 1.0, smoothstep(0.0, 0.018, cr3));
        base *= crackMask;
        vec3 wn = normalize(cross(dFdx(vWPos), dFdy(vWPos)));
        float slope = 1.0 - clamp(abs(wn.y), 0.0, 1.0);
        vec3 slopeC = mix(vec3(0.32, 0.27, 0.22), vec3(0.150, 0.140, 0.132), vReg.x);
        base = mix(base, slopeC, smoothstep(0.22, 0.60, slope) * 0.85);
        if (vReg.x > 0.001) {
          // stratified rim rock: horizontal beds on the steep faces
          float strat = 0.5 + 0.5 * sin(vWPos.y * 0.52 + 3.2 * texture2D(uDetail, vWPos.xz * 0.0034).r);
          base *= mix(1.0, mix(0.70, 1.14, strat), vReg.x * smoothstep(0.22, 0.55, slope));
          // black gravel and lava rubble crust over the plain
          float grav = texture2D(uDetail, vWPos.xz * 0.85).r;
          float grav2 = texture2D(uDetail, vWPos.xz * 0.115).g;
          base *= mix(1.0, mix(0.66, 1.20, grav), vReg.x * 0.55);
          base = mix(base, vec3(0.285, 0.255, 0.235), vReg.x * smoothstep(0.58, 0.86, grav2) * 0.30);
          base = mix(base, vec3(0.40, 0.375, 0.345), vReg.x * crust * 0.24);
        }
        float dustW = smoothstep(18.0, 4.0, vRoad);
        base = mix(base, base * vec3(0.94, 0.92, 0.92), dustW * 0.30);
        base = mix(base, base * vec3(1.04, 1.00, 0.96), smoothstep(0.86, 1.0, texture2D(uDetail, vWPos.xz * 0.09).g) * dustW * 0.25);
        ${rockLine}
        // rockLine above writes one red-brown over the whole surface at 78 per cent. both
        // ground meshes are built with rock:true, so that line is what was flattening the
        // latitude band even after it was applied. the band goes back on top of it here.
        {
          vec3 band2 = mix(vec3(0.470, 0.330, 0.215), vec3(0.640, 0.530, 0.370), latN);
          // a warm dust stage between the desert and the green, so the drive does not jump
          // straight from bleached sand into savannah
          band2 = mix(band2, vec3(0.430, 0.345, 0.228), smoothstep(0.10, 0.55, latS));
          band2 = mix(band2, vec3(0.315, 0.295, 0.185), smoothstep(0.45, 0.95, latS));
          base = mix(base, band2 * (0.55 + 0.85 * luma), 0.66);
        }
        diffuseColor.rgb *= base;
        totalEmissiveRadiance += base * clamp(sandM, 0.0, 1.0) * 0.20;
      `)
      .replace('#include <roughnessmap_fragment>', `
        float roughnessFactor = roughness;
        roughnessFactor *= mix(0.94, 1.0, texture2D(uDetail, vWPos.xz * 0.06).g);
        roughnessFactor *= mix(1.0, 0.72, smoothstep(16.0, 4.0, vRoad));
        roughnessFactor *= mix(1.0, 0.86, crust * 0.0);
      `);
  };
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  return mesh;
}
// flat pads under every town so nothing floats and the ground reads level
const TOWN_FRACS = [0.030, 0.160, 0.355, 0.620, 0.720, 0.865, 0.985];
const TOWN_CENTERS = TOWN_FRACS.map(f => {
  const i = Math.max(1, Math.min(roadSamples.length - 2, Math.round(f * (roadSamples.length - 1))));
  return { x: roadSamples[i].x, z: roadSamples[i].z };
});
{
  const step = SIZE / (N - 1);
  const R = 135, F = 85;
  for (const t of TOWN_CENTERS) {
    const padH = sampleGrid(heights, N, SIZE, t.x, t.z);
    const r0 = Math.max(0, Math.floor((t.z - R - F + HALF) / step));
    const r1 = Math.min(N - 1, Math.ceil((t.z + R + F + HALF) / step));
    const c0 = Math.max(0, Math.floor((t.x - R - F + HALF) / step));
    const c1 = Math.min(N - 1, Math.ceil((t.x + R + F + HALF) / step));
    for (let cz = r0; cz <= r1; cz++) {
      const z = -HALF + cz * step;
      for (let cx = c0; cx <= c1; cx++) {
        const x = -HALF + cx * step;
        const d = Math.hypot(x - t.x, z - t.z);
        if (d > R + F) continue;
        const w = 1 - sstep(R, R + F, d);
        const i2 = cz * N + cx;
        heights[i2] += (padH - heights[i2]) * w;
      }
    }
  }
}
const ground = buildTerrainGrid(N, SIZE, heights, './ground_near.jpg', true, 420);
if (new URLSearchParams(location.search).has('noground')) ground.visible = false;
if (new URLSearchParams(location.search).has('noground')) ground.visible = false;
if (new URLSearchParams(location.search).has('notowers')) scene.traverse(o => { if (o.name === 'canyonWalls') o.visible = false; });
ground.material.color.setRGB(1.16, 1.08, 1.00);
scene.add(ground);
const catcherGeo = new THREE.PlaneGeometry(32, 32, 16, 16);
const shadowCatcher = new THREE.Mesh(
  catcherGeo,
  new THREE.ShadowMaterial({ opacity: 0.44, depthWrite: false, transparent: true })
);
shadowCatcher.rotation.x = -Math.PI / 2;
shadowCatcher.receiveShadow = true;
shadowCatcher.renderOrder = 2;
// the contact catcher is a 32 m plane draped over the terrain. once the ground rolls, its flat
// triangles lift off the surface and it paints a hard-edged dark sheet across the frame. the
// ground already receives shadows, so it is no longer added to the scene.
shadowCatcher.visible = false;

const farGround = buildTerrainGrid(FN, FSIZE, fHeights, './ground_far.jpg', false, 1200, { rock: true });

// ============================================================ physics
// The truck is a rigid body in a real solver. The ground it collides with is the ground he
// sees: every collider below is built from the very same vertex and index buffers as the
// visible meshes, so there is no second surface that can disagree with the first, and being
// under the ground is not a state the simulation can reach.
const physWorld = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
physWorld.integrationParameters.numSolverIterations = 8;
{
  // build a collider from a visible mesh buffer. keepFn, when given, drops triangles: the far
  // ground covers the whole world including the near field, and a second surface lying over the
  // first is exactly the disagreement this rewrite exists to remove, so only the part of the far
  // mesh beyond the near field becomes collision geometry.
  const addTri = (geo, keepFn) => {
    if (!geo || !geo.index) return 0;
    const pa = geo.attributes.position.array;
    const verts = pa instanceof Float32Array ? pa : new Float32Array(pa);
    const ia = geo.index.array;
    let inds;
    if (keepFn) {
      const keep = [];
      for (let i = 0; i < ia.length; i += 3) {
        const a0 = ia[i] * 3, b0 = ia[i + 1] * 3, c0 = ia[i + 2] * 3;
        const cx = (verts[a0] + verts[b0] + verts[c0]) / 3, cz = (verts[a0 + 2] + verts[b0 + 2] + verts[c0 + 2]) / 3;
        if (keepFn(cx, cz)) { keep.push(ia[i], ia[i + 1], ia[i + 2]); }
      }
      inds = new Uint32Array(keep);
    } else {
      inds = ia instanceof Uint32Array ? ia : new Uint32Array(ia);
    }
    if (!inds.length) return 0;
    const rb = physWorld.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    physWorld.createCollider(RAPIER.ColliderDesc.trimesh(verts, inds).setFriction(0.95).setRestitution(0), rb);
    return inds.length / 3;
  };
  const __t0 = performance.now();
  const __g = addTri(ground.geometry);
  const __t1 = performance.now();
  const __f = addTri(farGround.geometry, (cx, cz) => Math.abs(cx) > HALF - 80 || Math.abs(cz) > HALF - 80);
  const __t2 = performance.now();
  window.__physTris = { ground: __g, far: __f, road: 0 };
  window.__physMs = { ground: Math.round(__t1 - __t0), far: Math.round(__t2 - __t1), init: Math.round(__t0 - (window.__tInit || __t0)) };
  window.__addTriCollider = addTri;
}

const WHEEL_R = 0.385, SUS_REST = 0.34, CONN_Y = -0.30;
const WHEEL_X = 0.80, WHEEL_ZF = 1.50, WHEEL_ZR = -1.55;
let chassis = null, veh = null, __pbx = 0, __pbz = 0;
const __qTmp = new THREE.Quaternion(), __vTmp = new THREE.Vector3(), __vTmp2 = new THREE.Vector3();
// the surface under a point, from the solver itself. off the road the visible ground is a
// coarse triangle mesh and the analytic field can sit a metre or more below it, so a truck
// seated on the analytic height spawns inside the ground and falls through it.
function surfaceAt(x, z) {
  const from = groundY(x, z) + 40;
  const ray = new RAPIER.Ray({ x, y: from, z }, { x: 0, y: -1, z: 0 });
  const hit = physWorld.castRay(ray, 120, true, undefined, undefined, undefined, chassis || undefined);
  return hit ? from - hit.timeOfImpact : groundY(x, z);
}
function makeVehicle(x, z, hd) {
  const y = surfaceAt(x, z) + 1.10;
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), hd);
  const rb = physWorld.createRigidBody(RAPIER.RigidBodyDesc.dynamic()
    .setTranslation(x, y, z).setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
    .setLinearDamping(0.02).setAngularDamping(0.5).setCcdEnabled(true));
  // the mass hangs below the body origin: a Hilux is heavy at the chassis rails, and a high
  // centre of mass rolled it over the first time he turned hard at speed
  physWorld.createCollider(RAPIER.ColliderDesc.cuboid(0.92, 0.34, 2.45).setTranslation(0, -0.22, 0).setDensity(300).setFriction(0.35), rb);
  const v = physWorld.createVehicleController(rb);
  const pts = [[-WHEEL_X, CONN_Y, WHEEL_ZF], [WHEEL_X, CONN_Y, WHEEL_ZF], [-WHEEL_X, CONN_Y, WHEEL_ZR], [WHEEL_X, CONN_Y, WHEEL_ZR]];
  for (const w of pts) v.addWheel({ x: w[0], y: w[1], z: w[2] }, { x: 0, y: -1, z: 0 }, { x: -1, y: 0, z: 0 }, SUS_REST, WHEEL_R);
  for (let i = 0; i < 4; i++) {
    v.setWheelSuspensionStiffness(i, i >= 2 ? 340 : 190);   // the rear carries the load and the drive
    v.setWheelSuspensionCompression(i, 0.92);
    v.setWheelSuspensionRelaxation(i, 0.95);
    v.setWheelMaxSuspensionTravel(i, 0.30);
    v.setWheelSuspensionRestLength(i, SUS_REST);
    v.setWheelFrictionSlip(i, 2.2);
    v.setWheelSideFrictionStiffness(i, 1.0);
    v.setWheelRadius(i, WHEEL_R);
  }
  chassis = rb; veh = v;
  return rb;
}
function placeBody(x, z, hd) {
  if (!chassis) { makeVehicle(x, z, hd); return; }
  const y = surfaceAt(x, z) + 1.10;
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), hd);
  chassis.setTranslation({ x, y, z }, true);
  chassis.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
  chassis.setLinvel({ x: 0, y: 0, z: 0 }, true);
  chassis.setAngvel({ x: 0, y: 0, z: 0 }, true);
  __pbx = x; __pbz = z;
}
window.__place = (x, z, hd) => {
  state.x = x; state.z = z;
  if (hd !== undefined && hd !== null) state.heading = hd;
  state.speed = 0;
  placeBody(x, z, state.heading);
  truck.position.set(x, groundY(x, z), z);
  return { x, z, hd: state.heading };
};
window.__groundY = (x, z) => +groundY(x, z).toFixed(3);
// the surface the solver would put a wheel on at this point, with the truck's own body excluded
window.__physProbe = (x, z) => {
  const ray = new RAPIER.Ray({ x, y: groundY(x, z) + 40, z }, { x: 0, y: -1, z: 0 });
  const hit = physWorld.castRay(ray, 120, true, undefined, undefined, undefined, chassis || undefined);
  return hit ? +(ray.origin.y - hit.timeOfImpact).toFixed(3) : null;
};

farGround.material.color.setRGB(0.70, 0.55, 0.45);
farGround.position.y = -2.2;
if (new URLSearchParams(location.search).has('nofar')) farGround.visible = false;
farGround.receiveShadow = false;
scene.add(farGround);
setProgress(0.55);

// ============================================================ road surface
function makeRoadTexture() {
  const w = 256, h = 1024, cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const g = cv.getContext('2d');
  g.fillStyle = '#4b453d'; g.fillRect(0, 0, w, h);
  const img = g.getImageData(0, 0, w, h), d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (Math.random() - 0.5) * 40;
    d[i] += n; d[i + 1] += n * 0.95; d[i + 2] += n * 0.85;
  }
  g.putImageData(img, 0, 0);
  // the wheel tracks are swept clean and dark; the loose sand lives at the edge and the verge
  for (const cx of [w * 0.33, w * 0.67]) {
    const grad = g.createLinearGradient(cx - 34, 0, cx + 34, 0);
    grad.addColorStop(0, 'rgba(48,43,37,0)');
    grad.addColorStop(0.5, 'rgba(30,27,23,0.62)');
    grad.addColorStop(1, 'rgba(48,43,37,0)');
    g.fillStyle = grad; g.fillRect(cx - 34, 0, 68, h);
  }
  for (let i = 0; i < 240; i++) {
    const y = Math.random() * h, side = Math.random() > 0.5 ? 1 : 0;
    const x0 = side ? w * (0.86 + Math.random() * 0.14) : Math.random() * w * 0.14;
    const gr = g.createLinearGradient(x0, y, x0 + (side ? -60 : 60), y + 20);
    gr.addColorStop(0, 'rgba(160,134,108,0.18)');
    gr.addColorStop(1, 'rgba(164,138,112,0)');
    g.fillStyle = gr;
    g.beginPath(); g.ellipse(x0, y, 60 + Math.random() * 70, 4 + Math.random() * 9, 0.02, 0, 7); g.fill();
  }
  const cg = g.createLinearGradient(0, 0, w, 0);
  // the drift has to fade into the surface over a wide band: drawn as a hard strip it reads as
  // a light wedge lying on the road, with a straight edge he would name in the first second
  cg.addColorStop(0, 'rgba(178,152,116,0.50)');
  cg.addColorStop(0.07, 'rgba(166,140,108,0.30)');
  cg.addColorStop(0.16, 'rgba(140,118,92,0.14)');
  cg.addColorStop(0.30, 'rgba(96,80,62,0.05)');
  cg.addColorStop(0.5, 'rgba(70,62,52,0.04)');
  cg.addColorStop(0.70, 'rgba(96,80,62,0.05)');
  cg.addColorStop(0.84, 'rgba(140,118,92,0.14)');
  cg.addColorStop(0.93, 'rgba(166,140,108,0.30)');
  cg.addColorStop(1, 'rgba(178,152,116,0.50)');
  g.fillStyle = cg; g.fillRect(0, 0, w, h);
  for (let i = 0; i < 900; i++) {
    const x = Math.random() * w, y = Math.random() * h, r = Math.random() * 1.1 + 0.25;
    g.fillStyle = Math.random() > 0.45 ? 'rgba(148,126,102,0.16)' : 'rgba(56,44,34,0.24)';
    g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
  }
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = maxAniso;
  return t;
}
{
  const halfW = 2.95;
  const ACROSS = 7;
  const verts = [], uvs = [], idx = [], surfs = [];
  const edgeNoise = (i, k) => {
    const a = Math.sin(i * 0.31 + k * 2.1) * 0.5 + Math.sin(i * 0.09 + k * 0.7) * 0.5;
    const b = Math.sin(i * 0.83 + k * 5.3) * 0.35;
    return a * 0.7 + b;
  };
  for (let i = 0; i < roadSamples.length; i++) {
    const s = roadSamples[i];
    const a = roadSamples[Math.max(0, i - 1)], b = roadSamples[Math.min(roadSamples.length - 1, i + 1)];
    const tx = b.x - a.x, tz = b.z - a.z, len = Math.hypot(tx, tz) || 1;
    const nx = -tz / len, nz = tx / len;
    const w = halfW + Math.sin(i * 0.27) * 0.25 + Math.sin(i * 0.09) * 0.35;
    for (let k = 0; k < ACROSS; k++) {
      const t = k / (ACROSS - 1);
      const lat = (t - 0.5) * 2;                        // -1 .. 1 across the track
      const al = Math.abs(lat);
      const ragged = al > 0.62 ? edgeNoise(i, k) * 0.30 * (al - 0.62) / 0.38 : 0;
      const ww = w * (1 + ragged);
      const crown = (1 - lat * lat) * 0.085 - Math.pow(al, 5) * 0.10;
      verts.push(s.x + nx * ww * lat, s.y + 0.06 + crown, s.z + nz * ww * lat);
      uvs.push(t, i / 5.5);
      surfs.push(s.surf || 0);
    }
    if (i < roadSamples.length - 1) {
      const base = i * ACROSS;
      for (let k = 0; k < ACROSS - 1; k++) {
        const p0 = base + k, p1 = p0 + 1, p2 = p0 + ACROSS, p3 = p2 + 1;
        idx.push(p0, p1, p2, p1, p3, p2);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setAttribute('aSurf', new THREE.Float32BufferAttribute(surfs, 1));
  g.setIndex(idx);
  g.computeVertexNormals();
  window.__roadGeo = g;   // the physics collider is built from this exact buffer
  // the ribbon is built after the physics world, so its collider is added here
  if (window.__addTriCollider) window.__physTris.road = window.__addTriCollider(g);
  const nrm = detailPack.normal.clone();
  nrm.needsUpdate = true;
  nrm.repeat.set(6, 220);
  const dirtRoad = new THREE.TextureLoader().load('./dirt.jpg');
  dirtRoad.wrapS = dirtRoad.wrapT = THREE.RepeatWrapping;
  dirtRoad.colorSpace = THREE.SRGBColorSpace;
  dirtRoad.anisotropy = maxAniso;
  dirtRoad.repeat.set(2.0, 130);
  function makeTarmacTexture() {
    const w = 256, h = 1024, cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const g = cv.getContext('2d');
    // weathered Chadian tarmac, not fresh blacktop. #151517 read as a black object at a
    // glancing angle up close: at midday, dust-ground asphalt is a mid grey-brown, and the
    // aggregate has to be visible or the road has no surface at all near the camera.
    g.fillStyle = '#34343a'; g.fillRect(0, 0, w, h);
    const img = g.getImageData(0, 0, w, h), d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const n = (Math.random() - 0.5) * 20;
      d[i] += n; d[i + 1] += n; d[i + 2] += n * 0.94;
    }
    g.putImageData(img, 0, 0);
    // broad mottling: sun-bleached patches and damp-looking darker ones, so the surface has
    // some scale to it between the camera and the horizon
    for (let i = 0; i < 26; i++) {
      const bw = 40 + Math.random() * 140, bh = 60 + Math.random() * 320;
      const bx = Math.random() * (w - bw), by = Math.random() * (h - bh);
      const gr2 = g.createRadialGradient(bx + bw / 2, by + bh / 2, 4, bx + bw / 2, by + bh / 2, Math.max(bw, bh) * 0.6);
      const dark = Math.random() < 0.5;
      gr2.addColorStop(0, dark ? 'rgba(34,34,40,0.30)' : 'rgba(126,120,112,0.16)');
      gr2.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = gr2; g.fillRect(bx, by, bw, bh);
    }
    // aggregate: the chips are what the eye reads at two metres
    for (let i = 0; i < 2600; i++) {
      const px = Math.random() * w, py = Math.random() * h, pr = 0.5 + Math.random() * 1.5;
      const v = 96 + Math.random() * 86;
      g.fillStyle = 'rgba(' + (v | 0) + ',' + ((v * 0.98) | 0) + ',' + ((v * 0.94) | 0) + ',' + (0.30 + Math.random() * 0.4) + ')';
      g.beginPath(); g.arc(px, py, pr, 0, 7); g.fill();
    }
    for (const cx of [w * 0.30, w * 0.70]) {
      const grad = g.createLinearGradient(cx - 34, 0, cx + 34, 0);
      grad.addColorStop(0, 'rgba(58,58,60,0)');
      grad.addColorStop(0.5, 'rgba(58,58,60,0.45)');
      grad.addColorStop(1, 'rgba(58,58,60,0)');
      g.fillStyle = grad; g.fillRect(cx - 34, 0, 68, h);
    }
    for (let i = 0; i < 16; i++) {
      const pw = 30 + Math.random() * 90, ph = 30 + Math.random() * 150;
      const px = Math.random() * (w - pw), py = Math.random() * (h - ph);
      g.fillStyle = 'rgba(7,7,8,' + (0.45 + Math.random() * 0.3) + ')';
      g.fillRect(px, py, pw, ph);
      g.strokeStyle = 'rgba(44,44,46,0.45)'; g.lineWidth = 2; g.strokeRect(px, py, pw, ph);
    }
    for (let i = 0; i < 60; i++) {
      let x = Math.random() * w, y = Math.random() * h;
      g.strokeStyle = 'rgba(4,4,5,0.8)'; g.lineWidth = 1 + Math.random();
      g.beginPath(); g.moveTo(x, y);
      for (let k = 0; k < 6; k++) { x += (Math.random() - 0.5) * 26; y += Math.random() * 30; g.lineTo(x, y); }
      g.stroke();
    }
    for (let i = 0; i < 90; i++) {
      const side = Math.random() > 0.5;
      const x0 = side ? w * (0.93 + Math.random() * 0.07) : Math.random() * w * 0.07;
      const y = Math.random() * h;
      const gr = g.createLinearGradient(x0, y, x0 + (side ? -70 : 70), y + 26);
      gr.addColorStop(0, 'rgba(168,142,104,0.30)');
      gr.addColorStop(1, 'rgba(196,168,126,0)');
      g.fillStyle = gr;
      g.beginPath(); g.ellipse(x0, y, 40 + Math.random() * 40, 5 + Math.random() * 10, 0.03, 0, 7); g.fill();
    }
    const t = new THREE.CanvasTexture(cv);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = maxAniso;
    return t;
  }
  const tarmacTex = makeTarmacTexture();
  const roadMat = new THREE.MeshStandardMaterial({
    map: makeRoadTexture(), roughness: 0.95, metalness: 0.0, side: THREE.DoubleSide,
    normalMap: nrm, normalScale: new THREE.Vector2(0.85, 0.85)
  });
  roadMat.onBeforeCompile = (sh) => {
    sh.uniforms.uTarmac = { value: tarmacTex };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vRoadUv;\nattribute float aSurf;\nvarying float vSurf;\nvarying float vWZ;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvRoadUv = uv;\nvSurf = aSurf;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWZ = (modelMatrix * vec4(transformed,1.0)).z;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec2 vRoadUv; varying float vSurf; varying float vWZ; uniform sampler2D uTarmac;
        float h21(vec2 p){ return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
        float vnoise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
          return mix(mix(h21(i),h21(i+vec2(1,0)),f.x), mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),f.x), f.y); }`)
      .replace('#include <map_fragment>', `
        vec3 base = texture2D(map, vMapUv).rgb;
        base = mix(vec3(dot(base, vec3(0.299,0.587,0.114))) * vec3(1.10, 1.00, 0.86), base, 0.30);
        float u = vRoadUv.x;
        float rutL = exp(-pow((u - 0.30) / 0.085, 2.0));
        float rutR = exp(-pow((u - 0.70) / 0.085, 2.0));
        float crown = exp(-pow((u - 0.50) / 0.16, 2.0));
        base *= 1.0 - 0.09 * (rutL + rutR) + 0.05 * crown;
        base = mix(base, base * vec3(1.06, 1.02, 0.94), crown * 0.7);
        float edge = smoothstep(0.30, 0.0, u) + smoothstep(0.70, 1.0, u);
        float n1 = vnoise(vec2(u * 26.0, vRoadUv.y * 90.0));
        base = mix(base, base * vec3(1.14, 1.06, 0.92), clamp(edge, 0.0, 1.0) * (0.35 + n1 * 0.5));
        base *= mix(0.88, 1.12, vnoise(vec2(u * 7.0, vRoadUv.y * 13.0)));
        // low-frequency patchiness along the length: compacted stretches, looser stretches
        float patchy = vnoise(vec2(vRoadUv.y * 2.3, 11.0));
        base *= mix(0.90, 1.09, patchy);
        base = mix(base, base * vec3(1.05, 1.02, 0.95), smoothstep(0.62, 0.95, patchy) * 0.6);
        // stones sitting proud of the surface
        float st = vnoise(vec2(u * 90.0, vRoadUv.y * 240.0));
        base = mix(base, vec3(0.42, 0.37, 0.31), smoothstep(0.86, 0.99, st) * 0.5);
        vec3 tar = texture2D(uTarmac, vec2(u, vRoadUv.y * 2.0)).rgb;
        float pn = vnoise(vec2(vRoadUv.y * 3.0, 7.0));
        tar *= mix(0.94, 1.06, pn);
        float cr2 = abs(vnoise(vec2(u * 14.0, vRoadUv.y * 46.0)) - 0.5);
        tar *= mix(0.82, 1.0, smoothstep(0.0, 0.06, cr2));
        float drift = smoothstep(0.20, 0.0, u) + smoothstep(0.80, 1.0, u);
        tar = mix(tar, vec3(0.26, 0.22, 0.16), clamp(drift, 0.0, 1.0) * (0.25 + 0.40 * vnoise(vec2(vRoadUv.y * 9.0, 3.0))));
        float sMix = smoothstep(0.30, 0.70, vSurf);
        float sandW = smoothstep(770.0, 690.0, vWZ) * smoothstep(60.0, 150.0, vWZ);
        base *= mix(vec3(1.26, 1.00, 0.74), vec3(1.0), sMix);   // dirt reads clay, not grey
        // the dirt track was reading as a dark wet band against the pale town street it runs
        // out of. it is a compacted sand track, so it takes the street's tone, not a darker one.
        base = mix(base, vec3(0.60, 0.485, 0.35) * (0.80 + 0.40 * vnoise(vec2(u * 12.0, vRoadUv.y * 30.0))), (1.0 - sMix) * 0.55);
        base = mix(base, base * vec3(1.22, 1.12, 0.94), sandW * (1.0 - sMix));  // sand track through Ennedi
        base = mix(base, tar, sMix);
        base *= vec3(1.05, 0.985, 0.90);   // lift the whole surface toward warm clay
        float rp = vRoadUv.y;
        float wB = 1.0 - smoothstep(0.26, 0.34, rp);
        float wS = smoothstep(0.27, 0.33, rp) * (1.0 - smoothstep(0.40, 0.46, rp));
        base = mix(base, base * vec3(0.52, 0.50, 0.49), wB * 0.85);
        base = mix(base, base * vec3(1.12, 0.93, 0.80), wS * 0.70);
        diffuseColor.rgb *= base;
        float efade = smoothstep(0.0, 0.028, u) * smoothstep(1.0, 0.972, u);
        diffuseColor.a *= efade;
      `);
  };
  roadMat.color.setRGB(1.26, 1.22, 1.18);
  roadMat.transparent = true;
  roadMat.depthWrite = true;
  const road = new THREE.Mesh(g, roadMat);
  road.receiveShadow = true;
  scene.add(road);
}
setProgress(0.62);

// ============================================================ vegetation & props
let seed = 991117;
const rand = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };

// --- real grass: procedural tapered blades in a rolling field around the truck ---
function tuftGeometry(bladeCount, windAz) {
  const pos = [], nor = [], col = [], idx = [];
  const cBase = new THREE.Color(0x74663f), cMid = new THREE.Color(0xa8925f), cTip = new THREE.Color(0xc3ad7c);
  let v = 0;
  for (let b = 0; b < bladeCount; b++) {
    const az = windAz + (Math.random() - 0.5) * 2.2;
    const lean = 0.18 + Math.random() * 0.75;
    const h = 0.24 + Math.random() * 0.34;
    const w0 = 0.012 + Math.random() * 0.009;
    const segs = 3;
    const dx = Math.cos(az), dz = Math.sin(az);
    const bx = (Math.random() - 0.5) * 0.22, bz = (Math.random() - 0.5) * 0.22;
    const sx = -dz, sz = dx;
    const tint = 0.84 + Math.random() * 0.30;
    for (let s2 = 0; s2 <= segs; s2++) {
      const t = s2 / segs;
      const bend = Math.pow(t, 1.7) * lean;
      const y = h * t * Math.cos(bend * 0.9);
      const out = h * t * Math.sin(bend * 0.9) * 1.15;
      const w = w0 * (1 - t * 0.85) * (1 - t * 0.35);
      const cx = bx + dx * out, cz = bz + dz * out;
      const c = t < 0.5 ? cBase.clone().lerp(cMid, t * 2) : cMid.clone().lerp(cTip, (t - 0.5) * 2);
      c.multiplyScalar(tint);
      pos.push(cx - sx * w, y, cz - sz * w, cx + sx * w, y, cz + sz * w);
      nor.push(-0.50, 0.86, 0.04, -0.50, 0.86, 0.04);
      col.push(c.r, c.g, c.b, c.r, c.g, c.b);
    }
    for (let s2 = 0; s2 < segs; s2++) {
      const a = v + s2 * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    v += (segs + 1) * 2;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  return g;
}
function patchNoise(x, z) {
  const sc = 0.055;
  const xi = Math.floor(x * sc), zi = Math.floor(z * sc);
  const hsh = (a, b) => { const n = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return n - Math.floor(n); };
  const fx = x * sc - xi, fz = z * sc - zi;
  const u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  return (hsh(xi, zi) * (1 - u) + hsh(xi + 1, zi) * u) * (1 - v)
       + (hsh(xi, zi + 1) * (1 - u) + hsh(xi + 1, zi + 1) * u) * v;
}
const GRASS_R = 76;
const grassField = (() => {
  const mats = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 1, metalness: 0, side: THREE.DoubleSide
  });
  mats.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying float vGD;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGD = length((modelMatrix * vec4(transformed,1.0)).xyz - cameraPosition);');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vGD;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        diffuseColor.rgb *= 0.76;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(dot(diffuseColor.rgb, vec3(0.33))) * vec3(1.04, 0.98, 0.88), 0.30);
        float gd = smoothstep(18.0, 95.0, vGD);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.40, 0.31, 0.24), gd * 0.62);
      `);
  };
  const geos = [tuftGeometry(11, 0.9), tuftGeometry(15, 0.6), tuftGeometry(8, 1.3), tuftGeometry(12, 2.4)];
  const CAP = CAPMODE ? 520 : 1750;
  const meshes = geos.map(g => {
    const im = new THREE.InstancedMesh(g, mats, CAP);
    im.receiveShadow = true;
    im.frustumCulled = false;
    im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    scene.add(im);
    return im;
  });
  const NV = 4;
  const px = new Float32Array(CAP * NV), pz = new Float32Array(CAP * NV);
  const cnt = [0, 0, 0, 0];
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), pv = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  function put(vi, i2, x, z) {
    const y = terrainH(x, z);
    const s3 = 0.95 + rand() * 0.78;
    pv.set(x, y, z);
    q.setFromEuler(new THREE.Euler((rand() - 0.5) * 0.42, rand() * 6.283, (rand() - 0.5) * 0.42));
    sc.set(s3, s3 * (0.34 + rand() * 0.74), s3);
    m.compose(pv, q, sc);
    meshes[vi].setMatrixAt(i2, m);
    px[vi * CAP + i2] = x; pz[vi * CAP + i2] = z;
  }
  function trySpot(cx, cz) {
    for (let t = 0; t < 6; t++) {
      const a = rand() * 6.283, rr = GRASS_R * Math.sqrt(rand());
      const x = cx + Math.cos(a) * rr, z = cz + Math.sin(a) * rr;
      const rd = roadDistance(x, z).d;
      if (rd < 12.5 || rd > 200) continue;
      const hc = terrainH(x, z);
      const avg = (terrainH(x + 6, z) + terrainH(x - 6, z) + terrainH(x, z + 6) + terrainH(x, z - 6)) * 0.25;
      const hollow = clamp((avg - hc) * 2.2, 0, 1);
      const pn = patchNoise(x, z);
      const edge = rd < 13 ? 0.75 : 1.0;
      const north = 1.0 - sstep(680, 900, z);
      const accept = (clamp((pn - 0.52) * 4.4, 0, 1) * (0.55 + 0.5 * hollow)) * 0.45 * edge * (0.05 + 0.95 * north) * ((z < 700 && z > 80) ? 0.13 : 1.0);
      if (rand() < accept) return [x, z];
    }
    return null;
  }
  function refill(cx, cz) {
    for (let vi = 0; vi < NV; vi++) {
      for (let i2 = 0; i2 < cnt[vi]; i2++) {
        const x = px[vi * CAP + i2], z = pz[vi * CAP + i2];
        const dx = x - cx, dz = z - cz;
        if (dx * dx + dz * dz > GRASS_R * GRASS_R * 0.82) {
          const spot = trySpot(cx, cz);
          if (spot) put(vi, i2, spot[0], spot[1]);
        }
      }
      meshes[vi].instanceMatrix.needsUpdate = true;
    }
  }
  function fill(cx, cz) {
    for (let vi = 0; vi < NV; vi++) {
      for (let i2 = 0; i2 < CAP; i2++) {
        const spot = trySpot(cx, cz);
        if (spot) put(vi, i2, spot[0], spot[1]);
      }
      cnt[vi] = CAP;
      meshes[vi].count = CAP;
      meshes[vi].instanceMatrix.needsUpdate = true;
    }
  }
  return { fill, refill };
})();
{
  const g0 = roadSamples[6] || { x: 0, z: 0 };
  const __seedPreGrass = seed;
  grassField.fill(g0.x, g0.z);
  seed = __seedPreGrass; // grass must not shift the random stream that lays out the towns
}
let grassAnchorX = (roadSamples[6] || { x: 0 }).x, grassAnchorZ = (roadSamples[6] || { z: 0 }).z;
const ROCKS = [];
window.__rocks = ROCKS;
window.__rockAudit = () => {
  let bad = 0, worst = 1e9, at = null;
  for (const r of ROCKS) {
    const d = roadDistance(r.x, r.z).d - (r.r || 0);
    if (d < worst) { worst = d; at = [Math.round(r.x), Math.round(r.z), +(r.r || 0).toFixed(2)]; }
    if (d < 2.6) bad++;
  }
  return { n: ROCKS.length, insideCorridor: bad, worstClearance: +worst.toFixed(2), worstAt: at };
};
const SCATTERK = 2;
function scatter(geo, mat, count, minRoad, sMin, sMax, cast, skipCanyon) {
  count = Math.round(count * SCATTERK);
  const inst = new THREE.InstancedMesh(geo, mat, count);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), p = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  let kept = 0;
  for (let n = 0; n < count; n++) {
    let x, z, tries = 0;
    do { x = (rand() - 0.5) * SIZE * 0.97; z = (rand() - 0.5) * SIZE * 0.97; tries++; }
    while (roadDistance(x, z).d < minRoad && tries < 20);
    if (skipCanyon && z < 700 * KS && z > 80 * KS) continue;
    const y = terrainH(x, z), s = sMin + rand() * (sMax - sMin);
    // THE CORRIDOR IS EMPTY OF LOOSE THINGS. the retry loop above gives up after 20 tries and
    // used to place the stone anyway, which is how a 1.3 m boulder ended up 1.5 m from the
    // centreline in the driving lane. the rule is enforced here, after the size is known, so a
    // large stone needs more clearance than a pebble and no change upstream can put one back.
    if (roadDistance(x, z).d < Math.max(minRoad, s * 1.35 + 3.4)) continue;
    p.set(x, y, z);
    q.setFromAxisAngle(up, rand() * 6.283);
    sc.set(s * (0.85 + rand() * 0.4), s * (0.55 + rand() * 0.55), s * (0.85 + rand() * 0.4));
    m.compose(p, q, sc);
    inst.setMatrixAt(kept++, m);
    if (geo.type === 'DodecahedronGeometry' && s > 0.85) ROCKS.push({ x: x, z: z, r: s * 0.95 });
  }
  inst.count = kept;
  inst.castShadow = !!cast;
  inst.receiveShadow = true;
  inst.userData.solid = geo.type === 'DodecahedronGeometry';
  scene.add(inst);
}
{
  const shrubGeo = new THREE.IcosahedronGeometry(1, 1);
  const pos = shrubGeo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const f = 0.7 + Math.random() * 0.6;
    pos.setXYZ(i, pos.getX(i) * f, pos.getY(i) * f, pos.getZ(i) * f);
  }
  shrubGeo.computeVertexNormals();
  scatter(shrubGeo, new THREE.MeshStandardMaterial({ color: 0x5d6040, roughness: 0.95, flatShading: true }), 620, 5.5, 0.6, 2.0, true, true);
  scatter(new THREE.DodecahedronGeometry(1, 0), new THREE.MeshStandardMaterial({ color: 0x776555, roughness: 0.93, flatShading: true }), 420, 16.0, 0.5, 1.3, true, true);
}
// basalt rubble: broken lava and scree along the Tibesti stretch of the track.
// Cast shadows so the low sun throws hard, long shadows across the road.
function rubbleField(count, sLo, sHi, rMin, rMax, sMin, sMax, tintA, tintB) {
  const geo = new THREE.DodecahedronGeometry(1, 0);
  const gp = geo.attributes.position;
  for (let i = 0; i < gp.count; i++) {
    const vx = gp.getX(i), vy = gp.getY(i), vz = gp.getZ(i);
    const h = Math.sin(vx * 12.9898 + vy * 78.233 + vz * 37.719) * 43758.5453;
    const f = 0.90 + (h - Math.floor(h)) * 0.20;
    gp.setXYZ(i, vx * f, vy * f * 0.78, vz * f);
  }
  geo.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.94, metalness: 0.0, flatShading: true });
  const inst = new THREE.InstancedMesh(geo, mat, count);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), p = new THREE.Vector3();
  const eu = new THREE.Euler();
  const ca = new THREE.Color(tintA), cb = new THREE.Color(tintB), cc = new THREE.Color();
  const lo = Math.floor(sLo * (roadSamples.length - 1)), hi = Math.floor(sHi * (roadSamples.length - 1));
  let n2 = 0;
  for (let n = 0; n < count; n++) {
    const s0 = roadSamples[lo + ((rand() * Math.max(1, hi - lo)) | 0)];
    const a = rand() * 6.283, rad = rMin + Math.pow(rand(), 1.5) * (rMax - rMin);
    const x = s0.x + Math.cos(a) * rad, z = s0.z + Math.sin(a) * rad;
    if (roadDistance(x, z).d < 13.0) continue;
    const y = terrainH(x, z);
    const s = sMin + Math.pow(rand(), 2.2) * (sMax - sMin);
    p.set(x, y + s * 0.18, z);
    eu.set(rand() * 0.6, rand() * 6.283, rand() * 0.6);
    q.setFromEuler(eu);
    sc.set(s * (0.8 + rand() * 0.5), s * (0.55 + rand() * 0.5), s * (0.8 + rand() * 0.5));
    m.compose(p, q, sc);
    inst.setMatrixAt(n2, m);
    if (s > 1.05) ROCKS.push({ x: x, z: z, r: s * 0.90 });
    cc.copy(ca).lerp(cb, rand());
    inst.setColorAt(n2, cc);
    n2++;
  }
  inst.count = n2;
  inst.castShadow = true;
  inst.receiveShadow = true;
  inst.frustumCulled = false;
  scene.add(inst);
}
// sandstone blocks that have come off the walls: talus at the foot, through the canyon
const talusTex = (() => {
  const t = new THREE.TextureLoader().load('./mat/rock_diff_1k.jpg');
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = maxAniso;
  return t;
})();
const talusNrm = (() => {
  const t = new THREE.TextureLoader().load('./mat/rock_nor_gl_1k.jpg');
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = maxAniso;
  return t;
})();
function talusField(count, sLo, sHi, rMin, rMax, sMin, sMax) {
  const geo = new THREE.BoxGeometry(1.0, 1.0, 0.92, 3, 3, 3);
  const gp = geo.attributes.position;
  for (let i = 0; i < gp.count; i++) {
    const vx = gp.getX(i), vy = gp.getY(i), vz = gp.getZ(i);
    const h = Math.sin(vx * 12.9898 + vy * 78.233 + vz * 37.719) * 43758.5453;
    const f = 0.74 + (h - Math.floor(h)) * 0.46;
    const h2 = Math.sin(vx * 41.13 + vy * 17.71 + vz * 63.29) * 24634.6345;
    const g = 0.93 + (h2 - Math.floor(h2)) * 0.14;
    gp.setXYZ(i, vx * f * g, vy * (0.94 + (h - Math.floor(h)) * 0.16), vz * f * g);
  }
  geo.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95, metalness: 0, flatShading: true, map: talusTex, normalMap: talusNrm, normalScale: new THREE.Vector2(0.7, 0.7) });
  mat.color.setRGB(1.12, 1.07, 0.97);   // buff sandstone, not the red of a US slot canyon
  const inst = new THREE.InstancedMesh(geo, mat, count);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), p = new THREE.Vector3(), eu = new THREE.Euler();
  const ca = new THREE.Color(0xe2cdae), cb = new THREE.Color(0xa88e73), cc = new THREE.Color();
  const lo = Math.floor(sLo * (roadSamples.length - 1)), hi = Math.floor(sHi * (roadSamples.length - 1));
  let n2 = 0;
  for (let n = 0; n < count; n++) {
    const s0 = roadSamples[lo + ((rand() * Math.max(1, hi - lo)) | 0)];
    const side = rand() < 0.5 ? -1 : 1;
    const a = rand() * 6.283;
    const rad = rMin + Math.pow(rand(), 1.4) * (rMax - rMin);
    const x = s0.x + Math.cos(a) * rad, z = s0.z + Math.sin(a) * rad;
    const rd = roadDistance(x, z).d;
    if (rd < 4.6 || rd > 46) continue;
    const y = terrainH(x, z);
    const sz = sMin + Math.pow(rand(), 2.0) * (sMax - sMin);
    p.set(x, y + sz * 0.32, z);
    eu.set(rand() * 0.7, rand() * 6.283, rand() * 0.7);
    q.setFromEuler(eu);
    sc.set(sz * (0.86 + rand() * 0.30), sz * (1.02 + rand() * 0.50), sz * (0.86 + rand() * 0.30));
    m.compose(p, q, sc);
    inst.setMatrixAt(n2, m);
    cc.copy(ca).lerp(cb, rand() * rand());
    inst.setColorAt(n2, cc);
    n2++;
  }
  inst.count = n2;
  inst.castShadow = true;
  inst.receiveShadow = true;
  inst.frustumCulled = false;
  scene.add(inst);
}
talusField(CAPMODE ? 220 : 520, 0.30, 0.46, 6, 52, 0.50, 3.6);
{
  rubbleField(CAPMODE ? 320 : 900, 0.00, 0.34, 4.6, 95, 0.10, 0.85, 0x2b2723, 0x6b6157);  // gravel and fist-size lava
  rubbleField(CAPMODE ? 120 : 300, 0.00, 0.34, 6.0, 115, 0.7, 2.1, 0x3a352f, 0x6b6157);    // boulders
}
// acacias (retired: replaced by photo billboards below)
if (false) {
  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x453629, roughness: 0.95 });
  const leafMat = new THREE.MeshStandardMaterial({ color: 0x3c4722, roughness: 0.92, flatShading: true });
  const group = new THREE.Group();
  for (let n = 0; n < 34; n++) {
    let x, z, tries = 0;
    do { x = (rand() - 0.5) * SIZE * 0.92; z = (rand() - 0.5) * SIZE * 0.92; tries++; }
    while (roadDistance(x, z).d < 12 && tries < 30);
    const t = new THREE.Group();
    const hgt = 2.3 + rand() * 2.0;
    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.23, hgt, 7), trunkMat);
    trunk.position.y = hgt / 2; trunk.castShadow = true;
    t.add(trunk);
    for (let b = 0; b < 3; b++) {
      const br = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.1, 1.6, 5), trunkMat);
      const a = rand() * 6.283;
      br.position.set(Math.cos(a) * 0.55, hgt * 0.84, Math.sin(a) * 0.55);
      br.rotation.set(Math.cos(a) * 0.62, 0, -Math.sin(a) * 0.62);
      br.castShadow = true;
      t.add(br);
    }
    const cs = 1.8 + rand() * 1.5;
    for (let c = 0; c < 3; c++) {
      const crown = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 1), leafMat);
      crown.scale.set(cs * (0.9 + rand() * 0.5), cs * 0.34, cs * (0.9 + rand() * 0.5));
      crown.position.set((rand() - 0.5) * 1.5, hgt + 0.3 + rand() * 0.5, (rand() - 0.5) * 1.5);
      crown.castShadow = true;
      t.add(crown);
    }
    t.position.set(x, terrainH(x, z), z);
    t.rotation.y = rand() * 6.283;
    group.add(t);
  }
  scene.add(group);
}
// poles
{
  const poleMat = new THREE.MeshStandardMaterial({ color: 0x6a5741, roughness: 0.9 });
  const g = new THREE.Group();
  for (let i = 18; i < roadSamples.length - 18; i += 30) {
    const s = roadSamples[i], a = roadSamples[i - 1], b = roadSamples[i + 1];
    const tx = b.x - a.x, tz = b.z - a.z, len = Math.hypot(tx, tz) || 1;
    const nx = -tz / len, nz = tx / len;
    const x = s.x + nx * 10.5, z = s.z + nz * 10.5, y = terrainH(x, z);
    if (z < 700 && z > 80) continue;   // no poles through the canyon
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.15, 7.4, 6), poleMat);
    pole.position.set(x, y + 3.7, z);
    pole.castShadow = true;
    g.add(pole);
    const bar = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.09, 0.09), poleMat);
    bar.position.set(x, y + 6.9, z);
    bar.rotation.y = Math.atan2(tx, tz);
    bar.castShadow = true;
    g.add(bar);
  }
  scene.add(g);
}
setProgress(0.78);

// ============================================================ HILUX
function buildHilux() {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);

  const paint = new THREE.MeshPhysicalMaterial({
    color: 0xece9e2, metalness: 0.35, roughness: 0.28,
    clearcoat: 1.0, clearcoatRoughness: 0.16, envMapIntensity: 1.0
  });
  const plastic = new THREE.MeshStandardMaterial({ color: 0x1c1e21, roughness: 0.75, metalness: 0.15 });
  const chrome = new THREE.MeshStandardMaterial({ color: 0xc4c7cb, metalness: 1.0, roughness: 0.18 });
  const glass = new THREE.MeshPhysicalMaterial({
    color: 0x0d1319, metalness: 0.1, roughness: 0.05, transparent: true, opacity: 0.82,
    envMapIntensity: 1.6, clearcoat: 1.0
  });
  const lampMat = new THREE.MeshStandardMaterial({ color: 0xfff6e2, emissive: 0xffe6b8, emissiveIntensity: 0.25, roughness: 0.15, metalness: 0.1 });
  const redMat = new THREE.MeshStandardMaterial({ color: 0x7d1512, emissive: 0x400604, emissiveIntensity: 0.3, roughness: 0.35 });

  const add = (geo, mat, x, y, z, rx = 0, ry = 0, rz = 0, parent = body) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.rotation.set(rx, ry, rz);
    m.castShadow = true; m.receiveShadow = true;
    parent.add(m);
    return m;
  };

  const HW = 0.90;            // half width
  const zF = 2.62, zR = -2.62;

  // --- cab + bonnet as one extruded side profile
  {
    const shape = new THREE.Shape();
    const pts = [
      [2.62, 0.60], [2.62, 0.96], [2.56, 1.18], [2.46, 1.24],
      [1.02, 1.28], [0.96, 1.31], [0.34, 1.83], [-0.70, 1.86],
      [-0.80, 1.30], [-0.86, 1.26], [-0.86, 0.60]
    ];
    shape.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) shape.lineTo(pts[i][0], pts[i][1]);
    shape.closePath();
    const geo = new THREE.ExtrudeGeometry(shape, {
      depth: HW * 2, bevelEnabled: true, bevelThickness: 0.035, bevelSize: 0.035, bevelSegments: 2, steps: 1
    });
    geo.rotateY(-Math.PI / 2);
    geo.translate(HW, 0, 0);
    const m = new THREE.Mesh(geo, paint);
    m.castShadow = true; m.receiveShadow = true;
    body.add(m);
  }
  // --- bed: floor, sides, tailgate, headboard
  add(new RoundedBoxGeometry(HW * 2 - 0.10, 0.30, 1.72, 2, 0.03), paint, 0, 0.80, -1.75);
  add(new RoundedBoxGeometry(0.09, 0.44, 1.74, 2, 0.03), paint, HW - 0.05, 1.12, -1.75);
  add(new RoundedBoxGeometry(0.09, 0.44, 1.74, 2, 0.03), paint, -HW + 0.05, 1.12, -1.75);
  add(new RoundedBoxGeometry(HW * 2, 0.44, 0.09, 2, 0.03), paint, 0, 1.12, zR + 0.02);
  add(new RoundedBoxGeometry(HW * 2, 0.42, 0.09, 2, 0.03), paint, 0, 1.10, -0.90);
  // bed rail caps
  add(new THREE.BoxGeometry(0.11, 0.045, 1.74), plastic, HW - 0.05, 1.35, -1.75);
  add(new THREE.BoxGeometry(0.11, 0.045, 1.74), plastic, -HW + 0.05, 1.35, -1.75);
  add(new THREE.BoxGeometry(HW * 2, 0.045, 0.11), plastic, 0, 1.35, zR + 0.02);
  // tailgate panel detail
  add(new THREE.BoxGeometry(HW * 2 - 0.26, 0.24, 0.03), plastic, 0, 1.10, zR - 0.02);
  add(new THREE.BoxGeometry(0.34, 0.05, 0.05), chrome, 0, 1.22, zR - 0.05);

  // --- glass
  add(new THREE.BoxGeometry(HW * 2 - 0.30, 0.68, 0.05), glass, 0, 1.56, 0.64, -0.80);
  add(new THREE.BoxGeometry(HW * 2 - 0.34, 0.44, 0.04), glass, 0, 1.60, -0.79, 0.14);
  for (const sx of [1, -1]) {
    add(new THREE.BoxGeometry(0.03, 0.42, 1.24), glass, sx * (HW - 0.02), 1.58, 0.06);
  }
  // pillars / door frames (dark, thin)
  for (const sx of [1, -1]) {
    add(new THREE.BoxGeometry(0.045, 0.56, 0.07), plastic, sx * (HW - 0.01), 1.58, -0.62);
    add(new THREE.BoxGeometry(0.045, 0.56, 0.07), plastic, sx * (HW - 0.01), 1.58, 0.68);
    // door seam
    add(new THREE.BoxGeometry(0.012, 0.52, 0.012), plastic, sx * (HW + 0.005), 1.02, -0.10);
    // door handle
    add(new THREE.BoxGeometry(0.05, 0.05, 0.20), chrome, sx * (HW + 0.02), 1.14, 0.20);
    add(new THREE.BoxGeometry(0.05, 0.05, 0.20), chrome, sx * (HW + 0.02), 1.14, -0.72);
  }

  // --- wheel wells + flares
  for (const zz of [1.55, -1.60]) {
    for (const sx of [1, -1]) {
      add(new THREE.BoxGeometry(0.03, 0.60, 1.02), plastic, sx * (HW + 0.005), 0.86, zz);
      const arch = new THREE.Mesh(new THREE.TorusGeometry(0.56, 0.055, 6, 14, Math.PI), plastic);
      arch.position.set(sx * (HW + 0.01), 0.78, zz);
      arch.rotation.set(Math.PI / 2, 0, 0);
      arch.rotation.z = Math.PI / 2;
      arch.castShadow = true;
      body.add(arch);
    }
  }
  // side steps
  for (const sx of [1, -1]) add(new RoundedBoxGeometry(0.13, 0.07, 1.9, 2, 0.03), plastic, sx * (HW + 0.02), 0.66, -0.15);

  // --- front end
  add(new RoundedBoxGeometry(HW * 2 + 0.04, 0.24, 0.22, 2, 0.05), plastic, 0, 0.70, zF + 0.10);
  add(new THREE.BoxGeometry(1.42, 0.30, 0.07), plastic, 0, 1.06, zF + 0.02);
  add(new THREE.BoxGeometry(1.42, 0.055, 0.09), chrome, 0, 1.14, zF + 0.03);
  add(new THREE.BoxGeometry(1.42, 0.055, 0.09), chrome, 0, 1.04, zF + 0.03);
  add(new THREE.BoxGeometry(1.42, 0.055, 0.09), chrome, 0, 0.94, zF + 0.03);
  for (const sx of [1, -1]) {
    add(new THREE.BoxGeometry(0.36, 0.15, 0.08), lampMat, sx * 0.62, 1.07, zF + 0.04);
    add(new THREE.BoxGeometry(0.12, 0.10, 0.07), redMat, sx * 0.80, 0.86, zF + 0.06);
  }
  // rear bumper
  add(new RoundedBoxGeometry(HW * 2 + 0.06, 0.16, 0.18, 2, 0.04), chrome, 0, 0.68, zR - 0.08);
  for (const sx of [1, -1]) add(new THREE.BoxGeometry(0.14, 0.30, 0.06), redMat, sx * 0.78, 1.12, zR - 0.05);
  // mirrors
  for (const sx of [1, -1]) {
    add(new THREE.BoxGeometry(0.09, 0.07, 0.09), plastic, sx * (HW + 0.08), 1.42, 0.80);
    add(new RoundedBoxGeometry(0.10, 0.18, 0.13, 2, 0.03), plastic, sx * (HW + 0.14), 1.44, 0.80);
  }
  // snorkel
  add(new THREE.CylinderGeometry(0.055, 0.055, 0.90, 8), plastic, HW - 0.06, 1.55, 1.02, 0.06, 0, 0.02);
  add(new THREE.BoxGeometry(0.14, 0.10, 0.18), plastic, HW - 0.02, 1.98, 0.78);
  // mud flaps
  for (const sx of [1, -1]) add(new THREE.BoxGeometry(0.26, 0.30, 0.02), plastic, sx * 0.74, 0.45, -2.30);

  // --- cargo: three sacks, a wooden crate and a jerrycan
  const sackA = new THREE.MeshStandardMaterial({ color: 0xb09a6a, roughness: 0.97 });
  const sackB = new THREE.MeshStandardMaterial({ color: 0x4e5c34, roughness: 0.97 });
  const sackC = new THREE.MeshStandardMaterial({ color: 0xcbb489, roughness: 0.97 });
  const crateM = new THREE.MeshStandardMaterial({ color: 0x9a7442, roughness: 0.92 });
  const canMat = new THREE.MeshStandardMaterial({ color: 0x2c4527, roughness: 0.5, metalness: 0.4 });
  const BED = 1.02;                       // bed floor height
  // sacks lie on their side, each with a slight lean
  add(new RoundedBoxGeometry(0.62, 0.34, 0.40, 3, 0.12), sackA, -0.44, BED + 0.17, -1.34, 0, 0.14);
  add(new RoundedBoxGeometry(0.60, 0.33, 0.39, 3, 0.12), sackB, -0.40, BED + 0.17, -1.86, 0, -0.19);
  add(new RoundedBoxGeometry(0.58, 0.32, 0.38, 3, 0.12), sackC, 0.30, BED + 0.16, -1.72, 0, 0.32);
  // a crate with visible slats, stacked against the tailgate
  add(new THREE.BoxGeometry(0.56, 0.46, 0.46), crateM, 0.44, BED + 0.23, -2.26);
  add(new THREE.BoxGeometry(0.58, 0.05, 0.48), crateM, 0.44, BED + 0.46, -2.26);
  add(new THREE.BoxGeometry(0.10, 0.47, 0.47), new THREE.MeshStandardMaterial({ color: 0x5c4326, roughness: 0.95 }), 0.44, BED + 0.24, -2.26);
  // a jerrycan standing beside the crate
  add(new THREE.BoxGeometry(0.20, 0.44, 0.32), canMat, -0.62, BED + 0.22, -2.20);
  add(new THREE.CylinderGeometry(0.05, 0.05, 0.09, 8), canMat, -0.62, BED + 0.47, -2.34);

  // --- wheels
  const tyreMat = new THREE.MeshStandardMaterial({ color: 0x121316, roughness: 0.96 });
  const rimMat = new THREE.MeshStandardMaterial({ color: 0xb0b2b5, metalness: 0.9, roughness: 0.3 });
  const tyreGeo = new THREE.CylinderGeometry(0.385, 0.385, 0.265, 28, 1, false);
  const rimGeo = new THREE.CylinderGeometry(0.235, 0.235, 0.272, 22);
  const hubGeo = new THREE.CylinderGeometry(0.09, 0.09, 0.28, 12);
  const spokeGeo = new THREE.BoxGeometry(0.05, 0.40, 0.035);
  const wheelGroups = [];
  for (const zz of [1.55, -1.60]) {
    for (const sx of [1, -1]) {
      const w = new THREE.Group();
      const tyre = new THREE.Mesh(tyreGeo, tyreMat);
      tyre.rotation.z = Math.PI / 2;
      tyre.castShadow = true;
      w.add(tyre);
      const rim = new THREE.Mesh(rimGeo, rimMat);
      rim.rotation.z = Math.PI / 2;
      w.add(rim);
      for (let k = 0; k < 6; k++) {
        const sp = new THREE.Mesh(spokeGeo, rimMat);
        sp.rotation.x = (k / 6) * Math.PI;
        sp.position.x = sx * 0.09;
        w.add(sp);
      }
      const hub = new THREE.Mesh(hubGeo, rimMat);
      hub.rotation.z = Math.PI / 2;
      w.add(hub);
      w.position.set(sx * (HW - 0.04), 0.385, zz);
      body.add(w);
      wheelGroups.push(w);
    }
  }
  root.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  return { root, body, wheels: wheelGroups, glass, lampMat };
}
const hilux = buildHilux();
const truck = hilux.root;
const truckBody = hilux.body;

// ============================================================ real pickup model
hilux.body.visible = false;
window.__truckState = 'loading';
const __bin = atob(TRUCK_B64);
const __u8 = new Uint8Array(__bin.length);
for (let i = 0; i < __bin.length; i++) __u8[i] = __bin.charCodeAt(i);
new GLTFLoader().parse(__u8.buffer, '', (gltf) => {
  const m = gltf.scene;
  m.position.set(0, 0, 0); m.rotation.set(0, 0, 0); m.scale.setScalar(1);
  m.updateMatrixWorld(true);
  const raw = new THREE.Box3().setFromObject(m);
  const rsize = new THREE.Vector3(); raw.getSize(rsize);
  if (rsize.x > rsize.z) { m.rotation.y = Math.PI / 2; m.updateMatrixWorld(true); }
  m.rotation.y += Math.PI;
  m.updateMatrixWorld(true);
  const b1 = new THREE.Box3().setFromObject(m);
  const s1 = new THREE.Vector3(); b1.getSize(s1);
  const k = 5.30 / Math.max(s1.x, s1.z);
  m.scale.setScalar(k);
  m.updateMatrixWorld(true);
  const b2 = new THREE.Box3().setFromObject(m);
  const c2 = new THREE.Vector3(); b2.getCenter(c2);
  m.position.set(-c2.x, -b2.min.y, -c2.z);
  let n = 0;
  m.traverse((o) => {
    if (!o.isMesh) return;
    n++;
    o.castShadow = true; o.receiveShadow = true;
    o.frustumCulled = false;
    o.layers.set(0);
    if (!window.__first) {
      const wp = new THREE.Vector3(), ws2 = new THREE.Vector3();
      o.getWorldPosition(wp); o.getWorldScale(ws2);
      window.__first = (o.name || o.type) + ' wp ' + wp.toArray().map(v=>+v.toFixed(1)).join('/') +
        ' sc ' + ws2.toArray().map(v=>+v.toFixed(3)).join('/') + ' mat ' + (o.material && o.material.type) +
        ' mv ' + (o.material && o.material.visible) + ' v ' + o.visible +
        ' pos ' + o.geometry.attributes.position.count;
    }
    if (o.material) { o.material.visible = true; o.material.transparent = false; o.material.opacity = 1; o.material.depthWrite = true; }
    const nm = (o.material && o.material.name) || '';
    if (/^paint/i.test(nm)) {
      o.material = o.material.clone();
      (window.__paintMats = window.__paintMats || []).push(o.material);
      o.material.color.set(0xf3f0e8);
      o.material.metalness = 0.05;
      o.material.roughness = 0.42;
      o.material.transparent = false;
      o.material.opacity = 1;
    }
    if (/glass/i.test(nm)) {
      o.material = o.material.clone();
      o.material.transparent = true;
      o.material.opacity = 0.32;
      o.material.roughness = 0.08;
      o.material.metalness = 0.0;
    }
  });
  truck.add(m);
  // driver in the cab (clothes change in the garage) and the box body of the second vehicle
  {
    const drv = new THREE.Group();
    const skinM = new THREE.MeshStandardMaterial({ color: 0x4a3527, roughness: 0.9 });
    const shirtM = new THREE.MeshStandardMaterial({ color: 0xd9d2c4, roughness: 0.92 });
    window.__shirtMat = shirtM;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.12, 14, 10), skinM);
    head.position.set(0.40, 1.60, -0.95);
    const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.155, 0.185, 0.40, 12), shirtM);
    torso.position.set(0.40, 1.34, -0.92);
    drv.add(head); drv.add(torso);
    truck.add(drv);
    const boxM = new THREE.MeshStandardMaterial({ color: 0x5b6152, roughness: 0.92, metalness: 0.05 });
    const boxBody = new THREE.Mesh(new RoundedBoxGeometry(1.92, 0.94, 2.15, 3, 0.05), boxM);
    boxBody.position.set(0, 1.34, 1.30);
    boxBody.castShadow = true; boxBody.receiveShadow = true;
    boxBody.visible = false;
    truck.add(boxBody);
    window.__vehBox = boxBody;
    window.__hiluxBody = m;

    // ============================================================ the شاص: Land Cruiser 70 pickup
    // he asked for this one by name: high on big narrow wheels, short bonnet over the front axle,
    // a short square bed, cut arches, a grille and headlights so it has a face.
    {
      const lc = new THREE.Group();
      const paint = new THREE.MeshStandardMaterial({ color: 0xe8e6df, roughness: 0.42, metalness: 0.35 });
      const glass = new THREE.MeshStandardMaterial({ color: 0x16202a, roughness: 0.08, metalness: 0.7 });
      const dark = new THREE.MeshStandardMaterial({ color: 0x14151a, roughness: 0.85 });
      const chrome = new THREE.MeshStandardMaterial({ color: 0xb9bec4, roughness: 0.3, metalness: 0.9 });
      const lamp = new THREE.MeshStandardMaterial({ color: 0xfff6da, roughness: 0.25, emissive: 0x2a2213 });
      window.__paintMats = window.__paintMats || [];
      window.__paintMats.push(paint);
      const B = (w, h, d, mat, x, y, z) => { const b2 = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat); b2.position.set(x, y, z); b2.castShadow = true; b2.receiveShadow = true; lc.add(b2); return b2; };
      // chassis and body sides: 4.9 m long, 1.75 wide, floor at 0.55
      B(1.74, 0.10, 4.90, dark, 0, 0.52, 0);
      B(1.70, 0.52, 1.85, paint, 0, 0.86, 0.55);        // cab lower
      B(1.62, 0.60, 1.62, paint, 0, 1.40, 0.52);        // cab upper
      B(1.66, 0.09, 1.70, paint, 0, 1.72, 0.52);        // roof
      B(1.55, 0.52, 0.46, glass, 0, 1.40, 1.33);        // windscreen
      B(0.06, 0.46, 1.20, glass, 0.815, 1.38, 0.45);    // door glass right
      B(0.06, 0.46, 1.20, glass, -0.815, 1.38, 0.45);   // door glass left
      B(1.50, 0.44, 0.06, glass, 0, 1.38, -0.30);       // rear window
      // short square bed behind the cab
      B(1.74, 0.14, 1.95, paint, 0, 0.86, -1.35);
      B(0.10, 0.52, 1.95, paint, 0.82, 1.06, -1.35);
      B(0.10, 0.52, 1.95, paint, -0.82, 1.06, -1.35);
      B(1.74, 0.52, 0.10, paint, 0, 1.06, -2.30);
      B(1.74, 0.52, 0.08, paint, 0, 1.06, -0.38);
      // bonnet and front end
      B(1.66, 0.34, 0.72, paint, 0, 0.98, 1.86);
      B(1.60, 0.42, 0.14, dark, 0, 0.92, 2.24);          // grille recess
      B(1.62, 0.34, 0.10, chrome, 0, 0.92, 2.27);        // grille
      B(0.30, 0.20, 0.10, lamp, 0.55, 1.02, 2.30);       // headlamps
      B(0.30, 0.20, 0.10, lamp, -0.55, 1.02, 2.30);
      B(1.70, 0.16, 0.14, chrome, 0, 0.70, 2.32);        // bumper
      B(0.10, 0.12, 0.22, dark, 0.90, 1.28, 1.30);       // mirrors
      B(0.10, 0.12, 0.22, dark, -0.90, 1.28, 1.30);
      // door line and handles
      B(0.02, 0.70, 0.02, dark, 0.86, 1.05, 0.02);
      B(0.02, 0.70, 0.02, dark, -0.86, 1.05, 0.02);
      B(0.05, 0.06, 0.18, chrome, 0.88, 1.10, 0.34);
      B(0.05, 0.06, 0.18, chrome, -0.88, 1.10, 0.34);
      // cut arches: dark wells the wheels sit inside
      for (const zz of [1.55, -1.05]) {
        for (const sx of [1, -1]) {
          const w2 = new THREE.Mesh(new THREE.CylinderGeometry(0.52, 0.52, 0.30, 14, 1, true), dark);
          w2.rotation.z = Math.PI / 2;
          w2.position.set(sx * 0.80, 0.52, zz);
          lc.add(w2);
        }
      }
      // big narrow wheels, nearly flush with the body sides
      const wheelGeo = new THREE.CylinderGeometry(0.40, 0.40, 0.24, 16);
      const rimGeo = new THREE.CylinderGeometry(0.22, 0.22, 0.26, 12);
      window.__lcWheels = [];
      for (const zz of [1.55, -1.05]) {
        for (const sx of [1, -1]) {
          const w2 = new THREE.Group();
          const tyre = new THREE.Mesh(wheelGeo, dark); tyre.rotation.z = Math.PI / 2; tyre.castShadow = true;
          const rim = new THREE.Mesh(rimGeo, chrome); rim.rotation.z = Math.PI / 2;
          w2.add(tyre); w2.add(rim);
          w2.position.set(sx * 0.78, 0.40, zz);
          lc.add(w2);
          window.__lcWheels.push(w2);
        }
      }
      lc.visible = false;
      truck.add(lc);
      window.__lc70 = lc;
    }
  }
  applyUpgrades();
  m.traverse((o) => { o.matrixWorldAutoUpdate = true; o.matrixWorldNeedsUpdate = true; });
  m.updateMatrixWorld(true);
  truck.updateMatrixWorld(true);
  const wb = new THREE.Box3().setFromObject(truck);
  const ws = new THREE.Vector3(); wb.getSize(ws);
  window.__truckState = 'ok ' + n;
  const dg = document.createElement('div');
  dg.style.cssText = 'position:fixed;left:4px;top:120px;z-index:99;background:#000;color:#0f0;font:10px monospace;padding:3px;white-space:pre;max-width:420px';
  const cp = camera.position, tp = truck.position;
  dg.textContent = 'n=' + n + ' raw=' + rsize.toArray().map(v => v.toFixed(2)).join('/') +
    '\nworld ' + ws.toArray().map(v => v.toFixed(2)).join('/') +
    '\nmin ' + wb.min.toArray().map(v => v.toFixed(1)).join('/') +
    ' max ' + wb.max.toArray().map(v => v.toFixed(1)).join('/') +
    '\ntruck ' + tp.toArray().map(v => v.toFixed(1)).join('/') +
    ' cam ' + cp.toArray().map(v => v.toFixed(1)).join('/');
  if (location.search.includes('dbg')) { document.body.appendChild(dg); window.__dbg = dg; }
  window.__m = m;

  // ---------- dressing: load above the rails, rope net, TD plate, contact shadow
  const bed = m.getObjectByName('bed') || m;
  truck.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(truck.matrixWorld).invert();
  const bedLocal = new THREE.Box3().setFromObject(bed).applyMatrix4(inv);
  const bedC = bedLocal.getCenter(new THREE.Vector3());
  const bedS = bedLocal.getSize(new THREE.Vector3());
  const bw = 1.50, bl = 1.95, bx = 0, bz = 1.77;
  const topY = 0.95;
  const sackA = new THREE.MeshStandardMaterial({ color: 0x6b5c3b, roughness: 0.99, flatShading: true });
  const sackB = new THREE.MeshStandardMaterial({ color: 0x585436, roughness: 0.99, flatShading: true });
  const canMat = new THREE.MeshStandardMaterial({ color: 0x2f4a2a, roughness: 0.55, metalness: 0.35 });
  const ropeMat = new THREE.MeshStandardMaterial({ color: 0x6d5b3d, roughness: 0.95 });
  const load = new THREE.Group();
  const rnd = (a, b) => a + Math.random() * (b - a);
  for (let i = 0; i < 7; i++) {
    const g = new THREE.SphereGeometry(0.5, 10, 7);
    g.scale(rnd(0.55, 0.85), rnd(0.36, 0.52), rnd(0.5, 0.78));
    const sack = new THREE.Mesh(g, Math.random() > 0.5 ? sackA : sackB);
    sack.position.set(bx + rnd(-bw * 0.3, bw * 0.3), topY + rnd(0.18, 0.42), bz + rnd(-bl * 0.34, bl * 0.34));
    sack.rotation.set(rnd(-0.15, 0.15), rnd(0, 3.14), rnd(-0.12, 0.12));
    sack.castShadow = true; sack.receiveShadow = true; load.add(sack);
  }
  for (let i = 0; i < 3; i++) {
    const can = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.44, 0.18), canMat);
    can.position.set(bx + rnd(-bw * 0.34, bw * 0.34), topY + 0.26, bz + rnd(-bl * 0.3, bl * 0.3));
    can.rotation.y = rnd(0, 3.14);
    can.castShadow = true; load.add(can);
  }
  const spare = new THREE.Mesh(new THREE.TorusGeometry(0.36, 0.13, 8, 18),
    new THREE.MeshStandardMaterial({ color: 0x14151a, roughness: 0.95 }));
  spare.rotation.x = Math.PI / 2;
  spare.position.set(bx, topY + 0.16, bz - bl * 0.18);
  spare.castShadow = true; load.add(spare);
  for (let i = -2; i <= 2; i++) {
    const a = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, bl * 0.98, 4), ropeMat);
    a.rotation.x = Math.PI / 2;
    a.position.set(bx + i * bw * 0.19, topY + 0.30, bz);
    load.add(a);
    const b = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, bw * 0.98, 4), ropeMat);
    b.rotation.z = Math.PI / 2;
    b.position.set(bx, topY + 0.30, bz + i * bl * 0.18);
    load.add(b);
  }
  const pcv = document.createElement('canvas'); pcv.width = 128; pcv.height = 48;
  const pg = pcv.getContext('2d');
  pg.fillStyle = '#f2efe4'; pg.fillRect(0, 0, 128, 48);
  pg.strokeStyle = '#2a2a2a'; pg.lineWidth = 3; pg.strokeRect(3, 3, 122, 42);
  pg.fillStyle = '#1b1b1b'; pg.font = 'bold 28px sans-serif'; pg.textAlign = 'center'; pg.textBaseline = 'middle';
  pg.fillText('TD 4821', 64, 26);
  const ptex = new THREE.CanvasTexture(pcv); ptex.colorSpace = THREE.SRGBColorSpace;
  const plate = new THREE.Mesh(new THREE.PlaneGeometry(0.52, 0.19), new THREE.MeshBasicMaterial({ map: ptex }));
  plate.position.set(bx, wb.min.y - truck.position.y + 0.55, wb.max.z - truck.position.z + 0.02);
  load.add(plate);
  truck.add(load);
  if (new URLSearchParams(location.search).has('red')) {
    const rm = new THREE.MeshStandardMaterial({ color: 0xff2222, roughness: 0.6, side: THREE.DoubleSide });
    m.traverse(o => { if (o.isMesh) { o.material = rm; o.visible = true; } });
    m.visible = true;
  }
  const scv = document.createElement('canvas'); scv.width = 128; scv.height = 256;
  const sg = scv.getContext('2d');
  const grd = sg.createRadialGradient(64, 128, 8, 64, 128, 62);
  grd.addColorStop(0.0, 'rgba(0,0,0,0.85)');
  grd.addColorStop(0.55, 'rgba(0,0,0,0.55)');
  grd.addColorStop(1.0, 'rgba(0,0,0,0)');
  sg.save(); sg.translate(64, 128); sg.scale(1.0, 2.05); sg.translate(-64, -128);
  sg.fillStyle = grd; sg.fillRect(0, 0, 128, 256); sg.restore();
  const shTex = new THREE.CanvasTexture(scv); shTex.colorSpace = THREE.SRGBColorSpace;
  const cs = new THREE.Mesh(new THREE.PlaneGeometry(3.9, 8.6),
    new THREE.MeshBasicMaterial({ map: shTex, transparent: true, depthWrite: false, opacity: 1.0, fog: true,
      polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6 }));
  cs.rotation.x = -Math.PI / 2;
  cs.position.set(0, 0.13, 0.95);
  cs.renderOrder = 3;
  truck.add(cs);
  console.log('MDBG', JSON.stringify(m.position.toArray()), 'scale', m.scale.x, 'rot', m.rotation.y, 'n', n, 'bbox', JSON.stringify(ws.toArray()), 'truck', JSON.stringify(truck.position.toArray()));
  console.log('TRUCK ok', n, 'raw', rsize.toArray(), 'world', ws.toArray(), 'truck', tp.toArray(), 'cam', cp.toArray());
}, (e) => { window.__truckState = 'fail'; const hud2 = document.getElementById('speed'); if (hud2) hud2.textContent = 'TFAIL ' + e; document.title = 'TRUCK FAIL ' + e; document.body.setAttribute('data-truck', 'fail ' + (e && e.message ? e.message : e)); console.log('TRUCK FAIL', e); });

if (new URLSearchParams(location.search).has('bare')) truck.visible = false;
scene.add(truck);
setProgress(0.88);


// ============================================================ photo billboards (trees)
function billboardMaterial(map) {
  const m = new THREE.MeshBasicMaterial({
    color: 0x6b7548, map, transparent: false, alphaTest: 0.62, side: THREE.DoubleSide,
    fog: true, depthWrite: true
  });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 aCenter;\nattribute vec2 aSize;\nvarying float vDist;')
      .replace('#include <begin_vertex>', `
        vec3 transformed = vec3(position);
        float ang = atan(cameraPosition.x - aCenter.x, cameraPosition.z - aCenter.z);
        vec3 bRight = vec3(cos(ang), 0.0, -sin(ang));
        transformed = aCenter + bRight * (position.x * aSize.x) + vec3(0.0, 1.0, 0.0) * (position.y * aSize.y);
        vDist = length(aCenter.xz - cameraPosition.xz);
      `);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vDist;')
      .replace('#include <map_fragment>', `#include <map_fragment>
        float hz = smoothstep(90.0, 620.0, vDist);
        float lum = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(lum) * vec3(1.03, 0.99, 0.93), hz * 0.42);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.60, 0.53, 0.42), hz * 0.26);
      `);
  };
  return m;
}

const shadowTex = (() => {
  const cv = document.createElement('canvas'); cv.width = cv.height = 128;
  const g = cv.getContext('2d');
  const grd = g.createRadialGradient(64, 64, 4, 64, 64, 62);
  grd.addColorStop(0, 'rgba(60,42,26,0.55)');
  grd.addColorStop(0.55, 'rgba(60,42,26,0.26)');
  grd.addColorStop(1, 'rgba(60,42,26,0)');
  g.fillStyle = grd; g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; return t;
})();

const shadowSpots = [];
function treeFieldRing(url, count, minH, maxH, aspect, rMin, rMax) {
  const pos = [], uv = [], cen = [], siz = [], idx = [];
  let v = 0;
  for (let n = 0; n < count; n++) {
    const a = rand() * 6.283;
    const rad = rMin + Math.pow(rand(), 0.75) * (rMax - rMin);
    const x = Math.cos(a) * rad, z = Math.sin(a) * rad;
    const y = terrainH(x, z) - 0.2;
    const h = minH + rand() * (maxH - minH);
    const w = h * aspect * (0.9 + rand() * 0.25);
    const quad = [[-0.5, 0], [0.5, 0], [0.5, 1], [-0.5, 1]];
    const uvs = [[0, 0], [1, 0], [1, 1], [0, 1]];
    for (let k = 0; k < 4; k++) {
      pos.push(quad[k][0], quad[k][1], 0);
      uv.push(uvs[k][0], uvs[k][1]);
      cen.push(x, y, z);
      siz.push(w, h);
    }
    idx.push(v, v + 1, v + 2, v, v + 2, v + 3);
    v += 4;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('aCenter', new THREE.Float32BufferAttribute(cen, 3));
  geo.setAttribute('aSize', new THREE.Float32BufferAttribute(siz, 2));
  geo.setIndex(idx);
  const tex = new THREE.TextureLoader().load(url);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAniso;
  const mesh = new THREE.Mesh(geo, billboardMaterial(tex));
  mesh.frustumCulled = false;
  scene.add(mesh);
}
function treeField(url, count, minH, maxH, aspect, minRoad, maxRad, pLo, pHi) {
  const pos = [], uv = [], cen = [], siz = [], idx = [];
  let v = 0;
  for (let n = 0; n < count; n++) {
    let x, z, tries = 0;
    if (rand() < 0.62 && roadSamples.length) {
      const lo = Math.floor((pLo === undefined ? 0 : pLo) * (roadSamples.length - 1));
      const hi = Math.floor((pHi === undefined ? 1 : pHi) * (roadSamples.length - 1));
      const s0 = roadSamples[lo + ((rand() * Math.max(1, hi - lo)) | 0)];
      const a = rand() * 6.283, rad = minRoad + 2 + Math.pow(rand(), 1.7) * ((maxRad || 340) - minRoad);
      x = s0.x + Math.cos(a) * rad; z = s0.z + Math.sin(a) * rad;
      x = clamp(x, -SIZE * 0.47, SIZE * 0.47); z = clamp(z, -SIZE * 0.47, SIZE * 0.47);
      if (roadDistance(x, z).d < Math.max(minRoad, 40)) { x += Math.max(minRoad, 40) * 1.4; }
    } else {
      do { x = (rand() - 0.5) * SIZE * 0.94; z = (rand() - 0.5) * SIZE * 0.94; tries++; }
      while (roadDistance(x, z).d < minRoad && tries < 40);
    }
    if (regionAt(z)[0] > 0.30) continue;   // no acacias in the basalt country
    if (z < 700 && z > 80) continue;        // nor on the canyon floor
    const y = terrainH(x, z) - 0.15;
    const h = minH + rand() * (maxH - minH);
    const w = h * aspect * (0.85 + rand() * 0.3);
    const quad = [[-0.5, 0], [0.5, 0], [0.5, 1], [-0.5, 1]];
    const uvs = [[0, 0], [1, 0], [1, 1], [0, 1]];
    for (let k = 0; k < 4; k++) {
      pos.push(quad[k][0], quad[k][1], 0);
      uv.push(uvs[k][0], uvs[k][1]);
      cen.push(x, y, z);
      siz.push(w, h);
    }
    idx.push(v, v + 1, v + 2, v, v + 2, v + 3);
    v += 4;
    shadowSpots.push([x, z, w * 0.95]);
    (window.__vegSpots = window.__vegSpots || []).push([x, z, y, h]);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('aCenter', new THREE.Float32BufferAttribute(cen, 3));
  geo.setAttribute('aSize', new THREE.Float32BufferAttribute(siz, 2));
  geo.setIndex(idx);
  const tex = new THREE.TextureLoader().load(url);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAniso;
  const mesh = new THREE.Mesh(geo, billboardMaterial(tex));
  mesh.frustumCulled = false;
  scene.add(mesh);
  (window.__vegList = window.__vegList || []).push(mesh);
  return mesh;
}
function treeClumps(url, clumps, perMin, perMax, minH, maxH, aspect, rMin, rMax, pLo, pHi) {
  const pos = [], uv = [], cen = [], siz = [], idx = [];
  let v = 0;
  for (let c = 0; c < clumps; c++) {
    const lo = Math.floor((pLo === undefined ? 0 : pLo) * (roadSamples.length - 1));
    const hi = Math.floor((pHi === undefined ? 1 : pHi) * (roadSamples.length - 1));
    const s0 = roadSamples[lo + ((rand() * Math.max(1, hi - lo)) | 0)];
    const side = rand() < 0.5 ? 1 : -1;
    const a0 = rand() * 6.283;
    const rad = rMin + Math.pow(rand(), 0.8) * (rMax - rMin);
    const ccx = s0.x + Math.cos(a0) * rad * side, ccz = s0.z + Math.sin(a0) * rad * side;
    const dir = rand() * 6.283, len = 14 + rand() * 55;
    const n = perMin + Math.round(rand() * (perMax - perMin));
    for (let k = 0; k < n; k++) {
      const t = rand();
      const jitter = (rand() - 0.5) * 10;
      const x = ccx + Math.cos(dir) * (t - 0.5) * len + Math.cos(dir + 1.57) * jitter;
      const z = ccz + Math.sin(dir) * (t - 0.5) * len + Math.sin(dir + 1.57) * jitter;
      if (Math.abs(x) > SIZE * 0.48 || Math.abs(z) > SIZE * 0.48) continue;
      if (roadDistance(x, z).d < 40) continue;
      if (regionAt(z)[0] > 0.30) continue;   // no acacias in the basalt country
      if (z < 700 && z > 80) continue;        // nor on the canyon floor
    if (z < 700 && z > 80) continue;        // nor on the canyon floor
      const y = terrainH(x, z) - 0.15;
      const h = minH + rand() * (maxH - minH);
      const w = h * aspect * (0.85 + rand() * 0.3);
      const quad = [[-0.5, 0], [0.5, 0], [0.5, 1], [-0.5, 1]];
      const uvs = [[0, 0], [1, 0], [1, 1], [0, 1]];
      for (let q2 = 0; q2 < 4; q2++) {
        pos.push(quad[q2][0], quad[q2][1], 0);
        uv.push(uvs[q2][0], uvs[q2][1]);
        cen.push(x, y, z);
        siz.push(w, h);
      }
      idx.push(v, v + 1, v + 2, v, v + 2, v + 3);
      v += 4;
      shadowSpots.push([x, z, w * 0.9]);
      (window.__vegSpots = window.__vegSpots || []).push([x, z, y, h]);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('aCenter', new THREE.Float32BufferAttribute(cen, 3));
  geo.setAttribute('aSize', new THREE.Float32BufferAttribute(siz, 2));
  geo.setIndex(idx);
  const tex = new THREE.TextureLoader().load(url);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAniso;
  const mesh = new THREE.Mesh(geo, billboardMaterial(tex));
  mesh.frustumCulled = false;
  scene.add(mesh);
  (window.__vegList = window.__vegList || []).push(mesh);
  return mesh;
}
// treeField('./veg_tree.png', 120, 6.0, 12.0, 2.7, 16);  // dropped: bad billboard key at close range     // broad balanites / large tree
// veg_small stick belt dropped: read as yellow sticks at mid distance
// treeField('./veg_tree.png', 110, 3.4, 6.2, 2.4, 18, 60);  // dropped: billboard key reads as a smear at close range     // near-field trees along the track
// north (basalt country) stays sparse, sahel mid, green south thick
treeField('./veg_acacia1.png', 330, 2.6, 6.2, 2.15, 20, 130, 0.00, 0.42);   // sparse north + sahel edge
treeField('./veg_acacia1.png', 470, 2.6, 6.2, 2.15, 20, 150, 0.42, 1.00);   // sahel and south, near-mid
treeField('./veg_acacia2.png', 240, 2.4, 6.6, 2.50, 45, 215, 0.00, 0.45);
treeField('./veg_acacia2.png', 420, 2.4, 6.6, 2.50, 40, 235, 0.45, 1.00);
treeField('./veg_acacia3.png', 220, 2.2, 5.4, 1.85, 60, 270, 0.00, 0.45);
treeField('./veg_acacia3.png', 380, 2.2, 5.4, 1.85, 55, 290, 0.45, 1.00);
// treelines: clumps and belts that break the horizon, denser to the south
treeClumps('./veg_acacia3.png', 62, 5, 14, 2.4, 5.6, 1.95, 90, 430, 0.00, 0.40);
treeClumps('./veg_acacia2.png', 84, 6, 18, 2.6, 6.4, 2.35, 70, 420, 0.40, 0.75);
treeClumps('./veg_acacia1.png', 78, 8, 22, 2.8, 6.6, 2.25, 50, 380, 0.75, 1.00);

// distant treeline: a ragged ring at 700-1600 m that breaks the horizon line
// treeline ring disabled: read as dark smudges on the horizon

// soft contact shadow under every tree so nothing floats
{
  const geo = new THREE.PlaneGeometry(1, 1);
  geo.rotateX(-Math.PI / 2);
  const mat = new THREE.MeshBasicMaterial({
    map: shadowTex, transparent: true, depthWrite: false, fog: true, opacity: 0.9
  });
  const inst = new THREE.InstancedMesh(geo, mat, shadowSpots.length);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), p = new THREE.Vector3();
  shadowSpots.forEach(([x, z, w], i) => {
    p.set(x, terrainH(x, z) + 0.06, z);
    q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.4);
    sc.set(w * 1.5, 1, w * 1.05);
    m.compose(p, q, sc);
    inst.setMatrixAt(i, m);
  });
  inst.renderOrder = 1;
  scene.add(inst);
}


// ============================================================ towns
const townTex = (() => {
  const t = new THREE.TextureLoader().load('./dirt.jpg');
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = maxAniso;
  t.repeat.set(3, 3);
  return t;
})();
const wallNor = (() => {
  const t = new THREE.TextureLoader().load('./mat/rock_nor_gl_1k.jpg');
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(2, 2);
  t.anisotropy = maxAniso;
  return t;
})();
const mudTones = [
  [0xdccaaa, 0xc3ac8b],   // north: brick bleached pale by the desert sun
  [0xc9a985, 0xab8b6b],   // middle: the standard Sahel ochre
  [0xac8560, 0x8b684a],   // south: red-brown, darker mud from the wet season
];
let mudMat = new THREE.MeshStandardMaterial({ map: townTex, normalMap: wallNor, normalScale: new THREE.Vector2(0.5, 0.5), color: 0xc9a985, roughness: 0.97 });
let mudMat2 = new THREE.MeshStandardMaterial({ map: townTex, normalMap: wallNor, normalScale: new THREE.Vector2(0.7, 0.7), color: 0xab8b6b, roughness: 0.98 });
// walls vary building to building, but only a handful of shared materials so the merge stays cheap
const wallMats = [0xc9a985, 0xd6c1a0, 0xb2906c, 0x9c7f62, 0xcbb18d, 0xa8845f].map(c =>
  new THREE.MeshStandardMaterial({ map: townTex, normalMap: wallNor, normalScale: new THREE.Vector2(0.55, 0.55), color: c, roughness: 0.97 }));
const openMat = new THREE.MeshStandardMaterial({ color: 0x1d150f, roughness: 1 });
const thatchMat = new THREE.MeshStandardMaterial({ color: 0x9b7c4c, roughness: 0.98, flatShading: true });
const woodMat = new THREE.MeshStandardMaterial({ color: 0x6a533a, roughness: 0.95 });
const clothMats = [0x1d4356, 0x6b6252, 0x6d2c1e, 0x2a422e, 0x7a5f2c, 0x4a3f57]
  .map(c => new THREE.MeshStandardMaterial({ color: c, roughness: 0.93, side: THREE.DoubleSide }));
const skinMat = new THREE.MeshStandardMaterial({ color: 0x5a3a26, roughness: 0.9 });
const skinTones = [0x5a3a26, 0x6b462e, 0x7d5539].map(c => new THREE.MeshStandardMaterial({ color: c, roughness: 0.9 }));
const robeMats = [0xd8cdb8, 0x33506f, 0xa04a32, 0x6f7551, 0xc0a983]
  .map(c => new THREE.MeshStandardMaterial({ color: c, roughness: 0.95 }));

function box(w, h, d, mat, x, y, z, ry) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  if (ry) m.rotation.y = ry;
  m.castShadow = true; m.receiveShadow = true;
  return m;
}

// one compound: mud-brick rooms round a walled yard, flat roof, gate gap
function compound(g, x, z, rot, S) {
  const y0 = terrainH(x, z);
  const c = new THREE.Group();
  c.position.set(x, y0, z);
  c.rotation.y = rot;
  const hs = 0.80 + rand() * 0.55;
  const W = 9 * S, D = 8 * S, H = 2.9 * S * hs, T = 0.42;
  // yard walls, front wall split to leave a gate
  c.add(box(W, H, T, mudMat, 0, H / 2, -D / 2));
  c.add(box(T, H, D, mudMat, -W / 2, H / 2, 0));
  c.add(box(T, H, D, mudMat, W / 2, H / 2, 0));
  c.add(box(W * 0.34, H, T, mudMat, -W * 0.33, H / 2, D / 2));
  c.add(box(W * 0.34, H, T, mudMat, W * 0.33, H / 2, D / 2));
  // parapet posts along the front wall
  for (let k = -2; k <= 2; k++) {
    if (Math.abs(k) < 1) continue;
    c.add(box(0.34, 0.42, 0.34, mudMat2, k * W * 0.16, H + 0.21, D / 2));
  }
  // gate posts
  c.add(box(0.5, H * 1.08, 0.5, mudMat2, -W * 0.17, H * 0.54, D / 2));
  c.add(box(0.5, H * 1.08, 0.5, mudMat2, W * 0.17, H * 0.54, D / 2));
  // rooms along the back and one side, flat mud roof with a parapet
  const rh = 3.1 * S * (0.92 + rand() * 0.5);
  c.add(box(W * 0.78, rh, D * 0.34, mudMat2, 0, rh / 2, -D * 0.30));
  c.add(box(W * 0.30, rh * 0.94, D * 0.30, mudMat, -W * 0.32, rh * 0.47, D * 0.05));
  // second storey on some compounds: breaks the flat roofline
  if (rand() < 0.45) {
    const w2 = W * (0.30 + rand() * 0.22), d2 = D * (0.26 + rand() * 0.18);
    c.add(box(w2, rh * 0.82, d2, mudMat, W * (rand() - 0.5) * 0.30, rh + rh * 0.41, -D * 0.30));
    c.add(box(w2 * 1.06, 0.16, d2 * 1.06, mudMat2, W * (rand() - 0.5) * 0.30, rh + rh * 0.82 + 0.08, -D * 0.30));
  }
  // roof slab lip
  c.add(box(W * 0.80, 0.18, D * 0.36, mudMat, 0, rh + 0.09, -D * 0.30));
  // door recess
  c.add(box(0.95, 1.95 * S, 0.1, new THREE.MeshStandardMaterial({ color: 0x241a12, roughness: 1 }), -W * 0.12, 0.98 * S, -D * 0.30 + D * 0.17));
  // a couple of clay pots in the yard
  for (let k = 0; k < 3; k++) {
    const pot = new THREE.Mesh(new THREE.SphereGeometry(0.34 * S, 8, 6), mudMat2);
    pot.position.set((rand() - 0.5) * W * 0.5, 0.30 * S, (rand() - 0.3) * D * 0.4);
    pot.castShadow = true;
    c.add(pot);
  }
  g.add(c);
  return c;
}

// round thatched hut
function hut(g, x, z, S) {
  const y0 = terrainH(x, z);
  const h = new THREE.Group();
  h.position.set(x, y0, z);
  const r = 1.9 * S, wallH = 1.9 * S;
  const wall = new THREE.Mesh(new THREE.CylinderGeometry(r, r * 1.04, wallH, 12), mudMat2);
  wall.position.y = wallH / 2; wall.castShadow = true; wall.receiveShadow = true;
  h.add(wall);
  const roof = new THREE.Mesh(new THREE.ConeGeometry(r * 1.22, 1.9 * S, 12), thatchMat);
  roof.position.y = wallH + 0.95 * S; roof.castShadow = true;
  h.add(roof);
  g.add(h);
}

// market stall: four posts, a cloth awning, a table and goods
function stall(g, x, z, rot, S) {
  const y0 = terrainH(x, z);
  const s = new THREE.Group();
  s.position.set(x, y0, z);
  s.name = 'stall';
  s.rotation.y = rot;
  const w = 2.6 * S, d = 1.9 * S, ph = 2.25 * S;
  const px = [-w / 2, w / 2], pz = [-d / 2, d / 2];
  for (const a of px) for (const b of pz) {
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.07, ph, 6), woodMat);
    post.position.set(a, ph / 2, b); post.castShadow = true;
    s.add(post);
  }
  const cloth = new THREE.Mesh(new THREE.BoxGeometry(w * 1.16, 0.05, d * 1.3), clothMats[(rand() * clothMats.length) | 0]);
  cloth.position.set(0, ph + 0.10, 0);
  cloth.rotation.x = 0.13;
  cloth.castShadow = true;
  s.add(cloth);
  // table with goods
  s.add(box(w * 0.82, 0.10, d * 0.62, woodMat, 0, 0.86 * S, 0));
  for (let k = 0; k < 4; k++) {
    const gd = new THREE.Mesh(new THREE.SphereGeometry(0.16 * S, 6, 5), clothMats[(rand() * clothMats.length) | 0]);
    gd.position.set((rand() - 0.5) * w * 0.6, 0.96 * S, (rand() - 0.5) * d * 0.4);
    gd.scale.y = 0.7; gd.castShadow = true;
    s.add(gd);
  }
  // sacks on the ground
  for (let k = 0; k < 2; k++) {
    const sack = new THREE.Mesh(new THREE.CylinderGeometry(0.30 * S, 0.34 * S, 0.62 * S, 8), woodMat);
    sack.position.set(w * 0.5 + 0.4, 0.31 * S, (rand() - 0.5) * d);
    sack.castShadow = true;
    s.add(sack);
  }
  g.add(s);
}

// petrol station: pad, four columns, canopy, a pump and a kiosk
function petrolStation(g, x, z, rot) {
  const y0 = terrainH(x, z);
  const p = new THREE.Group();
  p.position.set(x, y0, z);
  p.name = 'petrol';
  p.rotation.y = rot;
  const pad = box(16, 0.18, 11, new THREE.MeshStandardMaterial({ color: 0x6f6a62, roughness: 0.95 }), 0, 0.09, 0);
  p.add(pad);
  const colH = 4.4;
  for (const a of [-5.2, 5.2]) for (const b of [-3.4, 3.4]) {
    p.add(box(0.36, colH, 0.36, new THREE.MeshStandardMaterial({ color: 0x7d786d, roughness: 0.95 }), a, colH / 2, b));
  }
  const canopy = box(12.4, 0.5, 8.4, new THREE.MeshStandardMaterial({ color: 0x8d887c, roughness: 0.95 }), 0, colH + 0.25, 0);
  p.add(canopy);
  const stripe = box(12.4, 0.22, 0.5, new THREE.MeshStandardMaterial({ color: 0x1f5c8a, roughness: 0.8 }), 0, colH + 0.55, 4.1);
  p.add(stripe);
  // pump island and pump
  p.add(box(0.9, 0.28, 2.4, new THREE.MeshStandardMaterial({ color: 0x8a857a, roughness: 0.9 }), -2.4, 0.14, 0));
  p.add(box(0.62, 1.55, 0.52, new THREE.MeshStandardMaterial({ color: 0x8a857a, roughness: 0.6, metalness: 0.2 }), -2.4, 1.05, 0));
  p.add(box(0.30, 0.42, 0.06, new THREE.MeshStandardMaterial({ color: 0x22262a, roughness: 0.5 }), -2.4, 1.35, 0.27));
  // kiosk
  p.add(box(4.2, 3.0, 3.4, mudMat2, 4.4, 1.5, -2.2));
  p.add(box(4.5, 0.2, 3.7, new THREE.MeshStandardMaterial({ color: 0x8d8880, roughness: 0.95 }), 4.4, 3.1, -2.2));
  p.add(box(1.0, 2.0, 0.1, new THREE.MeshStandardMaterial({ color: 0x241a12, roughness: 1 }), 4.4, 1.0, -0.45));
  g.add(p);
}

// a person: robe, head, shoulders, at a small scale that reads at driving distance
function person(g, x, z, scl) {
  if (roadDistance(x, z).d < 7.5) return null;
  const y0 = terrainH(x, z);
  const grp = new THREE.Group();
  grp.position.set(x, y0, z);
  grp.rotation.y = rand() * 6.283;
  const S = (scl || 1) * (0.94 + rand() * 0.14);
  const tall = 0.96 + rand() * 0.10;
  const robeMat = robeMats[(rand() * robeMats.length) | 0];
  const clothMat = clothMats[(rand() * clothMats.length) | 0];
  const sk = skinTones[(rand() * skinTones.length) | 0];
  // boubou / robe
  const robe = new THREE.Mesh(new THREE.CylinderGeometry(0.19 * S, 0.30 * S, 1.10 * S * tall, 8), robeMat);
  robe.position.y = 0.55 * S * tall; robe.castShadow = true; grp.add(robe);
  // shoulders
  const sh = new THREE.Mesh(new THREE.BoxGeometry(0.40 * S, 0.13 * S, 0.21 * S), robeMat);
  sh.position.y = 1.06 * S * tall; sh.castShadow = true; grp.add(sh);
  // arms with hands
  const armGeo = new THREE.CylinderGeometry(0.052 * S, 0.044 * S, 0.52 * S, 6);
  [-1, 1].forEach(sd => {
    const a = new THREE.Mesh(armGeo, clothMat);
    a.position.set(sd * 0.215 * S, 0.80 * S * tall, 0.015 * S);
    a.rotation.z = sd * 0.09; a.castShadow = true; grp.add(a);
    const hand = new THREE.Mesh(new THREE.SphereGeometry(0.050 * S, 6, 5), sk);
    hand.position.set(sd * 0.235 * S, 0.545 * S * tall, 0.03 * S); grp.add(hand);
  });
  // neck and head
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.043 * S, 0.048 * S, 0.08 * S, 6), sk);
  neck.position.y = 1.15 * S * tall; grp.add(neck);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.104 * S, 10, 8), sk);
  head.position.y = 1.255 * S * tall; head.castShadow = true; grp.add(head);
  // kufi cap or a wound turban
  if (rand() < 0.55) {
    const cap = new THREE.Mesh(new THREE.SphereGeometry(0.107 * S, 10, 6, 0, 6.283, 0, Math.PI * 0.55), clothMat);
    cap.position.y = 1.285 * S * tall; grp.add(cap);
  } else {
    const turban = new THREE.Mesh(new THREE.TorusGeometry(0.103 * S, 0.037 * S, 6, 12), robeMat);
    turban.position.y = 1.30 * S * tall; turban.rotation.x = Math.PI / 2; turban.castShadow = true; grp.add(turban);
  }
  g.add(grp);
}

// small Friday mosque: mud prayer hall, domed niche, square minaret
function mosque(g, x, z, rot, S) {
  const y0 = terrainH(x, z);
  const m = new THREE.Group();
  m.position.set(x, y0, z);
  m.name = 'minaret';
  m.rotation.y = rot;
  const W = 7.4 * S, D = 6.2 * S, H = 3.4 * S;
  m.add(box(W, H, D, mudMat, 0, H / 2, 0));
  m.add(box(W * 1.04, 0.16, D * 1.04, mudMat2, 0, H + 0.08, 0));
  // entry porch facing the road
  m.add(box(2.0 * S, H * 0.78, 0.9 * S, mudMat2, 0, H * 0.39, D / 2 + 0.4 * S));
  m.add(box(2.4 * S, 0.14, 1.5 * S, mudMat2, 0, H * 0.78 + 0.07, D / 2 + 0.5 * S));
  // small green dome on the porch
  const dome = new THREE.Mesh(new THREE.SphereGeometry(0.72 * S, 12, 8, 0, 6.283, 0, Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: 0x4c6f5a, roughness: 0.7 }));
  dome.position.set(0, H * 0.78 + 0.10, D / 2 + 0.5 * S);
  dome.castShadow = true;
  m.add(dome);
  // minaret
  const mh = 8.6 * S;
  m.add(box(1.5 * S, mh, 1.5 * S, mudMat2, -W * 0.44, mh / 2, -D * 0.34));
  m.add(box(1.85 * S, 0.18, 1.85 * S, mudMat, -W * 0.44, mh + 0.09, -D * 0.34));
  const cap = new THREE.Mesh(new THREE.ConeGeometry(1.0 * S, 1.5 * S, 4), mudMat2);
  cap.position.set(-W * 0.44, mh + 0.9 * S, -D * 0.34);
  cap.rotation.y = Math.PI / 4;
  cap.castShadow = true;
  m.add(cap);
  // windows as dark recesses
  const dark = new THREE.MeshStandardMaterial({ color: 0x241a12, roughness: 1 });
  for (let k = -1; k <= 1; k++) m.add(box(0.7 * S, 1.0 * S, 0.08, dark, k * W * 0.26, H * 0.62, D / 2 + 0.02));
  m.add(box(0.5 * S, 1.1 * S, 0.08, dark, -W * 0.44, mh - 1.1 * S, -D * 0.34 + 0.78 * S));
  g.add(m);
  return m;
}

// a road-side shop: one room open to the street, awning, goods out front
function shop(g, x, z, rot, S) {
  const y0 = terrainH(x, z);
  const sh = new THREE.Group();
  sh.position.set(x, y0, z);
  sh.name = 'shop';
  sh.rotation.y = rot;
  const W = 5.2 * S, D = 4.0 * S, H = 2.9 * S;
  sh.add(box(W, H, D, mudMat2, 0, H / 2, 0));
  sh.add(box(W * 1.05, 0.16, D * 1.05, mudMat, 0, H + 0.08, 0));
  const dark = new THREE.MeshStandardMaterial({ color: 0x1e150f, roughness: 1 });
  sh.add(box(W * 0.62, H * 0.72, 0.10, dark, 0, H * 0.40, D / 2 + 0.03));
  // awning over the opening
  const aw = new THREE.Mesh(new THREE.PlaneGeometry(W * 0.86, 1.9 * S), clothMats[(rand() * clothMats.length) | 0]);
  aw.position.set(0, H * 0.80, D / 2 + 0.95 * S);
  aw.rotation.x = -Math.PI / 2 + 0.22;
  aw.castShadow = true;
  sh.add(aw);
  for (const sx of [-W * 0.40, W * 0.40]) {
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, H * 0.80, 6), woodMat);
    post.position.set(sx, H * 0.40, D / 2 + 1.8 * S);
    sh.add(post);
  }
  g.add(sh);
  return sh;
}

// one free-standing mud-brick building: foundation, parapet, door, windows, optional roof room
function block(g, x, z, rot, S, facing) {
  const y0 = terrainH(x, z);
  const b = new THREE.Group();
  b.position.set(x, y0, z);
  b.name = 'block';
  b.rotation.y = rot;
  const W = (5.6 + rand() * 3.6) * S, D = (5.0 + rand() * 3.0) * S, H = (2.5 + rand() * 1.8) * S;
  // not every compound in a Chadian town is finished or the same: some are bare block, some are
  // rendered and painted, a few are still going up with rebar out of the top
  const unfinished = rand() < 0.13;
  const painted = !unfinished && rand() < 0.22;
  const metalRoof = !unfinished && rand() < 0.26;
  const dark = openMat;
  const wall = wallMats[Math.abs(Math.round(x * 7 + z * 13)) % wallMats.length];
  let roadSide = facing || 0;
  b.add(box(W + 0.5, 0.70, D + 0.5, mudMat2, 0, -0.14, 0));
  b.add(box(W, H, D, wall, 0, H / 2, 0));
  b.add(box(W + 0.24, 0.20, D + 0.24, mudMat2, 0, H + 0.10, 0));
  // openings: a door on the road-facing wall of every building, windows on every wall,
  // a different arrangement on each. rand() is restored afterwards so the town layout is unchanged.
  {
    const __s0 = seed;
    // a framed opening: a mud-brick surround standing proud of the wall, a dark recess inside it
    const cut = (ax, sg, u, y, w, h, leaf) => {
      if (ax === 'x') {
        const xf = sg * (W / 2);
        if (leaf) {
          // a door is not a panel on the wall: a dark opening, two leaves set back inside it,
          // a mud surround standing proud on all four sides, and a worn sill at the foot
          b.add(box(0.05, h + 0.02, w + 0.02, dark, xf + sg * 0.025, y, u));
          const lw = (w - 0.13) / 2 - 0.02, lx = xf + sg * 0.050;
          b.add(box(0.05, h - 0.09, lw, woodMat, lx, y - 0.03, u - lw / 2 - 0.025));
          b.add(box(0.05, h - 0.09, lw, woodMat, lx, y - 0.03, u + lw / 2 + 0.025));
          b.add(box(0.15, 0.15, w + 0.40, mudMat2, xf + sg * 0.075, y + h / 2 + 0.06, u));
          b.add(box(0.15, h + 0.12, 0.14, mudMat2, xf + sg * 0.075, y + 0.02, u - w / 2 - 0.13));
          b.add(box(0.15, h + 0.12, 0.14, mudMat2, xf + sg * 0.075, y + 0.02, u + w / 2 + 0.13));
          b.add(box(0.24, 0.16, w + 0.40, mudMat2, xf + sg * 0.11, y - h / 2 + 0.05, u));
        } else {
          b.add(box(0.12, h + 0.20, w + 0.22, mudMat2, xf + sg * 0.06, y, u));
          b.add(box(0.07, h, w, dark, xf + sg * 0.135, y, u));
        }
      } else {
        const zf = sg * (D / 2);
        b.add(box(w + 0.22, h + 0.20, 0.12, mudMat2, u, y, zf + sg * 0.06));
        b.add(box(w, h, 0.07, dark, u, y, zf + sg * 0.135));
        if (leaf) b.add(box(w - 0.14, h - 0.14, 0.07, woodMat, u, y - 0.02, zf + sg * 0.150));
      }
    };
    // the road runs along local Z, so the walls that face the street are the local X faces
    if (!roadSide) roadSide = rand() < 0.5 ? 1 : -1;
    const fs = roadSide;
    const doorH = Math.min(2.25 * S, H * 0.78);
    const doorW = 1.25 + rand() * 0.35;
    const doorU = (rand() - 0.5) * D * 0.40;
    cut('x', fs, doorU, doorH / 2, doorW, doorH, true);
    const win = (ax, sg, span, hasAvoid, avoid) => {
      const n = 1 + (rand() < 0.55 ? 1 : 0);
      for (let i = 0; i < n; i++) {
        const ww = 0.72 + rand() * 0.34, wh = ww * (0.95 + rand() * 0.30);
        let uu = (rand() - 0.5) * span * 0.56 + (i - (n - 1) / 2) * span * 0.28;
        if (hasAvoid && Math.abs(uu - avoid) < doorW / 2 + ww / 2 + 0.18) {
          uu = avoid + (uu >= avoid ? 1 : -1) * (doorW / 2 + ww / 2 + 0.30);
        }
        if (Math.abs(uu) > span / 2 - ww / 2 - 0.20) continue;
        cut(ax, sg, uu, H * (0.46 + rand() * 0.24), ww, wh);
      }
    };
    win('x', fs, D, true, doorU);
    win('x', -fs, D, false, 0);
    win('z', 1, W, false, 0);
    win('z', -1, W, false, 0);
    if (rand() < 0.7) {
      const ww = 0.72 + rand() * 0.32;
      const uu = doorU + (doorU >= 0 ? -1 : 1) * (doorW / 2 + ww / 2 + 0.36);
      if (Math.abs(uu) < D / 2 - ww / 2 - 0.20) cut('x', fs, uu, H * (0.50 + rand() * 0.16), ww, ww * (0.95 + rand() * 0.3));
    }
    seed = __s0;
  }
  // parapet posts along the roof edge
  if (!unfinished) for (let k = -1; k <= 1; k++) b.add(box(0.30, 0.34, 0.30, mudMat2, k * W * 0.30, H + 0.37, D / 2 - 0.10));
  // a roof room on some, which breaks the skyline
  if (!unfinished && !metalRoof && rand() < 0.45) {
    const w2 = W * (0.34 + rand() * 0.22), d2 = D * (0.32 + rand() * 0.20), h2 = H * (0.42 + rand() * 0.30);
    b.add(box(w2, h2, d2, mudMat, (rand() - 0.5) * (W - w2) * 0.7, H + h2 / 2, (rand() - 0.5) * (D - d2) * 0.5));
    b.add(box(w2 + 0.16, 0.14, d2 + 0.16, mudMat2, (rand() - 0.5) * (W - w2) * 0.7, H + h2 + 0.07, (rand() - 0.5) * (D - d2) * 0.5));
  }
  // a low courtyard wall on one side, standing clear of the house
  if (rand() < 0.5) {
    const side = (rand() < 0.5 ? -1 : 1) * -roadSide;
    const wl = W * (0.9 + rand() * 0.5), wh = (1.5 + rand() * 0.5) * S;
    b.add(box(0.34, wh, D * 1.5, mudMat2, side * (W / 2 + 2.4 * S), wh / 2, 0));
    b.add(box(wl * 0.42, wh, 0.34, mudMat2, side * (W / 2 + 1.2 * S), wh / 2, D * 0.75));
  }
  // a painted frontage, the way a shop or a house on the street is picked out in blue or ochre
  if (painted) {
    const pc = [0x2f6f8f, 0x8a3b2a, 0x2f6b4a, 0xc9b06a, 0xd8d2c4][(rand() * 5) | 0];
    const pm = new THREE.MeshStandardMaterial({ color: pc, roughness: 0.86 });
    b.add(box(0.07, H * 0.60, D * 0.92, pm, roadSide * (W / 2 + 0.05), H * 0.40, 0));
  }
  // corrugated sheet roof on some, with the sheets a little proud of the wall
  if (metalRoof) {
    const cm = new THREE.MeshStandardMaterial({ color: 0x8d8a83, roughness: 0.62, metalness: 0.45 });
    const rr = box(W + 0.5, 0.07, D + 0.5, cm, 0, H + 0.10, 0);
    rr.rotation.z = (rand() - 0.5) * 0.05;
    b.add(rr);
  }
  // an unfinished block: no parapet, no roof, rebar out of the top course
  if (unfinished) {
    const rebMat = new THREE.MeshStandardMaterial({ color: 0x6b5a4a, roughness: 0.9, metalness: 0.35 });
    for (let i = 0; i < 7; i++) {
      const rx = (rand() - 0.5) * W * 0.82, rz = (rand() - 0.5) * D * 0.82;
      const rh = 0.45 + rand() * 0.55;
      b.add(box(0.06, rh, 0.06, rebMat, rx, H + rh / 2, rz));
    }
    b.add(box(W, 0.16, D, mudMat2, 0, H + 0.08, 0));
  }
  g.add(b);
  return b;
}

// square mud minaret, the landmark the skyline needs
function minaret(g, x, z, rot, S) {
  const y0 = terrainH(x, z);
  const m = new THREE.Group();
  m.position.set(x, y0, z);
  m.rotation.y = rot;
  const h = (8.5 + rand() * 2.5) * S;
  m.add(box(2.3 * S, 0.7, 2.3 * S, mudMat2, 0, -0.10, 0));
  m.add(box(1.55 * S, h, 1.55 * S, mudMat, 0, h / 2, 0));
  m.add(box(1.95 * S, 0.20, 1.95 * S, mudMat2, 0, h * 0.62, 0));
  m.add(box(1.85 * S, 0.20, 1.85 * S, mudMat2, 0, h + 0.10, 0));
  const cap = new THREE.Mesh(new THREE.ConeGeometry(1.05 * S, 1.6 * S, 4), mudMat2);
  cap.position.y = h + 0.9 * S; cap.rotation.y = Math.PI / 4; cap.castShadow = true;
  m.add(cap);
  const dark = new THREE.MeshStandardMaterial({ color: 0x1d150f, roughness: 1 });
  m.add(box(0.42 * S, 0.8 * S, 0.10, dark, 0, h * 0.80, 0.80 * S));
  g.add(m);
  return m;
}

// an unpaved town still has a street: compacted earth, darker and tighter than the open ground
const dirtStreetMat = new THREE.MeshStandardMaterial({ color: 0x7d6349, roughness: 1, metalness: 0, side: THREE.DoubleSide });
const tarMat = (() => {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g2 = c.getContext('2d');
  const img = g2.createImageData(64, 64);
  for (let i = 0; i < 64 * 64; i++) {
    const n = 132 + Math.random() * 118;
    img.data[i * 4] = n * 0.94; img.data[i * 4 + 1] = n * 0.97; img.data[i * 4 + 2] = n;
    img.data[i * 4 + 3] = 255;
  }
  g2.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = maxAniso;
  return new THREE.MeshStandardMaterial({ color: 0x3f4245, map: tex, roughness: 0.94, metalness: 0, side: THREE.DoubleSide });
})();
function tarmacStrip(i0, metres, halfW, mat) {
  // a street is flush with the ground it runs through. The surface is one level per
  // cross-section (the centre's ground height) and its edges ramp down onto the terrain,
  // so no lip stands above the tarmac and no trench is cut beside it.
  const j1 = Math.min(roadSamples.length - 2, i0 + 1);
  const step = Math.hypot(roadSamples[j1].x - roadSamples[i0].x, roadSamples[j1].z - roadSamples[i0].z) || 1;
  const span = Math.max(3, Math.round(metres / step));
  const SK = 2.6;                      // shoulder ramp width
  const pos = [], uv = [], idx = [];
  let v = 0;
  for (let k = -span; k <= span; k++) {
    const i = Math.max(1, Math.min(roadSamples.length - 2, i0 + k));
    const a2 = roadSamples[i - 1], b2 = roadSamples[i + 1];
    const hd2 = Math.atan2(b2.x - a2.x, b2.z - a2.z);
    const rx2 = Math.cos(hd2), rz2 = -Math.sin(hd2);
    const cx = roadSamples[i].x, cz = roadSamples[i].z;
    const vv = k * step / 5.5;
    for (const sg of [-1, 1]) {
      const ox = cx + rx2 * sg * (halfW + SK), oz = cz + rz2 * sg * (halfW + SK);
      const ex = cx + rx2 * sg * halfW, ez = cz + rz2 * sg * halfW;
      pos.push(ox, terrainH(ox, oz) + 0.012, oz);   // outer edge sits on the ground
      uv.push(sg < 0 ? 0.0 : 1.0, vv);
      pos.push(ex, terrainH(ex, ez) + 0.055, ez);    // street surface follows the ground it lies on
      uv.push(sg < 0 ? 0.16 : 0.84, vv);
    }
    if (k > -span) {
      const q = v - 4;
      idx.push(q + 0, q + 1, q + 4, q + 1, q + 5, q + 4);        // left ramp
      idx.push(q + 1, q + 2, q + 5, q + 2, q + 6, q + 5);        // street
      idx.push(q + 2, q + 3, q + 6, q + 3, q + 7, q + 6);        // right ramp
    }
    v += 4;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const m = new THREE.Mesh(geo, mat || tarMat);
  m.receiveShadow = true;
  scene.add(m);
  return m;
}

function buildTown(frac, size) {
  // each town gets its own pair of mud materials, so the north reads bleached and the
  // south reads dark and red instead of all seven sharing one palette
  {
    const tone = mudTones[frac < 0.32 ? 0 : (frac < 0.78 ? 1 : 2)];
    mudMat = new THREE.MeshStandardMaterial({ map: townTex, normalMap: wallNor, normalScale: new THREE.Vector2(0.5, 0.5), color: tone[0], roughness: 0.97 });
    mudMat2 = new THREE.MeshStandardMaterial({ map: townTex, normalMap: wallNor, normalScale: new THREE.Vector2(0.7, 0.7), color: tone[1], roughness: 0.98 });
  }
  const i = Math.max(4, Math.min(roadSamples.length - 5, Math.floor(roadSamples.length * frac)));
  const a = roadSamples[i], b = roadSamples[i + 2];
  const hd = Math.atan2(b.x - a.x, b.z - a.z);
  const rx = Math.cos(hd), rz = -Math.sin(hd);   // right of travel
  const S = size || 1;
  const g = new THREE.Group();
  const at = (along, side) => [a.x + Math.sin(hd) * along + rx * side, a.z + Math.cos(hd) * along + rz * side];

  // the street: two tight rows of houses, facades close to the shoulder, a courtyard
  // wall in nearly every gap so the frontage reads as one continuous built wall
  for (const sd of [1, -1]) {
    let prev = null;
    for (let k = 0; k < 19; k++) {
      const along = -100 + k * 10.6 + (rand() - 0.5) * 1.7;
      const side = sd * (16.0 + rand() * 2.4);
      const [x, z] = at(along, side);
      block(g, x, z, hd + (rand() - 0.5) * 0.10, S * (1.02 + rand() * 0.30), -sd);
      if (prev) {
        const gap = Math.hypot(x - prev[0], z - prev[1]);
        if (gap > 1.2 && rand() < 0.86) {
          const mx = (x + prev[0]) / 2, mz = (z + prev[1]) / 2;
          const len = gap - 4.4 * S;
          if (len > 0.8) {
            const y0 = terrainH(mx, mz);
            const wall = box(0.34, 1.85 * S, len, mudMat2, mx, y0 + 0.92 * S, mz);
            wall.rotation.y = Math.atan2(x - prev[0], z - prev[1]);
            g.add(wall);
          }
        }
      }
      prev = [x, z];
    }
  }
  // a second row set back behind the frontage so the town has depth behind the street
  for (const sd of [1, -1]) {
    for (let k = 0; k < 14; k++) {
      const along = -98 + k * 14.6 + (rand() - 0.5) * 3.2;
      const side = sd * (26 + rand() * 9);
      const [x, z] = at(along, side);
      block(g, x, z, hd + (rand() - 0.5) * 0.45, S * (0.85 + rand() * 0.32), rand() < 0.5 ? 1 : -1);
    }
  }
  // the mosque: one hall set back, and the minaret beside it
  {
    const [x, z] = at(14, 34);
    block(g, x, z, hd - 0.18, S * 1.15);
    const [mx, mz] = at(14, 24);
    minaret(g, mx, mz, hd - 0.18, S * 1.1);
  }
  // a few round huts further back
  for (let k = 0; k < 12; k++) {
    const along = -78 + rand() * 156;
    const side = (rand() < 0.5 ? 1 : -1) * (38 + rand() * 24);
    const [x, z] = at(along, side);
    hut(g, x, z, S * (0.85 + rand() * 0.3));
  }
  // market: two tight rows of stalls facing each other across a walking lane
  for (let k = 0; k < 14; k++) {
    const along = -34 + k * 5.7 + (rand() - 0.5) * 1.0;
    const [x, z] = at(along, 11.2 + rand() * 0.8);
    stall(g, x, z, hd + Math.PI / 2 + (rand() - 0.5) * 0.22, S);
  }
  for (let k = 0; k < 11; k++) {
    const along = -28 + k * 7.2 + (rand() - 0.5) * 1.5;
    const [x, z] = at(along, 18.0 + rand() * 1.4);
    stall(g, x, z, hd - Math.PI / 2 + (rand() - 0.5) * 0.22, S);
  }
  // shops with awnings facing the street on the other shoulder
  for (let k = 0; k < 9; k++) {
    const along = -46 + k * 11.6 + (rand() - 0.5) * 2.6;
    const [x, z] = at(along, -(12.0 + rand() * 1.6));
    shop(g, x, z, hd + Math.PI + (rand() - 0.5) * 0.16, S * (0.9 + rand() * 0.22));
  }
  // the three big towns have a tarmac street through them; the north stays dirt
  {
    const paved = frac >= 0.30;   // sealed towns everywhere the road is sealed
    tarmacStrip(i, 150, 4.3, paved ? tarMat : dirtStreetMat);
  }
  // petrol station out past the market
  {
    const [x, z] = at(64, -25);
    petrolStation(g, x, z, hd + Math.PI / 2);
  }
  // people: packed in the market lane, along the shoulders, by the shops. none in the lane itself
  for (let k = 0; k < 66; k++) {
    const r = rand();
    let along, side;
    if (r < 0.58) { along = -36 + rand() * 84; side = 9.6 + rand() * 9.8; }
    else if (r < 0.82) { along = -92 + rand() * 186; side = (rand() < 0.5 ? 1 : -1) * (8.6 + rand() * 2.0); }
    else { along = -48 + rand() * 98; side = -(9.4 + rand() * 5.5); }
    const [x, z] = at(along, side);
    person(g, x, z, 0.95 + rand() * 0.16);
  }
  scene.add(g);
  window.__towns = (window.__towns || []).concat([[Math.round(a.x), Math.round(a.z)]]);
  g.userData.c = { x: a.x, z: a.z };
  (window.__townGroups = window.__townGroups || []).push(g);
  return g;
}
window.__roadAt = (frac) => {
  const i = Math.max(4, Math.min(roadSamples.length - 5, Math.floor(roadSamples.length * frac)));
  const a = roadSamples[i], b = roadSamples[i + 2];
  return { i, x: a.x, z: a.z, y: a.y, hd: Math.atan2(b.x - a.x, b.z - a.z), surf: a.surf };
};
buildTown(0.865, 1.30);
buildTown(0.62, 1.30);
for (const tf of [0.030, 0.160, 0.355, 0.720, 0.985]) buildTown(tf, 1.05);

// ============================================================ solid world
// buildings and trees are walls: a 26 m bucket grid so the per-step test only
// looks at what is actually beside the truck
const SOLIDS = (() => {
  const CELL = 26, cells = new Map();
  const kk = (cx, cz) => cx * 10007 + cz;
  const put = (x, z, item) => {
    const k = kk(Math.floor(x / CELL), Math.floor(z / CELL));
    let a = cells.get(k); if (!a) cells.set(k, a = []);
    a.push(item);
  };
  const box3 = new THREE.Box3();
  let nBox = 0, nTree = 0;
  (window.__townGroups || []).forEach(g => {
    g.children.forEach(ch => {
      // a town child is turned to follow the street, so its axis-aligned box is much bigger
      // than the thing itself: a 9 by 7 m block at 45 degrees becomes an 11 by 11 m box, and
      // those inflated boxes were reaching into the driving lane. measure the child with its
      // own rotation removed and keep the angle, so the test matches what is drawn.
      const rot = ch.rotation ? ch.rotation.y : 0;
      if (ch.rotation) ch.rotation.y = 0;
      ch.updateMatrixWorld(true);
      box3.setFromObject(ch);
      if (ch.rotation) { ch.rotation.y = rot; ch.updateMatrixWorld(true); }
      if (!isFinite(box3.min.x) || !isFinite(box3.max.x)) return;
      const sx = box3.max.x - box3.min.x, sz = box3.max.z - box3.min.z;
      if (Math.min(sx, sz) < 1.1) return;              // people and small props are not walls
      const b = { x: (box3.min.x + box3.max.x) / 2, z: (box3.min.z + box3.max.z) / 2, hx: sx / 2, hz: sz / 2, rot: rot, box: true, name: ch.name || '' };
      // the lane is sacred: anything whose footprint can reach within 8 m of the centreline
      // stops being a wall, so no layout change can ever put an invisible one in his way again
      if (roadDistance(b.x, b.z).d - Math.hypot(b.hx, b.hz) < 9.0) return;
      nBox++;
      for (let cx = Math.floor((b.x - b.hx) / CELL); cx <= Math.floor((b.x + b.hx) / CELL); cx++)
        for (let cz = Math.floor((b.z - b.hz) / CELL); cz <= Math.floor((b.z + b.hz) / CELL); cz++) {
          const k = kk(cx, cz); let a = cells.get(k); if (!a) cells.set(k, a = []);
          if (a.indexOf(b) < 0) a.push(b);
        }
    });
  });
  (window.__vegSpots || []).forEach(sp => {
    const r = Math.max(0.6, Math.min(1.15, sp[3] * 0.12));
    put(sp[0], sp[1], { x: sp[0], z: sp[1], r: r });
    nTree++;
  });
  window.__solids = { cells, kk, CELL, nBox, nTree };
  return window.__solids;
})();

// static town geometry merged by material: ~3.7k draw calls was the stutter
{
  let before = 0, after = 0;
  (window.__townGroups || []).forEach(g => {
    const meshes = [];
    g.traverse(o => { if (o.isMesh) meshes.push(o); });
    before += meshes.length;
    if (!meshes.length) return;
    g.updateMatrixWorld(true);
    const byMat = new Map();
    meshes.forEach(o => {
      const m = Array.isArray(o.material) ? o.material[0] : o.material;
      if (!m) return;
      let arr = byMat.get(m); if (!arr) byMat.set(m, arr = []);
      const gg = o.geometry.clone();
      gg.applyMatrix4(o.matrixWorld);
      arr.push(gg);
    });
    const merged = new THREE.Group();
    byMat.forEach((geos, mat) => {
      let geo = null;
      try { geo = geos.length === 1 ? geos[0] : mergeGeometries(geos, false); } catch (e) { geo = null; }
      if (!geo) { geos.forEach(gg => { const m2 = new THREE.Mesh(gg, mat); m2.castShadow = true; m2.receiveShadow = true; merged.add(m2); }); return; }
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = true; mesh.receiveShadow = true;
      merged.add(mesh);
    });
    g.clear();
    g.add(merged);
    after += merged.children.length;
  });
  window.__townDraws = { before: before, after: after };
}

function solidHit(px, pz, rad) {
  const CELL = SOLIDS.CELL;
  const cx = Math.floor(px / CELL), cz = Math.floor(pz / CELL);
  for (let ix = cx - 1; ix <= cx + 1; ix++) for (let iz = cz - 1; iz <= cz + 1; iz++) {
    const a = SOLIDS.cells.get(SOLIDS.kk(ix, iz)); if (!a) continue;
    for (let i = 0; i < a.length; i++) {
      const o = a[i];
      if (o.box) {
        // test against the box as it is turned, not its axis-aligned shadow
        let lx = px - o.x, lz = pz - o.z;
        if (o.rot) {
          const cs = Math.cos(o.rot), sn = Math.sin(o.rot);
          const tx = lx * cs - lz * sn; lz = lx * sn + lz * cs; lx = tx;
        }
        const qx = Math.max(-o.hx, Math.min(lx, o.hx));
        const qz = Math.max(-o.hz, Math.min(lz, o.hz));
        const dx = lx - qx, dz = lz - qz;
        if (dx * dx + dz * dz < rad * rad) return { o, qx: o.x, qz: o.z, dx: dx, dz: dz, inside: (lx === qx && lz === qz) };
      } else {
        const dx = px - o.x, dz = pz - o.z, need = o.r + rad;
        if (dx * dx + dz * dz < need * need) return { o, qx: o.x, qz: o.z, dx: dx, dz: dz, inside: false };
      }
    }
  }
  return null;
}


// ============================================================ traffic
// cars running the road both ways, one lane each side
const TRAFFIC = (() => {
  const N = roadSamples.length;
  let seg = 4;
  { let sum = 0; for (let i = 1; i < 40; i++) sum += Math.hypot(roadSamples[i].x - roadSamples[i - 1].x, roadSamples[i].z - roadSamples[i - 1].z); seg = sum / 39 || 4; }
  // a real pickup, not a painted box: Land Cruiser 70 / الشاص proportions, nose at +Z.
  // body 5.2 m, track 1.52 m, 3.18 m wheelbase, wheels 0.78 m across the tread.
  const COLORS = [0xe8e8e4, 0xb9bcc0, 0xd9cbb0, 0xc9b18a, 0x22304a, 0x1b2436, 0x2f4436, 0x5d6350,
                  0x5c1f24, 0xa32a24, 0x1a1b1d, 0x6b6f72, 0x7f97a8, 0xb5651d];
  const paints = COLORS.map(c => new THREE.MeshStandardMaterial({ color: c, roughness: 0.34, metalness: 0.45 }));
  const glass = new THREE.MeshStandardMaterial({ color: 0x141c22, roughness: 0.07, metalness: 0.72 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x14151a, roughness: 0.82, metalness: 0.06 });
  const chrome = new THREE.MeshStandardMaterial({ color: 0xb9bec4, roughness: 0.24, metalness: 0.92 });
  const lamp = new THREE.MeshStandardMaterial({ color: 0xfff3d0, roughness: 0.3, metalness: 0.1, emissive: 0x2e2410 });
  const tyre = dark;
  const wheelGeo = new THREE.CylinderGeometry(0.39, 0.39, 0.29, 12);
  const rimGeo = new THREE.CylinderGeometry(0.21, 0.21, 0.30, 10);
  const B = (w, h, d, mat, x, y, z) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat); m.position.set(x, y, z); m.castShadow = true; return m; };
  function makeCar(kind) {
    const g = new THREE.Group();
    const paint = paints[(rand() * paints.length) | 0];
    const cabLong = kind === 1;                 // 1 = double cab
    const W = 1.79;
    // chassis and floor
    g.add(B(W * 0.94, 0.20, 4.9, dark, 0, 0.60, 0));
    // main body sides, from the nose to the tail
    g.add(B(W, 0.46, 4.95, paint, 0, 0.92, -0.02));
    // bonnet, slightly proud and sloping down to the grille
    g.add(B(W * 0.97, 0.13, 1.44, paint, 0, 1.19, 1.80));
    g.add(B(W * 0.99, 0.34, 0.30, paint, 0, 1.00, 2.44));
    // cabin: windscreen slope, roof, back wall
    const cabFront = cabLong ? 1.06 : 1.10;
    const cabBack = cabLong ? -0.62 : -0.18;
    g.add(B(W * 0.96, 0.62, cabFront - cabBack, paint, 0, 1.30, (cabFront + cabBack) / 2));   // waist
    const roofY = 2.00, roofFront = cabFront - 0.42, roofBack = cabBack + 0.02;
    g.add(B(W * 0.90, 0.10, roofFront - roofBack, paint, 0, roofY, (roofFront + roofBack) / 2));  // roof
    // pillars and glass: windscreen, side windows, back window
    const ws = B(W * 0.86, 0.78, 0.07, glass, 0, 1.62, cabFront - 0.19);
    ws.rotation.x = -0.50; g.add(ws);
    const rw = B(W * 0.84, 0.56, 0.07, glass, 0, 1.66, roofBack + 0.05);
    rw.rotation.x = 0.10; g.add(rw);
    for (const sx of [-1, 1]) {
      const side = B(0.05, 0.52, (roofFront - roofBack) * 0.86, glass, sx * W * 0.455, 1.68, (roofFront + roofBack) / 2);
      g.add(side);
      const ap = B(0.06, 0.60, 0.10, paint, sx * W * 0.455, 1.66, roofFront + 0.02);   // A pillar
      ap.rotation.x = -0.50; g.add(ap);
      const cp = B(0.06, 0.58, 0.09, paint, sx * W * 0.455, 1.66, roofBack + 0.06);    // C pillar
      g.add(cp);
    }
    // load bed: floor, two sides, tailgate
    const bedFront = cabBack, bedBack = -2.52, bedY = 1.14;
    g.add(B(W * 0.98, 0.10, bedFront - bedBack, paint, 0, bedY, (bedFront + bedBack) / 2));
    for (const sx of [-1, 1]) g.add(B(0.09, 0.50, bedFront - bedBack, paint, sx * W * 0.455, bedY + 0.24, (bedFront + bedBack) / 2));
    g.add(B(W * 0.98, 0.50, 0.09, paint, 0, bedY + 0.24, bedBack));
    g.add(B(W * 0.92, 0.06, bedFront - bedBack - 0.1, dark, 0, bedY + 0.06, (bedFront + bedBack) / 2));
    // wheel arches in black plastic, wheels set out to the right track
    for (const [az, ax] of [[1.62, 1], [-1.56, 1]]) {
      for (const sx of [-1, 1]) {
        g.add(B(0.13, 0.30, 1.16, dark, sx * (W * 0.5 + 0.02), 0.86, az));
        const wh = new THREE.Mesh(wheelGeo, tyre); wh.rotation.z = Math.PI / 2;
        wh.position.set(sx * 0.76, 0.39, az); wh.castShadow = true; g.add(wh);
        const rim = new THREE.Mesh(rimGeo, chrome); rim.rotation.z = Math.PI / 2;
        rim.position.set(sx * 0.765, 0.39, az); g.add(rim);
      }
    }
    // front: grille, slats, round lamps, bumper. rear: bumper and tail lamps
    g.add(B(W * 0.78, 0.40, 0.08, dark, 0, 0.98, 2.58));
    for (let k = 0; k < 3; k++) g.add(B(W * 0.74, 0.04, 0.05, chrome, 0, 0.86 + k * 0.13, 2.62));
    for (const sx of [-1, 1]) {
      const hl = new THREE.Mesh(new THREE.CylinderGeometry(0.115, 0.115, 0.07, 12), lamp);
      hl.rotation.x = Math.PI / 2; hl.position.set(sx * 0.58, 1.03, 2.61); g.add(hl);
      g.add(B(0.22, 0.16, 0.06, lamp, sx * 0.72, 0.98, -2.56));
      g.add(B(0.07, 0.10, 0.22, dark, sx * (W * 0.5 + 0.06), 1.62, cabFront - 0.34));   // mirror arm
      g.add(B(0.05, 0.20, 0.13, dark, sx * (W * 0.5 + 0.14), 1.56, cabFront - 0.36));   // mirror head
    }
    g.add(B(W * 1.02, 0.16, 0.16, chrome, 0, 0.72, 2.62));
    g.add(B(W * 1.00, 0.14, 0.14, chrome, 0, 0.74, -2.58));
    g.add(B(W * 0.55, 0.10, 0.05, chrome, 0, 1.24, 2.62));    // badge strip
    // exhaust and a step under each door
    g.add(B(0.10, 0.10, 0.30, dark, 0.52, 0.50, -2.62));
    for (const sx of [-1, 1]) g.add(B(0.16, 0.06, 1.5, dark, sx * (W * 0.5 + 0.03), 0.62, 0.15));
    g.traverse(o => { o.frustumCulled = true; });
    // one mesh per material instead of forty parts
    {
      const parts = [];
      g.traverse(o => { if (o.isMesh) parts.push(o); });
      g.updateMatrixWorld(true);
      const byMat = new Map();
      parts.forEach(o => {
        const m = Array.isArray(o.material) ? o.material[0] : o.material;
        let arr = byMat.get(m); if (!arr) byMat.set(m, arr = []);
        const gg = o.geometry.clone(); gg.applyMatrix4(o.matrix);
        arr.push(gg);
      });
      g.clear();
      byMat.forEach((geos, mat) => {
        let geo = null;
        try { geo = geos.length === 1 ? geos[0] : mergeGeometries(geos, false); } catch (e) { geo = null; }
        if (!geo) { geos.forEach(gg => g.add(new THREE.Mesh(gg, mat))); return; }
        const mesh = new THREE.Mesh(geo, mat);
        mesh.castShadow = false; mesh.receiveShadow = true;
        g.add(mesh);
      });
    }
    scene.add(g);
    return g;
  }
  const cars = [];
  const COUNT = 34;
  for (let i = 0; i < COUNT; i++) {
    const dir = i % 2 === 0 ? 1 : -1;
    const kind = rand() < 0.35 ? 1 : 0;
    const lane0 = (dir > 0 ? 1 : -1) * (1.55 + rand() * 0.45);
    cars.push({
      s: ((i + 0.5) / COUNT) * N,
      dir: dir,
      spd: 13 + rand() * 8,
      lane: lane0,
      laneBase: lane0,
      mesh: makeCar(kind),
      x: 0, z: 0, len: kind === 1 ? 5.6 : 4.1
    });
  }
  const T = { cars, seg, N };
  window.__traffic = T;
  return T;
})();

// ============================================================ navigation: arrow, minimap, map
const navNeedle = document.getElementById('navNeedle');
const navDist = document.getElementById('navDist');
const miniCv = document.getElementById('mini');
const bigCv = document.getElementById('bigmap');
const mapOvl = document.getElementById('mapovl');

function destPoint() {
  const j = game.job;
  if (!j) return null;
  const t = TOWNS[j.to];
  return t ? townPos(t.f) : null;
}

function updateNav() {
  const d = destPoint();
  if (!d) { if (navDist) navDist.textContent = '—'; return; }
  const dx = d.x - state.x, dz = d.z - state.z;
  const dist = Math.hypot(dx, dz);
  const bearing = Math.atan2(dx, dz);
  let rel = bearing - state.heading;
  rel = Math.atan2(Math.sin(rel), Math.cos(rel));
  if (navNeedle) navNeedle.style.transform = 'rotate(' + (-rel * 180 / Math.PI).toFixed(1) + 'deg)';
  if (navDist) navDist.textContent = dist >= 1000 ? (dist / 1000).toFixed(1) + ' كم' : Math.round(dist) + ' م';
}

function drawMap(cv, cx, cz, span, showAll) {
  if (!cv) return;
  const ctx = cv.getContext('2d');
  const w = cv.width, h = cv.height;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = 'rgba(16,12,9,0.86)';
  ctx.fillRect(0, 0, w, h);
  const s = showAll ? Math.min(w, h) / (SIZE * 1.06) : (Math.min(w, h) / span);
  const px = x => w / 2 + (x - cx) * s;
  const py = z => h / 2 + (z - cz) * s;
  // road
  ctx.strokeStyle = 'rgba(214,190,150,0.55)';
  ctx.lineWidth = showAll ? Math.max(1.5, w / 460) : Math.max(2, w / 90);
  ctx.beginPath();
  for (let i = 0; i < roadSamples.length; i += showAll ? 4 : 2) {
    const p = roadSamples[i];
    const X = px(p.x), Y = py(p.z);
    if (i === 0) ctx.moveTo(X, Y); else ctx.lineTo(X, Y);
  }
  ctx.stroke();
  // towns
  TOWNS.forEach((t, i) => {
    const p = townPos(t.f);
    ctx.fillStyle = i <= game.idx ? 'rgba(240,182,74,0.85)' : 'rgba(240,236,224,0.5)';
    ctx.beginPath(); ctx.arc(px(p.x), py(p.z), showAll ? 4 : 3, 0, 6.284); ctx.fill();
  });
  // destination
  const d = destPoint();
  if (d) {
    ctx.strokeStyle = '#f0b64a'; ctx.lineWidth = 2;
    const X = px(d.x), Y = py(d.z), r = showAll ? 7 : 6;
    ctx.beginPath(); ctx.moveTo(X, Y - r); ctx.lineTo(X + r, Y); ctx.lineTo(X, Y + r); ctx.lineTo(X - r, Y); ctx.closePath(); ctx.stroke();
  }
  // truck
  const X = px(state.x), Y = py(state.z);
  ctx.save();
  ctx.translate(X, Y);
  ctx.rotate(-state.heading);
  ctx.fillStyle = '#fff';
  const r2 = showAll ? 6 : 5;
  ctx.beginPath(); ctx.moveTo(0, r2); ctx.lineTo(r2 * 0.72, -r2 * 0.8); ctx.lineTo(0, -r2 * 0.35); ctx.lineTo(-r2 * 0.72, -r2 * 0.8); ctx.closePath(); ctx.fill();
  ctx.restore();
}

let __mapTick = 0;
function updateMap(nowMs) {
  if (nowMs - __mapTick < 220) return;
  __mapTick = nowMs;
  if (miniCv && miniCv.offsetParent !== null) drawMap(miniCv, state.x, state.z, 5200, false);
  if (mapOvl && mapOvl.classList.contains('on')) drawMap(bigCv, 0, 0, SIZE, true);
}
{ const m = document.getElementById('mini'); if (m) m.addEventListener('click', () => { mapOvl.classList.add('on'); drawMap(bigCv, 0, 0, SIZE, true); }); }
{ const b = document.getElementById('mclose'); if (b) b.addEventListener('click', () => mapOvl.classList.remove('on')); }
{ const o = document.getElementById('mapovl'); if (o) o.addEventListener('click', e => { if (e.target === o) o.classList.remove('on'); }); }

let __townTick = 0;
function updateTownVisibility(nowMs) {
  if (nowMs - __townTick < 400) return;
  __townTick = nowMs;
  const gs = window.__townGroups || [];
  for (let i = 0; i < gs.length; i++) {
    const g = gs[i], c = g.userData.c;
    if (!c) continue;
    g.visible = Math.hypot(c.x - state.x, c.z - state.z) < 900;
  }
}

function updateTraffic(dt) {
  const cars = TRAFFIC.cars, N = TRAFFIC.N, seg = TRAFFIC.seg;
  for (let i = 0; i < cars.length; i++) {
    const c = cars[i];
    c.s += (c.dir * c.spd * dt) / seg;
    if (c.s > N - 3) c.s -= N - 6;
    if (c.s < 3) c.s += N - 6;
    const k = Math.max(1, Math.min(N - 2, Math.round(c.s)));
    const a = roadSamples[k - 1], b = roadSamples[k + 1];
    const hd = Math.atan2(b.x - a.x, b.z - a.z);
    const rx = Math.cos(hd), rz = -Math.sin(hd);
    c.x = roadSamples[k].x + rx * c.lane;
    c.z = roadSamples[k].z + rz * c.lane;
    // he is doing 150 and they are doing 40: a car in his line moves over rather than
    // stopping him dead. it eases out to the shoulder while he is close and comes back after.
    const dxT = state.x - c.x, dzT = state.z - c.z;
    const fwdX = Math.sin(state.heading), fwdZ = Math.cos(state.heading);
    const aheadOfHim = (c.x - state.x) * fwdX + (c.z - state.z) * fwdZ > 0;
    const near = aheadOfHim && (dxT * dxT + dzT * dzT) < 48 * 48;
    const want = near ? c.laneBase + (c.dir > 0 ? 3.4 : -3.4) : c.laneBase;
    const dl = want - c.lane;
    const step = Math.min(Math.abs(dl), 9 * dt) * (dl < 0 ? -1 : 1);
    c.lane += step;
    c.x = roadSamples[k].x + rx * c.lane;
    c.z = roadSamples[k].z + rz * c.lane;
    c.mesh.position.set(c.x, terrainH(c.x, c.z), c.z);
    c.mesh.rotation.y = hd + (c.dir < 0 ? Math.PI : 0);
    // a car must never sit on the camera: hide it while it is within 7 m of the lens
    const dcx = c.x - camera.position.x, dcz = c.z - camera.position.z;
    c.mesh.visible = (dcx * dcx + dcz * dcz) > 49;
  }
}

// ============================================================ dust
const dust = (() => {
  const MAX = 380;
  const pos = new Float32Array(MAX * 3), life = new Float32Array(MAX).fill(1), size = new Float32Array(MAX);
  const vel = new Float32Array(MAX * 3);
  for (let i = 0; i < MAX; i++) pos[i * 3 + 1] = -999;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aLife', new THREE.BufferAttribute(life, 1));
  geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.NormalBlending,
    uniforms: { uColor: { value: new THREE.Color(0xc0a077) }, uPale: { value: new THREE.Color(0xd9c2a0) } },
    vertexShader: `
      attribute float aLife; attribute float aSize; varying float vLife; varying float vNear;
      void main(){
        vLife = aLife;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        float d = max(-mv.z, 1.0);
        gl_PointSize = min(aSize * (300.0 / d) * (0.65 + aLife * 1.25), 110.0);
        vNear = smoothstep(2.0, 9.0, d);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      varying float vLife; varying float vNear; uniform vec3 uColor; uniform vec3 uPale;
      void main(){
        float r = length(gl_PointCoord - vec2(0.5));
        float a = smoothstep(0.5, 0.08, r);
        float fade = smoothstep(0.0, 0.09, vLife) * (1.0 - smoothstep(0.28, 1.0, vLife));
        vec3 col = mix(uColor, uPale, smoothstep(0.0, 0.75, vLife));
        float al = a * fade * 0.085 * vNear;
        if (al < 0.003) discard;
        gl_FragColor = vec4(col, al);
      }`
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  scene.add(points);
  let cursor = 0;
  return {
    spawn(x, y, z, spd, fx, fz) {
      const i = cursor = (cursor + 1) % MAX;
      pos[i * 3] = x + (Math.random() - 0.5) * 0.8;
      pos[i * 3 + 1] = y + Math.random() * 0.3;
      pos[i * 3 + 2] = z + (Math.random() - 0.5) * 0.8;
      vel[i * 3] = (Math.random() - 0.5) * 1.8 + (fx || 0) * spd * 0.18;
      vel[i * 3 + 1] = 0.45 + Math.random() * 0.7;
      vel[i * 3 + 2] = (Math.random() - 0.5) * 1.8 + (fz || 0) * spd * 0.18;
      life[i] = 0;
      size[i] = 0.55 + Math.random() * 0.85;
    },
    update(dt, wind) {
      for (let i = 0; i < MAX; i++) {
        if (life[i] >= 1) continue;
        life[i] = Math.min(1, life[i] + dt * 0.22);
        pos[i * 3] += vel[i * 3] * dt + wind.x * dt;
        pos[i * 3 + 1] += vel[i * 3 + 1] * dt;
        pos[i * 3 + 2] += vel[i * 3 + 2] * dt + wind.z * dt;
        vel[i * 3 + 1] *= (1 - dt * 0.7);
        vel[i * 3] *= (1 - dt * 0.85);
        vel[i * 3 + 2] *= (1 - dt * 0.85);
        if (life[i] >= 1) pos[i * 3 + 1] = -999;
      }
      geo.attributes.position.needsUpdate = true;
      geo.attributes.aLife.needsUpdate = true;
      geo.attributes.aSize.needsUpdate = true;
    }
  };
})();

// ============================================================ controls
const keys = { gas: false, brake: false, left: false, right: false };
const __q = new URLSearchParams(location.search);
if (__q.has('auto')) { keys.gas = true; window.__auto = true; }
if (__q.has('autopilot')) { window.__ap = true; }
if (__q.has('whatis')) {
  setTimeout(() => {
    const rc2 = new THREE.Raycaster();
    const res = [];
    let probes = [[0.02, 0.30], [0.10, 0.25], [0.18, 0.22], [0.05, 0.40]];
    const wa = __q.get('whatisat');
    if (wa) { const n = wa.split(',').map(Number); probes = []; for (let i = 0; i + 1 < n.length; i += 2) probes.push([n[i], n[i+1]]); }
    for (const ndc of probes) {
      rc2.setFromCamera(new THREE.Vector2(ndc[0], ndc[1]), camera);
      const hits = rc2.intersectObjects(scene.children, true).slice(0, 2);
      res.push(ndc.join(',') + ' => ' + hits.map(h => (h.object.geometry ? h.object.geometry.type : '?') + '@' + Math.round(h.distance) + 'm/' + Math.round(h.point.x) + ',' + Math.round(h.point.z) + '/y' + Math.round(h.point.y)).join(' | '));
    }
    const h2 = document.getElementById('hint');
    if (h2) h2.textContent = 'WHAT cam' + Math.round(camera.position.x) + ',' + Math.round(camera.position.z) + ' hd' + Math.round(state.heading*57) + ' ' + res.join('  ##  ');
  }, 8000);
}
if (__q.has('graph')) {
  setTimeout(() => {
    const rows = [];
    const b = new THREE.Box3(), c = new THREE.Vector3(), sz = new THREE.Vector3();
    scene.traverse(o => {
      if (!o.isMesh || !o.geometry) return;
      b.setFromObject(o); if (!isFinite(b.min.x)) return;
      b.getSize(sz); b.getCenter(c);
      const rr = Math.max(sz.x, sz.y, sz.z) * 0.5;
      if (rr < 90) return;
      rows.push({ rr, t: (o.name || o.geometry.type) + '/' + (o.material ? o.material.type : '?') + ' r' + Math.round(rr) + ' y' + Math.round(sz.y) + '@' + Math.round(c.x) + ',' + Math.round(c.y) + ',' + Math.round(c.z) + (o.visible ? '' : ' HID') });
    });
    const h4 = document.getElementById('hint');
    rows.sort((x, y) => y.rr - x.rr);
    if (h4) h4.textContent = 'GRAPH ' + rows.slice(0, 14).map(r => r.t).join(' ## ');
  }, 7000);
}
if (__q.has('scene')) {
  setTimeout(() => {
    const rows = [];
    const b = new THREE.Box3(), c = new THREE.Vector3(), sz = new THREE.Vector3();
    scene.children.forEach((o, i) => {
      if (!o.geometry) return;
      b.setFromObject(o);
      if (!isFinite(b.min.x)) return;
      b.getSize(sz); b.getCenter(c);
      rows.push({ i, n: (o.name || o.geometry.type) + '/' + (o.material ? o.material.type : '?'), w: Math.round(sz.x), h: Math.round(sz.y), x: Math.round(c.x), y: Math.round(c.y), z: Math.round(c.z) });
    });
    rows.sort((a, b2) => (b2.w * b2.h) - (a.w * a.h));
    const h3 = document.getElementById('hint');
    if (h3) h3.textContent = 'SCENE ' + rows.slice(0, 10).map(r => r.i + ':' + r.n + ' ' + r.w + 'x' + r.h + '@' + r.x + ',' + r.y + ',' + r.z).join(' ## ');
  }, 7000);
}
if (__q.has('quads')) {
  setTimeout(() => {
    const out = [], v = new THREE.Vector3();
    const cam = camera;
    (window.__vegSpots || []).forEach(sp => {
      v.set(sp[0], sp[2] + sp[3] * 0.5, sp[1]);
      const d = v.distanceTo(cam.position);
      if (d > 160) return;
      v.project(cam);
      if (v.z > 1 || v.z < -1) return;
      if (v.x > -0.55 || Math.abs(v.y) > 0.95) return;
      out.push(['VEG', Math.round(v.x * 100) / 100, Math.round(v.y * 100) / 100, Math.round(d), Math.round(sp[0]), Math.round(sp[1]), Math.round(sp[3] * 10) / 10]);
    });
    scene.traverse(o => {
      if (!o.isMesh) return;
      const g2 = o.geometry, m2 = o.material;
      const isQuad = g2 && (g2.type === 'PlaneGeometry' || (m2 && m2.side === THREE.DoubleSide));
      if (!isQuad) return;
      o.getWorldPosition(v);
      const d = v.distanceTo(cam.position);
      if (d > 90) return;
      v.project(cam);
      if (v.z > 1 || v.z < -1) return;
      if (v.x > -0.55 || Math.abs(v.y) > 0.95) return;
      out.push([g2.type + '/' + (m2.type || '').slice(4, 12), Math.round(v.x * 100) / 100, Math.round(v.y * 100) / 100, Math.round(d), Math.round(o.position.x), Math.round(o.position.z)]);
    });
    out.sort((a, b) => a[3] - b[3]);
    const h = document.getElementById('hint');
    if (h) h.textContent = 'Q' + out.length + ' ' + JSON.stringify(out.slice(0, 10));
  }, 2500);
}
if (__q.has('refuel')) { setTimeout(() => { if (game.inTown && game.money >= 4000 && game.fuel < 99.4) { game.money -= 4000; game.fuel = 100; persist(); toast('عبيت التنك — 4000 قروش', 2.4); } }, 9000); }
if (__q.has('ls')) { const __lsMs = parseInt(__q.get('ls'), 10) || 20000; setTimeout(() => { window.__hintLock = true; const h5 = document.getElementById('hint'); if (h5) { h5.classList.remove('gone'); h5.style.opacity = '1'; h5.textContent = 'money=' + game.money + ' fuel=' + game.fuel.toFixed(2) + ' idx=' + game.idx + ' eng=' + game.eng + ' tyre=' + game.tyre + ' paint=' + game.paint + ' cloth=' + game.cloth + ' veh=' + game.veh + ' job=' + (game.job ? game.job.cargo + '>' + TOWNS[game.job.to].n : 'none') + ' dist=' + Math.round(window.__dist || 0) + 'm spd=' + state.speed.toFixed(1) + ' jleft=' + Math.round(game.job ? Math.hypot(townPos(TOWNS[game.job.to].f).x - state.x, townPos(TOWNS[game.job.to].f).z - state.z) : -1); } }, __lsMs); }
if (__q.get('simstep')) { window.__simN = parseInt(__q.get('simstep'), 10) || 60; }
if (__q.get('fast')) window.__fast = parseFloat(__q.get('fast'));
addEventListener('keydown', e => {
  const k = e.key.toLowerCase();
  if (k === 'arrowup' || k === 'w') keys.gas = true;
  if (k === 'arrowdown' || k === 's') keys.brake = true;
  if (k === 'arrowleft' || k === 'a') keys.left = true;
  if (k === 'arrowright' || k === 'd') keys.right = true;
});
addEventListener('keyup', e => {
  const k = e.key.toLowerCase();
  if (k === 'arrowup' || k === 'w') keys.gas = false;
  if (k === 'arrowdown' || k === 's') keys.brake = false;
  if (k === 'arrowleft' || k === 'a') keys.left = false;
  if (k === 'arrowright' || k === 'd') keys.right = false;
});
document.querySelectorAll('.btn').forEach(el => {
  const k = el.dataset.k;
  const on = e => { e.preventDefault(); keys[k] = true; el.classList.add('on');
    try { el.setPointerCapture(e.pointerId); } catch (err) {} };
  const off = e => { e.preventDefault(); keys[k] = false; el.classList.remove('on');
    try { if (el.hasPointerCapture && el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId); } catch (err) {} };
  el.addEventListener('pointerdown', on);
  el.addEventListener('pointerup', off);
  el.addEventListener('pointercancel', off);
});

// ---- steering wheel: drag it, the further you turn the harder the truck steers
let wheelRot = 0, wheelDrag = null, steerAxis = null;
const wheelEl = document.getElementById('wheel');
const wheelRim = wheelEl ? wheelEl.querySelector('.rim') : null;
const WHEEL_MAX = 0.96;           // ~55 degrees each way, a real steering lock
function wheelPaint() { if (wheelRim) wheelRim.style.transform = 'rotate(' + (wheelRot * 180 / Math.PI).toFixed(1) + 'deg)'; }
if (wheelEl) {
  const mid = () => { const r = wheelEl.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
  wheelEl.addEventListener('pointerdown', e => {
    e.preventDefault();
    try { wheelEl.setPointerCapture(e.pointerId); } catch (err) {}
    const c = mid();
    wheelDrag = { id: e.pointerId, a0: Math.atan2(e.clientY - c.y, e.clientX - c.x), r0: wheelRot };
    wheelEl.classList.add('on');
  });
  wheelEl.addEventListener('pointermove', e => {
    if (!wheelDrag || e.pointerId !== wheelDrag.id) return;
    const c = mid();
    let d = Math.atan2(e.clientY - c.y, e.clientX - c.x) - wheelDrag.a0;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    wheelRot = Math.max(-WHEEL_MAX, Math.min(WHEEL_MAX, wheelDrag.r0 + d));
    wheelPaint();
  });
  const wheelEnd = e => {
    if (!wheelDrag || (e && e.pointerId !== wheelDrag.id)) return;
    wheelDrag = null;
    wheelEl.classList.remove('on');
  };
  wheelEl.addEventListener('pointerup', wheelEnd);
  wheelEl.addEventListener('pointercancel', wheelEnd);
  wheelEl.addEventListener('pointerleave', wheelEnd);
}
// steering is two buttons again, as he asked: hold to wind the lock on, let go and it centres
const steerBtn = { l: false, r: false };
for (const k of ['l', 'r']) {
  const el = document.getElementById('st' + k);
  if (!el) continue;
  const on = (e) => { e.preventDefault(); steerBtn[k] = true; el.classList.add('on'); };
  const off = () => { steerBtn[k] = false; el.classList.remove('on'); };
  el.addEventListener('pointerdown', on);
  el.addEventListener('pointerup', off);
  el.addEventListener('pointercancel', off);
  el.addEventListener('pointerleave', off);
}
function updateWheel(dt) {
  const btn = (steerBtn.r ? 1 : 0) - (steerBtn.l ? 1 : 0);
  if (btn !== 0) {
    wheelRot = Math.max(-WHEEL_MAX, Math.min(WHEEL_MAX, wheelRot + btn * dt * 3.6));
    wheelPaint();
  } else if (!wheelDrag) {
    wheelRot += (0 - wheelRot) * Math.min(1, dt * 7);
    if (Math.abs(wheelRot) < 0.004) wheelRot = 0;
    wheelPaint();
  }
  // clockwise (positive) = right = negative steer, matching the arrow keys
  steerAxis = wheelRot === 0 ? null : Math.max(-1, Math.min(1, -wheelRot / WHEEL_MAX));
  window.__steerAxis = steerAxis;
}

// ============================================================ state
const state = { x: 0, z: 0, heading: 0, speed: 0, steer: 0, pitch: 0, roll: 0, wheelSpin: 0 };
window.__state = state;
state.gear = 1;   // 1 = D, -1 = R
state.gn = 1;     // manual gear number 1..4
{
  // start inside the first town, on the centreline, facing down the street. the old spawn was
  // roadSamples[6], thirty metres into an empty desert plain with the nearest house 500 m out:
  // on a phone that reads as a dead world, no houses, no road, nothing to look at.
  const __si = Math.max(2, Math.min(roadSamples.length - 10, Math.round(0.030 * (roadSamples.length - 1))));
  const a = roadSamples[__si], b = roadSamples[__si + 8];
  state.x = a.x; state.z = a.z;
  state.heading = Math.atan2(b.x - a.x, b.z - a.z);
  // put him back where he stopped, not at the start of the road (read here: the save object is
  // built further down the file, and touching it this early is a temporal-dead-zone error)
  let __sv = {};
  try { __sv = JSON.parse(localStorage.getItem('tchadi_v1') || '{}') || {}; } catch (e) { __sv = {}; }
  if (isFinite(__sv.x) && isFinite(__sv.z) && Math.hypot(__sv.x, __sv.z) > 1) {
    const lim2 = HALF * 0.92;
    state.x = clamp(Number(__sv.x), -lim2, lim2);
    state.z = clamp(Number(__sv.z), -lim2, lim2);
    if (isFinite(__sv.hd)) state.heading = Number(__sv.hd);
  }
}
truck.position.set(state.x, groundY(state.x, state.z), state.z);
truck.rotation.y = state.heading + Math.PI;   // GLB faces -Z, travel is +fwd

const clock = new THREE.Clock();
const camPos = new THREE.Vector3(), camLook = new THREE.Vector3();
{
  const f = new THREE.Vector3(Math.sin(state.heading), 0, Math.cos(state.heading));
  camPos.set(state.x + f.x * 6.9 + 1.0, terrainH(state.x, state.z) + 1.80, state.z + f.z * 6.9);
  camLook.copy(truck.position).add(new THREE.Vector3(0, 1.30, 0));
  camera.position.copy(camPos);
  camera.lookAt(camLook);
  if (window.__front) {
    const tt = performance.now() / 1000;
    const a = state.heading + 1.15 + Math.sin(tt * 0.16) * 0.55;
    const cx = state.x + Math.sin(a) * 8.6, cz = state.z + Math.cos(a) * 8.6;
    camera.position.set(cx, gy + 2.25, cz);
    // look past the truck so it sits in the right third, clear of the title
    const dx = state.x - cx, dz = state.z - cz;
    const dl = Math.hypot(dx, dz) || 1;
    const rgt = new THREE.Vector3(-dz / dl, 0, dx / dl);
    camera.lookAt(state.x + rgt.x * 4.6, gy + 1.15, state.z + rgt.z * 4.6);
  }
  if (window.__dbg) {
    const v = truck.position.clone(); v.y += 1.0; v.project(camera);
    window.__dbg.textContent += '\nndc ' + v.x.toFixed(2) + ' ' + v.y.toFixed(2) + ' ' + v.z.toFixed(3) + ' hdg ' + state.heading.toFixed(2);
  }
}
const hint = document.getElementById('hint');
const kmhEl = document.getElementById('kmh');
let hintTimer = 0;

// ============================================================ jobs, قروش, fuel
const TOWNS = [
  { n: 'أوزو', f: 0.030 },
  { n: 'فاية', f: 0.160 },
  { n: 'فدا', f: 0.355 },
  { n: 'أبشي', f: 0.620 },
  { n: 'أتي', f: 0.720 },
  { n: 'مندو', f: 0.865 },
  { n: 'انجامينا', f: 0.985 }
];
function townPos(f) {
  const i = Math.max(0, Math.min(roadSamples.length - 1, Math.round(f * (roadSamples.length - 1))));
  return roadSamples[i];
}
const CARGOS = [
  ['تمر من فدا', 1.0], ['أكياس دخن', 1.0], ['بصل و طماطم', 0.95], ['دجاج حي', 1.12],
  ['براميل بترول', 1.28], ['أسمنت', 1.15], ['أدوية للصيدلية', 1.32], ['قطع غيار', 1.08]
];
const SAVE_KEY = 'tchadi_v1';
function loadSave() {
  try { const s = JSON.parse(localStorage.getItem(SAVE_KEY) || '{}'); return (s && typeof s === 'object') ? s : {}; } catch (e) { return {}; }
}
const _saved = loadSave();
const game = {
  money: _saved.money == null ? 12000 : Number(_saved.money),
  fuel: _saved.fuel == null ? 100 : Number(_saved.fuel),
  up: Number(_saved.up) || 0,
  idx: Math.min(TOWNS.length - 1, Number(_saved.idx) || 0),
  eng: Math.min(3, Number(_saved.eng) || 0),
  tyre: Math.min(3, Number(_saved.tyre) || 0),
  paint: Number(_saved.paint) || 0,
  cloth: Number(_saved.cloth) || 0,
  veh: [0, 1, 2].indexOf(Number(_saved.veh)) >= 0 ? Number(_saved.veh) : 0,
  vehOwned: Number(_saved.vehOwned) || 0,
  job: (_saved.job && typeof _saved.job === 'object' && _saved.job.to != null) ? _saved.job : null,
  offers: null, inTown: false, late: false, tick: 0,
  box: (_saved.box === 'manual' ? 'manual' : 'auto'),

};
function persist() {
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify({
      money: game.money, fuel: game.fuel, up: game.up, idx: game.idx,
      eng: game.eng, tyre: game.tyre, paint: game.paint, cloth: game.cloth, veh: game.veh, vehOwned: game.vehOwned,
      job: game.job, box: game.box,
      x: state.x, z: state.z, hd: state.heading
    }));
  } catch (e) {}
}
function newJob() {
  const from = game.idx, to = Math.min(TOWNS.length - 1, from + 1);
  const a = townPos(TOWNS[from].f), b = townPos(TOWNS[to].f);
  const d = Math.hypot(b.x - a.x, b.z - a.z);
  const c = CARGOS[(Math.random() * CARGOS.length) | 0];
  game.job = {
    cargo: c[0], from, to,
    payout: Math.round((d * 0.9 + 6000) * c[1] * (1 + 0.25 * game.up) / 500) * 500,
    total: d,
    left: Math.max(75, d / 11 + 45)
  };
  game.late = false;
  persist();
}
window.__game = game;
if (__q.get('fuel')) game.fuel = parseFloat(__q.get('fuel'));

const elMoney = document.getElementById('money');
const elCargo = document.getElementById('cargo');
const elDest = document.getElementById('dest');
const elClock = document.getElementById('jclock');
const elDist = document.getElementById('jdist');
const elFuel = document.getElementById('fuelbar');
const elShop = document.getElementById('shop');
const elToast = document.getElementById('toast');
const elBuyFuel = document.getElementById('buyFuel');
const elBuyUp = document.getElementById('buyUp');
const elOpenBoard = document.getElementById('openBoard');
const elOpenGarage = document.getElementById('openGarage');
let toastUntil = 0;
function toast(msg, secs) {
  if (!elToast) return;
  elToast.textContent = msg;
  elToast.classList.add('on');
  toastUntil = performance.now() + (secs || 2.8) * 1000;
}
function money2(n) { return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }

function updateGame(dt) {
  if (window.__ap) {
    let bi = 0, bd = 1e18;
    for (let i = 0; i < roadSamples.length; i++) {
      const sm = roadSamples[i], dx2 = sm.x - state.x, dz2 = sm.z - state.z, d2 = dx2 * dx2 + dz2 * dz2;
      if (d2 < bd) { bd = d2; bi = i; }
    }
    const tg = roadSamples[Math.min(roadSamples.length - 1, bi + 5)];
    let err = Math.atan2(tg.x - state.x, tg.z - state.z) - state.heading;
    while (err > Math.PI) err -= Math.PI * 2;
    while (err < -Math.PI) err += Math.PI * 2;
    keys.left = err > 0.03; keys.right = err < -0.03;
    keys.gas = state.speed < (window.__apCap || 26); keys.brake = false;
  }
  if (window.__boardOpen || window.__garageOpen) { keys.gas = false; keys.brake = false; }
  const j = game.job;
  const to = j ? townPos(TOWNS[j.to].f) : null;
  const dTo = to ? Math.hypot(to.x - state.x, to.z - state.z) : 0;

  // fuel: the real drain is distance-based in step(); this is only the idle trickle
  const burn = 0.004 * dt;
  game.fuel = Math.max(0, game.fuel - burn);
  if (game.fuel <= 0) {
    if (keys.gas) { keys.gas = false; if (!game._dry) { game._dry = 1; toast('البنزين خلص — لازم تعبي', 3.4); } }
    state.speed *= (1 - Math.min(0.9, dt * 1.2));
  } else game._dry = 0;

  // clock
  if (j) {
    j.left -= dt;
    if (j.left <= 0 && !game.late) { game.late = true; j.payout = Math.round(j.payout * 0.55 / 500) * 500; toast('تأخرت — الأجرة نقصت', 3.0); }
  }

  // arrival
  if (j && dTo < ARRIVE_R) {
    game.money += j.payout;
    toast('وصلت ' + TOWNS[j.to].n + ' — ' + money2(j.payout) + ' قروش', 3.6);
    game.idx = j.to;
    game.job = null;
    game.late = false;
    game.offers = makeOffers(game.idx);
    persist();
    setTimeout(() => { if (!game.job && !window.__noBoard && !window.__front) openBoard(); }, 1500);
  }

  // town services
  let nearTown = false;
  for (let i = 0; i < TOWNS.length; i++) {
    const p = townPos(TOWNS[i].f);
    if (Math.hypot(p.x - state.x, p.z - state.z) < 130) { nearTown = true; break; }
  }
  game.inTown = nearTown;
  if (elShop) {
    elShop.classList.toggle('on', nearTown);
    if (elBuyFuel) elBuyFuel.disabled = !(nearTown && game.money >= 4000 && game.fuel < 99.4);
    if (elBuyUp) elBuyUp.disabled = !(nearTown && game.money >= 15000 && game.up < 3);
    if (elOpenBoard) elOpenBoard.disabled = !nearTown;
    if (elOpenGarage) elOpenGarage.disabled = !nearTown;
  }

  // HUD
  if ((game.tick = (game.tick + 1) % 5) === 0 || game.tick === 1) {
    if (elMoney) elMoney.textContent = money2(game.money);
    if (elCargo) elCargo.textContent = j ? j.cargo : '—';
    if (elDest) elDest.textContent = j ? TOWNS[j.to].n : 'اختار من اللوحة';
    if (elClock) {
      if (j) {
        const t = Math.max(0, j.left), mm = Math.floor(t / 60), ss = Math.floor(t % 60);
        elClock.textContent = mm + ':' + (ss < 10 ? '0' : '') + ss;
      } else elClock.textContent = '—';
      elClock.className = game.late ? 'late' : '';
    }
    if (elDist) elDist.textContent = j ? (dTo / 1000).toFixed(1) + ' كم' : '—';
    if (elFuel) elFuel.style.width = game.fuel.toFixed(1) + '%';
    { const ep = document.getElementById('fuelpct'); if (ep) { ep.textContent = Math.round(game.fuel) + '%'; ep.style.color = game.fuel < 18 ? '#e2705a' : ''; } }
    if (elFuel) elFuel.style.background = game.fuel < 18 ? '#e2705a' : '';
  }
  if (toastUntil && performance.now() > toastUntil && elToast && !window.__holdToast) { elToast.classList.remove('on'); toastUntil = 0; }
}

const _q2 = new URLSearchParams(location.search);
const ARRIVE_R = parseFloat(_q2.get('arr')) || 150;
{
  const gf = parseFloat(_q2.get('goto'));
  if (!isNaN(gf)) {
    const p = townPos(gf);
    state.x = p.x; state.z = p.z;
    const i2 = Math.min(roadSamples.length - 1, Math.round(gf * (roadSamples.length - 1)) + 6);
    const q = roadSamples[i2];
    state.heading = Math.atan2(q.x - p.x, q.z - p.z);
    truck.position.set(state.x, groundY(state.x, state.z), state.z);
    truck.rotation.y = state.heading + Math.PI;   // GLB faces -Z, travel is +fwd
    let best = 0, bd = 1e18;
    for (let i3 = 0; i3 < TOWNS.length; i3++) { const dd = Math.abs(TOWNS[i3].f - gf); if (dd < bd) { bd = dd; best = i3; } }
    game.idx = Math.min(best, TOWNS.length - 2);
    newJob();
    { const h = document.getElementById('hint'); if (h) h.textContent = 'TW ' + JSON.stringify(window.__towns) + ' TR ' + Math.round(state.x) + ',' + Math.round(state.z) + ' TGT ' + Math.round(townPos(TOWNS[game.job.to].f).x) + ',' + Math.round(townPos(TOWNS[game.job.to].f).z); }
    if (typeof camPos !== 'undefined' && camPos) {
      const f2 = new THREE.Vector3(Math.sin(state.heading), 0, Math.cos(state.heading));
      camPos.set(state.x + f2.x * 6.9, terrainH(state.x, state.z) + 1.8, state.z + f2.z * 6.9);
    }
  }
}

if (elBuyFuel) elBuyFuel.addEventListener('click', () => {
  if (game.inTown && game.money >= 4000 && game.fuel < 99.4) {
    game.money -= 4000; game.fuel = 100; persist();
    toast('عبيت التنك — 4000 قروش', 2.4);
  }
});
if (elBuyUp) elBuyUp.addEventListener('click', () => {
  if (game.inTown && game.money >= 15000 && game.up < 3) {
    game.money -= 15000; game.up += 1; persist();
    toast('صندوق أكبر — الأجرة زادت', 2.6);
  }
});


// ============================================================ job board, garage, save
const elBoard = document.getElementById('board');
const elOffers = document.getElementById('boffers');
const elBtown = document.getElementById('btown');
const elGarage = document.getElementById('garage');
const elGmoney = document.getElementById('gmoney');
const PAINTS = [0xf3f0e8, 0xc3c8cb, 0x8d979c, 0x3f5a72, 0x7b3a2c, 0x4d5a3a];
const CLOTHES = [0xd9d2c4, 0x33506f, 0xa04a32, 0x6f7551, 0xc0a983];
const ENG_COST = 9000, TYRE_COST = 6000, PAINT_COST = 2000, CLOTH_COST = 1200, VEH_COST = 40000;

function fmtT(s) { const t = Math.max(0, s), mm = Math.floor(t / 60), ss = Math.floor(t % 60); return mm + ':' + (ss < 10 ? '0' : '') + ss; }
function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = (Math.random() * (i + 1)) | 0; const t = a[i]; a[i] = a[j]; a[j] = t; } return a; }
function vehPay() { return game.veh === 1 ? 1.25 : 1; }

function makeOffers(from) {
  const pool = shuffle(TOWNS.map((t, i) => i).filter(i => i !== from)).slice(0, 3);
  return pool.map(to => {
    const a = townPos(TOWNS[from].f), b = townPos(TOWNS[to].f);
    const d = Math.hypot(b.x - a.x, b.z - a.z);
    const c = CARGOS[(Math.random() * CARGOS.length) | 0];
    const pay = Math.round((3200 + d * 3.0) * c[1] * (1 + 0.25 * game.up) * (1 + 0.08 * game.eng) * vehPay() / 500) * 500;
    return { cargo: c[0], from, to, dist: d, payout: pay, limit: Math.max(45, d / 22 + 26) };
  });
}

function renderBoard() {
  if (!elOffers) return;
  if (elBtown) elBtown.textContent = 'أنت في ' + TOWNS[game.idx].n;
  elOffers.innerHTML = '';
  (game.offers || []).forEach((o, i) => {
    const d = document.createElement('div');
    d.className = 'offer';
    d.innerHTML =
      '<div class="ot">' + o.cargo + '</div>' +
      '<div class="orow"><span>من</span><b>' + TOWNS[o.from].n + '</b></div>' +
      '<div class="orow"><span>يوصل</span><b>' + TOWNS[o.to].n + '</b></div>' +
      '<div class="orow"><span>المسافة</span><b>' + (o.dist / 1000).toFixed(1) + ' كم</b></div>' +
      '<div class="orow"><span>الوقت</span><b>' + fmtT(o.limit) + '</b></div>' +
      '<div class="opay">' + money2(o.payout) + ' قروش</div>';
    d.addEventListener('click', () => acceptOffer(i));
    elOffers.appendChild(d);
  });
}
function openBoard() {
  if (!game.offers || !game.offers.length) game.offers = makeOffers(game.idx);
  renderBoard();
  if (elBoard) elBoard.classList.add('on');
  window.__boardOpen = true;
}
function closeBoard() { if (elBoard) elBoard.classList.remove('on'); window.__boardOpen = false; }
function acceptOffer(i) {
  const o = (game.offers || [])[i];
  if (!o) return;
  game.job = { cargo: o.cargo, from: o.from, to: o.to, payout: o.payout, total: o.dist, left: o.limit };
  game.late = false;
  game.offers = null;
  closeBoard();
  persist();
  toast('حملت ' + o.cargo + ' — ' + TOWNS[o.to].n, 2.8);
}

function gbtn(label, on, dis, fn, cls) {
  const b = document.createElement('button');
  b.className = 'gbtn' + (on ? ' on' : '') + (cls ? ' ' + cls : '');
  b.textContent = label;
  b.disabled = !!dis;
  b.addEventListener('click', fn);
  return b;
}
function renderGarage() {
  if (elGmoney) elGmoney.textContent = money2(game.money) + ' قروش';
  const e = document.getElementById('gEng');
  if (e) {
    e.innerHTML = '';
    for (let l = 1; l <= 3; l++) {
      e.appendChild(gbtn('مستوى ' + l + ' · ' + money2(ENG_COST), game.eng === l,
        game.eng !== l - 1 || game.money < ENG_COST,
        () => buyLevel('eng', l, ENG_COST, 'المحرك')));
    }
  }
  const t = document.getElementById('gTyre');
  if (t) {
    t.innerHTML = '';
    for (let l = 1; l <= 3; l++) {
      t.appendChild(gbtn('مستوى ' + l + ' · ' + money2(TYRE_COST), game.tyre === l,
        game.tyre !== l - 1 || game.money < TYRE_COST,
        () => buyLevel('tyre', l, TYRE_COST, 'الطارات')));
    }
  }
  const pl = document.getElementById('gPaint');
  if (pl) {
    pl.innerHTML = '';
    PAINTS.forEach((c, i) => {
      const b = document.createElement('button');
      b.className = 'sw' + (game.paint === i ? ' on' : '');
      b.style.background = '#' + c.toString(16).padStart(6, '0');
      b.addEventListener('click', () => setPaint(i));
      pl.appendChild(b);
    });
  }
  const cl = document.getElementById('gCloth');
  if (cl) {
    cl.innerHTML = '';
    CLOTHES.forEach((c, i) => {
      const b = document.createElement('button');
      b.className = 'sw' + (game.cloth === i ? ' on' : '');
      b.style.background = '#' + c.toString(16).padStart(6, '0');
      b.addEventListener('click', () => setCloth(i));
      cl.appendChild(b);
    });
  }
  const v = document.getElementById('gVeh');
  if (v) {
    v.innerHTML = '';
    // the vehicles he can buy, each with its price in front of him, and a tap that always
    // answers: either he owns it, or he buys it, or he is told how much he is short
    const VEHICLES = [
      { id: 1, name: 'شاحنة بصندوق', cost: VEH_COST },
      { id: 2, name: 'شاص · لاند كروزر ٧٠', cost: 110000 }
    ];
    v.innerHTML = '';
    for (const vv of VEHICLES) {
      const owned = game.vehOwned === vv.id || (game.vehOwned && vv.id === 1 && game.veh === vv.id);
      const active = game.veh === vv.id;
      v.appendChild(gbtn(vv.name + ' · ' + money2(vv.cost), active, false, () => {
        if (game.veh === vv.id) { toast('هذي سيارتك', 2.0); return; }
        if (game.money >= vv.cost) { buyVehicle(vv.id, vv.cost); }
        else { toast('محتاج ' + money2(vv.cost - game.money) + ' قروش زيادة', 2.6); }
      }));
    }
    if (false) {
      v.appendChild(gbtn('شاحنة بصندوق · ' + money2(VEH_COST), false, game.money < VEH_COST, buyVehicle));
    } else {
      v.appendChild(gbtn('هايلكس', game.veh === 0, false, () => setVeh(0)));
      v.appendChild(gbtn('شاحنة بصندوق', game.veh === 1, false, () => setVeh(1)));
    }
  }
}
function openGarage() { renderGarage(); if (elGarage) elGarage.classList.add('on'); window.__garageOpen = true; }
function closeGarage() { if (elGarage) elGarage.classList.remove('on'); window.__garageOpen = false; }

function buyLevel(kind, lvl, cost, name) {
  if (game[kind] !== lvl - 1 || game.money < cost) return;
  game.money -= cost; game[kind] = lvl;
  persist(); applyUpgrades(); renderGarage();
  toast(name + ' — مستوى ' + lvl, 2.2);
}
function setPaint(i) {
  if (game.paint === i) return;
  if (game.money < PAINT_COST) return;
  game.money -= PAINT_COST; game.paint = i;
  persist(); applyUpgrades(); renderGarage();
  toast('صبغت العربية', 1.8);
}
function setCloth(i) {
  if (game.cloth === i) return;
  if (game.money < CLOTH_COST) return;
  game.money -= CLOTH_COST; game.cloth = i;
  persist(); applyUpgrades(); renderGarage();
  toast('بدلت لبس السواق', 1.8);
}
function buyVehicle(id, cost) {
  id = id || 1; cost = cost || VEH_COST;
  if (game.money < cost) return;
  game.money -= cost; game.vehOwned = Math.max(game.vehOwned, id); game.veh = id;
  persist(); applyUpgrades(); renderGarage();
  toast('شاحنة بصندوق — الحمل أكبر', 2.6);
}
function setVeh(v) { game.veh = v; persist(); applyUpgrades(); renderGarage(); }

function applyUpgrades() {
  const pc = PAINTS[game.paint % PAINTS.length];
  (window.__paintMats || []).forEach(mm => { mm.color.setHex(pc); });
  if (window.__shirtMat) window.__shirtMat.color.setHex(CLOTHES[game.cloth % CLOTHES.length]);
  if (window.__vehBox) window.__vehBox.visible = game.veh === 1;
  // the شاص replaces the Hilux body outright
  if (window.__lc70) window.__lc70.visible = game.veh === 2;
  if (window.__hiluxBody) window.__hiluxBody.visible = game.veh !== 2;
}
if (elOpenBoard) elOpenBoard.addEventListener('click', () => openBoard());
if (elOpenGarage) elOpenGarage.addEventListener('click', () => openGarage());
function setGear(g) {
  state.gear = g;
  const el = document.getElementById('gear');
  if (el) { el.textContent = g > 0 ? 'D' : 'R'; el.classList.toggle('rev', g < 0); }
}
{ const gb = document.getElementById('gear'); if (gb) gb.addEventListener('click', () => setGear(state.gear > 0 ? -1 : 1)); }
function applyBox() {
  document.body.classList.toggle('manual', game.box === 'manual');
  const el = document.getElementById('gearNum');
  if (el) el.textContent = String(state.gn);
  const w = document.getElementById('sBox');
  if (w) {
    w.innerHTML = '';
    [['أوتوماتك', 'auto'], ['عادي', 'manual']].forEach(([label, val]) => {
      w.appendChild(gbtn(label, game.box === val, false, () => { game.box = val; persist(); applyBox(); renderSettings(); }));
    });
  }
}
function renderSettings() {
  applyBox();
}
function openSettings() { renderSettings(); const e = document.getElementById('settings'); if (e) e.classList.add('on'); window.__settingsOpen = true; }
function closeSettings() { const e = document.getElementById('settings'); if (e) e.classList.remove('on'); window.__settingsOpen = false; }
{ const b = document.getElementById('openSettings'); if (b) b.addEventListener('click', openSettings); }
{ const b = document.getElementById('sclose'); if (b) b.addEventListener('click', closeSettings); }
{ const u = document.getElementById('up'); if (u) u.addEventListener('click', () => { state.gn = Math.min(4, state.gn + 1); const el = document.getElementById('gearNum'); if (el) el.textContent = String(state.gn); }); }
{ const d2 = document.getElementById('dn'); if (d2) d2.addEventListener('click', () => { state.gn = Math.max(1, state.gn - 1); const el = document.getElementById('gearNum'); if (el) el.textContent = String(state.gn); }); }
applyBox();
addEventListener('keydown', e => { if (e.key === 'r' || e.key === 'R') setGear(state.gear > 0 ? -1 : 1); });
{ const bc = document.getElementById('bclose'); if (bc) bc.addEventListener('click', () => closeBoard()); }
{ const gc = document.getElementById('gclose'); if (gc) gc.addEventListener('click', closeGarage); }

function step(dt) {
  const t = clock.elapsedTime;

  const steerIn = (steerAxis !== null) ? steerAxis : ((keys.left ? 1 : 0) - (keys.right ? 1 : 0));
  const MAXSPD = 56 * (1 + 0.05 * game.eng) * (game.veh === 1 ? 0.92 : 1);
  const ACC = 17.5 * (1 + 0.06 * game.eng) * (game.veh === 1 ? 0.88 : 1);
  const GMAX = [0, 15, 27, 40, 56];
  const manual = game.box === 'manual';
  const capNow = manual ? Math.min(MAXSPD, (GMAX[state.gn] || 56) * (1 + 0.05 * game.eng)) : MAXSPD;
  if (keys.gas) {
    if (state.gear > 0) {
      if (state.speed < capNow) state.speed += (ACC * (1 - Math.pow(Math.min(1, Math.max(0, state.speed) / capNow), 1.45) * 0.90)) * dt;
    } else state.speed -= (ACC * 0.62 * (1 - Math.min(1, Math.max(0, -state.speed) / 9.0) * 0.85)) * dt;
  }
  if (manual && state.gear > 0 && state.speed > capNow) state.speed -= (state.speed - capNow) * 1.6 * dt;
  if (keys.brake) {
    if (state.speed > 0) state.speed = Math.max(0, state.speed - 15 * dt);
    else if (state.speed < 0) state.speed = Math.min(0, state.speed + 15 * dt);
  }
  if (!keys.gas && !keys.brake) state.speed -= state.speed * 0.6 * dt;
  state.speed -= state.speed * 0.02 * dt;

  const fwd = new THREE.Vector3(Math.sin(state.heading), 0, Math.cos(state.heading));
  const rightV = new THREE.Vector3(Math.cos(state.heading), 0, -Math.sin(state.heading));
  const slope = (terrainH(state.x + fwd.x * 6, state.z + fwd.z * 6) - terrainH(state.x - fwd.x * 6, state.z - fwd.z * 6)) / 12;
  window.__lastSlope = slope;
  state.steer += (steerIn - state.steer) * Math.min(1, dt * 7);

  // the solver moves the truck now. the approved acceleration curve becomes engine force on
  // the rear wheels, and the surface decides the rest: gravity down a dune, traction on tarmac
  // or sand, and a wheel can never end up under the ground because the contact is resolved.
  if (!chassis) makeVehicle(state.x, state.z, state.heading);
  {
    const v = state.speed;
    const pdt0 = Math.min(1 / 30, Math.max(1 / 120, dt));
    let accel = 0;
    if (keys.gas) {
      if (state.gear > 0) {
        if (v < capNow) accel = ACC * (1 - Math.pow(Math.min(1, Math.max(0, v) / capNow), 1.45) * 0.90);
      } else accel = -ACC * 0.62 * (1 - Math.min(1, Math.max(0, -v) / 9.0) * 0.85);
    }
    const fTot = chassis.mass() * accel;
    // 60 per cent of the drive goes through the rear wheels, 40 per cent straight through the
    // centre of mass. all of it at the contact patch put the rear springs on the bump stops and
    // the truck squatted on its backside every time he floored it.
    veh.setWheelEngineForce(0, 0); veh.setWheelEngineForce(1, 0);
    // the drive is applied at the centre of mass, not at the rear contact patches. a rear-axle
    // force on a 1.9 t body puts 11 kNm of pitch into the springs and the back end sits on the
    // bump stops with the nose in the air, which is what the side frame showed. the wheels still
    // carry the truck and still steer; only the push moved.
    veh.setWheelEngineForce(2, 0); veh.setWheelEngineForce(3, 0);
    if (fTot) {
      const ix = Math.sin(state.heading) * fTot * pdt0, iz = Math.cos(state.heading) * fTot * pdt0;
      chassis.applyImpulse({ x: ix, y: 0, z: iz }, true);
    }
    const braking = keys.brake ? 30 : (keys.gas ? 0 : 3.0);
    for (let i = 0; i < 4; i++) veh.setWheelBrake(i, braking);
    // steering that physics can actually take: at parking speed the full 55 degree lock, at
    // 120 the wheels turn only as far as a grippy turn allows. the old model turned the heading
    // directly, which is why it could never roll and why the solver rolled it the first time.
    const vabs = Math.max(Math.abs(v), 1.2);
    const lockNow = Math.min(WHEEL_MAX, Math.max(0.06, Math.atan(3.05 * 12.0 / (vabs * vabs))));
    veh.setWheelSteering(0, state.steer * lockNow);
    veh.setWheelSteering(1, state.steer * lockNow);
    const pdt = Math.min(1 / 30, Math.max(1 / 120, dt));
    physWorld.timestep = pdt;
    veh.updateVehicle(pdt);
    physWorld.step();
    const tr = chassis.translation(), rot = chassis.rotation(), lv = chassis.linvel();
    __qTmp.set(rot.x, rot.y, rot.z, rot.w);
    const eu = new THREE.Euler().setFromQuaternion(__qTmp, 'YXZ');
    state.x = tr.x; state.z = tr.z; state.y = tr.y;
    state.heading = eu.y;
    state.pitch = -eu.x; state.roll = eu.z;
    // ROLL LIMIT. he drove the old build at 150 and turned hard, and it could never go over.
    // the solver will put a pickup on its roof at 88 across a road edge, so the body's roll is
    // held inside a small band while the wheels are down. pitch stays entirely physical.
    if (veh && (veh.wheelIsInContact(0) || veh.wheelIsInContact(1) || veh.wheelIsInContact(2) || veh.wheelIsInContact(3))) {
      const ROLL_MAX = 0.17;
      if (Math.abs(eu.z) > ROLL_MAX) {
        eu.z = clamp(eu.z, -ROLL_MAX, ROLL_MAX);
        eu.x = clamp(eu.x, -1.35, 1.35);
        __qTmp.setFromEuler(eu);
        chassis.setRotation({ x: __qTmp.x, y: __qTmp.y, z: __qTmp.z, w: __qTmp.w }, true);
        const av2 = chassis.angvel();
        const fx2 = Math.sin(state.heading), fz2 = Math.cos(state.heading);
        const rr = av2.x * fx2 + av2.z * fz2;
        chassis.setAngvel({ x: av2.x - fx2 * rr, y: av2.y, z: av2.z - fz2 * rr }, true);
        state.roll = eu.z;
      }
    }
    state.speed = lv.x * Math.sin(state.heading) + lv.z * Math.cos(state.heading);
    __pbx = state.x; __pbz = state.z;
    window.__physWheels = [0, 1, 2, 3].map(i => ({ c: veh.wheelIsInContact(i) ? 1 : 0, l: +(veh.wheelSuspensionLength(i) || 0).toFixed(3) }));
    window.__physSpeed = +state.speed.toFixed(2);
    // ANTI-ROLL. the solver will happily put a 1.9 t pickup on its roof in a hard turn at 100,
    // and the game he approved could never roll. a torque about the direction of travel levels
    // the body and damps the lean, on top of a low centre of mass.
    {
      const upB = __vTmp2.set(0, 1, 0).applyQuaternion(__qTmp);
      const fx = Math.sin(state.heading), fz = Math.cos(state.heading);
      const rx2 = fz, rz2 = -fx;                       // right of travel
      const lean = Math.asin(clamp(upB.x * rx2 + upB.z * rz2, -1, 1));
      const av = chassis.angvel();
      const rollRate = av.x * fx + av.z * fz;
      const grounded = (window.__physWheels || []).some(w => w.c);
      if (grounded) {
        const j = (-1200 * lean - 600 * rollRate) * pdt;
        chassis.applyTorqueImpulse({ x: fx * j, y: 0, z: fz * j }, true);
      }
      window.__lean = +lean.toFixed(3);
    }
  }
  // fuel drain by distance: a full tank is about 9 km, so roughly three jobs
  {
    const dm = Math.abs(state.speed) * dt;
    window.__dist = (window.__dist || 0) + dm;
    if (dm > 0 && game.fuel > 0) {
      game.fuel = Math.max(0, game.fuel - dm * (100 / 45000) * (game.veh === 1 ? 1.15 : 1));
    }
  }
  const lim = FHALF - 4000;
  state.x = clamp(state.x, -lim, lim);
  state.z = clamp(state.z, -lim, lim);
  for (let ri = 0; ri < ROCKS.length; ri++) {
    const rk = ROCKS[ri];
    const dx = state.x - rk.x, dz = state.z - rk.z;
    if (dx > 8 || dx < -8 || dz > 8 || dz < -8) continue;
    const dd = Math.hypot(dx, dz), need = rk.r + 0.95;
    if (dd < need) {
      const nx = dd > 0.001 ? dx / dd : 1, nz = dd > 0.001 ? dz / dd : 0;
      state.x = rk.x + nx * need;
      state.z = rk.z + nz * need;
      state.speed = state.speed > 0 ? Math.min(state.speed * 0.20, 2.2) : Math.max(state.speed, -1.2);
      window.__hitRock = (window.__hitRock || 0) + 1;
      (window.__hits = window.__hits || []).push({ k: 'rock', x: Math.round(rk.x), z: Math.round(rk.z), r: +rk.r.toFixed(2), gap: +dd.toFixed(2), atx: Math.round(state.x), atz: Math.round(state.z) });
      if (window.__hits.length > 80) window.__hits.shift();
    }
  }
  // walls: nothing drives through a building or a tree
  if (state.speed) {
    const segX = fwd.x * state.speed * dt, segZ = fwd.z * state.speed * dt;
    const segLen = Math.hypot(segX, segZ);
    const px0 = state.x - segX, pz0 = state.z - segZ;
    const nS = Math.min(6, Math.max(1, Math.ceil(segLen / 0.9)));
    for (let si = 1; si <= nS; si++) {
      const tx = px0 + segX * (si / nS), tz = pz0 + segZ * (si / nS);
      const hit = solidHit(tx, tz, 1.05);
      if (!hit) continue;
      if (hit.inside) {
        const ox = (hit.o.hx + 1.05) - Math.abs(tx - hit.o.x);
        const oz = (hit.o.hz + 1.05) - Math.abs(tz - hit.o.z);
        if (ox < oz) state.x = hit.o.x + (tx - hit.o.x >= 0 ? 1 : -1) * (hit.o.hx + 1.05);
        else state.z = hit.o.z + (tz - hit.o.z >= 0 ? 1 : -1) * (hit.o.hz + 1.05);
      } else {
        const d = Math.hypot(hit.dx, hit.dz) || 0.001;
        const need = hit.o.box ? 1.05 : hit.o.r + 1.05;
        state.x = hit.qx + (hit.dx / d) * need;
        state.z = hit.qz + (hit.dz / d) * need;
      }
      state.speed = state.speed > 0 ? Math.min(state.speed * 0.12, 1.6) : Math.max(state.speed, -1.0);
      window.__hitWall = (window.__hitWall || 0) + 1;
      (window.__hits = window.__hits || []).push({ k: hit.o.box ? 'box' : 'tree', x: Math.round(hit.o.x), z: Math.round(hit.o.z), hx: hit.o.box ? +hit.o.hx.toFixed(1) : 0, hz: hit.o.box ? +hit.o.hz.toFixed(1) : 0, r: hit.o.r || 0, gap: +Math.hypot(hit.dx, hit.dz).toFixed(2), atx: Math.round(tx), atz: Math.round(tz) });
      if (window.__hits.length > 80) window.__hits.shift();
      break;
    }
  }
  // traffic: the truck does not pass through another car
  {
    const cars = TRAFFIC.cars;
    for (let i = 0; i < cars.length; i++) {
      const c = cars[i];
      const dx = state.x - c.x, dz = state.z - c.z;
      if (dx > 7 || dx < -7 || dz > 7 || dz < -7) continue;
      const dd = Math.hypot(dx, dz), need = 2.3;
      if (dd < need) {
        const nx = dd > 0.001 ? dx / dd : 1, nz = dd > 0.001 ? dz / dd : 0;
        state.x = c.x + nx * need;
        state.z = c.z + nz * need;
        // a car is a shove, not a wall: he loses speed and gets pushed aside but keeps moving
        state.speed = state.speed > 0 ? Math.max(state.speed * 0.55, 7) : Math.min(state.speed * 0.55, -7);
        window.__hitCar = (window.__hitCar || 0) + 1;
        (window.__hits = window.__hits || []).push({ k: 'car', x: Math.round(c.x), z: Math.round(c.z), gap: +dd.toFixed(2), atx: Math.round(state.x), atz: Math.round(state.z) });
        if (window.__hits.length > 80) window.__hits.shift();
      }
    }
  }
  // stall watch: a stop with nothing hit has to name its reason
  {
    const sp = state.speed;
    updateGame(dt);
    if (sp - state.speed > 2.5) {
      (window.__drops = window.__drops || []).push({ from: +sp.toFixed(1), to: +state.speed.toFixed(1), slope: +(window.__lastSlope || 0).toFixed(2), x: Math.round(state.x), z: Math.round(state.z), gas: !!keys.gas });
      if (window.__drops.length > 30) window.__drops.shift();
    }
    if (sp > 5 && Math.abs(state.speed) < 1.5) {
      (window.__stalls = window.__stalls || []).push({ from: +sp.toFixed(1), board: !!window.__boardOpen, garage: !!window.__garageOpen, fuel: +game.fuel.toFixed(1), gas: !!keys.gas, brake: !!keys.brake, x: Math.round(state.x), z: Math.round(state.z) });
      if (window.__stalls.length > 20) window.__stalls.shift();
    }
  }

  // walls, rocks and traffic still push the truck out of things: carry the correction into the
  // body so the solver does not drag it back
  if (chassis && (Math.abs(state.x - __pbx) > 1e-4 || Math.abs(state.z - __pbz) > 1e-4)) {
    const ty = chassis.translation().y;
    chassis.setTranslation({ x: state.x, y: ty, z: state.z }, true);
    chassis.setLinvel({ x: Math.sin(state.heading) * state.speed, y: 0, z: Math.cos(state.heading) * state.speed }, true);
    __pbx = state.x; __pbz = state.z;
  }
  // the mesh follows the body: position and orientation both come from the solver
  let gy = groundY(state.x, state.z);
  if (chassis) {
    const tr = chassis.translation(), rot = chassis.rotation();
    __qTmp.set(rot.x, rot.y, rot.z, rot.w);
    // the model origin is the tyre contact patch: put it where the wheels actually are
    let susSum = 0;
    for (let i = 0; i < 4; i++) susSum += (veh && veh.wheelSuspensionLength(i)) || SUS_REST;
    __vTmp.set(0, CONN_Y - susSum / 4 - WHEEL_R, 0).applyQuaternion(__qTmp);
    truck.position.set(tr.x + __vTmp.x, tr.y + __vTmp.y, tr.z + __vTmp.z);
    truck.quaternion.copy(__qTmp);
    truck.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI));
    gy = truck.position.y;
    truckBody.rotation.set(0, 0, 0);
  } else {
    truck.position.set(state.x, gy, state.z);
    truck.rotation.y = state.heading + Math.PI;
  }
  truckBody.position.y = Math.sin(t * 12.7) * 0.005 * Math.min(1, Math.abs(state.speed) / 12);

  state.wheelSpin += (state.speed / 0.385) * dt;
  for (const w of hilux.wheels) w.rotation.x = state.wheelSpin;

  if ((window.__surfTick = (window.__surfTick || 0) + 1) % 6 === 0 || state.surf === undefined) {
    let bi = 0, bd = 1e18;
    for (let i = 0; i < roadSamples.length; i++) {
      const s = roadSamples[i], dx = s.x - state.x, dz = s.z - state.z, d2 = dx * dx + dz * dz;
      if (d2 < bd) { bd = d2; bi = i; }
    }
    state.surf = roadSamples[bi].surf || 0;
  }
  const dusty = state.surf === 0;
  if (Math.abs(state.speed) > 1.2 && dusty) {
    const n = Math.min(3, Math.ceil(Math.abs(state.speed) / 9.0));
    for (let i = 0; i < n; i++) {
      const side = i % 2 === 0 ? 1 : -1;
      dust.spawn(state.x + fwd.x * 3.6 + rightV.x * side * 0.80, gy + 0.35,
                 state.z + fwd.z * 3.6 + rightV.z * side * 0.80, state.speed, fwd.x, fwd.z);
    }
    if (Math.abs(state.speed) > 14 && Math.random() < 0.25) {
      dust.spawn(state.x + fwd.x * 4.6 + (Math.random() - 0.5) * 2.2, gy + 0.55,
                 state.z + fwd.z * 4.6 + (Math.random() - 0.5) * 2.2, state.speed, fwd.x, fwd.z);
    }
  }
  dust.update(dt, { x: 0.8, z: 0.3 });

  const spd = Math.abs(state.speed);
  const back = 7.4 + Math.min(2.2, spd * 0.045);   // close at rest, at most 2.2 m more at top speed
  // at 160 the camera used to ride 2 m off the ground and look down at the road, so a crest
  // filled the frame with terrain and the truck disappeared under it. lift it and look further
  // ahead as speed rises, the way a chase camera does.
  const height = 2.45 + Math.min(0.85, spd * 0.016);
  if (!camDrag.on) camDrag.yaw *= Math.max(0, 1 - dt * 1.1);
  const CY = camDrag.yaw + parseFloat(__q.get('camyaw') || '0') * Math.PI / 180;
  const cyw = Math.cos(CY), syw = Math.sin(CY);
  const f2x = fwd.x * cyw - fwd.z * syw, f2z = fwd.x * syw + fwd.z * cyw;
  const desired = new THREE.Vector3(
    state.x - f2x * back + rightV.x * 1.5,
    gy + height,
    state.z - f2z * back + rightV.z * 1.5
  );
  // the camera clears the same surface the truck rides, not the detailed field: in a town the
  // detailed field sits below the road mesh, so the camera ended up under the tarmac looking
  // along it, with the truck hidden behind the road it was driving on
  // the camera clears the surface the truck is on, from the solver, not the analytic field.
  // off the road the visible ground is a coarse triangle mesh that can stand metres above the
  // analytic height, and the camera was going under it: the frame filled with sand and the
  // truck disappeared behind the ground it was driving on.
  desired.y = Math.max(desired.y, surfaceAt(desired.x, desired.z) + 2.2);
  // keep the camera out of buildings and boulders: pull it in front of whatever blocks the view
  if (!window.__camBlk || performance.now() - window.__camBlk > 260) {
    window.__camBlk = performance.now();
    const org = new THREE.Vector3(state.x, gy + 1.55, state.z);
    const seg = desired.clone().sub(org);
    const len = seg.length();
    if (len > 0.01) {
      const rc2 = new THREE.Raycaster(org, seg.clone().normalize(), 0, len);
      const inT2 = (o) => { let p = o; while (p) { if (p === truck) return true; p = p.parent; } return false; };
      // only real obstacles may pull the camera in. the ground is a scene child too, and on a
      // crest the ray from the truck to the camera passes through it, which pinned the camera
      // flat on the ground at speed and filled the frame with terrain.
      const cand = scene.children.filter(o => {
        if (o.type === 'Points') return false;
        if (o.isInstancedMesh && !o.userData.solid) return false;
        if (o.name === 'ground' || o.name === 'farGround' || o.name === 'sky') return false;
        if (o.geometry) {
          if (!o.geometry.boundingSphere) o.geometry.computeBoundingSphere();
          const bs = o.geometry.boundingSphere;
          if (bs && bs.radius > 200) return false;
        }
        return true;
      });
      const hs2 = rc2.intersectObjects(cand, true).filter(h => !inT2(h.object) && h.object.type !== 'Points');
      window.__camHit = hs2.length ? Math.max(2.4, hs2[0].distance - 0.7) : 0;
    }
  }
  if (window.__camHit) {
    const seg2 = desired.clone().sub(new THREE.Vector3(state.x, gy + 1.55, state.z));
    const L2 = seg2.length();
    if (window.__camHit < L2) desired.copy(new THREE.Vector3(state.x, gy + 1.55, state.z)).add(seg2.multiplyScalar(window.__camHit / L2));
  }
  if (!window.__camInit) { window.__camInit = 1; camPos.copy(desired); camLook.set(state.x + fwd.x * 6.0, gy + 1.15, state.z + fwd.z * 6.0); }
  camPos.copy(desired);
  // look ahead down the road at speed instead of at the tarmac under the bumper
  const lookAhead = 6.0 + spd * 0.30;
  const lookY = gy + 1.55 + Math.min(1.2, spd * 0.028);
  camLook.lerp(new THREE.Vector3(state.x + f2x * lookAhead, lookY, state.z + f2z * lookAhead), Math.min(1, dt * 9));
  camera.position.copy(camPos);
  camera.lookAt(camLook);
  if (window.__dbg) {
    const p = truck.position.clone(); p.y += 1.0; p.project(camera);
    const dir = new THREE.Vector3(); camera.getWorldDirection(dir);
    window.__dbg.textContent = 'cam ' + camera.position.toArray().map(v=>+v.toFixed(1)).join('/') +
      '\ntruck ' + truck.position.toArray().map(v=>+v.toFixed(1)).join('/') +
      '\nndc ' + p.x.toFixed(2) + ' ' + p.y.toFixed(2) + ' ' + p.z.toFixed(3) +
      '\ndir ' + dir.toArray().map(v=>+v.toFixed(2)).join('/') +
      '\nfwd ' + fwd.toArray().map(v=>+v.toFixed(2)).join('/') + ' hdg ' + state.heading.toFixed(2) +
      '\nvis ' + truck.visible + ' fov ' + camera.fov.toFixed(0) +
      '\ncalls ' + renderer.info.render.calls + ' tris ' + renderer.info.render.triangles +
      '\nhits ' + (window.__hits || '') +
      '\nwp ' + (() => { const v = new THREE.Vector3(); truck.getWorldPosition(v); return v.toArray().map(x=>+x.toFixed(1)).join('/'); })() +
      ' par ' + (truck.parent ? truck.parent.type : 'null') + ' inScene ' + (scene.children.indexOf(truck) >= 0) +
      '\nMW ' + (() => { const mm = window.__m; let q = null; if (mm) mm.traverse(o => { if (!q && o.isMesh) { const v = new THREE.Vector3(); o.getWorldPosition(v); q = v.toArray().map(x=>+x.toFixed(1)).join('/'); } }); return q || 'none'; })() + '\nF ' + (window.__first || '') + '\nmp ' + (window.__m && window.__m.parent === truck) + ' mvis ' + (window.__m ? window.__m.visible : '?') +
      ' mch ' + (window.__m ? window.__m.children.length : -1);
  if (!window.__hits || performance.now() - window.__hitT > 800) {
    window.__hitT = performance.now();
    const dir2 = new THREE.Vector3().subVectors(truck.position.clone().setY(truck.position.y + 1), camera.position).normalize();
    const rc = new THREE.Raycaster(camera.position, dir2, 0.1, 200);
    const hits = rc.intersectObjects(scene.children, true).slice(0, 4)
      .map(h => ((h.object === ground ? 'GND' : h.object === farGround ? 'FAR' : (h.object.name || h.object.type)) + '/' + (h.object.material && h.object.material.type || '?') + '/' + (h.object.geometry ? h.object.geometry.attributes.position.count : 0) + '@' + h.distance.toFixed(1)));
    window.__hits = hits.join(' | ');
  }
  }
  camera.fov += ((61 + Math.min(9, Math.abs(state.speed) * 0.24)) - camera.fov) * Math.min(1, dt * 2);
  camera.updateProjectionMatrix();

  {
    const gdx = state.x - grassAnchorX, gdz = state.z - grassAnchorZ;
    if (gdx * gdx + gdz * gdz > 64) { grassField.refill(state.x, state.z); grassAnchorX = state.x; grassAnchorZ = state.z; }
  }
  sun.position.copy(truck.position).add(sunDir.clone().multiplyScalar(170));
  sun.target.position.copy(truck.position);
  sun.target.updateMatrixWorld();
  sky.position.copy(camera.position);
  skyUniforms.uTime.value = t;

  kmhEl.textContent = Math.round(Math.abs(state.speed) * 3.6);
  hintTimer += dt;
  if (hintTimer > 8 && !window.__hintLock) hint.classList.add('gone');

  if (window.__applyCam) window.__applyCam();
}

// ============================================================ sound
// Everything here is synthesised in the page: no audio files to download, no samples to clear,
// and the radio plays music generated on the fly, so it is free to use by construction.
const AUD = (() => {
  let ctx = null, master = null, ready = false;
  let e1, e2, eSub, eGain, eFilt, eNoiseGain;
  let tGain, tFilt, tRumGain;
  let wGain, wFilt;
  let hornGain, horn = false;
  let radioGain, radioTimer = 0, radioBeat = 0, radioOn = false;
  let analyser = null, wave = null, lastRms = 0;
  const BEAT = 0.115;   // twelve subdivisions to the bar, a shuffle feel

  function noiseBuf(sec) {
    const n = Math.max(1, Math.floor(ctx.sampleRate * sec));
    const b = ctx.createBuffer(1, n, ctx.sampleRate);
    const d = b.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
    return b;
  }

  function start() {
    if (ready) return true;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return false;
    try { ctx = new AC(); } catch (e) { return false; }
    master = ctx.createGain(); master.gain.value = 0.85;
    analyser = ctx.createAnalyser(); analyser.fftSize = 512;
    wave = new Uint8Array(analyser.fftSize);
    master.connect(analyser); analyser.connect(ctx.destination);
    const nb = noiseBuf(2);

    // engine: a diesel six, two saws and a sub under a lowpass that opens with throttle
    // a diesel fires once per cylinder per two revolutions: four cylinders, so firing frequency
    // is rpm/30. the exhaust is that frequency with its real harmonic series, not a detuned saw,
    // and it is amplitude modulated once per firing, which is the knock you hear from the cab.
    const NH = 18;
    const mkWave = (tilt, even) => {
      const real = new Float32Array(NH), imag = new Float32Array(NH);
      for (let h = 1; h < NH; h++) {
        const a = Math.pow(h, -tilt) * (even && h % 2 === 0 ? 0.55 : 1);
        imag[h] = a * (h % 3 === 0 ? 0.7 : 1);
        real[h] = a * 0.18 * Math.sin(h * 1.7);
      }
      return ctx.createPeriodicWave(real, imag, { disableNormalization: false });
    };
    const waveHeavy = mkWave(0.9, false);
    const waveLight = mkWave(1.5, false);
    eFilt = ctx.createBiquadFilter(); eFilt.type = 'lowpass'; eFilt.frequency.value = 420; eFilt.Q.value = 0.9;
    eGain = ctx.createGain(); eGain.gain.value = 0;
    e1 = ctx.createOscillator(); e1.setPeriodicWave(waveLight); e1.frequency.value = 27;   // firing freq
    e2 = ctx.createOscillator(); e2.setPeriodicWave(waveHeavy); e2.frequency.value = 54;   // 2nd harmonic body
    eSub = ctx.createOscillator(); eSub.type = 'sine'; eSub.frequency.value = 27;          // the thump
    const g2 = ctx.createGain(); g2.gain.value = 0.34;
    const gs = ctx.createGain(); gs.gain.value = 0.55;
    e1.connect(eFilt); e2.connect(g2); g2.connect(eFilt); eSub.connect(gs); gs.connect(eFilt);
    // the per-firing pulse: an LFO at the firing frequency gating the exhaust
    const pulse = ctx.createGain(); pulse.gain.value = 0.62;
    const pLfo = ctx.createOscillator(); pLfo.type = 'sine'; pLfo.frequency.value = 27;
    const pDepth = ctx.createGain(); pDepth.gain.value = 0.34;
    pLfo.connect(pDepth); pDepth.connect(pulse.gain);
    // a second, slightly detuned LFO for roughness so it never settles into a steady tone
    const rough = ctx.createOscillator(); rough.type = 'triangle'; rough.frequency.value = 7.3;
    const rDepth = ctx.createGain(); rDepth.gain.value = 0.05;
    rough.connect(rDepth); rDepth.connect(pulse.gain);
    eFilt.connect(pulse); pulse.connect(eGain); eGain.connect(master);
    pLfo.start(); rough.start();
    const eNS = ctx.createBufferSource(); eNS.buffer = nb; eNS.loop = true;
    const eBP = ctx.createBiquadFilter(); eBP.type = 'bandpass'; eBP.frequency.value = 105; eBP.Q.value = 1.1;
    eNoiseGain = ctx.createGain(); eNoiseGain.gain.value = 0;
    eNS.connect(eBP); eBP.connect(eNoiseGain); eNoiseGain.connect(master);
    // mechanical noise sits under the exhaust, not on top of it
    const eNS2 = ctx.createBufferSource(); eNS2.buffer = nb; eNS2.loop = true;
    const eHP = ctx.createBiquadFilter(); eHP.type = 'bandpass'; eHP.frequency.value = 1400; eHP.Q.value = 0.8;
    const eMech = ctx.createGain(); eMech.gain.value = 0.012;
    eNS2.connect(eHP); eHP.connect(eMech); eMech.connect(master); eNS2.start();
    e1.start(); e2.start(); eSub.start(); eNS.start();

    // tyres: noise banded by surface, plus a low rumble that only shows on sand and gravel
    const tS = ctx.createBufferSource(); tS.buffer = nb; tS.loop = true;
    tFilt = ctx.createBiquadFilter(); tFilt.type = 'bandpass'; tFilt.frequency.value = 1400; tFilt.Q.value = 0.7;
    tGain = ctx.createGain(); tGain.gain.value = 0;
    tS.connect(tFilt); tFilt.connect(tGain); tGain.connect(master);
    const tRS = ctx.createBufferSource(); tRS.buffer = nb; tRS.loop = true;
    const tRF = ctx.createBiquadFilter(); tRF.type = 'lowpass'; tRF.frequency.value = 220;
    tRumGain = ctx.createGain(); tRumGain.gain.value = 0;
    tRS.connect(tRF); tRF.connect(tRumGain); tRumGain.connect(master);
    tS.start(); tRS.start();

    // wind over the cab
    const wS = ctx.createBufferSource(); wS.buffer = nb; wS.loop = true;
    wFilt = ctx.createBiquadFilter(); wFilt.type = 'lowpass'; wFilt.frequency.value = 600;
    wGain = ctx.createGain(); wGain.gain.value = 0;
    wS.connect(wFilt); wFilt.connect(wGain); wGain.connect(master);
    wS.start();

    // horn: two reeds, the way a Chadian pickup sounds
    hornGain = ctx.createGain(); hornGain.gain.value = 0;
    const h1 = ctx.createOscillator(); h1.type = 'square'; h1.frequency.value = 415;
    const h2 = ctx.createOscillator(); h2.type = 'square'; h2.frequency.value = 523;
    const hf = ctx.createBiquadFilter(); hf.type = 'lowpass'; hf.frequency.value = 2200;
    h1.connect(hf); h2.connect(hf); hf.connect(hornGain); hornGain.connect(master);
    h1.start(); h2.start();

    // radio bus
    radioGain = ctx.createGain(); radioGain.gain.value = 0;
    radioGain.connect(master);

    ready = true;
    if (ctx.state === 'suspended') ctx.resume();
    return true;
  }

  // the radio: a Chadian/Sudanese feel rather than a generic pentatonic loop. a 12/8 shuffle,
  // doum-tak hand drum, hand claps on the off-beats, a kora-like pluck answering a call phrase,
  // and a drone under it, which is what gives the modal sound rather than an arcade one.
  const PENT = [0, 3, 5, 7, 10];
  const ROOT = 146.83;                     // D3
  const CALL = [0, 2, 4, 3, 2, 4, 5];
  const ANSWER = [4, 3, 2, 0, 2, 0];
  function pluck(freq, when, gain, dur, bend) {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'triangle';
    o.frequency.setValueAtTime(freq * 1.012, when);
    o.frequency.exponentialRampToValueAtTime(freq * (bend || 0.995), when + dur);
    g.gain.setValueAtTime(0.0001, when);
    g.gain.exponentialRampToValueAtTime(gain, when + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0008, when + dur);
    o.connect(g); g.connect(radioGain); o.start(when); o.stop(when + dur + 0.02);
  }
  function drum(when, low) {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(low ? 130 : 220, when);
    o.frequency.exponentialRampToValueAtTime(low ? 52 : 150, when + (low ? 0.16 : 0.05));
    g.gain.setValueAtTime(low ? 0.85 : 0.35, when);
    g.gain.exponentialRampToValueAtTime(0.001, when + (low ? 0.22 : 0.07));
    o.connect(g); g.connect(radioGain); o.start(when); o.stop(when + 0.24);
  }
  function clap(when) {
    const s2 = ctx.createBufferSource(); s2.buffer = noiseBuf(0.05);
    const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1800; f.Q.value = 1.4;
    const g = ctx.createGain(); g.gain.setValueAtTime(0.16, when); g.gain.exponentialRampToValueAtTime(0.001, when + 0.05);
    s2.connect(f); f.connect(g); g.connect(radioGain); s2.start(when); s2.stop(when + 0.06);
  }
  let drone = null;
  function beat(i, when) {
    const step = i % 12;                    // twelve subdivisions, a shuffle feel
    const bar = Math.floor(i / 12);
    // doum on 0 and 7, tak on 3, 5, 9, 11
    if (step === 0 || step === 7) drum(when, true);
    if (step === 3 || step === 5 || step === 9 || step === 11) drum(when, false);
    if (step === 4 || step === 10) clap(when);
    // call phrase in one bar, answer in the next, an octave down
    if (step % 2 === 0) {
      const phrase = (bar % 2 === 0) ? CALL : ANSWER;
      const idx = Math.floor(step / 2) % phrase.length;
      const semi = PENT[phrase[idx] % PENT.length] + ((bar % 4 === 3) ? 12 : 0);
      const oct = (bar % 2 === 0) ? 2 : 1;
      pluck(ROOT * oct * Math.pow(2, semi / 12), when, 0.22, 0.42, 0.985);
    }
    // bass on the tonic and the fourth
    if (step === 0 || step === 6) {
      pluck(ROOT * 0.5 * Math.pow(2, (step === 6 ? 5 : 0) / 12), when, 0.34, 0.5, 0.99);
    }
  }
  function startDrone() {
    if (drone || !ready) return;
    const o = ctx.createOscillator(), g = ctx.createGain(), lfo = ctx.createOscillator(), lg = ctx.createGain();
    o.type = 'sine'; o.frequency.value = ROOT * 0.5;
    g.gain.value = 0.05;
    lfo.frequency.value = 3.1; lg.gain.value = 0.018;
    lfo.connect(lg); lg.connect(g.gain);
    o.connect(g); g.connect(radioGain);
    o.start(); lfo.start();
    drone = { o, g, lfo };
  }

  function update(dt) {
    if (!ready) return;
    if (ctx.state === 'suspended') ctx.resume();
    const spd = Math.abs(state.speed);
    const thr = (typeof keys !== 'undefined' && keys.gas) ? 1 : 0;
    const brk = (typeof keys !== 'undefined' && keys.brake) ? 1 : 0;
    const rpmTarget = 760 + spd * 44 + thr * 1050;
    // the first call has no stored rpm: seed it, or the smoothing below is NaN and the
    // audio params get non-finite values (which throws and kills the engine sound)
    if (!isFinite(window.__rpm)) window.__rpm = 760;
    window.__rpm += (rpmTarget - window.__rpm) * Math.min(1, (dt || 0.016) * (thr ? 5.5 : 3.0));
    const rpm = window.__rpm;
    const fire = Math.max(12, rpm / 30);          // four cylinders: one firing per 30 rpm
    e1.frequency.setTargetAtTime(fire, ctx.currentTime, 0.05);
    e2.frequency.setTargetAtTime(fire * 2, ctx.currentTime, 0.05);
    eSub.frequency.setTargetAtTime(fire * 0.5, ctx.currentTime, 0.06);
    // load opens the exhaust: more harmonics, brighter, louder
    eFilt.frequency.setTargetAtTime(260 + thr * 1500 + spd * 11 + brk * 90, ctx.currentTime, 0.08);
    eGain.gain.setTargetAtTime(0.05 + thr * 0.11 + Math.min(0.06, spd * 0.0012), ctx.currentTime, 0.06);
    eNoiseGain.gain.setTargetAtTime(0.008 + thr * 0.014, ctx.currentTime, 0.08);

    const sealed = state.surf ? 1 : 0;
    tFilt.frequency.value = sealed ? 1650 : 780;
    tGain.gain.value = Math.min(0.15, spd * 0.0032) * (sealed ? 1.0 : 1.25);
    tRumGain.gain.value = Math.min(0.13, spd * 0.0022) * (sealed ? 0.35 : 1.0);

    wGain.gain.value = Math.min(0.13, Math.pow(spd / 55, 2) * 0.13);
    wFilt.frequency.value = 420 + spd * 20;

    hornGain.gain.value = horn ? 0.14 : 0;
    radioGain.gain.value = radioOn ? 0.17 : 0;
    if (radioOn) {
      radioTimer += dt;
      while (radioTimer >= BEAT) {
        radioTimer -= BEAT;
        beat(radioBeat, ctx.currentTime + 0.03);
        radioBeat++;
      }
    }
    analyser.getByteTimeDomainData(wave);
    let s = 0;
    for (let i = 0; i < wave.length; i++) { const v = (wave[i] - 128) / 128; s += v * v; }
    lastRms = Math.sqrt(s / wave.length);
  }

  return {
    start, update,
    setHorn(on) { horn = !!on; },
    toggleRadio() { radioOn = !radioOn; if (radioOn && ready) { radioTimer = BEAT; radioBeat = 0; startDrone(); } return radioOn; },
    radioOn() { return radioOn; },
    state() { return { ready, ctx: ctx ? ctx.state : 'none', rms: +lastRms.toFixed(4), horn, radio: radioOn, engine: +eGain.gain.value.toFixed(3), tyres: +tGain.gain.value.toFixed(3), wind: +wGain.gain.value.toFixed(3) }; }
  };
})();
window.__audio = () => AUD.state();
window.__audioOffline = async () => {
  const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!OAC) return { error: 'no offline audio' };
  const oc = new OAC(1, 44100 * 0.4, 44100);
  const nb = oc.createBuffer(1, 44100, 44100);
  const d0 = nb.getChannelData(0);
  for (let i = 0; i < d0.length; i++) d0[i] = Math.random() * 2 - 1;
  const filt = oc.createBiquadFilter(); filt.type = 'lowpass'; filt.frequency.value = 700; filt.Q.value = 2.4;
  const gain = oc.createGain(); gain.gain.value = 0.09;
  const o1 = oc.createOscillator(); o1.type = 'sawtooth'; o1.frequency.value = 62;
  const o2 = oc.createOscillator(); o2.type = 'square'; o2.frequency.value = 93;
  const o3 = oc.createOscillator(); o3.type = 'sine'; o3.frequency.value = 31;
  const g2 = oc.createGain(); g2.gain.value = 0.3;
  const g3 = oc.createGain(); g3.gain.value = 0.65;
  o1.connect(filt); o2.connect(g2); g2.connect(filt); o3.connect(g3); g3.connect(filt);
  filt.connect(gain); gain.connect(oc.destination);
  o1.start(); o2.start(); o3.start();
  const buf = await oc.startRendering();
  const ch = buf.getChannelData(0);
  let sum = 0, peak = 0;
  for (let i = 0; i < ch.length; i++) { sum += ch[i] * ch[i]; if (Math.abs(ch[i]) > peak) peak = Math.abs(ch[i]); }
  return { rms: +Math.sqrt(sum / ch.length).toFixed(4), peak: +peak.toFixed(3), samples: ch.length };
};
window.__audioTick = (dt) => AUD.update(dt || 0.016);
window.__audioStart = () => AUD.start();
window.__horn = (on) => AUD.setHorn(on);
window.__radio = () => AUD.toggleRadio();

// phones only allow audio after a gesture: start the whole layer on the first one
{
  const kick = () => { AUD.start(); };
  ['pointerdown', 'touchstart', 'keydown'].forEach(ev => document.addEventListener(ev, kick, { once: true, passive: true }));
  const mkBtn = (label, top, fn, toggle) => {
    const b = document.createElement('button');
    b.textContent = label;
    b.style.cssText = 'position:fixed;left:12px;top:' + top + 'px;z-index:40;min-width:52px;height:40px;padding:0 10px;' +
      'border-radius:10px;background:rgba(20,14,9,.66);color:#f0e6d2;border:1px solid rgba(240,230,210,.32);' +
      'font:700 13px system-ui;touch-action:none;';
    if (toggle) b.addEventListener('pointerdown', (e) => { e.preventDefault(); const on = fn(); b.style.background = on ? 'rgba(240,182,74,.85)' : 'rgba(20,14,9,.66)'; b.style.color = on ? '#1b120a' : '#f0e6d2'; });
    else {
      b.addEventListener('pointerdown', (e) => { e.preventDefault(); fn(true); });
      b.addEventListener('pointerup', () => fn(false));
      b.addEventListener('pointercancel', () => fn(false));
      b.addEventListener('pointerleave', () => fn(false));
    }
    document.body.appendChild(b);
    return b;
  };
  mkBtn('بوق', 74, (on) => AUD.setHorn(on), false);
  mkBtn('راديو', 122, () => AUD.toggleRadio(), true);
}

const camDrag = { on: false, yaw: 0 };
{
  const cv = renderer.domElement;
  let lx = 0, ly = 0, id = null;
  cv.style.touchAction = 'none';
  cv.addEventListener('pointerdown', (e) => { camDrag.on = true; id = e.pointerId; lx = e.clientX; ly = e.clientY; });
  cv.addEventListener('pointermove', (e) => {
    if (!camDrag.on || (id !== null && e.pointerId !== id)) return;
    const dx = e.clientX - lx, dy = e.clientY - ly;
    lx = e.clientX; ly = e.clientY;
    camDrag.yaw += dx * 0.0062;
  });
  const up = (e) => { if (id === null || e.pointerId === id) { camDrag.on = false; id = null; } };
  cv.addEventListener('pointerup', up);
  cv.addEventListener('pointercancel', up);
  cv.addEventListener('pointerleave', up);
}
window.__orbit = (v) => { camDrag.yaw = v; return camDrag.yaw; };
window.__truckY = () => truck.position.y;
window.__truckPos = () => truck.position.toArray();
window.__garage = () => { renderGarage(); const e=document.getElementById('garage'); if(e) e.classList.add('on'); return Array.from(document.querySelectorAll('#gVeh button')).map(b=>b.textContent); };
window.__openSettings = () => openSettings();
window.__closeSettings = () => closeSettings();

function frame() {
  window.__frames = (window.__frames || 0) + 1;
  if (window.__stripMode) return;
  clock.getDelta();
  let dt;
  if (window.__cine) { dt = window.__cineDt; }
  else { dt = Math.min(0.05, clock.getDelta() || 0.016) * (window.__fast || 1); }
  if (window.__cine) {
    dt = window.__cineDt;
    if (window.__roadFollow && roadSamples.length) {
      const fx = Math.sin(state.heading), fz = Math.cos(state.heading);
      let best = null, bd = 1e9;
      for (let i = 0; i < roadSamples.length; i++) {
        const s = roadSamples[i], dx = s.x - state.x, dz = s.z - state.z;
        const d2 = dx * dx + dz * dz;
        if (d2 > 2500 || d2 < 4) continue;
        if (dx * fx + dz * fz < 0) continue;
        if (d2 < bd) { bd = d2; best = s; }
      }
      if (best) {
        const want = Math.atan2(best.x - state.x, best.z - state.z);
        let e = want - state.heading;
        e = Math.atan2(Math.sin(e), Math.cos(e));
        keys.left = e > 0.02; keys.right = e < -0.02;
      }
    }
  }
  window.__persistT = (window.__persistT || 0) + dt;
  if (window.__persistT > 5) { window.__persistT = 0; persist(); }
  updateNav();
  updateMap(performance.now());
  updateTownVisibility(performance.now());
  updateWheel(window.__simN ? window.__simN / 60 : dt);
  updateTraffic(window.__simN ? window.__simN / 60 : dt);
  if (window.__simN) { for (let k = 0; k < window.__simN; k++) step(1 / 60); }
  else step(dt);
  AUD.update(dt);
  {
    // one body, always: whichever vehicle he owns is visible, and if the model has not finished
    // loading yet the procedural body stands in for it, so he can never be left with no truck
    const v = game.veh | 0;
    const haveLC = !!window.__lc70;
    if (window.__hiluxBody) window.__hiluxBody.visible = !(v === 2 && haveLC);
    if (haveLC) window.__lc70.visible = v === 2;
    if (window.__vehBox) window.__vehBox.visible = v === 1;
    hilux.body.visible = !window.__hiluxBody;
    if (window.__driver && !window.__front) window.__driver.visible = false;
  }
  if (window.__lc70 && window.__lc70.visible && window.__lcWheels) {
    const spin = state.speed * dt / 0.40;
    for (const w of window.__lcWheels) w.rotation.x -= spin;
  }
  renderer.render(scene, camera);
  if (window.__recTrack && window.__recTrack.requestFrame) window.__recTrack.requestFrame();
  if (window.__dump) {
    const d = renderer.domElement.toDataURL('image/jpeg', 0.94);
    fetch('/frame?i=' + window.__cineN, { method: 'POST', body: d });
    document.title = 'DUMP ' + window.__cineN;
  }
  if (window.__cine) {
    window.__cineN++;
    if (window.__cineN >= window.__cineMax && window.__stopRec) { const f = window.__stopRec; window.__stopRec = null; f(); return; }
  }
  requestAnimationFrame(frame);
}

function filmstrip(N) {
  const W = renderer.domElement.width, H = renderer.domElement.height;
  const cols = Math.ceil(Math.sqrt(N)), rows = Math.ceil(N / cols);
  const tw = Math.floor(W / cols), th = Math.floor(H / rows);
  renderer.setScissorTest(true);
  camera.aspect = tw / th;
  camera.updateProjectionMatrix();
  const dt = 1 / 30;
  for (let i = 0; i < N; i++) {
    for (let k = 0; k < 8; k++) step(dt);
    const cx = (i % cols) * tw, cy = H - th * (Math.floor(i / cols) + 1);
    renderer.setViewport(cx, cy, tw, th);
    renderer.setScissor(cx, cy, tw, th);
    renderer.render(scene, camera);
  }
  renderer.setScissorTest(false);
  window.__stripDone = true;
}

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

// debug cameras
{
  const q = new URLSearchParams(location.search);
  const cam = q.get('cam');
  if (cam) {
    window.__applyCam = () => {
      const cx = state.x + parseFloat(q.get('dx') || '0');
      const cz = state.z + parseFloat(q.get('dz') || '0');
      const gy = terrainH(cx, cz);
      if (cam === 'aerial') { camera.position.set(cx, gy + 220, cz - 130); camera.lookAt(cx, gy, cz + 120); }
      if (cam === 'top') { camera.position.set(cx, gy + 400, cz + 0.01); camera.lookAt(cx, gy, cz); }
      if (cam === 'side') { camera.position.set(cx + 8.5, gy + 1.9, cz - 0.5); camera.lookAt(cx, gy + 1.15, cz); }
      if (cam === 'front') { camera.position.set(cx + 5.5, gy + 2.0, cz + 8); camera.lookAt(cx, gy + 1.0, cz); }
      if (cam === 'rear34') { camera.position.set(cx + 4.6, gy + 2.1, cz - 7.2); camera.lookAt(cx, gy + 1.1, cz); }
      camera.fov = 50; camera.updateProjectionMatrix();
    };
    document.getElementById('hud').style.display = 'none';
    window.__applyCam();
  }
}

setProgress(1);
document.getElementById('load').classList.add('gone');
applyUpgrades();
setTimeout(() => { if (!game.job && !window.__noBoard && !window.__front) openBoard(); }, 700);
if (__q.has('holdtoast')) window.__holdToast = true;
if (__q.has('noboard')) window.__noBoard = true;
if (__q.has('garage')) setTimeout(() => openGarage(), 900);
if (__q.has('set')) { game.money = 33333; game.eng = 2; game.tyre = 1; game.paint = 3; game.cloth = 1; game.vehOwned = 1; game.veh = 1; persist(); applyUpgrades(); }
if (__q.has('veh')) { game.vehOwned = 1; game.veh = 1; setTimeout(() => applyUpgrades(), 1200); }
if (__q.has('take')) {
  game.offers = makeOffers(game.idx);
  let __pick = game.offers.findIndex(o => o.to > game.idx);
  if (__pick < 0) __pick = 0;
  acceptOffer(__pick);
}
if (__q.get('apcap')) window.__apCap = parseFloat(__q.get('apcap'));
if (__q.get('drive')) {
  const __N = parseInt(__q.get('drive'), 10) || 600;
  window.__simN = 1; window.__ap = true;
  for (let i = 0; i < __N; i++) step(1 / 60);
}
requestAnimationFrame(frame);
window.__ready = true;

if (__q.has('noveg')) { (window.__vegList || []).forEach(m => { m.visible = false; }); }
if (__q.has('tarmac')) { for (let i = 0; i < roadSamples.length; i++) roadSamples[i].surf = 1; }
if (__q.has('frac')) {
  const i = Math.max(2, Math.min(roadSamples.length - 3, Math.floor(roadSamples.length * parseFloat(__q.get('frac')))));
  const a0 = roadSamples[i], b0 = roadSamples[i + 2];
  state.x = a0.x; state.z = a0.z;
  state.heading = Math.atan2(b0.x - a0.x, b0.z - a0.z);
}
if (__q.has('rec')) {
  setTimeout(() => {
    try {
      const stream = renderer.domElement.captureStream(0);
      window.__recTrack = stream.getVideoTracks()[0];
      const rec = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp9', videoBitsPerSecond: 7000000 });
      const chunks = [];
      rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
      rec.onstop = async () => {
        const blob = new Blob(chunks, { type: 'video/webm' });
        try { await fetch('/save', { method: 'POST', body: blob }); document.title = 'REC DONE ' + blob.size; }
        catch (err) { document.title = 'REC FAIL ' + err; }
      };
      rec.start(200);
      keys.gas = true; state.speed = 15; window.__roadFollow = true;
      if (__q.has('dump')) window.__dump = true;
      if (__q.has('cine') || __q.has('dump')) {
        window.__cine = true;
        window.__cineDt = 1 / parseFloat(__q.get('fps') || '18');
        window.__cineN = 0;
        window.__cineMax = parseInt(__q.get('frames') || '72', 10);
        window.__stopRec = () => { if (window.__dump) { window.__dump = false; document.title = 'DUMP DONE ' + window.__cineN; return; } window.__recTrack = null; rec.stop(); };
      }
      setTimeout(() => { if (window.__recTrack) { window.__recTrack = null; rec.stop(); } }, __q.has('cine') ? 240000 : 34000);
    } catch (err) { document.title = 'REC ERR ' + err; }
  }, 1500);
}
// ============================================================ front screen
function frontDriver(x, z, yaw) {
  const g = new THREE.Group();
  const skin = new THREE.MeshStandardMaterial({ color: 0x6f4c34, roughness: 0.92 });
  const shirt = new THREE.MeshStandardMaterial({ color: 0xd9d1c2, roughness: 0.96 });
  const trous = new THREE.MeshStandardMaterial({ color: 0x2c3542, roughness: 0.95 });
  const shoe = new THREE.MeshStandardMaterial({ color: 0x1a1512, roughness: 1 });
  const add = (geo, mat, px, py, pz, rx) => { const m = new THREE.Mesh(geo, mat); m.position.set(px, py, pz); if (rx) m.rotation.x = rx; m.castShadow = true; g.add(m); return m; };
  add(new THREE.SphereGeometry(0.115, 14, 12), skin, 0, 1.615, 0);
  add(new THREE.BoxGeometry(0.40, 0.56, 0.24), shirt, 0, 1.24, 0);
  add(new THREE.BoxGeometry(0.34, 0.17, 0.23), trous, 0, 0.94, 0);
  add(new THREE.BoxGeometry(0.145, 0.86, 0.17), trous, -0.10, 0.47, 0);
  add(new THREE.BoxGeometry(0.145, 0.86, 0.17), trous, 0.10, 0.47, 0);
  add(new THREE.BoxGeometry(0.15, 0.09, 0.27), shoe, -0.10, 0.045, 0.04);
  add(new THREE.BoxGeometry(0.15, 0.09, 0.27), shoe, 0.10, 0.045, 0.04);
  add(new THREE.BoxGeometry(0.105, 0.50, 0.125), shirt, -0.255, 1.20, 0, 0.08);
  add(new THREE.BoxGeometry(0.105, 0.50, 0.125), shirt, 0.255, 1.20, 0, -0.08);
  add(new THREE.BoxGeometry(0.09, 0.24, 0.10), skin, -0.255, 0.86, 0.02);
  add(new THREE.BoxGeometry(0.09, 0.24, 0.10), skin, 0.255, 0.86, 0.02);
  g.position.set(x, terrainH(x, z), z);
  g.rotation.y = yaw;
  return g;
}

window.__front = true;
{
  const g = new THREE.Group();
  scene.add(g);
  {
    // stand him on the side the front camera looks from, at the driver's door
    const a0 = state.heading + 1.15;
    const px = state.x + Math.sin(a0) * 2.25, pz = state.z + Math.cos(a0) * 2.25;
    const drv = frontDriver(px, pz, a0 + Math.PI * 0.55);
    g.add(drv);
    drv.visible = false;   // he is in the cab, not standing beside the truck in the menu frame
    window.__driver = drv;
    // he may have tapped start before this line ran (the button is wired above the driver is
    // built), in which case the handler had nothing to hide and the figure stayed in the road
    if (!window.__front) drv.visible = false;
  }

}
{
  { const hud = document.getElementById('hud'); if (hud) hud.style.opacity = '0'; }
  const b = document.getElementById('fstart');
  if (b) b.addEventListener('click', () => {
    AUD.start();
    window.__front = false;
    const f = document.getElementById('front');
    if (f) { f.classList.add('gone'); setTimeout(() => { f.style.display = 'none'; }, 500); }
    if (window.__driver) window.__driver.visible = false;
    const hud = document.getElementById('hud');
    if (hud) hud.style.opacity = '1';
    if (!window.__noBoard) openBoard();
  });
}

// the front screen's standing driver belongs to the front screen only
window.__hideDriver = () => { if (window.__driver) window.__driver.visible = false; };
setTimeout(() => { if (!window.__front && window.__driver) window.__driver.visible = false; }, 1200);
setTimeout(() => { if (!window.__front && window.__driver) window.__driver.visible = false; }, 3000);
// debug: drive the sim and the renderer on demand (headless test harness)
window.__step = (n) => { for (let i = 0; i < (n || 1); i++) step(1 / 60); };
window.__wheel = (dt) => updateWheel(dt || 1 / 60);
window.__prof = (n) => { n = n || 40; let ts = 0, tr = 0; for (let i = 0; i < n; i++) { const a = performance.now(); step(1 / 60); const b = performance.now(); renderer.render(scene, camera); const c2 = performance.now(); ts += b - a; tr += c2 - b; } return { step: +(ts / n).toFixed(2), render: +(tr / n).toFixed(2), calls: renderer.info.render.calls, tris: renderer.info.render.triangles }; };
window.__keys = keys;
window.__traffic = () => (TRAFFIC.cars || []).map((c, i) => ({ i, x: +c.x.toFixed(1), z: +c.z.toFixed(1), y: +c.mesh.position.y.toFixed(1), vis: c.mesh.visible, d: +Math.hypot(c.x - camera.position.x, c.z - camera.position.z).toFixed(1) })).filter(c => c.d < 60);
window.__sus = (st) => { for (let i = 0; i < 4; i++) veh.setWheelSuspensionStiffness(i, st); return st; };
window.__susL = () => [0, 1, 2, 3].map(i => +(veh.wheelSuspensionLength(i) || 0).toFixed(3));
window.__upY = () => { const r = chassis.rotation(); const q = new THREE.Quaternion(r.x, r.y, r.z, r.w); const v = new THREE.Vector3(0, 1, 0).applyQuaternion(q); return +v.y.toFixed(3); };
window.__gas = (on) => { keys.gas = !!on; return keys.gas; };
window.__trafficStep = (dt) => updateTraffic(dt || 0);
window.__pick = (nx, ny) => {
  const rc = new THREE.Raycaster();
  rc.setFromCamera(new THREE.Vector2(nx, ny), camera);
  const hits = rc.intersectObjects(scene.children, true).slice(0, 4);
  return hits.map(h => {
    const box = new THREE.Box3().setFromObject(h.object);
    const sz = box.getSize(new THREE.Vector3());
    const mat = Array.isArray(h.object.material) ? h.object.material[0] : h.object.material;
    return { d: Math.round(h.distance), g: h.object.geometry ? h.object.geometry.type : '', n: h.object.name || '', sx: Math.round(sz.x), sy: Math.round(sz.y), sz: Math.round(sz.z), y: Math.round(h.point.y), col: mat && mat.color ? '#' + mat.color.getHexString() : '', side: mat ? mat.side : -1 };
  });
};
window.__bigList = () => {
  const out = [], box = new THREE.Box3();
  scene.traverse(o => {
    if (!o.isMesh) return;
    box.setFromObject(o);
    const sz = box.getSize(new THREE.Vector3());
    const m = Math.max(sz.x, sz.y, sz.z);
    if (m < 120) return;
    out.push({ o: o, g: o.geometry ? o.geometry.type : '', m: m });
  });
  out.sort((a, b) => b.m - a.m);
  window.__bm = out;
  return out.map((e, i) => i + ':' + e.g + ':' + Math.round(e.m));
};
window.__hideBig = (i) => { if (!window.__bm) window.__bigList(); const e = window.__bm[i]; if (!e) return 'none'; e.o.visible = false; return e.g + ' hidden'; };
window.__showBig = (i) => { if (!window.__bm) return 'none'; const e = window.__bm[i]; if (!e) return 'none'; e.o.visible = true; return e.g + ' shown'; };
window.__big = () => {
  const out = [], box = new THREE.Box3();
  scene.traverse(o => {
    if (!o.isMesh) return;
    box.setFromObject(o);
    const sz = box.getSize(new THREE.Vector3());
    const m = Math.max(sz.x, sz.y, sz.z);
    if (m < 120) return;
    const mat = Array.isArray(o.material) ? o.material[0] : o.material;
    out.push({ g: o.geometry ? o.geometry.type : '', n: o.name || '', m: m, sx: Math.round(sz.x), sy: Math.round(sz.y), sz: Math.round(sz.z), miny: Math.round(box.min.y), maxy: Math.round(box.max.y), col: mat && mat.color ? '#' + mat.color.getHexString() : '', side: mat ? mat.side : -1, op: mat ? mat.opacity : 1, tr: mat ? mat.transparent : false, vis: o.visible });
  });
  out.sort((a, b) => b.m - a.m);
  return out.slice(0, 14);
};
window.__shadow = (on) => { renderer.shadowMap.enabled = !!on; scene.traverse(o => { if (o.material) { const ms = Array.isArray(o.material) ? o.material : [o.material]; ms.forEach(m => { m.needsUpdate = true; }); } }); return renderer.shadowMap.enabled; };
window.__near = (r) => {
  const out = [], wp = new THREE.Vector3(), box = new THREE.Box3();
  scene.traverse(o => {
    if (!o.isMesh && !o.isSprite && !o.isPoints) return;
    if (!o.visible) return;
    o.getWorldPosition(wp);
    const d = camera.position.distanceTo(wp);
    if (d > (r || 40)) return;
    box.setFromObject(o);
    const sz = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3());
    out.push({ t: o.type, n: o.name || '', g: o.geometry ? o.geometry.type : '', x: Math.round(c.x), y: Math.round(c.y), z: Math.round(c.z), sx: Math.round(sz.x), sy: Math.round(sz.y), sz: Math.round(sz.z), d: Math.round(d) });
  });
  out.sort((a, b) => (b.sx * b.sy * b.sz) - (a.sx * a.sy * a.sz));
  return { cam: camera.position.toArray().map(v => Math.round(v)), list: out.slice(0, 20) };
};
window.__snap = () => { renderer.render(scene, camera); return renderer.domElement.toDataURL('image/jpeg', 0.92); };
if (LITE) skyUniforms.uNoCloud.value = 1;
if (__q.get('strip')) setTimeout(() => { window.__stripMode = true; filmstrip(parseInt(__q.get('strip'), 10)); }, 900);
