// Chadian Hilux delivery game, rebuilt from zero.
// world first, then the truck on it. the ground mesh and the ground collider are the same
// buffers; the truck is a rigid body with four raycast wheels from the first commit.
import * as THREE from 'three';
import { buildTerrain, heightAt } from './world/terrain.js?v=20261225n';
import { branchPoints, branchPoints2 } from './world/road.js?v=20261225n';
import { buildRoadMesh, buildBranch } from './world/roadmesh.js?v=20261225n';
import { buildTown } from './world/town.js?v=20261225n';
import { buildScatter } from './world/scatter.js?v=20261225n';
import { buildTraffic } from './world/traffic.js?v=20261225n';
import { buildRange } from './world/range.js';
import { loadMaterials } from './materials.js';
import { roadAt, ROAD_HALF, nearestRoad } from './world/road.js?v=20261225n';
import { buildHilux } from './vehicle/hilux.js?v=20261225n';
import { createAudio } from './audio.js';
import { createRadio } from './radio.js';
import { roadDistance } from './world/road.js?v=20261225n';

const q = new URLSearchParams(location.search);

// ---------------------------------------------------------------- renderer
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.18;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
// field of view follows the screen shape: a portrait phone would otherwise see a keyhole,
// with the cab filling the screen. the vertical fov widens as the screen gets taller.
function fovFor(aspect) {
  const target = 2 * Math.atan(Math.tan((62 * Math.PI / 180) / 2) * 1.9);   // the landscape horizontal
  const v = 2 * Math.atan(Math.tan(target / 2) / Math.max(0.4, aspect));
  return Math.max(62, Math.min(78, v * 180 / Math.PI));
}
const camera = new THREE.PerspectiveCamera(fovFor(innerWidth / innerHeight), innerWidth / innerHeight, 0.3, 19000);

// ---------------------------------------------------------------- light
// Chad at 58 degrees of sun: hot, high, pale. exposure stays under the clip so the sand keeps
// its tone instead of burning to paper white.
const SUN_EL = 72 * Math.PI / 180, SUN_AZ = 236 * Math.PI / 180;   // Chad at midday, not late afternoon
const sunDir = new THREE.Vector3(
  Math.cos(SUN_EL) * Math.sin(SUN_AZ), Math.sin(SUN_EL), -Math.cos(SUN_EL) * Math.cos(SUN_AZ)
).normalize();
const sun = new THREE.DirectionalLight(0xffd3a6, 3.2);
sun.position.copy(sunDir).multiplyScalar(400);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
const sc = sun.shadow.camera;
sc.left = -48; sc.right = 48; sc.top = 48; sc.bottom = -48; sc.near = 1; sc.far = 620;
sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.02;
scene.add(sun, sun.target);
scene.add(new THREE.HemisphereLight(0xe4eaf0, 0xbda58a, 1.62));
scene.add(new THREE.AmbientLight(0xd8cab0, 0.44));
scene.fog = new THREE.FogExp2(0xc4b092, 0.000085);   // haze carries the sand tone, not a grey line

// ---------------------------------------------------------------- sky
const skyUniforms = { uSun: { value: sunDir }, uZenith: { value: new THREE.Color(0x2f70cf) }, uHorizon: { value: new THREE.Color(0xe3dccb) } };
const sky = new THREE.Mesh(
  new THREE.SphereGeometry(6000, 32, 20),
  new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false, uniforms: skyUniforms,
    vertexShader: 'varying vec3 vD; void main(){ vD = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: `varying vec3 vD; uniform vec3 uSun, uZenith, uHorizon;
      void main(){ vec3 d = normalize(vD); float up = clamp(d.y, 0.0, 1.0);
        vec3 col = mix(uHorizon, uZenith, pow(up, 0.24));   // with a 24deg lens only 0-12deg of sky is in frame: the blue has to arrive inside that
        // dust haze sitting on the horizon, the way the air reads over the Sahel at this hour
        col = mix(col, uHorizon * vec3(1.02, 1.0, 0.96), smoothstep(0.07, 0.0, up) * 0.14);
        // thin high cloud: two crossed streaks, kept faint so it reads as air, not weather
        vec2 cu = d.xz / max(d.y, 0.22);
        float c1 = sin(cu.x * 1.9 + sin(cu.y * 1.1) * 2.3) * sin(cu.y * 2.7 + sin(cu.x * 0.9) * 1.6);
        float c2 = sin(cu.x * 4.3 - cu.y * 1.6 + 1.9) * sin(cu.y * 5.1 + cu.x * 1.3);
        float cl = smoothstep(0.55, 0.98, c1) * 0.5 + smoothstep(0.72, 0.99, c2) * 0.28;
        cl *= smoothstep(0.42, 0.70, up) * (1.0 - smoothstep(0.86, 0.99, up));   // high thin wisps only: near the horizon it read as a brown dust band
        col = mix(col, vec3(0.94, 0.965, 1.0), cl * 0.22);
        float sd = max(dot(d, uSun), 0.0);
        col += vec3(1.0,0.72,0.44) * pow(sd, 60.0) * 0.25;
        col += vec3(1.0,0.92,0.78) * smoothstep(0.9995, 0.9999, sd) * 1.2;
        gl_FragColor = vec4(col, 1.0); }`
  })
);
sky.frustumCulled = false;
scene.add(sky);

// an environment map built from the same colours as the sky, so paint, glass and metal have
// something to reflect. without it every surface reads as flat plastic.
{
  const c = document.createElement('canvas'); c.width = 64; c.height = 32;
  const g = c.getContext('2d');
  const grd = g.createLinearGradient(0, 0, 0, 32);
  grd.addColorStop(0.0, '#2a63b8'); grd.addColorStop(0.42, '#9fbfe0');
  grd.addColorStop(0.52, '#e8ddc8'); grd.addColorStop(0.62, '#c9a878');
  grd.addColorStop(1.0, '#8a6a45');
  g.fillStyle = grd; g.fillRect(0, 0, 64, 32);
  const tex = new THREE.CanvasTexture(c);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromEquirectangular(tex).texture;
  scene.environmentIntensity = 0.75;
  tex.dispose(); pmrem.dispose();
}

// ---------------------------------------------------------------- world
loadMaterials();
const terrain = buildTerrain();
scene.add(terrain.mesh);
scene.add(buildRange(sunDir));
const roadMesh = buildRoadMesh();
scene.add(roadMesh);
scene.add(buildBranch(branchPoints, 'branch-east'));
scene.add(buildBranch(branchPoints2, 'branch-west'));

// towns across the network, north to south. the gaps are long on purpose: a delivery is a drive,
// not a hop. one town sits off the main line on the branch track, so the country is not a single
// string of towns along one road.
const TOWN_DEFS = [
  { t: 0.035 },
  { t: 0.50, loop: 1 },   // off the trunk, east loop
  { t: 0.50, loop: 2 },   // off the trunk, west loop
  { t: 0.74 },
  { t: 0.985 },
];
const START_T = 0.26;
const TOWNS = TOWN_DEFS.map((d, i) => {
  const big = i === 3;
  const town = buildTown(d.t, {
    pts: d.loop === 1 ? branchPoints : d.loop === 2 ? branchPoints2 : undefined,
    span: big ? 70 : 44 + i * 3, seed: 4242 + i * 97, big,
  });
  scene.add(town.group);
  return town;
});

// ---------------------------------------------------------------- draw calls
// seven towns each built their own instanced set per prop type. the same box with the same
// material seven times over is seven draw calls for one thing. merge every instanced mesh that
// shares a geometry and a material signature into one, so the town is a handful of calls.
function mergeTownInstances(groups) {
  // colour is left out of the signature on purpose: each town tints its own mud, and that tint
  // is baked into the merged instance colours below, so a different palette is not a different
  // draw call.
  const sig = (m) => JSON.stringify({
    map: m.map ? m.map.uuid : '', normalMap: m.normalMap ? m.normalMap.uuid : '',
    rgh: m.roughnessMap ? m.roughnessMap.uuid : '',
    r: m.roughness, mt: m.metalness, vc: !!m.vertexColors, tr: !!m.transparent,
    op: m.opacity, sd: m.side, fs: !!m.flatShading, at: m.alphaTest,
  });
  const buckets = new Map();
  for (const g of groups) {
    for (const child of g.children) {
      if (!child.isInstancedMesh) continue;
      const key = sig(child.material) + '|' + child.geometry.uuid;
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(child);
    }
  }
  let before = 0, after = 0;
  const m4 = new THREE.Matrix4(), col = new THREE.Color();
  for (const list of buckets.values()) {
    before += list.length;
    if (list.length < 2) { after += 1; continue; }
    const total = list.reduce((a, m) => a + m.count, 0);
    const merged = new THREE.InstancedMesh(list[0].geometry, list[0].material, total);
    const base = list[0].material.color;
    let o = 0;
    for (const m of list) {
      const mc = m.material.color;
      const rr = base.r > 1e-4 ? mc.r / base.r : 1;
      const rg = base.g > 1e-4 ? mc.g / base.g : 1;
      const rb = base.b > 1e-4 ? mc.b / base.b : 1;
      for (let i = 0; i < m.count; i++) {
        m.getMatrixAt(i, m4); merged.setMatrixAt(o, m4);
        if (m.instanceColor) { m.getColorAt(i, col); col.setRGB(col.r * rr, col.g * rg, col.b * rb); }
        else col.setRGB(rr, rg, rb);
        merged.setColorAt(o, col);
        o++;
      }
    }
    merged.instanceMatrix.needsUpdate = true;
    if (merged.instanceColor) merged.instanceColor.needsUpdate = true;
    merged.castShadow = list[0].castShadow; merged.receiveShadow = list[0].receiveShadow;
    merged.frustumCulled = false;
    merged.name = list[0].name || 'merged';
    const host = list[0].parent;
    for (const m of list) { if (m.parent) m.parent.remove(m); }
    host.add(merged);
    after += 1;
  }
  return { before, after };
}

const mergeInfo = mergeTownInstances(TOWNS.map(t => t.group));
window.__mergeInfo = mergeInfo;

const scatter = buildScatter(2600, 99);
scene.add(scatter.group);

// ---------------------------------------------------------------- preview
// rapier is 2 MB of the 3.6 MB payload and only the truck needs it. the world renders and the
// front page gets a live town behind it while the physics library is still arriving; the game
// itself starts in bootGame() the moment rapier is in. nothing half-built is ever handed to the
// player: the start button stays disabled until bootGame has attached the truck and the world.
let previewing = true;
function previewFrame() {
  if (!previewing) return;
  requestAnimationFrame(previewFrame);
  renderer.render(scene, camera);
}

async function bootGame(RAPIER) {
previewing = false;
// ---------------------------------------------------------------- physics
const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
world.timestep = 1 / 60;
{
  // the collider is the visible ground, vertex for vertex
  const gb = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  world.createCollider(
    RAPIER.ColliderDesc.trimesh(terrain.collider.positions, terrain.collider.indices).setFriction(0.95),
    gb
  );
  // and the road ribbon, so the wheels ride on the surface you can see rather than 6 cm under it
  const rb = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  world.createCollider(
    RAPIER.ColliderDesc.trimesh(
      roadMesh.geometry.attributes.position.array,
      roadMesh.geometry.index.array
    ).setFriction(0.95),
    rb
  );
}

// ---------------------------------------------------------------- the truck
const spawn = roadAt(START_T);
// resume where he stopped, with the money he had
const SAVE = (() => { try { return JSON.parse(localStorage.getItem('tchadi_new') || '{}') || {}; } catch (e) { return {}; } })();
const start = (() => {
  if (isFinite(SAVE.x) && isFinite(SAVE.z) && Math.hypot(SAVE.x, SAVE.z) > 10) {
    return { x: SAVE.x, y: heightAt(SAVE.x, SAVE.z) + 1.4, z: SAVE.z, heading: Number(SAVE.hd) || spawn.heading };
  }
  return { x: spawn.x, y: heightAt(spawn.x, spawn.z) + 1.4, z: spawn.z, heading: spawn.heading };
})();
const hilux = buildHilux(RAPIER, world, start, { power: 1 + 0.08 * (Number(SAVE.eng) || 0), grip: 1 + 0.10 * (Number(SAVE.tyre) || 0) });
scene.add(hilux.group);
const traffic = buildTraffic(RAPIER, world, 14);
scene.add(traffic.group);

// ---------------------------------------------------------------- input
const keys = { gas: false, brake: false, left: false, right: false };
window.__keys = keys;
const setKey = (k, v) => { keys[k] = v; };
addEventListener('keydown', e => {
  if (e.code === 'KeyC') { cockpit = !cockpit; }
  if (e.code === 'ArrowUp' || e.code === 'KeyW') setKey('gas', true);
  if (e.code === 'ArrowDown' || e.code === 'KeyS') setKey('brake', true);
  if (e.code === 'ArrowLeft' || e.code === 'KeyA') setKey('left', true);
  if (e.code === 'ArrowRight' || e.code === 'KeyD') setKey('right', true);
});
addEventListener('keyup', e => {
  if (e.code === 'ArrowUp' || e.code === 'KeyW') setKey('gas', false);
  if (e.code === 'ArrowDown' || e.code === 'KeyS') setKey('brake', false);
  if (e.code === 'ArrowLeft' || e.code === 'KeyA') setKey('left', false);
  if (e.code === 'ArrowRight' || e.code === 'KeyD') setKey('right', false);
});
for (const [id, k] of [['bGas', 'gas'], ['bBrake', 'brake'], ['bLeft', 'left'], ['bRight', 'right']]) {
  const el = document.getElementById(id);
  if (!el) continue;
  const on = e => { e.preventDefault(); setKey(k, true); };
  const off = e => { e.preventDefault(); setKey(k, false); };
  el.addEventListener('touchstart', on, { passive: false });
  el.addEventListener('touchend', off);
  el.addEventListener('touchcancel', off);
  el.addEventListener('mousedown', on);
  el.addEventListener('mouseup', off);
  el.addEventListener('mouseleave', off);
}

// ---------------------------------------------------------------- jobs
// a job is a cargo from one town to the next, against a clock, for قروش. this is the loop the
// whole game hangs off, so it exists before any shop or garage does.
const NAMES = ['أوزو', 'فاية', 'فدا', 'أبشي', 'أتي', 'مندو', 'انجامينا'];
const CARGOS = [['تمر', 1.0], ['أكياس دخن', 1.0], ['بصل و طماطم', 0.95], ['دجاج حي', 1.12],
  ['براميل بترول', 1.28], ['أسمنت', 1.15], ['أدوية', 1.32], ['قطع غيار', 1.08]];
const money0 = Number(localStorage.getItem('tchadi_money') || 12000);
const game = { money: money0, from: 1, to: 2, cargo: 'تمر', clock: 0, left: 0, dist: 0, done: 0 };
const elDest = document.getElementById('jdest'), elDist = document.getElementById('jdist'),
      elMoney = document.getElementById('jmoney'), elTime = document.getElementById('jtime');

function newJob() {
  game.from = game.to;
  game.to = Math.min(TOWNS.length - 1, game.from + 1);
  if (game.from >= TOWNS.length - 1) { game.from = 0; game.to = 1; }
  const c = CARGOS[(Math.random() * CARGOS.length) | 0];
  game.cargo = c[0];
  const a = TOWNS[game.from], b = TOWNS[game.to];
  const d = Math.hypot(b.x - a.x, b.z - a.z);
  game.total = d;
  game.payout = Math.round((d * 0.9 + 6000) * c[1] / 500) * 500;
  game.left = Math.max(60, d / 11 + 40);
  game.dist = d;
  if (elDest) elDest.textContent = 'توصيل ' + game.cargo + ' إلى ' + NAMES[game.to];
  if (elMoney) elMoney.textContent = game.money.toLocaleString('en-US');
}
newJob();

// the delivery itself needs a moment on screen: without it the money counter just jumps and the
// player never sees what the run paid. the line lives in the hud and fades on its own.
function showPayout(amount, town) {
  const el = document.getElementById('jpay');
  if (!el) return;
  el.textContent = '+' + amount.toLocaleString('en-US') + ' قرش · تم التسليم في ' + town;
  el.style.opacity = '1';
  clearTimeout(el._t);
  el._t = setTimeout(() => { el.style.opacity = '0'; }, 2800);
}

function tickJob(dt) {
  const b = TOWNS[game.to];
  const p = hilux.group.position;
  const d = Math.hypot(b.x - p.x, b.z - p.z);
  game.dist = d;
  game.left -= dt;
  if (elDist) elDist.textContent = Math.round(d) + ' م';
  if (elTime) elTime.textContent = Math.max(0, Math.round(game.left)) + ' ث';
  if (elMoney) elMoney.textContent = game.money.toLocaleString('en-US');
  if (d < 90) {
    const paid = game.payout, paidTown = NAMES[game.to];
    G.money += paid; game.money = G.money;
    game.done++;
    showPayout(paid, paidTown);
    localStorage.setItem('tchadi_money', String(game.money));
    newJob();
  } else if (game.left <= 0) {
    game.left = Math.max(30, game.total / 14);
  }
}

// ---------------------------------------------------------------- audio
const audio = createAudio();
let radio = null;
const rStationEl = document.getElementById('rstation');
function ensureRadio() {
  if (radio || !audio.ctx || !audio.noiseBuf) return radio;
  radio = createRadio(audio.ctx, audio.master, audio.noiseBuf);
  radio.start();
  radio.setStrength(0.5);
  return radio;
}
function paintRadio() {
  if (!rStationEl) return;
  const st = radio ? radio.state() : null;
  rStationEl.textContent = st && st.on ? st.name : 'راديو مطفي';
}
document.getElementById('bRadio')?.addEventListener('click', () => {
  audio.start(); const r = ensureRadio(); if (!r) return;
  r.cycle(); paintRadio();
});
document.getElementById('fstart')?.addEventListener('click', () => audio.start());
document.getElementById('bCam')?.addEventListener('click', () => { cockpit = !cockpit; });
document.getElementById('bHorn')?.addEventListener('touchstart', e => { e.preventDefault(); audio.start(); audio.horn(true); });
document.getElementById('bHorn')?.addEventListener('touchend', () => audio.horn(false));
addEventListener('keydown', e => { if (e.code === 'KeyH') { audio.start(); audio.horn(true); } });
addEventListener('keyup', e => { if (e.code === 'KeyH') audio.horn(false); });
window.__audio = audio;
window.__radio = () => radio;

// ---------------------------------------------------------------- garage
const G = {
  money: Number(SAVE.money) || 12000,
  eng: Number(SAVE.eng) || 0,
  tyre: Number(SAVE.tyre) || 0,
  veh: Number(SAVE.veh) || 0,
  outfit: Number(SAVE.outfit) || 0,
  owned: Array.isArray(SAVE.owned) ? SAVE.owned : [0],
};
game.money = 0; // set from the one wallet below
const OUTFITS = [
  { name: 'قميص أبيض', color: 0xe8e6df, cost: 0 },
  { name: 'قميص أزرق', color: 0x2f5f8f, cost: 3000 },
  { name: 'قميص أحمر', color: 0x9c3b2a, cost: 6000 },
  { name: 'قميص أخضر', color: 0x3f6b52, cost: 12000 }
];
game.money = G.money;   // one wallet: the job HUD and the garage spend the same قروش
const engCost = () => 8000 * (G.eng + 1);
const tyreCost = () => 6000 * (G.tyre + 1);
function saveAll() {
  try {
    const p = hilux.group.position;
    localStorage.setItem('tchadi_new', JSON.stringify({
      money: G.money, eng: G.eng, tyre: G.tyre, veh: G.veh, outfit: G.outfit, owned: G.owned,
      x: p.x, z: p.z, hd: hilux.state.heading
    }));
  } catch (e) {}
}
const elGarage = document.getElementById('garage');
const gEng = document.getElementById('gEng'), gTyre = document.getElementById('gTyre'), gVeh = document.getElementById('gVeh');
const gClothName = document.getElementById('gClothName'), gCloth = document.getElementById('gCloth'), bCloth = document.getElementById('bCloth');
const bEng = document.getElementById('bEng'), bTyre = document.getElementById('bTyre'), bVeh = document.getElementById('bVeh');
function paintGarage() {
  if (gEng) gEng.textContent = G.eng + ' / 3';
  if (gTyre) gTyre.textContent = G.tyre + ' / 3';
  if (bEng) bEng.textContent = G.eng >= 3 ? 'تم' : engCost().toLocaleString('en-US');
  if (bTyre) bTyre.textContent = G.tyre >= 3 ? 'تم' : tyreCost().toLocaleString('en-US');
  const outfit = OUTFITS[G.outfit | 0] || OUTFITS[0];
  if (gClothName) gClothName.textContent = outfit.name;
  if (gCloth) gCloth.textContent = (G.owned || []).includes(G.outfit | 0) ? 'مملوك' : outfit.cost.toLocaleString('en-US');
  if (gVeh) gVeh.textContent = G.veh ? 'مملوك' : '—';
  game.money = G.money;
  const jm = document.getElementById('jmoney'); if (jm) jm.textContent = G.money.toLocaleString('en-US');
  if (bVeh) bVeh.textContent = G.veh ? 'تم' : '110,000';
}
hilux.setOutfit((OUTFITS[G.outfit | 0] || OUTFITS[0]).color);
paintGarage();
document.getElementById('bGarage')?.addEventListener('click', () => { elGarage?.classList.add('open'); paintGarage(); });
document.getElementById('gClose')?.addEventListener('click', () => { elGarage?.classList.remove('open'); saveAll(); });
bEng?.addEventListener('click', () => {
  if (G.eng >= 3 || G.money < engCost()) return;
  G.money -= engCost(); G.eng++; hilux.tune.power = 1 + 0.08 * G.eng; paintGarage(); saveAll();
});
bTyre?.addEventListener('click', () => {
  if (G.tyre >= 3 || G.money < tyreCost()) return;
  G.money -= tyreCost(); G.tyre++; hilux.tune.grip = 1 + 0.10 * G.tyre; paintGarage(); saveAll();
});
bCloth?.addEventListener('click', () => {
  const next = ((G.outfit | 0) + 1) % OUTFITS.length;
  const o = OUTFITS[next];
  const owned = (G.owned || (G.owned = [0]));
  if (!owned.includes(next)) {
    if (G.money < o.cost) return;
    G.money -= o.cost; owned.push(next);
  }
  G.outfit = next;
  hilux.setOutfit(o.color);
  paintGarage(); saveAll();
});
bVeh?.addEventListener('click', () => {
  if (G.veh || G.money < 110000) return;
  G.money -= 110000; G.veh = 1; paintGarage(); saveAll();
});
setInterval(saveAll, 5000);

// ---------------------------------------------------------------- camera
let cockpit = false;
const camPos = new THREE.Vector3();
const camAim = new THREE.Vector3();
function updateCamera(dt) {
  const _ws = hilux.group.getObjectByName('windshield');
  if (_ws) _ws.visible = !cockpit;
  if (cockpit) {
    const q = hilux.group.quaternion;
    const tall = camera.aspect < 1;
    const eye = new THREE.Vector3(0.34, tall ? 0.78 : 0.64, tall ? 0.30 : 0.05).applyQuaternion(q).add(hilux.group.position);
    const look = new THREE.Vector3(0.34, tall ? 0.50 : 0.54, 20).applyQuaternion(q).add(hilux.group.position);
    camera.position.copy(eye);
    camera.lookAt(look);
    return;
  }
  const p = hilux.group.position;
  const h = hilux.state.heading;
  // heading is read from the body so the camera follows the truck, not the input
  const r = hilux.body.rotation();
  const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(new THREE.Quaternion(r.x, r.y, r.z, r.w));
  const want = new THREE.Vector3(p.x - fwd.x * 7.0, p.y + 2.55, p.z - fwd.z * 7.0);
  camPos.lerp(want, Math.min(1, dt * 4.5));
  if (camPos.lengthSq() === 0) camPos.copy(want);
  const gy = heightAt(camPos.x, camPos.z) + 1.2;
  if (camPos.y < gy) camPos.y = gy;
  camera.position.copy(camPos);
  camAim.set(p.x + fwd.x * 9, p.y + 0.85, p.z + fwd.z * 9);
  camera.lookAt(camAim);
  hilux.state.heading = Math.atan2(fwd.x, fwd.z);
}
camPos.copy(new THREE.Vector3(start.x - Math.sin(start.heading) * 7.0, start.y + 2.55, start.z - Math.cos(start.heading) * 7.0));

// ---------------------------------------------------------------- loop
const clock = new THREE.Clock();
let acc = 0;
const FIXED = 1 / 60;
const speedEl = document.getElementById('speed');
// a frame-time and draw-count readout, shown only when the page is opened with ?perf=1
let PERF = null;
if (new URLSearchParams(location.search).has('perf')) {
  PERF = document.createElement('div');
  PERF.id = 'perf';
  PERF.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:99;font:11px/1.4 monospace;color:#e8e2d2;background:rgba(0,0,0,.55);padding:3px 6px;border-radius:4px;pointer-events:none;direction:ltr';
  PERF.textContent = '—';
  document.body.appendChild(PERF);
}
let perfAcc = 0, perfN = 0;

function frame() {
  requestAnimationFrame(frame);
  const dt = Math.min(clock.getDelta(), 0.1);
  acc += dt;
  let steps = 0;
  while (acc >= FIXED && steps < 5) {
    hilux.update(FIXED, keys);
    // safety net: nothing in this world is below the ground. if the truck ever gets past the rim
    // and falls (there is no collider past the edge of the ground), put it back on the nearest
    // point of the road, quietly, with the cargo, the clock and the money exactly as they were.
    {
      const tp = hilux.group.position;
      if (tp.y < heightAt(tp.x, tp.z) - 30) {
        const nr = nearestRoad(tp.x, tp.z);
        hilux.body.setTranslation({ x: nr.px, y: heightAt(nr.px, nr.pz) + 1.2, z: nr.pz }, true);
        hilux.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        hilux.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      }
    }
    traffic.update(FIXED);
    hilux.afterStep(FIXED);
    world.step();
    acc -= FIXED;
    steps++;
  }
  tickJob(dt);
  {
    const sp = Math.abs(hilux.state.speed);
    const rpm = 780 + Math.min(1, sp / 33) * 4200 + (keys.gas ? 350 : 0);
    const p = hilux.group.position;
    hilux.updateGauges(sp, keys.gas ? 0.85 : 0.15);
    if (radio && radio.isOn()) {
      let near = 1e9;
      for (const t of TOWNS) { const d = Math.hypot(t.x - p.x, t.z - p.z); if (d < near) near = d; }
      radio.setStrength(Math.max(0, Math.min(1, 1 - near / 900)));
    }
    audio.update({ rpm, throttle: keys.gas ? 1 : 0, speed: sp, onRoad: roadDistance(p.x, p.z) < ROAD_HALF + 1.5 });
  }
  updateCamera(dt);
  sun.position.set(hilux.group.position.x + sunDir.x * 160, hilux.group.position.y + sunDir.y * 160, hilux.group.position.z + sunDir.z * 160);
  sun.target.position.copy(hilux.group.position);
  sun.target.updateMatrixWorld();
  sky.position.copy(camera.position);
  if (speedEl) speedEl.textContent = Math.round(Math.abs(hilux.state.speed) * 3.6) + ' كم/س';
  if (PERF) {
    perfAcc += dt; perfN++;
    if (perfAcc > 0.5) {
      const info = renderer.info.render;
      PERF.textContent = (perfAcc / perfN * 1000).toFixed(1) + ' ms · ' + Math.round(perfN / perfAcc) + ' fps · ' + info.calls + ' calls · ' + (info.triangles / 1000).toFixed(0) + 'k tris';
      perfAcc = 0; perfN = 0;
    }
  }
  renderer.render(scene, camera);
}
frame();

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.fov = fovFor(camera.aspect);
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

// ---------------------------------------------------------------- debug hooks for capture
window.__ready = true;
window.__scene = scene;
window.__renderer = renderer;
window.__cam = camera;
window.__truckPos = () => { const p = hilux.group.position; return [p.x, p.y, p.z]; };
window.__snap = () => renderer.domElement.toDataURL('image/jpeg', 0.92);
window.__place = (t) => {
  const p = roadAt(t);
  hilux.body.setTranslation({ x: p.x, y: heightAt(p.x, p.z) + 1.2, z: p.z }, true);
  const qq = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, p.heading, 0));
  hilux.body.setRotation({ x: qq.x, y: qq.y, z: qq.z, w: qq.w }, true);
  hilux.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
  hilux.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
  camPos.set(p.x - Math.sin(p.heading) * 8.5, heightAt(p.x, p.z) + 3.4, p.z - Math.cos(p.heading) * 8.5);
};
window.__step = (n = 1) => { for (let i = 0; i < n; i++) { hilux.update(FIXED, keys); world.step(); } };
window.__traffic = traffic;
window.__setCockpit = (v) => { cockpit = !!v; };
window.__cockpit = () => cockpit;
window.__towns = TOWNS.map(t => ({ x: +t.x.toFixed(0), z: +t.z.toFixed(0), t: t.t }));
window.__scatterInfo = () => ({ rocks: scatter.rocks.length, shrubs: scatter.shrubs.length, corridor: scatter.corridor });
window.__hilux = hilux;
window.__groundY = (x, z) => heightAt(x, z);
window.__veh = () => { const t = hilux.body.translation(); const v = hilux.body.linvel(); return { y: +t.y.toFixed(3), ground: +heightAt(t.x, t.z).toFixed(3), contacts: hilux.state.contacts, speed: +hilux.state.speed.toFixed(2), vy: +v.y.toFixed(2) }; };
window.__world = world;

}

previewFrame();

(async () => {
  const rapierUrl = await window.__rapierReady;
  const mod = await import(rapierUrl);
  const RAPIER = mod.default || mod;
  await RAPIER.init();
  await bootGame(RAPIER);
})().catch(e => { window.__errs = window.__errs || []; window.__errs.push('boot ' + e.message); const pct = document.getElementById('fpct'); if (pct) pct.textContent = 'ERR ' + e.message; });
