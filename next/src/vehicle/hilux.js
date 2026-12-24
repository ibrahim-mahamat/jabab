// the Hilux: one rigid body, four raycast wheels, from the first commit. the body you see is
// a set of boxes on the rigid body; the wheels are read back from the solver every frame, so
// the truck sits on the ground it is drawn on.
import * as THREE from 'three';

const W = 0.92, H = 0.34, L = 2.45;          // chassis half extents
const WHEEL_R = 0.385;
const WHEEL_X = 0.80, WHEEL_Z_F = 1.50, WHEEL_Z_R = -1.55;
const CONN_Y = -0.30;

export function buildHilux(RAPIER, world, start, tune = {}) {
  const TUNE = { power: 1, grip: 1, ...tune };
  const group = new THREE.Group();
  group.name = 'hilux';

  const paint = new THREE.MeshStandardMaterial({ color: 0xe8e6df, roughness: 0.45, metalness: 0.25 });
  const glass = new THREE.MeshStandardMaterial({ color: 0x1b2530, roughness: 0.12, metalness: 0.6, transparent: true, opacity: 0.22, depthWrite: false });
  const dark = new THREE.MeshStandardMaterial({ color: 0x14151a, roughness: 0.85 });
  const tyre = new THREE.MeshStandardMaterial({ color: 0x111214, roughness: 0.95 });
  const rim = new THREE.MeshStandardMaterial({ color: 0xb0b2b5, roughness: 0.35, metalness: 0.85 });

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
  { const ws = add(new THREE.BoxGeometry(W * 2 - 0.16, 0.60, 0.05), glass, 0, 0.60, 1.26); ws.name = 'windshield'; }
  add(new THREE.BoxGeometry(0.05, 0.34, 1.10), glass, -(W - 0.14), 0.56, 0.68);
  add(new THREE.BoxGeometry(0.05, 0.34, 1.10), glass, (W - 0.14), 0.56, 0.68);
  add(new THREE.BoxGeometry(W * 2 - 0.10, 0.34, 0.06), glass, 0, 0.52, -0.14);        // rear window
  add(new THREE.BoxGeometry(W * 2 + 0.02, 0.10, 1.62), paint, 0, 1.10, 0.55);         // cab roof
  // bed: floor, two sides, a headboard and a tailgate
  add(new THREE.BoxGeometry(W * 2 - 0.02, 0.10, 1.86), paint, 0, 0.12, -1.36);
  add(new THREE.BoxGeometry(0.10, 0.52, 1.86), paint, -(W - 0.05), 0.40, -1.36);
  add(new THREE.BoxGeometry(0.10, 0.52, 1.86), paint, (W - 0.05), 0.40, -1.36);
  add(new THREE.BoxGeometry(W * 2 - 0.02, 0.56, 0.10), paint, 0, 0.42, -0.42);        // headboard
  add(new THREE.BoxGeometry(W * 2 - 0.02, 0.50, 0.10), paint, 0, 0.38, -2.30);        // tailgate
  // bed ribs down each side, the thing that makes a Hilux bed read as a Hilux bed
  for (let k = 0; k < 5; k++) {
    const z = -0.62 - k * 0.34;
    add(new THREE.BoxGeometry(0.06, 0.46, 0.06), paint, -(W - 0.02), 0.40, z);
    add(new THREE.BoxGeometry(0.06, 0.46, 0.06), paint, (W - 0.02), 0.40, z);
  }
  // roof rack: two rails and three cross bars
  for (const sx of [-1, 1]) add(new THREE.BoxGeometry(0.06, 0.06, 1.5), dark, sx * (W - 0.12), 0.72, 0.55);
  for (let k = 0; k < 3; k++) add(new THREE.BoxGeometry(W * 2 - 0.2, 0.05, 0.06), dark, 0, 0.74, 0.05 + k * 0.5);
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
  add(new THREE.BoxGeometry(W * 2 + 0.02, 0.16, 0.16), dark, 0, -0.22, -2.46);
  add(new THREE.BoxGeometry(0.44, 0.14, 0.04), new THREE.MeshStandardMaterial({ color: 0xe8e4d8, roughness: 0.5 }), 0, -0.30, -2.55);  // plate
  // lights
  for (const sx of [-1, 1]) {
    add(new THREE.BoxGeometry(0.30, 0.16, 0.06), new THREE.MeshStandardMaterial({ color: 0xfff4d8, emissive: 0x554016, roughness: 0.3 }), sx * 0.60, -0.14, 2.47);
    add(new THREE.BoxGeometry(0.22, 0.16, 0.06), new THREE.MeshStandardMaterial({ color: 0x7d1512, emissive: 0x300403, roughness: 0.4 }), sx * 0.70, -0.16, -2.47);
  }
  // a cargo load in the bed, so it is a delivery truck and not an empty shell
  const load = new THREE.Mesh(new THREE.BoxGeometry(W * 1.7, 0.42, 1.5), new THREE.MeshStandardMaterial({ color: 0x6d5c3d, roughness: 0.98, flatShading: true }));
  load.position.set(0, 0.38, -1.36); load.castShadow = true;
  group.add(load);

  // cockpit: a closed cab, a shaped dash with readable dials, and a real wheel
  const trim = new THREE.MeshStandardMaterial({ color: 0x4e525a, roughness: 0.9, emissive: 0x0e0f12 });   // dash: the lightest of the three
  const trimDark = new THREE.MeshStandardMaterial({ color: 0x34383f, roughness: 0.92, emissive: 0x0a0b0d });  // console and binnacle: mid
  const chrome = new THREE.MeshStandardMaterial({ color: 0x9aa0a8, roughness: 0.35, metalness: 0.8 });

  // --- the shell: headliner, header over the screen, A-pillars. the eye has to be enclosed.
  add(new THREE.BoxGeometry(W * 2 - 0.10, 0.03, 1.46), new THREE.MeshStandardMaterial({ color: 0x54585f, roughness: 0.95 }), 0, 1.045, 0.55);
  add(new THREE.BoxGeometry(W * 2 - 0.10, 0.18, 0.07), trim, 0, 1.00, 1.25);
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
    tx.wrapS = THREE.RepeatWrapping; tx.repeat.x = -1; tx.offset.x = 1;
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
    needles[0].rotation.z = (135 - 270 * f1) * Math.PI / 180;
    needles[1].rotation.z = (135 - 270 * f2) * Math.PI / 180;
  }
  function afterStep() {}
  return { group, body, update, afterStep, updateGauges, state, tune: TUNE, setOutfit };
}
