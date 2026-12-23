import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { buildHilux, loadHilux } from './truck.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { TERRAIN, FAR } from './data.js';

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
const N = TERRAIN.grid, SIZE = TERRAIN.size, HALF = SIZE / 2;
const hRaw = decodeHeights(TERRAIN.heights, N);
const heights = hRaw.map(v => v * TERRAIN.heightMax);
// far field
const FN = FAR.grid, FSIZE = FAR.size, FHALF = FSIZE / 2;
const fRaw = decodeHeights(FAR.heights, FN);
const fHeights = fRaw.map(v => v * FAR.heightMax);

function sampleGrid(arr, n, size, x, z) {
  const fx = (x + size / 2) / size * (n - 1), fz = (z + size / 2) / size * (n - 1);
  const cx = clamp(Math.floor(fx), 0, n - 2), cz = clamp(Math.floor(fz), 0, n - 2);
  const tx = clamp(fx - cx, 0, 1), tz = clamp(fz - cz, 0, 1);
  const a = arr[cz * n + cx], b = arr[cz * n + cx + 1], c = arr[(cz + 1) * n + cx], d = arr[(cz + 1) * n + cx + 1];
  return (a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + d * tx) * tz;
}
const terrainH = (x, z) => sampleGrid(heights, N, SIZE, x, z);
let groundH = terrainH;   // replaced once the road exists (accounts for the flattened corridor)

// ============================================================ renderer
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NoToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
document.getElementById('app').appendChild(renderer.domElement);
const maxAniso = renderer.capabilities.getMaxAnisotropy();

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(58, innerWidth / innerHeight, 0.5, 20000);

const GradeShader = {
  uniforms: { tDiffuse: { value: null }, uExposure: { value: 0.94 }, uTime: { value: 0 }, uShimmer: { value: 0.35 } },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform float uExposure, uTime, uShimmer;
    varying vec2 vUv;
    vec3 aces(vec3 x){ return clamp((x*(2.51*x+0.03))/(x*(2.43*x+0.59)+0.14), 0.0, 1.0); }
    float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233))) * 43758.5453); }
    void main(){
      vec2 uv = vUv;
      // faint heat shimmer just above the horizon band
      float band = smoothstep(0.62, 0.46, uv.y) * smoothstep(0.30, 0.48, uv.y);
      float w = (hash(vec2(floor(uv.y*260.0), floor(uTime*8.0))) - 0.5);
      uv.x += band * w * 0.0016 * uShimmer;
      vec3 c = texture2D(tDiffuse, uv).rgb * uExposure;
      c = aces(c);
      // grade: warm highlights, cool shadows, gentle contrast
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      vec3 warm = vec3(1.045, 1.005, 0.945);
      vec3 cool = vec3(0.945, 0.985, 1.055);
      c *= mix(cool, warm, smoothstep(0.18, 0.78, l));
      c = mix(vec3(l), c, 1.10);                       // saturation
      c = clamp((c - 0.5) * 1.12 + 0.5, 0.0, 1.0);     // contrast
      float vig = smoothstep(1.15, 0.30, length((vUv - 0.5) * vec2(1.05, 1.0)));
      c *= mix(0.72, 1.0, vig);
      c += (hash(vUv * 1024.0) - 0.5) * 0.012;         // grain
      gl_FragColor = vec4(pow(max(c, 0.0), vec3(1.0/2.2)), 1.0);
    }`
};
let composer = null, gradePass = null;

// ============================================================ sun + sky
const SUN_EL = 5.2 * Math.PI / 180, SUN_AZ = 24 * Math.PI / 180;
const sunDir = new THREE.Vector3(
  Math.cos(SUN_EL) * Math.sin(SUN_AZ), Math.sin(SUN_EL), -Math.cos(SUN_EL) * Math.cos(SUN_AZ)
).normalize();

const skyUniforms = {
  uSun: { value: sunDir },
  uZenith: { value: new THREE.Color(0x2e5c8c) },
  uHorizon: { value: new THREE.Color(0xecc79b) },
  uGround: { value: new THREE.Color(0xb08a5e) },
  uTime: { value: 0 }
};
const skyMat = new THREE.ShaderMaterial({
  side: THREE.BackSide, depthWrite: false, fog: false, uniforms: skyUniforms,
  vertexShader: `varying vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
  fragmentShader: `
  varying vec3 vDir; uniform vec3 uSun, uZenith, uHorizon, uGround; uniform float uTime;
  float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7))) * 43758.5453); }
  float vn(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
    return mix(mix(hash(i),hash(i+vec2(1,0)),f.x), mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x), f.y); }
  float fbm(vec2 p){ float v=0.0,a=0.5; for(int i=0;i<6;i++){ v+=a*vn(p); p*=2.07; a*=0.5; } return v; }
  void main(){
    vec3 d = normalize(vDir);
    float up = d.y;
    vec3 col = mix(uHorizon, uZenith, pow(clamp(up,0.0,1.0), 0.40));
    col = mix(col, uGround, smoothstep(0.02, -0.10, up));
    float sd = max(dot(d, uSun), 0.0);
    col += vec3(1.0,0.60,0.30) * pow(sd, 3.2) * 0.42;
    col += vec3(1.0,0.72,0.42) * pow(sd, 26.0) * 0.55;
    col += vec3(1.0,0.82,0.58) * pow(sd, 220.0) * 0.9;
    col += vec3(1.0,0.95,0.86) * smoothstep(0.99965, 0.99988, sd) * 4.0;
    vec2 cp = d.xz / max(up, 0.055) * 0.42 + vec2(uTime * 0.0035, uTime * 0.0012);
    float c = fbm(cp * 1.35);
    c = smoothstep(0.58, 0.9, c) * smoothstep(0.0, 0.25, up);
    vec3 cloudCol = mix(vec3(0.99,0.90,0.80), vec3(1.0,0.74,0.52), pow(sd, 1.6));
    col = mix(col, cloudCol, c * 0.5);
    float haze = exp(-abs(up) * 11.0);
    col = mix(col, vec3(0.92,0.77,0.60), haze * 0.6);
    gl_FragColor = vec4(col, 1.0);
  }`
});
const sky = new THREE.Mesh(new THREE.SphereGeometry(9000, 40, 24), skyMat);
sky.frustumCulled = false;
scene.add(sky);

scene.fog = new THREE.FogExp2(0xdcbe96, 0.00024);

const sun = new THREE.DirectionalLight(0xffc994, 3.6);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.near = 1;
sun.shadow.camera.far = 800;
const SH = 85;
Object.assign(sun.shadow.camera, { left: -SH, right: SH, top: SH, bottom: -SH });
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.03;
scene.add(sun, sun.target);
scene.add(new THREE.HemisphereLight(0x9ec0dd, 0x6b5335, 0.5));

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
const RP = 460;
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

groundH = (x, z) => {
  const y = terrainH(x, z);
  const nr = roadDistance(x, z);
  if (nr.d < 18) {
    const w = Math.pow(1 - Math.min(1, nr.d / 18), 1.7);
    return y * (1 - w) + (roadSamples[nr.i].y - 0.04) * w;
  }
  return y;
};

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
setProgress(0.35);

// ============================================================ terrain
function buildTerrainGrid(gridN, size, hArr, colorSrc, roadFlatten, detailScale) {
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(gridN * gridN * 3);
  const uv = new Float32Array(gridN * gridN * 2);
  const rd = new Float32Array(gridN * gridN);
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
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeVertexNormals();

  const tex = new THREE.TextureLoader().load(colorSrc);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAniso;
  const nrm = detailPack.normal.clone();
  nrm.needsUpdate = true;
  nrm.repeat.set(detailScale, detailScale);
  nrm.wrapS = nrm.wrapT = THREE.RepeatWrapping;

  const mat = new THREE.MeshStandardMaterial({
    map: tex, roughness: 0.96, metalness: 0.0,
    normalMap: nrm, normalScale: new THREE.Vector2(0.55, 0.55)
  });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uDetail = { value: detailPack.detail };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;\nattribute float aRoad;\nvarying float vRoad;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvWPos = (modelMatrix * vec4(transformed,1.0)).xyz;\nvRoad = aRoad;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vWPos; varying float vRoad; uniform sampler2D uDetail;`)
      .replace('#include <map_fragment>', `
        vec3 base = texture2D(map, vMapUv).rgb;
        float dM = texture2D(uDetail, vWPos.xz * 0.0011).r;
        float dA = texture2D(uDetail, vWPos.xz * 0.0055).r;
        float dB = texture2D(uDetail, vWPos.xz * 0.031).g;
        float dC = texture2D(uDetail, vWPos.xz * 0.22).b;
        base *= mix(0.86, 1.14, dM);
        base = pow(base, vec3(1.12));
        base *= mix(0.80, 1.22, dA);
        base *= mix(0.86, 1.14, dB);
        base *= mix(0.93, 1.07, dC);
        vec3 wn = normalize(cross(dFdx(vWPos), dFdy(vWPos)));
        float slope = 1.0 - clamp(abs(wn.y), 0.0, 1.0);
        base = mix(base, vec3(0.32, 0.27, 0.22), smoothstep(0.22, 0.60, slope) * 0.85);
        float dustW = smoothstep(18.0, 4.0, vRoad);
        base = mix(base, base * vec3(1.05, 1.00, 0.92), dustW * 0.5);
        diffuseColor.rgb *= base;
      `)
      .replace('#include <roughnessmap_fragment>', `
        float roughnessFactor = roughness;
        roughnessFactor *= mix(0.94, 1.0, texture2D(uDetail, vWPos.xz * 0.06).g);
      `);
  };
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  return mesh;
}
const ground = buildTerrainGrid(N, SIZE, heights, TERRAIN.color, true, 700);
scene.add(ground);
const farGround = buildTerrainGrid(FN, FSIZE, fHeights, FAR.color, false, 1200);
farGround.receiveShadow = false;
scene.add(farGround);
setProgress(0.55);

// ============================================================ road surface
function makeRoadTexture() {
  const w = 256, h = 1024, cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const g = cv.getContext('2d');
  g.fillStyle = '#c6a878'; g.fillRect(0, 0, w, h);
  const img = g.getImageData(0, 0, w, h), d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (Math.random() - 0.5) * 40;
    d[i] += n; d[i + 1] += n * 0.95; d[i + 2] += n * 0.85;
  }
  g.putImageData(img, 0, 0);
  for (const cx of [w * 0.29, w * 0.71]) {
    const grad = g.createLinearGradient(cx - 30, 0, cx + 30, 0);
    grad.addColorStop(0, 'rgba(126,100,70,0)');
    grad.addColorStop(0.5, 'rgba(150,118,84,0.55)');
    grad.addColorStop(1, 'rgba(126,100,70,0)');
    g.fillStyle = grad; g.fillRect(cx - 30, 0, 60, h);
  }
  const cg = g.createLinearGradient(0, 0, w, 0);
  cg.addColorStop(0, 'rgba(120,94,64,0.45)');
  cg.addColorStop(0.16, 'rgba(176,150,112,0.05)');
  cg.addColorStop(0.5, 'rgba(206,182,144,0.30)');
  cg.addColorStop(0.84, 'rgba(176,150,112,0.05)');
  cg.addColorStop(1, 'rgba(120,94,64,0.45)');
  g.fillStyle = cg; g.fillRect(0, 0, w, h);
  for (let i = 0; i < 1800; i++) {
    const x = Math.random() * w, y = Math.random() * h, r = Math.random() * 1.9 + 0.3;
    g.fillStyle = Math.random() > 0.6 ? 'rgba(224,206,176,0.30)' : 'rgba(96,76,54,0.42)';
    g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
  }
  const ed = g.createLinearGradient(0, 0, w, 0);
  ed.addColorStop(0.0, 'rgba(0,0,0,1)');
  ed.addColorStop(0.20, 'rgba(0,0,0,0)');
  ed.addColorStop(0.80, 'rgba(0,0,0,0)');
  ed.addColorStop(1.0, 'rgba(0,0,0,1)');
  g.globalCompositeOperation = 'destination-out';
  g.fillStyle = ed; g.fillRect(0, 0, w, h);
  g.globalCompositeOperation = 'source-over';
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = maxAniso;
  return t;
}
{
  const halfW = 2.9;
  const verts = [], uvs = [], idx = [];
  for (let i = 0; i < roadSamples.length; i++) {
    const s = roadSamples[i];
    const a = roadSamples[Math.max(0, i - 1)], b = roadSamples[Math.min(roadSamples.length - 1, i + 1)];
    const tx = b.x - a.x, tz = b.z - a.z, len = Math.hypot(tx, tz) || 1;
    const nx = -tz / len, nz = tx / len;
    const w = halfW + Math.sin(i * 0.27) * 0.25 + Math.sin(i * 0.09) * 0.35;
    verts.push(s.x + nx * w, s.y + 0.05, s.z + nz * w);
    verts.push(s.x - nx * w, s.y + 0.05, s.z - nz * w);
    uvs.push(0, i / 14, 1, i / 14);
    if (i < roadSamples.length - 1) {
      const k = i * 2;
      idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  const nrm = detailPack.normal.clone();
  nrm.needsUpdate = true;
  nrm.repeat.set(3, 60);
  const road = new THREE.Mesh(g, new THREE.MeshStandardMaterial({
    map: makeRoadTexture(), roughness: 0.95, metalness: 0.0, side: THREE.DoubleSide, transparent: true, alphaTest: 0.02,
    normalMap: nrm, normalScale: new THREE.Vector2(1.1, 1.1)
  }));
  road.receiveShadow = true;
  scene.add(road);
}
setProgress(0.62);

// ============================================================ vegetation & props
let seed = 991117;
const rand = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };

function grassTexture() {
  const cv = document.createElement('canvas'); cv.width = 128; cv.height = 128;
  const g = cv.getContext('2d');
  g.clearRect(0, 0, 128, 128);
  for (let i = 0; i < 120; i++) {
    const x = 6 + Math.random() * 116, hgt = 34 + Math.random() * 88, lean = (Math.random() - 0.5) * 40;
    const c = 104 + Math.random() * 60;
    g.strokeStyle = `rgba(${c + 26 | 0},${c + 16 | 0},${c * 0.52 | 0},${0.7 + Math.random() * 0.3})`;
    g.lineWidth = 1 + Math.random() * 1.5;
    g.beginPath(); g.moveTo(x, 128); g.quadraticCurveTo(x + lean * 0.4, 128 - hgt * 0.6, x + lean, 128 - hgt); g.stroke();
  }
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
{
  const geo = new THREE.PlaneGeometry(1.7, 1.25);
  geo.translate(0, 0.62, 0);
  const mat = new THREE.MeshStandardMaterial({
    map: grassTexture(), transparent: true, alphaTest: 0.35, side: THREE.DoubleSide,
    roughness: 1, metalness: 0, color: 0xa89a68
  });
  const COUNT = 9000;
  const inst = new THREE.InstancedMesh(geo, mat, COUNT * 2);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), p = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  let i = 0;
  for (let n = 0; n < COUNT; n++) {
    let x, z, tries = 0, d = 0;
    do {
      const i0 = Math.floor(rand() * roadSamples.length);
      const spread = 26 + rand() * 150;
      const s0 = roadSamples[i0];
      x = s0.x + (rand() - 0.5) * 2 * spread;
      z = s0.z + (rand() - 0.5) * 2 * spread;
      d = roadDistance(x, z).d;
      tries++;
    } while ((d < 4.2 || Math.abs(x) > HALF * 0.97 || Math.abs(z) > HALF * 0.97) && tries < 24);
    const y = terrainH(x, z);
    const s = 0.45 + rand() * 1.15;
    for (let k = 0; k < 2; k++) {
      p.set(x, y, z);
      q.setFromAxisAngle(up, rand() * Math.PI + k * Math.PI / 2);
      sc.set(s * (0.8 + rand() * 0.5), s, 1);
      m.compose(p, q, sc);
      inst.setMatrixAt(i++, m);
    }
  }
  inst.count = i;
  inst.frustumCulled = false;
  inst.receiveShadow = true;
  scene.add(inst);
}
function scatter(geo, mat, count, minRoad, sMin, sMax, cast) {
  const inst = new THREE.InstancedMesh(geo, mat, count);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), p = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  for (let n = 0; n < count; n++) {
    let x, z, tries = 0;
    do {
      if (rand() < 0.75) {
        const i0 = Math.floor(rand() * roadSamples.length);
        const spread = 18 + rand() * 120;
        x = roadSamples[i0].x + (rand() - 0.5) * 2 * spread;
        z = roadSamples[i0].z + (rand() - 0.5) * 2 * spread;
      } else {
        x = (rand() - 0.5) * SIZE * 0.97; z = (rand() - 0.5) * SIZE * 0.97;
      }
      tries++;
    } while ((roadDistance(x, z).d < minRoad || Math.abs(x) > HALF * 0.97 || Math.abs(z) > HALF * 0.97) && tries < 24);
    const y = terrainH(x, z), s = sMin + rand() * (sMax - sMin);
    p.set(x, y, z);
    q.setFromAxisAngle(up, rand() * 6.283);
    sc.set(s * (0.85 + rand() * 0.4), s * (0.55 + rand() * 0.55), s * (0.85 + rand() * 0.4));
    m.compose(p, q, sc);
    inst.setMatrixAt(n, m);
  }
  inst.castShadow = !!cast;
  inst.frustumCulled = false;
  inst.receiveShadow = true;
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
  scatter(shrubGeo, new THREE.MeshStandardMaterial({ color: 0x5b6440, roughness: 0.95, flatShading: true }), 2400, 4.6, 0.6, 1.8, true);
  scatter(new THREE.DodecahedronGeometry(1, 0), new THREE.MeshStandardMaterial({ color: 0x776555, roughness: 0.93, flatShading: true }), 420, 4.5, 0.2, 0.9, true);
}
// acacias
{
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
const truck = new THREE.Group();
const truckBody = new THREE.Group();
truck.add(truckBody);
scene.add(truck);
const hilux = { root: truck, body: truckBody, wheels: [] };
loadHilux('./truck.glb', renderer).then(h => {
  truckBody.add(h.root);
  hilux.wheels = h.wheels;
  window.__truckLoaded = true;
  document.title = 'TRUCK ok size=' + h.box.getSize(new THREE.Vector3()).toArray().map(v=>v.toFixed(2)).join('x') + ' wheels=' + h.wheels.length;
}).catch(e => { console.error('truck model failed', e); window.__truckErr = String(e); });
setProgress(0.88);

// ============================================================ dust
const dust = (() => {
  const MAX = 500;
  const pos = new Float32Array(MAX * 3), life = new Float32Array(MAX).fill(1), size = new Float32Array(MAX);
  const vel = new Float32Array(MAX * 3);
  for (let i = 0; i < MAX; i++) pos[i * 3 + 1] = -999;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aLife', new THREE.BufferAttribute(life, 1));
  geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: { uColor: { value: new THREE.Color(0xd0b48c) } },
    vertexShader: `
      attribute float aLife; attribute float aSize; varying float vLife;
      void main(){
        vLife = aLife;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = aSize * (320.0 / max(-mv.z, 1.0)) * (0.55 + aLife * 1.1);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      varying float vLife; uniform vec3 uColor;
      void main(){
        vec2 d = gl_PointCoord - vec2(0.5);
        float a = smoothstep(0.5, 0.05, length(d)) * (1.0 - vLife) * 0.22;
        if (a < 0.004) discard;
        gl_FragColor = vec4(uColor, a);
      }`
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  scene.add(points);
  let cursor = 0;
  return {
    spawn(x, y, z, spd) {
      const i = cursor = (cursor + 1) % MAX;
      pos[i * 3] = x + (Math.random() - 0.5) * 0.8;
      pos[i * 3 + 1] = y + Math.random() * 0.3;
      pos[i * 3 + 2] = z + (Math.random() - 0.5) * 0.8;
      vel[i * 3] = (Math.random() - 0.5) * 1.8;
      vel[i * 3 + 1] = 0.6 + Math.random() * 1.0;
      vel[i * 3 + 2] = (Math.random() - 0.5) * 1.8 - spd * 0.1;
      life[i] = 0;
      size[i] = 26 + Math.random() * 46;
    },
    update(dt, wind) {
      for (let i = 0; i < MAX; i++) {
        if (life[i] >= 1) continue;
        life[i] = Math.min(1, life[i] + dt * 0.5);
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

// ============================================================ post chain
composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
gradePass = new ShaderPass(GradeShader);
composer.addPass(gradePass);
composer.setSize(innerWidth, innerHeight);

// ============================================================ controls
const keys = { gas: false, brake: false, left: false, right: false };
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
  const on = e => { e.preventDefault(); keys[k] = true; el.classList.add('on'); };
  const off = e => { e.preventDefault(); keys[k] = false; el.classList.remove('on'); };
  el.addEventListener('pointerdown', on);
  el.addEventListener('pointerup', off);
  el.addEventListener('pointercancel', off);
  el.addEventListener('pointerleave', off);
});

// ============================================================ state
const state = { x: 0, z: 0, heading: 0, speed: 0, steer: 0, pitch: 0, roll: 0, wheelSpin: 0 };
{
  const a = roadSamples[6], b = roadSamples[26];
  state.x = a.x; state.z = a.z;
  state.heading = Math.atan2(b.x - a.x, b.z - a.z);
}
truck.position.set(state.x, groundH(state.x, state.z), state.z);
truck.rotation.y = state.heading;

const clock = new THREE.Clock();
const camPos = new THREE.Vector3(), camLook = new THREE.Vector3();
{
  const f = new THREE.Vector3(Math.sin(state.heading), 0, Math.cos(state.heading));
  camPos.set(state.x - f.x * 9, terrainH(state.x, state.z) + 4.0, state.z - f.z * 9);
  camLook.copy(truck.position).add(new THREE.Vector3(0, 1.2, 0));
  camera.position.copy(camPos);
  camera.lookAt(camLook);
}
const hint = document.getElementById('hint');
const kmhEl = document.getElementById('kmh');
let hintTimer = 0;

function frame() {
  const dt = Math.min(0.05, clock.getDelta());
  const t = clock.elapsedTime;

  const steerIn = (keys.left ? 1 : 0) - (keys.right ? 1 : 0);
  const MAXSPD = 40;
  if (keys.gas) state.speed += (7.2 * (1 - Math.min(1, state.speed / MAXSPD) * 0.85)) * dt;
  if (keys.brake) state.speed -= 14 * dt;
  if (!keys.gas && !keys.brake) state.speed -= state.speed * 0.6 * dt;
  state.speed -= state.speed * 0.05 * dt;

  const fwd = new THREE.Vector3(Math.sin(state.heading), 0, Math.cos(state.heading));
  const rightV = new THREE.Vector3(Math.cos(state.heading), 0, -Math.sin(state.heading));
  const slope = (groundH(state.x + fwd.x * 6, state.z + fwd.z * 6) - groundH(state.x - fwd.x * 6, state.z - fwd.z * 6)) / 12;
  state.speed -= slope * 9.8 * 0.4 * dt;
  state.speed = clamp(state.speed, -7, MAXSPD);

  state.steer += (steerIn - state.steer) * Math.min(1, dt * 7);
  const steerRate = 0.9 * Math.min(1, Math.abs(state.speed) / 6) * (1 - Math.min(0.55, Math.abs(state.speed) / MAXSPD * 0.55));
  state.heading += state.steer * steerRate * dt * Math.sign(state.speed || 1);

  state.x += fwd.x * state.speed * dt;
  state.z += fwd.z * state.speed * dt;
  const lim = HALF - 80;
  state.x = clamp(state.x, -lim, lim);
  state.z = clamp(state.z, -lim, lim);

  const gy = groundH(state.x, state.z);
  truck.position.set(state.x, gy, state.z);
  truck.rotation.y = state.heading;

  const hF = groundH(state.x + fwd.x * 1.55, state.z + fwd.z * 1.55);
  const hB = groundH(state.x - fwd.x * 1.60, state.z - fwd.z * 1.60);
  const hR = groundH(state.x + rightV.x * 0.79, state.z + rightV.z * 0.79);
  const hL = groundH(state.x - rightV.x * 0.79, state.z - rightV.z * 0.79);
  state.pitch += (Math.atan2(hF - hB, 3.15) - state.pitch) * Math.min(1, dt * 6);
  state.roll += (Math.atan2(hR - hL, 1.58) - state.roll) * Math.min(1, dt * 6);
  truckBody.rotation.set(-state.pitch, 0, state.roll);
  truckBody.position.y = Math.sin(t * 12.7) * 0.005 * Math.min(1, Math.abs(state.speed) / 12);

  state.wheelSpin += (state.speed / 0.385) * dt;
  for (const w of hilux.wheels) w.rotation.x = state.wheelSpin;

  if (Math.abs(state.speed) > 2.5) {
    const n = Math.min(4, Math.ceil(Math.abs(state.speed) / 10));
    for (let i = 0; i < n; i++) {
      const side = Math.random() > 0.5 ? 1 : -1;
      dust.spawn(state.x - fwd.x * 1.7 + rightV.x * side * 0.8, gy + 0.12, state.z - fwd.z * 1.7 + rightV.z * side * 0.8, state.speed);
    }
  }
  dust.update(dt, { x: 0.8, z: 0.3 });

  const back = 9.4 + Math.abs(state.speed) * 0.06;
  const height = 3.9 + Math.abs(state.speed) * 0.016;
  const desired = new THREE.Vector3(
    state.x - fwd.x * back + rightV.x * state.steer * 0.5,
    gy + height,
    state.z - fwd.z * back + rightV.z * state.steer * 0.5
  );
  desired.y = Math.max(desired.y, groundH(desired.x, desired.z) + 1.7);
  camPos.lerp(desired, Math.min(1, dt * 4.5));
  camLook.lerp(new THREE.Vector3(state.x + fwd.x * 10, gy + 1.45 + Math.abs(state.speed) * 0.02, state.z + fwd.z * 10), Math.min(1, dt * 6));
  camera.position.copy(camPos);
  camera.lookAt(camLook);
  camera.fov += ((56 + Math.min(10, Math.abs(state.speed) * 0.26)) - camera.fov) * Math.min(1, dt * 2);
  camera.updateProjectionMatrix();

  sun.position.copy(truck.position).add(sunDir.clone().multiplyScalar(280));
  sun.target.position.copy(truck.position);
  sun.target.updateMatrixWorld();
  sky.position.copy(camera.position);
  skyUniforms.uTime.value = t;

  kmhEl.textContent = Math.round(Math.abs(state.speed) * 3.6);
  hintTimer += dt;
  if (hintTimer > 8) hint.classList.add('gone');

  if (window.__applyCam) window.__applyCam();
  if (gradePass) { gradePass.uniforms.uTime.value = t; }
  if (composer) composer.render(); else renderer.render(scene, camera);
  requestAnimationFrame(frame);
}

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  if (composer) composer.setSize(innerWidth, innerHeight);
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
      if (cam === 'chase') {
        const d = parseFloat(q.get('d') || '3.6'), h = parseFloat(q.get('h') || '2.35');
        camera.position.set(cx - Math.sin(state.heading) * d, gy + h, cz - Math.cos(state.heading) * d);
        camera.lookAt(cx + Math.sin(state.heading) * 26, gy + 1.35, cz + Math.cos(state.heading) * 26);
      }
      if (cam === 'rear34') { camera.position.set(cx + 4.6, gy + 2.1, cz - 7.2); camera.lookAt(cx, gy + 1.1, cz); }
      camera.fov = parseFloat(q.get('fov') || '50'); camera.updateProjectionMatrix();
    };
    document.getElementById('hud').style.display = 'none';
    window.__applyCam();
  }
}

setProgress(1);
document.getElementById('load').classList.add('gone');
requestAnimationFrame(frame);
window.__ready = true;
