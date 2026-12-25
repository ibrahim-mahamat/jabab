// the Hilux: one rigid body, four raycast wheels, from the first commit. the body you see is
// a set of boxes on the rigid body; the wheels are read back from the solver every frame, so
// the truck sits on the ground it is drawn on.
import * as THREE from 'three';
import { loadTruckModel, TRUCK_TYRE_NODES } from './truckmodel.js';

const W = 0.92, H = 0.34, L = 2.45;          // chassis half extents
const WHEEL_R = 0.385;
const WHEEL_X = 0.80, WHEEL_Z_F = 1.50, WHEEL_Z_R = -1.55;
const CONN_Y = -0.30;

export function buildHilux(RAPIER, world, start, tune = {}) {
  const TUNE = { power: 1, grip: 1, ...tune };
  const group = new THREE.Group();
  group.name = 'hilux';

  // paint: clearcoat over a dusty base, so the body catches the sky along its shoulders and
  // stays chalky at the sills, the way a truck that lives on dirt roads actually looks
  function dustTexture() {
    const c = document.createElement('canvas'); c.width = c.height = 128;
    const g = c.getContext('2d');
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, 128, 128);
    const grd = g.createLinearGradient(0, 128, 0, 18);
    grd.addColorStop(0, 'rgba(104,80,52,0.97)'); grd.addColorStop(0.38, 'rgba(148,120,86,0.72)');
    grd.addColorStop(0.72, 'rgba(190,166,128,0.34)'); grd.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grd; g.fillRect(0, 16, 128, 112);
    for (let i = 0; i < 260; i++) {
      const x = Math.random() * 128, y = 60 + Math.random() * 68;
      g.fillStyle = `rgba(${140 + Math.random() * 60},${112 + Math.random() * 50},${78 + Math.random() * 40},${0.05 + Math.random() * 0.18})`;
      g.fillRect(x, y, 1 + Math.random() * 7, 1 + Math.random() * 3);
    }
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    return t;
  }
  const paint = new THREE.MeshPhysicalMaterial({
    color: 0xcdc7b8, map: dustTexture(), roughness: 0.52, metalness: 0.18,
    clearcoat: 0.55, clearcoatRoughness: 0.30, envMapIntensity: 0.95
  });
  const glass = new THREE.MeshPhysicalMaterial({
    color: 0x0e151c, roughness: 0.05, metalness: 0.55, transparent: true, opacity: 0.55,
    envMapIntensity: 1.6, side: THREE.DoubleSide
  });
  const dark = new THREE.MeshStandardMaterial({ color: 0x14151a, roughness: 0.72, metalness: 0.2 });
  const tyre = new THREE.MeshStandardMaterial({ color: 0x111214, roughness: 0.95 });
  const rim = new THREE.MeshStandardMaterial({ color: 0xb0b2b5, roughness: 0.28, metalness: 0.9, envMapIntensity: 1.2 });

  const add = (geo, mat, x, y, z) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = true; m.receiveShadow = true;
    group.add(m);
    return m;
  };
  // body, cab, tray. this is the model that has to stand next to the old build's Hilux:
  // bed with ribs, tailgate with a plate, roof rack, mirrors, arches, bumpers and lights.
  add(new THREE.BoxGeometry(W * 2, H * 2, L * 2), paint, 0, -0.22, 0);
  add(new THREE.BoxGeometry(W * 2 - 0.06, 1.16, 1.5), paint, 0, 0.50, 0.55);          // cab, tall enough to sit in
  // windscreen: a thin screen at the front of the cab, not a block filling it, or the cockpit
  // camera ends up inside dark glass
  { const ws = add(new THREE.BoxGeometry(W * 2 - 0.16, 0.62, 0.03), glass, 0, 0.62, 1.305); ws.name = 'windshield'; }
  // the side glass has to sit proud of the cab skin or it is inside the white box and invisible
  add(new THREE.BoxGeometry(0.03, 0.36, 1.14), glass, -(W - 0.025), 0.58, 0.66);
  add(new THREE.BoxGeometry(0.03, 0.36, 1.14), glass, (W - 0.025), 0.58, 0.66);
  // door shut line and handle, so the flank is a door and not a panel
  for (const sx of [-1, 1]) {
    add(new THREE.BoxGeometry(0.012, 0.62, 0.012), new THREE.MeshStandardMaterial({ color: 0x6d675c, roughness: 0.9 }), sx * (W + 0.001), 0.32, 0.16);
    add(new THREE.BoxGeometry(0.012, 0.62, 0.012), new THREE.MeshStandardMaterial({ color: 0x6d675c, roughness: 0.9 }), sx * (W + 0.001), 0.32, 1.22);
    add(new THREE.BoxGeometry(0.02, 0.05, 0.20), new THREE.MeshStandardMaterial({ color: 0x2a2c30, roughness: 0.7, metalness: 0.4 }), sx * (W + 0.008), 0.34, 0.44);
  }
  add(new THREE.BoxGeometry(W * 2 - 0.12, 0.40, 0.03), glass, 0, 0.60, -0.212);        // rear window, proud of the cab back
  add(new THREE.BoxGeometry(W * 2 + 0.02, 0.10, 1.62), paint, 0, 1.10, 0.55);         // cab roof
  // the roof is the largest surface the chase camera sees, so it is pressed steel, not a slab:
  // a recessed centre panel, five ribs across it, and a gutter lip all round
  {
    const panel = new THREE.MeshStandardMaterial({ color: 0xc4c0b4, roughness: 0.66, metalness: 0.28 });
    const lip = new THREE.MeshStandardMaterial({ color: 0xb6b2a6, roughness: 0.60, metalness: 0.32 });
    add(new THREE.BoxGeometry(W * 2 - 0.26, 0.02, 1.34), panel, 0, 1.153, 0.55);
    for (let k = 0; k < 5; k++) add(new THREE.BoxGeometry(W * 2 - 0.40, 0.022, 0.035), lip, 0, 1.163, 0.06 + k * 0.245);
    add(new THREE.BoxGeometry(W * 2 + 0.03, 0.05, 0.07), lip, 0, 1.152, 0.55 - 0.79);   // rear lip
    add(new THREE.BoxGeometry(W * 2 + 0.03, 0.05, 0.07), lip, 0, 1.152, 0.55 + 0.79);   // front lip
    add(new THREE.BoxGeometry(0.07, 0.05, 1.58), lip, -(W - 0.005), 1.152, 0.55);
    add(new THREE.BoxGeometry(0.07, 0.05, 1.58), lip, (W - 0.005), 1.152, 0.55);
  }
  { const rd = new THREE.Mesh(new THREE.PlaneGeometry(W * 2 - 0.04, 1.58),
      new THREE.MeshStandardMaterial({ color: 0xbfb096, roughness: 0.95, transparent: true, opacity: 0.55, depthWrite: false }));
    rd.rotation.x = -Math.PI / 2; rd.position.set(0, 1.170, 0.55); group.add(rd); }
  // bed: floor, two sides, a headboard and a tailgate
  add(new THREE.BoxGeometry(W * 2 - 0.02, 0.10, 1.86), paint, 0, 0.12, -1.36);
  add(new THREE.BoxGeometry(0.10, 0.52, 1.86), paint, -(W - 0.05), 0.40, -1.36);
  add(new THREE.BoxGeometry(0.10, 0.52, 1.86), paint, (W - 0.05), 0.40, -1.36);
  add(new THREE.BoxGeometry(W * 2 - 0.02, 0.56, 0.10), dark, 0, 0.42, -0.42);         // headboard: dark liner, not a second white slab
  // tailgate: outer skin, two proud ribs, a recessed handle, dirt along the bottom edge
  add(new THREE.BoxGeometry(W * 2 - 0.02, 0.50, 0.10), paint, 0, 0.38, -2.30);
  for (const ry of [0.50, 0.22]) add(new THREE.BoxGeometry(W * 2 - 0.10, 0.05, 0.02), paint, 0, ry, -2.365);
  // pressed panel: a shallow inset with its own edge, so the tailgate is a stamping and not a
  // blank sheet. two vertical shut lines and a shadow under the top lip do most of the work.
  add(new THREE.BoxGeometry(W * 2 - 0.34, 0.30, 0.012), new THREE.MeshPhysicalMaterial({ color: 0xdcd8cf, roughness: 0.55, metalness: 0.3, clearcoat: 0.4, clearcoatRoughness: 0.5 }),
      0, 0.36, -2.362);
  for (const sx of [-1, 1]) add(new THREE.BoxGeometry(0.02, 0.34, 0.014), dark, sx * (W - 0.16), 0.36, -2.360);
  add(new THREE.BoxGeometry(W * 2 - 0.10, 0.025, 0.018), new THREE.MeshStandardMaterial({ color: 0x6f6a61, roughness: 0.9 }), 0, 0.63, -2.362);
  add(new THREE.BoxGeometry(0.34, 0.06, 0.04), dark, 0, 0.55, -2.35);                 // tailgate handle
  add(new THREE.BoxGeometry(W * 2 - 0.06, 0.07, 0.03), new THREE.MeshStandardMaterial({ color: 0x8f7b5e, roughness: 0.98 }), 0, 0.15, -2.345); // dust line at the sill
  // a dark bed liner: the tray of a working Hilux is not body colour, and a white floor was the
  // single biggest reason the bed read as a bathtub
  { const liner = new THREE.MeshStandardMaterial({ color: 0x2d2c29, roughness: 0.92, metalness: 0.05 });
    add(new THREE.BoxGeometry(W * 2 - 0.28, 0.05, 1.74), liner, 0, 0.20, -1.36);
    for (const sx of [-1, 1]) add(new THREE.BoxGeometry(0.03, 0.46, 1.74), liner, sx * 0.80, 0.42, -1.36);
    add(new THREE.BoxGeometry(W * 2 - 0.28, 0.46, 0.03), liner, 0, 0.42, -2.25);
  }
  // bed floor ribs: the floor is what the chase camera actually looks into, and a flat slab
  // there is what made the whole tray read as a bathtub
  for (let k = 0; k < 7; k++) {
    const x = -0.72 + k * 0.24;
    add(new THREE.BoxGeometry(0.07, 0.035, 1.72), new THREE.MeshStandardMaterial({ color: 0x3b3a36, roughness: 0.9 }), x, 0.228, -1.36);
  }
  add(new THREE.BoxGeometry(W * 2 - 0.10, 0.03, 0.06), dark, 0, 0.20, -2.26);   // floor lip at the tailgate
  // bed ribs down each side, the thing that makes a Hilux bed read as a Hilux bed
  for (let k = 0; k < 5; k++) {
    const z = -0.62 - k * 0.34;
    add(new THREE.BoxGeometry(0.06, 0.46, 0.06), paint, -(W - 0.02), 0.40, z);
    add(new THREE.BoxGeometry(0.06, 0.46, 0.06), paint, (W - 0.02), 0.40, z);
  }
  // roof rack: two rails and three cross bars
  for (const sx of [-1, 1]) add(new THREE.BoxGeometry(0.06, 0.06, 1.5), dark, sx * (W - 0.12), 1.18, 0.55);
  for (let k = 0; k < 3; k++) add(new THREE.BoxGeometry(W * 2 - 0.2, 0.05, 0.06), dark, 0, 1.20, 0.05 + k * 0.5);
  // wheel arches and side steps
  for (const sx of [-1, 1]) {
    add(new THREE.BoxGeometry(0.10, 0.30, 0.95), dark, sx * (W + 0.02), -0.30, WHEEL_Z_F);
    add(new THREE.BoxGeometry(0.10, 0.30, 0.95), dark, sx * (W + 0.02), -0.30, WHEEL_Z_R);
    add(new THREE.BoxGeometry(0.16, 0.06, 1.5), dark, sx * (W - 0.06), -0.52, 0.1);
    // mirrors on stalks
    add(new THREE.BoxGeometry(0.10, 0.16, 0.05), dark, sx * (W + 0.10), 0.34, 1.05);
    add(new THREE.BoxGeometry(0.16, 0.05, 0.05), dark, sx * (W + 0.03), 0.34, 1.05);
  }
  // bull bar and plates
  add(new THREE.BoxGeometry(W * 2 + 0.06, 0.18, 0.14), dark, 0, -0.30, 2.46);
  add(new THREE.BoxGeometry(W * 2 + 0.06, 0.14, 0.12), dark, 0, -0.10, 2.46);
  add(new THREE.BoxGeometry(W * 2 + 0.02, 0.14, 0.16), dark, 0, -0.36, -2.46);        // rear bumper, low enough to leave the plate clear
  add(new THREE.BoxGeometry(0.50, 0.15, 0.03), new THREE.MeshStandardMaterial({ color: 0x2a2b30, roughness: 0.8 }), 0, -0.16, -2.355);  // plate backing
  add(new THREE.BoxGeometry(0.46, 0.12, 0.02), new THREE.MeshStandardMaterial({ color: 0xe8e4d8, roughness: 0.5 }), 0, -0.16, -2.372);  // plate
  add(new THREE.BoxGeometry(0.09, 0.09, 0.12), dark, 0.34, -0.30, -2.50);             // tow hitch
  // lights
  for (const sx of [-1, 1]) {
    add(new THREE.BoxGeometry(0.30, 0.16, 0.06), new THREE.MeshStandardMaterial({ color: 0xfff4d8, emissive: 0x554016, roughness: 0.3 }), sx * 0.60, -0.14, 2.47);
    add(new THREE.BoxGeometry(0.42, 0.36, 0.03), new THREE.MeshStandardMaterial({ color: 0x24262b, roughness: 0.9 }), sx * 0.68, 0.10, -2.335);
    add(new THREE.BoxGeometry(0.30, 0.26, 0.07), new THREE.MeshStandardMaterial({ color: 0x8d1a15, emissive: 0x5a0c08, roughness: 0.35 }), sx * 0.68, 0.10, -2.35);
    add(new THREE.BoxGeometry(0.26, 0.06, 0.075), new THREE.MeshStandardMaterial({ color: 0xc4483c, emissive: 0x7a1410, roughness: 0.28 }), sx * 0.68, 0.02, -2.352);
    add(new THREE.BoxGeometry(0.26, 0.05, 0.075), new THREE.MeshStandardMaterial({ color: 0xf0e6d2, roughness: 0.3 }), sx * 0.68, 0.19, -2.352);
    add(new THREE.BoxGeometry(0.12, 0.09, 0.05), new THREE.MeshStandardMaterial({ color: 0xd9a34a, emissive: 0x4a3005, roughness: 0.4 }), sx * 0.84, 0.10, -2.35);
  }
  // rear bumper with a step pad, mudflaps behind each rear wheel, and a tow hitch: the underside
  // of a pickup is all silhouette, and without these the tail just stops in a straight line
  { const bm = new THREE.MeshStandardMaterial({ color: 0x6b6f76, roughness: 0.55, metalness: 0.65, envMapIntensity: 0.9 });
    add(new THREE.BoxGeometry(W * 2 + 0.06, 0.17, 0.16), bm, 0, -0.44, -2.36);
    add(new THREE.BoxGeometry(0.62, 0.05, 0.15), new THREE.MeshStandardMaterial({ color: 0x3c3f45, roughness: 0.95 }), 0, -0.365, -2.36);
    add(new THREE.BoxGeometry(0.10, 0.09, 0.22), new THREE.MeshStandardMaterial({ color: 0x2a2c30, roughness: 0.8, metalness: 0.5 }), 0, -0.50, -2.46);
  }
  // grime along the sills and the rear panel: the paint map alone does not read at chase distance
  const grime = new THREE.MeshStandardMaterial({ color: 0x8d7856, roughness: 1.0, transparent: true, opacity: 0.62, depthWrite: false });
  // the join between the cab and the bed: a dirt trap, so it holds a hard grime line the eye
  // can use to separate the two volumes at chase distance
  { const j = new THREE.Mesh(new THREE.BoxGeometry(W * 2 + 0.012, 0.34, 0.03), grime);
    j.position.set(0, 0.30, -0.215); group.add(j);
    const j2 = new THREE.Mesh(new THREE.BoxGeometry(W * 2 + 0.012, 0.10, 0.05), new THREE.MeshStandardMaterial({ color: 0x4a4238, roughness: 0.95 }));
    j2.position.set(0, 0.10, -0.235); group.add(j2); }
  for (const sx of [-1, 1]) {
    const gb = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.20, L * 2 - 0.30), grime);
    gb.position.set(sx * (W + 0.005), -0.50, 0.0); group.add(gb);
  }
  { const gr = new THREE.Mesh(new THREE.BoxGeometry(W * 2 - 0.04, 0.18, 0.02), grime);
    gr.position.set(0, 0.18, -2.372); group.add(gr); }
  // dust streaks on the tailgate: at a metre the paint needs a surface, and a low road throws
  // grit up the back of a truck
  {
    const dc = document.createElement('canvas'); dc.width = 256; dc.height = 96;
    const dg = dc.getContext('2d');
    dg.clearRect(0, 0, 256, 96);
    const grad = dg.createLinearGradient(0, 96, 0, 20);
    grad.addColorStop(0, 'rgba(122,98,66,0.55)'); grad.addColorStop(0.6, 'rgba(140,116,84,0.22)'); grad.addColorStop(1, 'rgba(150,130,100,0)');
    dg.fillStyle = grad; dg.fillRect(0, 0, 256, 96);
    for (let i = 0; i < 220; i++) {
      const x = Math.random() * 256, y = 40 + Math.random() * 56, h = 6 + Math.random() * 34;
      dg.fillStyle = `rgba(${110 + Math.random() * 40},${90 + Math.random() * 30},${62 + Math.random() * 24},${0.05 + Math.random() * 0.18})`;
      dg.fillRect(x, y - h, 1 + Math.random() * 3, h);
    }
    const dt = new THREE.CanvasTexture(dc); dt.colorSpace = THREE.SRGBColorSpace;
    const decal = new THREE.Mesh(new THREE.PlaneGeometry(W * 2 - 0.06, 0.48),
      new THREE.MeshStandardMaterial({ map: dt, transparent: true, roughness: 1.0, depthWrite: false, opacity: 0.95 }));
    decal.position.set(0, 0.38, -2.352); decal.rotation.y = Math.PI; group.add(decal);
  }
  // a cargo load in the bed, so it is a delivery truck and not an empty shell
  const load = new THREE.Mesh(new THREE.BoxGeometry(W * 1.7, 0.42, 1.5), new THREE.MeshStandardMaterial({ color: 0x5e5039, roughness: 0.98, flatShading: true }));
  load.position.set(0, 0.38, -1.36); load.castShadow = true;
  group.add(load);
  // sack tarp over the load with two straps, so the bed is cargo and not an open white tray
  const tarp = new THREE.Mesh(new THREE.BoxGeometry(W * 1.78, 0.10, 1.56), new THREE.MeshStandardMaterial({ color: 0x4b4a3f, roughness: 0.99, flatShading: true }));
  tarp.position.set(0, 0.63, -1.36); tarp.castShadow = true; group.add(tarp);
  for (const tz of [-0.85, -1.86]) add(new THREE.BoxGeometry(W * 1.80, 0.055, 0.06), dark, 0, 0.66, tz);
  for (const tz of [-1.10, -1.55, -2.02]) {
    const fold = new THREE.Mesh(new THREE.BoxGeometry(W * 1.72, 0.05, 0.10), new THREE.MeshStandardMaterial({ color: 0x565448, roughness: 0.99, flatShading: true }));
    fold.position.set(0, 0.70, tz); fold.rotation.z = 0.05; fold.castShadow = true; group.add(fold);
  }
  for (const sx of [-1, 1]) for (const rz of [-0.95, -1.75]) add(new THREE.BoxGeometry(0.03, 0.26, 0.03), dark, sx * (W - 0.05), 0.62, rz);

  // cockpit: a closed cab, a shaped dash with readable dials, and a real wheel
  const trim = new THREE.MeshStandardMaterial({ color: 0x4e525a, roughness: 0.9, emissive: 0x0e0f12 });   // dash: the lightest of the three
  const trimDark = new THREE.MeshStandardMaterial({ color: 0x34383f, roughness: 0.92, emissive: 0x0a0b0d });  // console and binnacle: mid
  const chrome = new THREE.MeshStandardMaterial({ color: 0x9aa0a8, roughness: 0.35, metalness: 0.8 });

  // --- the shell: headliner, header over the screen, A-pillars. the eye has to be enclosed.
  add(new THREE.BoxGeometry(W * 2 - 0.10, 0.03, 1.46), new THREE.MeshStandardMaterial({ color: 0x54585f, roughness: 0.95 }), 0, 1.045, 0.55);
  add(new THREE.BoxGeometry(W * 2 - 0.10, 0.18, 0.07), trim, 0, 1.00, 1.25);
  // the cab roof is the biggest surface the cockpit camera sees: visors, a mirror and a dome
  // light give it something to be instead of one grey slab
  for (const sx of [-1, 1]) {
    const visor = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.025, 0.17), new THREE.MeshStandardMaterial({ color: 0x3c4046, roughness: 0.95 }));
    visor.position.set(sx * 0.36, 1.015, 1.02); visor.rotation.x = 0.10; group.add(visor);
  }
  { const mir = new THREE.Mesh(new THREE.BoxGeometry(0.30, 0.085, 0.025), new THREE.MeshStandardMaterial({ color: 0x1b1d22, roughness: 0.6, metalness: 0.4 }));
    mir.position.set(0.02, 0.985, 1.20); group.add(mir);
    const stem = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.06, 0.03), trimDark);
    stem.position.set(0.02, 1.025, 1.20); group.add(stem);
    const glassM = new THREE.Mesh(new THREE.PlaneGeometry(0.27, 0.07), new THREE.MeshStandardMaterial({ color: 0x2b3138, roughness: 0.15, metalness: 0.6 }));
    glassM.position.set(0.02, 0.985, 1.214); group.add(glassM); }
  add(new THREE.BoxGeometry(0.16, 0.02, 0.10), new THREE.MeshStandardMaterial({ color: 0xd8cdb4, roughness: 0.8, emissive: 0x1a1712 }), 0.02, 1.028, 0.35);
  for (const sx of [-1, 1]) {
    const ap = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.66, 0.09), trim);
    ap.position.set(sx * (W - 0.15), 0.60, 1.24); ap.rotation.z = sx * 0.06; group.add(ap);
    // door cards, so the sides are not open
    add(new THREE.BoxGeometry(0.05, 0.60, 1.30), trim, sx * (W - 0.02), 0.10, 0.60);
  }

  // --- dashboard: slab, cowl lip, binnacle over the dials, centre console
  const dash = new THREE.Mesh(new THREE.BoxGeometry(W * 2 - 0.12, 0.24, 0.44), trim);
  dash.position.set(0, 0.32, 1.14); group.add(dash);
  add(new THREE.BoxGeometry(W * 2 - 0.10, 0.06, 0.12), trimDark, 0, 0.45, 1.32);       // cowl lip
  const binn = new THREE.Mesh(new THREE.BoxGeometry(0.60, 0.13, 0.30), trimDark);
  binn.position.set(0.34, 0.52, 1.06); binn.rotation.x = -0.28; group.add(binn);
  const cons = new THREE.Mesh(new THREE.BoxGeometry(0.30, 0.18, 0.34), trimDark);
  cons.position.set(-0.22, 0.44, 1.00); group.add(cons);
  add(new THREE.BoxGeometry(0.20, 0.10, 0.03), new THREE.MeshStandardMaterial({ color: 0x0a0c10, roughness: 0.6 }), -0.22, 0.46, 0.828);
  add(new THREE.BoxGeometry(0.13, 0.032, 0.006), new THREE.MeshStandardMaterial({ color: 0x7fe0b0, emissive: 0x1d5a3c, roughness: 0.4 }), -0.22, 0.475, 0.812);
  for (const vx of [-0.06, 0.06]) add(new THREE.BoxGeometry(0.09, 0.05, 0.02), trimDark, -0.22 + vx, 0.545, 0.925);
  for (const kx of [0.62, 0.50]) add(new THREE.BoxGeometry(0.045, 0.05, 0.03), chrome, kx, 0.44, 0.915);  // knobs

  // --- dials: a drawn face, ticks, numerals, and a needle with a hub
  function dialTexture(maxLabel, redFrom, unit) {
    const cv = document.createElement('canvas'); cv.width = cv.height = 256;
    const c2 = cv.getContext('2d');
    c2.fillStyle = '#0b0d11'; c2.beginPath(); c2.arc(128, 128, 126, 0, 7); c2.fill();
    c2.strokeStyle = '#454b54'; c2.lineWidth = 5; c2.beginPath(); c2.arc(128, 128, 122, 0, 7); c2.stroke();
    const N = maxLabel;
    const step = Math.max(1, Math.round(N / 6));
    for (let i = 0; i <= N; i++) {
      const phi = (45 + 270 * (i / N)) * Math.PI / 180;
      const big = i % step === 0;
      const r0 = big ? 88 : 100;
      c2.strokeStyle = big ? '#e9ecf1' : '#848b95'; c2.lineWidth = big ? 5 : 3;
      c2.beginPath(); c2.moveTo(128 + Math.cos(phi) * r0, 128 + Math.sin(phi) * r0);
      c2.lineTo(128 + Math.cos(phi) * 112, 128 + Math.sin(phi) * 112); c2.stroke();
      if (big) {
        c2.fillStyle = '#e9ecf1'; c2.font = 'bold 30px sans-serif'; c2.textAlign = 'center'; c2.textBaseline = 'middle';
        c2.fillText(String(Math.round(maxLabel * i / N)), 128 + Math.cos(phi) * 64, 128 + Math.sin(phi) * 64);
      }
    }
    if (redFrom != null) {
      c2.strokeStyle = '#c33a2b'; c2.lineWidth = 9;
      c2.beginPath(); c2.arc(128, 128, 117, (45 + 270 * redFrom) * Math.PI / 180, (45 + 270) * Math.PI / 180); c2.stroke();
    }
    if (unit) { c2.fillStyle = '#8f96a1'; c2.font = '22px sans-serif'; c2.textAlign = 'center'; c2.fillText(unit, 128, 178); }
    const tx = new THREE.CanvasTexture(cv); tx.anisotropy = 4;
    return tx;
  }
  const dialGroups = [], needles = [];
  const DIALS = [
    { x: 0.34 - 0.135, max: 160, red: null, unit: 'كم/س' },
    { x: 0.34 + 0.135, max: 8, red: 0.78, unit: 'x1000' }
  ];
  for (const d of DIALS) {
    const gg = new THREE.Group();
    gg.position.set(d.x, 0.525, 0.878); gg.rotation.set(-0.28, Math.PI, 0);
    const face = new THREE.Mesh(new THREE.CircleGeometry(0.084, 36),
      new THREE.MeshBasicMaterial({ map: dialTexture(d.max, d.red, d.unit) }));
    gg.add(face);
    const bezel = new THREE.Mesh(new THREE.TorusGeometry(0.084, 0.008, 6, 30), trimDark);
    bezel.position.z = 0.004; gg.add(bezel);
    const ng = new THREE.BoxGeometry(0.009, 0.072, 0.005); ng.translate(0, 0.032, 0.008);
    const needle = new THREE.Mesh(ng, new THREE.MeshStandardMaterial({ color: 0xffb638, emissive: 0x6b3f04, roughness: 0.5 }));
    gg.add(needle);
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.013, 0.013, 0.012, 12), trimDark);
    hub.rotation.x = Math.PI / 2; hub.position.z = 0.006; gg.add(hub);
    group.add(gg);
    dialGroups.push(gg); needles.push(needle);
  }

  // --- the driver: a body in the seat with arms to the wheel, so a change of clothes shows
  const driverShirt = new THREE.MeshStandardMaterial({ color: 0xe8e6df, roughness: 0.92 });
  const driverSkin = new THREE.MeshStandardMaterial({ color: 0x6b4630, roughness: 0.9 });
  const driver = new THREE.Group();
  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.50, 0.26), driverShirt);
  torso.position.set(0.34, 0.42, 0.30); driver.add(torso);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.105, 12, 10), driverSkin);
  head.position.set(0.34, 0.76, 0.31); driver.add(head);
  // hands on the rim with a cuff, and no forearms: a bad arm model reads worse than none
  for (const sx of [-1, 1]) {
    const hand = new THREE.Mesh(new THREE.SphereGeometry(0.048, 10, 8), driverSkin);
    hand.position.set(0.34 + sx * 0.145, 0.505, 0.885); driver.add(hand);
    const cuff = new THREE.Mesh(new THREE.BoxGeometry(0.085, 0.085, 0.075), driverShirt);
    cuff.position.set(0.34 + sx * 0.150, 0.505, 0.825); cuff.rotation.x = -0.30; driver.add(cuff);
  }
  group.add(driver);
  function setOutfit(color) { driverShirt.color.setHex(color); }

  // --- steering wheel: thick rim, hub, three spokes
  const wheelPivot = new THREE.Group();
  wheelPivot.position.set(0.34, 0.44, 0.80); wheelPivot.rotation.x = -0.34;
  const rimMesh = new THREE.Mesh(new THREE.TorusGeometry(0.175, 0.026, 10, 26), new THREE.MeshStandardMaterial({ color: 0x24272d, roughness: 0.7 }));
  wheelPivot.add(rimMesh);
  const hubMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.045, 16), new THREE.MeshStandardMaterial({ color: 0x30343b, roughness: 0.8 }));
  hubMesh.rotation.x = Math.PI / 2; wheelPivot.add(hubMesh);
  for (const ang of [Math.PI, 0, -Math.PI / 2]) {
    const sp = new THREE.Mesh(new THREE.BoxGeometry(0.155, 0.030, 0.018), new THREE.MeshStandardMaterial({ color: 0x3b3f47, roughness: 0.7 }));
    sp.position.set(Math.cos(ang) * 0.095, Math.sin(ang) * 0.095, 0);
    sp.rotation.z = ang; wheelPivot.add(sp);
  }
  group.add(wheelPivot);

  // contact shadow: a soft dark blob on the ground under the body. the sun's shadow map gives
  // the shape, this gives the darkening right where the tyres meet the dirt.
  {
    const c = document.createElement('canvas'); c.width = c.height = 64;
    const g = c.getContext('2d');
    const rg = g.createRadialGradient(32, 32, 2, 32, 32, 31);
    rg.addColorStop(0, 'rgba(0,0,0,0.55)'); rg.addColorStop(0.55, 'rgba(0,0,0,0.30)'); rg.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = rg; g.fillRect(0, 0, 64, 64);
    const t = new THREE.CanvasTexture(c);
    const blob = new THREE.Mesh(new THREE.PlaneGeometry(3.1, 6.0),
      new THREE.MeshBasicMaterial({ map: t, transparent: true, depthWrite: false, opacity: 0.85 }));
    blob.rotation.x = -Math.PI / 2;
    blob.position.y = -0.62;
    blob.renderOrder = 1;
    group.add(blob);
    group.userData.blob = blob;
  }

  const cabLight = new THREE.PointLight(0xffe6c4, 0.9, 3.2, 2);
  cabLight.position.set(0.30, 0.92, 0.55); group.add(cabLight);
  // --- interior mirror with a soft reflection drawn on it
  const mcv = document.createElement('canvas'); mcv.width = 128; mcv.height = 40;
  const mc = mcv.getContext('2d');
  const grd = mc.createLinearGradient(0, 0, 0, 40);
  grd.addColorStop(0, '#8ea2b8'); grd.addColorStop(0.55, '#c8b89a'); grd.addColorStop(0.56, '#6b5f4e'); grd.addColorStop(1, '#3a332b');
  mc.fillStyle = grd; mc.fillRect(0, 0, 128, 40); mc.fillStyle = 'rgba(30,34,40,0.45)'; mc.fillRect(0, 0, 128, 40);
  mc.fillStyle = 'rgba(60,50,40,0.75)';
  for (let i = 0; i < 6; i++) mc.fillRect(8 + i * 20, 18 - (i % 3) * 3, 12, 22 - (i % 3) * 3);
  const mTex = new THREE.CanvasTexture(mcv);
  const mir = new THREE.Mesh(new THREE.BoxGeometry(0.21, 0.058, 0.014), [
    trimDark, trimDark, trimDark, trimDark, trimDark,
    new THREE.MeshStandardMaterial({ map: mTex, roughness: 0.25, metalness: 0.2 })
  ]);
  mir.position.set(0, 1.005, 1.19); mir.rotation.x = 0.06; group.add(mir);
  add(new THREE.BoxGeometry(0.02, 0.05, 0.02), trimDark, 0, 1.04, 1.19);

  // the box body and cockpit above are kept only as a fallback: the pickup itself is a real
  // model now (see truckmodel.js), loaded after the world is up and hidden behind this flag
  // until it arrives.
  const legacyBody = group.children.slice();
  // wheels: geometry only, placed from the solver
  const wheelGeo = new THREE.CylinderGeometry(WHEEL_R, WHEEL_R, 0.26, 16);
  wheelGeo.rotateZ(Math.PI / 2);
  const wheels = [];
  for (let i = 0; i < 4; i++) {
    const g = new THREE.Group();
    const t = new THREE.Mesh(wheelGeo, tyre);
    t.castShadow = true;
    const r = new THREE.Mesh(new THREE.CylinderGeometry(WHEEL_R * 0.55, WHEEL_R * 0.55, 0.27, 12).rotateZ(Math.PI / 2), rim);
    g.add(t, r);
    group.add(g);
    wheels.push(g);
  }
  window.__wheels = wheels;

  // --- physics
  // one rigid body, four raycast wheels. the suspension is a spring-damper on each ray,
  // applied as an impulse at the contact point, and the tyres kill lateral velocity at the
  // contact. this is the same model a raycast vehicle controller uses; it is written out
  // here so the forces are ours to tune once and never re-approach.
  const bodyDesc = RAPIER.RigidBodyDesc.dynamic()
    .setTranslation(start.x, start.y, start.z)
    .setRotation({ x: 0, y: Math.sin(start.heading / 2), z: 0, w: Math.cos(start.heading / 2) })
    .setLinearDamping(0.02)
    .setAngularDamping(0.25)
    .setCanSleep(false);
  const body = world.createRigidBody(bodyDesc);
  const colDesc = RAPIER.ColliderDesc.cuboid(W, H, L).setDensity(300).setFriction(0.9);
  world.createCollider(colDesc, body);

  const REST = 0.34, TRAVEL = 0.30;
  const K = 52000;          // N per metre of compression, per wheel
  const DAMP = 5200;        // N per m/s
  const GRIP_BASE = 9.0;    // how hard the tyre kills sideways slip
  const ENGINE_BASE = 3400; // N per driven wheel
  const BRAKE = 4200;       // N per wheel

  const wheelAt = [
    [WHEEL_X, CONN_Y, WHEEL_Z_F], [-WHEEL_X, CONN_Y, WHEEL_Z_F],
    [WHEEL_X, CONN_Y, WHEEL_Z_R], [-WHEEL_X, CONN_Y, WHEEL_Z_R],
  ];
  const driven = [false, false, true, true];
  const steered = [true, true, false, false];

  const state = { speed: 0, steer: 0, heading: start.heading, wheelSpin: 0, contacts: 0 };
  // live needles: speed on the left dial, engine load on the right
  const gauges = { needles: [] };
  const q4 = new THREE.Quaternion();
  const vTmp = new THREE.Vector3(), vTmp2 = new THREE.Vector3(), vTmp3 = new THREE.Vector3();

  function update(dt, input) {
    const t = body.translation();
    const r = body.rotation();
    q4.set(r.x, r.y, r.z, r.w);
    const m = body.mass();
    const lin = body.linvel(), ang = body.angvel();

    const up = vTmp.set(0, 1, 0).clone();
    const fwdBody = new THREE.Vector3(0, 0, 1).applyQuaternion(q4);
    const speed = lin.x * fwdBody.x + lin.z * fwdBody.z;
    state.speed = speed;

    const maxSteer = 0.52;
    const steerLimit = Math.min(maxSteer, Math.max(0.07, Math.atan(3.05 * 11.0 / Math.max(1, Math.abs(speed) * Math.abs(speed)))));
    const target = (input.left ? 1 : 0) - (input.right ? 1 : 0);
    state.steer += (target * steerLimit - state.steer) * Math.min(1, dt * 10);

    let contacts = 0;
    for (let i = 0; i < 4; i++) {
      const [lx, ly, lz] = wheelAt[i];
      // connection point in world
      const conn = new THREE.Vector3(lx, ly, lz).applyQuaternion(q4).add(new THREE.Vector3(t.x, t.y, t.z));
      const maxToi = REST + WHEEL_R + 0.25;
      const ray = new RAPIER.Ray({ x: conn.x, y: conn.y, z: conn.z }, { x: 0, y: -1, z: 0 });
      const hit = world.castRay(ray, maxToi, true, undefined, undefined, undefined, body);
      const toi = hit ? (hit.timeOfImpact !== undefined ? hit.timeOfImpact : hit.toi) : null;
      let springLen = REST;
      if (toi !== null && toi !== undefined) {
        contacts++;
        springLen = Math.max(0.02, Math.min(REST, toi - WHEEL_R));
        const comp = Math.max(0, Math.min(TRAVEL, REST - springLen));
        const wheelPos = new THREE.Vector3(conn.x, conn.y - (toi - WHEEL_R), conn.z);
        // velocity of the contact point
        const rx = wheelPos.x - t.x, ry = wheelPos.y - t.y, rz = wheelPos.z - t.z;
        const vx = lin.x + (ang.y * rz - ang.z * ry);
        const vy = lin.y + (ang.z * rx - ang.x * rz);
        const vz = lin.z + (ang.x * ry - ang.y * rx);
        // suspension: push up, never pull down
        let F = K * comp - DAMP * vy;
        if (F < 0) F = 0;
        if (F > 220000) F = 220000;
        body.applyImpulseAtPoint({ x: 0, y: F * dt, z: 0 }, { x: wheelPos.x, y: wheelPos.y, z: wheelPos.z }, true);

        // wheel axes
        const steerA = steered[i] ? state.steer : 0;
        const wf = new THREE.Vector3(Math.sin(steerA), 0, Math.cos(steerA)).applyQuaternion(q4);
        wf.y = 0; wf.normalize();
        const ws = new THREE.Vector3().crossVectors(up, wf).normalize();
        const vF = vx * wf.x + vz * wf.z;
        const vS = vx * ws.x + vz * ws.z;

        // tyre: kill sideways slip at the contact
        const sideImp = -vS * (m / 4) * Math.min(1, GRIP_BASE * TUNE.grip * dt);
        body.applyImpulseAtPoint({ x: ws.x * sideImp, y: 0, z: ws.z * sideImp }, { x: wheelPos.x, y: wheelPos.y, z: wheelPos.z }, true);

        // drive and brake along the wheel's own forward direction
        let longF = 0;
        if (driven[i] && input.gas) longF += ENGINE_BASE * TUNE.power;
        if (input.brake) longF -= (vF > 0.5 ? BRAKE : (input.gas ? 0 : ENGINE_BASE * TUNE.power * 0.55));
        if (!input.gas && !input.brake) longF -= vF * 60;   // rolling resistance
        const longImp = longF * dt;
        body.applyImpulseAtPoint({ x: wf.x * longImp, y: 0, z: wf.z * longImp }, { x: wheelPos.x, y: wheelPos.y, z: wheelPos.z }, true);
      }
      // visuals: the wheel hangs off the connection point by the measured spring length
      const g = wheels[i];
      g.position.set(lx, ly - springLen, lz);
      g.rotation.set(0, steered[i] ? state.steer : 0, 0);
      state.wheelSpin += (state.speed / WHEEL_R) * dt;
      g.children.forEach(ch => { ch.rotation.x = state.wheelSpin; });
    }
    for (const m of tyreMeshes) {
      m.rotation.y = m.userData.front ? state.steer : 0;
      m.rotation.x = state.wheelSpin;
    }
    state.contacts = contacts;

    const p = body.translation();
    const rr = body.rotation();
    group.position.set(p.x, p.y, p.z);
    group.quaternion.set(rr.x, rr.y, rr.z, rr.w);
    state.heading = Math.atan2(fwdBody.x, fwdBody.z);
    return state;
  }

  function updateGauges(speed, load) {
    if (!needles.length) return;
    const kmh = Math.abs(speed) * 3.6;
    const f1 = Math.min(1, kmh / 160);
    const f2 = Math.min(1, load);
    needles[0].rotation.z = (225 - 270 * f1) * Math.PI / 180;
    needles[1].rotation.z = (225 - 270 * f2) * Math.PI / 180;
  }
  function afterStep() {}
  let truckModel = null;
  let tyreMeshes = [];
  loadTruckModel('./').then(({ group: tm, mats, byName }) => {
    tm.scale.setScalar(0.927);
    // seated on the solver's contact patch: the model's wheels touch y = 0 in model space, and
    // the solver's tyres bottom out at -0.945 in body space. the 0.203 shift puts the model's
    // axles on the solver's axles (both are 3.05 m apart, the model sat that much forward).
    tm.position.set(0, -0.945, -0.203);
    tm.rotation.y = Math.PI;   // the model's nose points -z; ours points +z
    group.add(tm);
    // cargo in the model's tray: two crates, a sack and a strap across them
    {
      const woodA = new THREE.MeshStandardMaterial({ color: 0x7a5c3a, roughness: 0.95, flatShading: true });
      const woodB = new THREE.MeshStandardMaterial({ color: 0x63482b, roughness: 0.97, flatShading: true });
      const sackM = new THREE.MeshStandardMaterial({ color: 0xa2916d, roughness: 1.0, flatShading: true });
      const strapM = new THREE.MeshStandardMaterial({ color: 0x3f3a33, roughness: 0.98 });
      const crate = (x, y, z, w, h, d, mat, rot) => {
        const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
        m.position.set(x, y, z); m.rotation.y = rot || 0;
        m.castShadow = true; m.receiveShadow = true; group.add(m); return m;
      };
      crate(-0.34, 0.52, -1.02, 0.68, 0.46, 0.70, woodA, 0.05);
      crate(0.36, 0.49, -1.05, 0.60, 0.40, 0.62, woodB, -0.11);
      crate(-0.30, 0.50, -1.76, 0.64, 0.42, 0.66, woodB, 0.17);
      crate(0.38, 0.46, -1.80, 0.56, 0.34, 0.50, sackM, 0.31);
      const st = new THREE.Mesh(new THREE.BoxGeometry(1.44, 0.05, 0.07), strapM);
      st.position.set(0, 0.755, -1.40); st.castShadow = true; group.add(st);
      const st2 = new THREE.Mesh(new THREE.BoxGeometry(1.40, 0.05, 0.07), strapM);
      st2.position.set(0, 0.70, -0.92); st2.castShadow = true; group.add(st2);
    }
    for (const m of legacyBody) m.visible = false;
    for (const w of wheels) w.visible = false;
    // our paint and dust over the model's own exterior map: the same dusty off-white the
    // built body wears, so the model sits in the same world as the road and the towns.
    const ex = mats[0];
    if (ex) { ex.color.setHex(0xcdc7b8); ex.roughness = 0.52; ex.metalness = 0.18; ex.envMapIntensity = 0.6; }
    // the model's own tyres are the visible ones, so they are the ones the solver drives:
    // each geometry is re-centred on its own hub, so a rotation spins the tyre instead of
    // swinging it round the model origin, and the front pair can steer about its hub.
    for (const n of TRUCK_TYRE_NODES) for (const m of byName[n] || []) {
      m.geometry.computeBoundingBox();
      const c = m.geometry.boundingBox.getCenter(new THREE.Vector3());
      m.geometry.translate(-c.x, -c.y, -c.z);
      m.position.copy(c);
      m.rotation.order = 'YXZ';
      m.userData.front = c.z < 0;   // the model's nose is -z
      tyreMeshes.push(m);
    }
    truckModel = tm;
    window.__truckModel = tm;
    window.__truckModelMats = mats;
    window.__tyreMeshes = tyreMeshes;
  }).catch(e => { window.__truckModelErr = String(e && e.message || e); });

  return { group, body, update, afterStep, updateGauges, state, tune: TUNE, setOutfit };
}
