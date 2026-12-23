import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

// A Toyota Hilux double-cab pickup, built from a side profile + panels.
// +z is forward, +y up, +x is the vehicle's left side.
export function buildHilux(paintColor = 0xece9e2) {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);

  const paint = new THREE.MeshPhysicalMaterial({
    color: paintColor, metalness: 0.35, roughness: 0.26,
    clearcoat: 1.0, clearcoatRoughness: 0.14, envMapIntensity: 1.05
  });
  paint.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWP;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvWP = (modelMatrix * vec4(transformed,1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vWP;
        float hsh(vec2 p){ return fract(sin(dot(p, vec2(41.3,289.1))) * 43758.5453); }
        float vnz(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
          return mix(mix(hsh(i),hsh(i+vec2(1,0)),f.x), mix(hsh(i+vec2(0,1)),hsh(i+vec2(1,1)),f.x), f.y); }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        float dirtBand = smoothstep(1.28, 0.55, vWP.y);
        float streak = vnz(vec2(vWP.x * 9.0, vWP.y * 1.4)) * 0.5 + vnz(vec2(vWP.z * 7.0, vWP.y * 2.0)) * 0.5;
        float dirt = clamp(dirtBand * (0.45 + streak * 0.85), 0.0, 1.0);
        vec3 mud = vec3(0.30, 0.25, 0.19);
        diffuseColor.rgb = mix(diffuseColor.rgb, mud, dirt * 0.55);
      `)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, 0.85, clamp(dirtBand * 0.9, 0.0, 1.0));
      `);
  };
  const plastic = new THREE.MeshStandardMaterial({ color: 0x1b1d20, roughness: 0.72, metalness: 0.2 });
  const rubber = new THREE.MeshStandardMaterial({ color: 0x111214, roughness: 0.97 });
  const chrome = new THREE.MeshStandardMaterial({ color: 0xc9ccd0, metalness: 1.0, roughness: 0.16 });
  const glass = new THREE.MeshPhysicalMaterial({
    color: 0x2a3a44, metalness: 0.35, roughness: 0.03, transparent: true, opacity: 0.5,
    envMapIntensity: 2.2, clearcoat: 1.0, side: THREE.DoubleSide
  });
  const cabinDark = new THREE.MeshStandardMaterial({ color: 0x191b1e, roughness: 0.9 });
  const lampMat = new THREE.MeshStandardMaterial({ color: 0xfff7e6, emissive: 0xffe9c4, emissiveIntensity: 0.2, roughness: 0.1, metalness: 0.2 });
  const redMat = new THREE.MeshStandardMaterial({ color: 0x8a1512, emissive: 0x4a0806, emissiveIntensity: 0.35, roughness: 0.35 });

  const add = (geo, mat, x, y, z, rx = 0, ry = 0, rz = 0) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.rotation.set(rx, ry, rz);
    m.castShadow = true; m.receiveShadow = true;
    body.add(m);
    return m;
  };

  const HW = 0.90;                 // half body width
  const ZF = 2.62, ZB = -2.62;     // front / rear extent
  const FLOOR = 0.60;

  // ---------- cab + bonnet (side profile, with the front wheel arch cut in)
  {
    const s = new THREE.Shape();
    s.moveTo(ZF, FLOOR);
    s.lineTo(ZF, 0.94);            // front face
    s.lineTo(2.55, 1.16);          // nose top
    s.lineTo(2.44, 1.235);         // bonnet leading edge
    s.lineTo(1.06, 1.275);         // bonnet line
    s.lineTo(1.00, 1.30);          // cowl
    s.lineTo(0.30, 1.845);         // windscreen top
    s.lineTo(-0.66, 1.875);        // roof
    s.lineTo(-0.78, 1.31);         // cab rear
    s.lineTo(-0.86, 1.24);
    s.lineTo(-0.86, FLOOR);
    s.lineTo(1.05, FLOOR);         // bottom, back to front
    s.absarc(1.55, FLOOR, 0.50, Math.PI, 0, true);  // front wheel arch
    s.lineTo(ZF, FLOOR);
    const geo = new THREE.ExtrudeGeometry(s, {
      depth: HW * 2, bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.03, bevelSegments: 2, steps: 1, curveSegments: 14
    });
    geo.rotateY(-Math.PI / 2);
    geo.translate(HW, 0, 0);
    geo.computeVertexNormals();
    const m = new THREE.Mesh(geo, paint);
    m.castShadow = true; m.receiveShadow = true;
    body.add(m);
  }

  // ---------- bed
  const bedZ0 = -0.90, bedZ1 = -2.60;
  add(new RoundedBoxGeometry(HW * 2 - 0.04, 0.34, Math.abs(bedZ1 - bedZ0), 2, 0.02), paint, 0, 0.79, (bedZ0 + bedZ1) / 2);
  add(new RoundedBoxGeometry(0.085, 0.40, Math.abs(bedZ1 - bedZ0) + 0.02, 2, 0.02), paint, HW - 0.045, 1.16, (bedZ0 + bedZ1) / 2);
  add(new RoundedBoxGeometry(0.085, 0.40, Math.abs(bedZ1 - bedZ0) + 0.02, 2, 0.02), paint, -HW + 0.045, 1.16, (bedZ0 + bedZ1) / 2);
  add(new RoundedBoxGeometry(HW * 2, 0.40, 0.085, 2, 0.02), paint, 0, 1.16, bedZ1);
  add(new RoundedBoxGeometry(HW * 2, 0.40, 0.085, 2, 0.02), paint, 0, 1.18, bedZ0);
  // rail caps
  add(new THREE.BoxGeometry(0.10, 0.05, Math.abs(bedZ1 - bedZ0)), plastic, HW - 0.045, 1.375, (bedZ0 + bedZ1) / 2);
  add(new THREE.BoxGeometry(0.10, 0.05, Math.abs(bedZ1 - bedZ0)), plastic, -HW + 0.045, 1.375, (bedZ0 + bedZ1) / 2);
  add(new THREE.BoxGeometry(HW * 2, 0.05, 0.10), plastic, 0, 1.375, bedZ1);
  add(new THREE.BoxGeometry(HW * 2, 0.05, 0.10), plastic, 0, 1.385, bedZ0);
  // tailgate skin detail + handle
  add(new THREE.BoxGeometry(HW * 2 - 0.26, 0.30, 0.018), paint, 0, 1.13, bedZ1 - 0.052);
  add(new THREE.BoxGeometry(HW * 2 - 0.30, 0.018, 0.012), plastic, 0, 0.985, bedZ1 - 0.062);
  add(new THREE.BoxGeometry(HW * 2 - 0.30, 0.018, 0.012), plastic, 0, 1.275, bedZ1 - 0.062);
  add(new THREE.BoxGeometry(0.34, 0.035, 0.03), chrome, 0, 1.235, bedZ1 - 0.07);
  add(new THREE.BoxGeometry(0.40, 0.15, 0.02), new THREE.MeshStandardMaterial({ color: 0xe8e4d8, roughness: 0.6 }), 0, 0.86, bedZ1 - 0.062);
  add(new THREE.BoxGeometry(0.42, 0.17, 0.012), plastic, 0, 0.86, bedZ1 - 0.056);

  // ---------- glass
  {
    // windscreen: follows the profile rake
    const a = new THREE.Vector2(1.00, 1.30), b = new THREE.Vector2(0.30, 1.845);
    const mid = a.clone().add(b).multiplyScalar(0.5);
    const len = a.distanceTo(b);
    const ang = Math.atan2(b.y - a.y, b.x - a.x);   // in z,y
    add(new THREE.BoxGeometry(HW * 2 - 0.26, len * 0.94, 0.035), glass, 0, mid.y, mid.x, -(ang - Math.PI / 2));
    // rear window
    add(new THREE.BoxGeometry(HW * 2 - 0.34, 0.40, 0.03), glass, 0, 1.60, -0.795, 0.10);
    // side glass: front + rear door, inset
    for (const sx of [1, -1]) {
      add(new THREE.BoxGeometry(0.028, 0.40, 0.72), glass, sx * (HW - 0.015), 1.60, 0.52);
      add(new THREE.BoxGeometry(0.028, 0.38, 0.62), glass, sx * (HW - 0.015), 1.59, -0.22);
      // B pillar + frames
      add(new THREE.BoxGeometry(0.05, 0.52, 0.055), plastic, sx * (HW - 0.005), 1.58, 0.14);
      add(new THREE.BoxGeometry(0.05, 0.52, 0.05), plastic, sx * (HW - 0.005), 1.58, -0.56);
      add(new THREE.BoxGeometry(0.05, 0.52, 0.05), plastic, sx * (HW - 0.005), 1.58, 0.90);
      // belt line
      add(new THREE.BoxGeometry(0.03, 0.035, 1.5), plastic, sx * (HW + 0.004), 1.385, 0.16);
      // door seams + handles
      add(new THREE.BoxGeometry(0.012, 0.56, 0.012), plastic, sx * (HW + 0.006), 1.02, 0.16);
      add(new THREE.BoxGeometry(0.045, 0.05, 0.19), chrome, sx * (HW + 0.02), 1.19, 0.55);
      add(new THREE.BoxGeometry(0.045, 0.05, 0.19), chrome, sx * (HW + 0.02), 1.19, -0.26);
    }
  }

  // ---------- arches / flares
  for (const zz of [1.55]) {
    for (const sx of [1, -1]) {
      const arch = new THREE.Mesh(new THREE.TorusGeometry(0.545, 0.05, 6, 16, Math.PI), plastic);
      arch.position.set(sx * (HW + 0.005), FLOOR, zz);
      arch.rotation.y = Math.PI / 2;
      arch.castShadow = true;
      body.add(arch);
    }
  }
  for (const zz of [-1.60]) {
    for (const sx of [1, -1]) {
      const arch = new THREE.Mesh(new THREE.TorusGeometry(0.56, 0.05, 6, 16, Math.PI), plastic);
      arch.position.set(sx * (HW + 0.005), 0.70, zz);
      arch.rotation.y = Math.PI / 2;
      arch.castShadow = true;
      body.add(arch);
    }
  }
  // side steps
  for (const sx of [1, -1]) add(new RoundedBoxGeometry(0.11, 0.06, 1.75, 2, 0.02), plastic, sx * (HW + 0.03), 0.63, -0.10);

  // roof cap (narrower, reads as the greenhouse taper)
  add(new RoundedBoxGeometry(HW * 2 - 0.20, 0.06, 0.96, 2, 0.03), paint, 0, 1.855, -0.18);
  // A-pillars
  for (const sx of [1, -1]) add(new THREE.BoxGeometry(0.07, 0.62, 0.09), paint, sx * (HW - 0.09), 1.55, 0.93, -0.70);

  // bonnet crease
  add(new THREE.BoxGeometry(HW * 2 - 0.30, 0.012, 1.30), paint, 0, 1.278, 1.72);
  // wipers
  for (const sx of [1, -1]) add(new THREE.BoxGeometry(0.46, 0.014, 0.02), plastic, sx * 0.30, 1.325, 0.94, 0, 0, 0.12);

  // ---------- front end
  add(new RoundedBoxGeometry(HW * 2 + 0.02, 0.22, 0.20, 2, 0.05), plastic, 0, 0.66, ZF + 0.09);
  add(new THREE.BoxGeometry(1.40, 0.28, 0.06), plastic, 0, 1.03, ZF + 0.005);
  add(new THREE.BoxGeometry(1.40, 0.05, 0.075), chrome, 0, 1.11, ZF + 0.015);
  add(new THREE.BoxGeometry(1.40, 0.05, 0.075), chrome, 0, 1.02, ZF + 0.015);
  add(new THREE.BoxGeometry(1.40, 0.05, 0.075), chrome, 0, 0.93, ZF + 0.015);
  for (const sx of [1, -1]) {
    add(new THREE.BoxGeometry(0.34, 0.14, 0.07), lampMat, sx * 0.60, 1.06, ZF + 0.03);
    add(new THREE.BoxGeometry(0.11, 0.09, 0.06), redMat, sx * 0.79, 0.84, ZF + 0.05);
  }
  // rear bumper + lights
  add(new RoundedBoxGeometry(HW * 2 + 0.04, 0.13, 0.15, 2, 0.04), chrome, 0, 0.70, ZB - 0.07);
  add(new RoundedBoxGeometry(HW * 2 - 0.10, 0.10, 0.10, 2, 0.03), plastic, 0, 0.62, ZB - 0.05);
  add(new THREE.CylinderGeometry(0.035, 0.035, 0.12, 8), chrome, 0, 0.60, ZB - 0.16, Math.PI / 2);
  for (const sx of [1, -1]) {
    add(new THREE.BoxGeometry(0.15, 0.30, 0.02), plastic, sx * 0.77, 1.10, ZB - 0.048);
    add(new THREE.BoxGeometry(0.15, 0.24, 0.03), redMat, sx * 0.77, 1.13, ZB - 0.058);
    add(new THREE.BoxGeometry(0.13, 0.075, 0.03), new THREE.MeshStandardMaterial({ color: 0xd8d2c2, roughness: 0.3, metalness: 0.2 }), sx * 0.77, 1.01, ZB - 0.055);
  }
  // mirrors
  for (const sx of [1, -1]) {
    add(new THREE.BoxGeometry(0.07, 0.06, 0.08), plastic, sx * (HW + 0.06), 1.40, 0.88);
    add(new RoundedBoxGeometry(0.09, 0.17, 0.12, 2, 0.03), plastic, sx * (HW + 0.11), 1.42, 0.88);
  }
  // snorkel on the right A pillar
  add(new THREE.CylinderGeometry(0.048, 0.048, 0.70, 8), plastic, HW - 0.05, 1.44, 0.92, 0.06, 0, 0.02);
  add(new THREE.BoxGeometry(0.12, 0.08, 0.15), plastic, HW - 0.02, 1.80, 0.86);
  // mud flaps
  for (const sx of [1, -1]) add(new THREE.BoxGeometry(0.26, 0.30, 0.015), plastic, sx * 0.74, 0.40, -2.02);

  // ---------- cargo in the bed
  const sackA = new THREE.MeshStandardMaterial({ color: 0x9c8657, roughness: 0.98 });
  const sackB = new THREE.MeshStandardMaterial({ color: 0x6d7a4a, roughness: 0.98 });
  const canMat = new THREE.MeshStandardMaterial({ color: 0x2d4628, roughness: 0.5, metalness: 0.5 });
  add(new RoundedBoxGeometry(0.72, 0.40, 0.50, 3, 0.12), sackA, -0.38, 1.20, -1.32, 0, 0.14);
  add(new RoundedBoxGeometry(0.70, 0.38, 0.48, 3, 0.12), sackB, 0.38, 1.19, -1.36, 0, -0.2);
  add(new RoundedBoxGeometry(0.64, 0.36, 0.46, 3, 0.12), sackB, -0.30, 1.18, -1.92, 0, 0.28);
  add(new RoundedBoxGeometry(0.62, 0.36, 0.46, 3, 0.12), sackA, 0.40, 1.18, -1.98, 0, -0.1);
  add(new RoundedBoxGeometry(0.66, 0.34, 0.48, 3, 0.12), sackB, -0.18, 1.50, -1.60, 0, 0.35);
  add(new RoundedBoxGeometry(0.56, 0.30, 0.42, 3, 0.12), sackA, 0.34, 1.52, -1.52, 0, -0.3);
  add(new THREE.BoxGeometry(0.17, 0.44, 0.30), canMat, 0.60, 1.40, -2.30);
  add(new THREE.BoxGeometry(0.17, 0.44, 0.30), canMat, 0.36, 1.40, -2.30);
  const rope = new THREE.MeshStandardMaterial({ color: 0x8a7a5c, roughness: 0.9 });
  add(new THREE.BoxGeometry(0.035, 0.035, 1.10), rope, -0.10, 1.66, -1.62, 0.1, 0, 0);
  add(new THREE.BoxGeometry(0.035, 0.035, 1.10), rope, 0.42, 1.60, -1.62, 0.1, 0, 0);

  // ---------- cabin interior + driver
  {
    add(new THREE.BoxGeometry(HW*2-0.14, 0.10, 1.5), cabinDark, 0, 1.30, 0.15);            // dash top
    add(new THREE.BoxGeometry(HW*2-0.16, 0.22, 0.42), cabinDark, 0, 1.16, 0.72);           // dash face
    add(new THREE.BoxGeometry(0.46, 0.14, 0.44), cabinDark, 0.42, 1.24, 0.22, -0.35);      // seat base L
    add(new THREE.BoxGeometry(0.46, 0.14, 0.44), cabinDark, -0.42, 1.24, 0.22, -0.35);
    add(new THREE.BoxGeometry(0.44, 0.52, 0.14), cabinDark, 0.42, 1.50, -0.02, 0.12);      // seat backs
    add(new THREE.BoxGeometry(0.44, 0.52, 0.14), cabinDark, -0.42, 1.50, -0.02, 0.12);
    add(new THREE.BoxGeometry(0.44, 0.14, 0.40), cabinDark, 0.42, 1.26, -0.66, -0.3);      // rear bench
    add(new THREE.BoxGeometry(0.42, 0.48, 0.13), cabinDark, 0.42, 1.50, -0.86, 0.1);
    const wheelRim = new THREE.Mesh(new THREE.TorusGeometry(0.15, 0.022, 6, 16), cabinDark);
    wheelRim.position.set(0.42, 1.42, 0.50); wheelRim.rotation.x = 0.42; body.add(wheelRim);
    const skin = new THREE.MeshStandardMaterial({ color: 0x53382a, roughness: 0.82 });
    const cloth = new THREE.MeshStandardMaterial({ color: 0xf2efe6, roughness: 0.88 });
    const cloth2 = new THREE.MeshStandardMaterial({ color: 0xe6e1d4, roughness: 0.9 });
    const emb = new THREE.MeshStandardMaterial({ color: 0xb08c5a, roughness: 0.55, metalness: 0.35 });
    const driver = new THREE.Group();
    const torso = new THREE.Mesh(new RoundedBoxGeometry(0.36, 0.40, 0.24, 3, 0.07), cloth);
    torso.position.set(0, 0.20, 0); driver.add(torso);
    for (let k = 0; k < 4; k++) {
      const d = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.055, 0.012), emb);
      d.position.set(0, 0.34 - k * 0.075, 0.125); d.rotation.z = Math.PI / 4; driver.add(d);
    }
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.115, 0.125, 0.07, 12), cloth2);
    collar.position.set(0, 0.40, 0); driver.add(collar);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.105, 16, 12), skin);
    head.position.set(0, 0.50, 0.01); driver.add(head);
    for (let k = 0; k < 4; k++) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.108 + k * 0.006, 0.030, 8, 20), k % 2 ? cloth2 : cloth);
      ring.position.set(0, 0.545 + k * 0.036, 0);
      ring.rotation.set(Math.PI / 2 + (k - 1.5) * 0.10, 0.12 * k, 0);
      driver.add(ring);
    }
    const crown = new THREE.Mesh(new THREE.SphereGeometry(0.115, 16, 10, 0, 6.283, 0, 1.1), cloth);
    crown.position.set(0, 0.585, 0); driver.add(crown);
    const veil = new THREE.Mesh(new RoundedBoxGeometry(0.30, 0.26, 0.20, 3, 0.06), cloth2);
    veil.position.set(0, 0.36, -0.02); driver.add(veil);
    driver.position.set(0.42, 1.30, 0.16);
    driver.rotation.y = Math.PI;
    body.add(driver);
  }

  // ---------- wheels
  const treadCv = document.createElement('canvas'); treadCv.width = 128; treadCv.height = 32;
  {
    const g = treadCv.getContext('2d');
    g.fillStyle = '#15171a'; g.fillRect(0, 0, 128, 32);
    for (let i = 0; i < 32; i++) {
      g.fillStyle = i % 2 ? '#0b0c0e' : '#22252a';
      g.fillRect(i * 4, 0, 2, 32);
    }
  }
  const treadTex = new THREE.CanvasTexture(treadCv);
  treadTex.wrapS = treadTex.wrapT = THREE.RepeatWrapping;
  treadTex.repeat.set(9, 1);
  treadTex.colorSpace = THREE.SRGBColorSpace;
  const tyreMat = new THREE.MeshStandardMaterial({ color: 0xffffff, map: treadTex, roughness: 0.95 });
  const tyreGeo = new THREE.CylinderGeometry(0.385, 0.385, 0.262, 30, 1, false);
  const rimGeo = new THREE.CylinderGeometry(0.228, 0.228, 0.276, 22);
  const hubGeo = new THREE.CylinderGeometry(0.07, 0.07, 0.29, 12);
  const spokeGeo = new THREE.BoxGeometry(0.026, 0.375, 0.05);
  const wheels = [];
  for (const zz of [1.55, -1.60]) {
    for (const sx of [1, -1]) {
      const w = new THREE.Group();
      const tyre = new THREE.Mesh(tyreGeo, tyreMat);
      tyre.rotation.z = Math.PI / 2;
      w.add(tyre);
      const wall = new THREE.Mesh(new THREE.TorusGeometry(0.315, 0.072, 8, 26), rubber);
      wall.rotation.y = Math.PI / 2;
      wall.position.x = sx * 0.118;
      w.add(wall);
      const rim = new THREE.Mesh(rimGeo, chrome);
      rim.rotation.z = Math.PI / 2;
      w.add(rim);
      for (let k = 0; k < 6; k++) {
        const sp = new THREE.Mesh(spokeGeo, chrome);
        sp.rotation.x = (k / 6) * Math.PI;
        sp.position.x = sx * 0.135;
        w.add(sp);
      }
      const hub = new THREE.Mesh(hubGeo, chrome);
      hub.rotation.z = Math.PI / 2;
      w.add(hub);
      w.position.set(sx * (HW - 0.03), 0.385, zz);
      w.traverse(o => { if (o.isMesh) { o.castShadow = true; } });
      body.add(w);
      wheels.push(w);
    }
  }

  root.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  return { root, body, wheels };
}

// ---------------------------------------------------------------- real model
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';

export async function loadHilux(url = './truck.glb', renderer = null, paintColor = 0xf0ede6) {
  const loader = new GLTFLoader();
  if (renderer) {
    const ktx = new KTX2Loader()
      .setTranscoderPath('https://cdn.jsdelivr.net/npm/three@0.160.0/examples/jsm/libs/basis/')
      .detectSupport(renderer);
    loader.setKTX2Loader(ktx);
  }
  const gltf = await loader.loadAsync(url);
  const root = new THREE.Group();
  const model = gltf.scene;
  model.traverse(o => {
    if (o.isMesh) {
      o.castShadow = true;
      o.receiveShadow = true;
      if (o.material) { o.material.envMapIntensity = 1.0; o.material.needsUpdate = true; }
    }
  });
  let box = new THREE.Box3().setFromObject(model);
  let size = new THREE.Vector3(); box.getSize(size);
  if (size.x > size.z) { model.rotation.y = Math.PI / 2; }
  box = new THREE.Box3().setFromObject(model);
  box.getSize(size);
  model.position.y -= box.min.y;
  const paintMats = [];
  model.traverse(o => {
    if (o.isMesh && o.material) {
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (/paint/i.test(m.name) && !/rim/i.test(m.name)) {
          m.color.setHex(paintColor);
          m.metalness = Math.min(0.5, m.metalness ?? 0.2);
          m.roughness = 0.34;
          m.clearcoat = 1.0;
          m.clearcoatRoughness = 0.16;
          m.envMapIntensity = 1.1;
          paintMats.push(m);
        }
      }
    }
  });
  for (const m of paintMats) {
    m.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vWP;')
        .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvWP = (modelMatrix * vec4(transformed,1.0)).xyz;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>
          varying vec3 vWP;
          float hsh(vec2 p){ return fract(sin(dot(p, vec2(41.3,289.1))) * 43758.5453); }
          float vnz(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
            return mix(mix(hsh(i),hsh(i+vec2(1,0)),f.x), mix(hsh(i+vec2(0,1)),hsh(i+vec2(1,1)),f.x), f.y); }`)
        .replace('#include <color_fragment>', `#include <color_fragment>
          float band = smoothstep(1.35, 0.55, vWP.y);
          float streak = vnz(vec2(vWP.x * 11.0, vWP.y * 1.6)) * 0.55 + vnz(vec2(vWP.z * 8.0, vWP.y * 2.4)) * 0.45;
          float dirt = clamp(band * (0.35 + streak * 1.0), 0.0, 1.0);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.33, 0.27, 0.20), dirt * 0.5);
        `);
    };
  }
  const cargo = new THREE.Group();
  const sackA = new THREE.MeshStandardMaterial({ color: 0xa08a5a, roughness: 0.97 });
  const sackB = new THREE.MeshStandardMaterial({ color: 0x6f7c4c, roughness: 0.97 });
  const canMat = new THREE.MeshStandardMaterial({ color: 0x2d4628, roughness: 0.55, metalness: 0.4 });
  const ropeMat = new THREE.MeshStandardMaterial({ color: 0x8a7a5c, roughness: 0.9 });
  const bedY = box.max.y * 0.60;
  const addCargo = (geo, mat, x, y, z, ry) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, bedY + y, z);
    m.rotation.y = ry || 0;
    m.castShadow = true; m.receiveShadow = true;
    cargo.add(m);
  };
  const bz = -box.max.z * 0.56;
  addCargo(new RoundedBoxGeometry(0.74, 0.42, 0.52, 3, 0.12), sackA, -0.38, 0.06, bz + 0.36, 0.14);
  addCargo(new RoundedBoxGeometry(0.72, 0.40, 0.50, 3, 0.12), sackB, 0.38, 0.05, bz + 0.30, -0.2);
  addCargo(new RoundedBoxGeometry(0.66, 0.38, 0.48, 3, 0.12), sackB, -0.30, 0.04, bz - 0.34, 0.28);
  addCargo(new RoundedBoxGeometry(0.64, 0.38, 0.48, 3, 0.12), sackA, 0.40, 0.04, bz - 0.40, -0.1);
  addCargo(new RoundedBoxGeometry(0.68, 0.36, 0.50, 3, 0.12), sackB, -0.16, 0.40, bz, 0.35);
  addCargo(new RoundedBoxGeometry(0.58, 0.32, 0.44, 3, 0.12), sackA, 0.34, 0.42, bz + 0.06, -0.3);
  addCargo(new THREE.BoxGeometry(0.17, 0.44, 0.30), canMat, 0.60, 0.26, bz - 0.72);
  addCargo(new THREE.BoxGeometry(0.17, 0.44, 0.30), canMat, 0.36, 0.26, bz - 0.72);
  addCargo(new THREE.BoxGeometry(0.035, 0.035, 1.05), ropeMat, -0.08, 0.58, bz);
  addCargo(new THREE.BoxGeometry(0.035, 0.035, 1.05), ropeMat, 0.42, 0.52, bz);
  root.add(cargo);
  const wheels = ['wheel_FL', 'wheel_FR', 'wheel_RL', 'wheel_RR']
    .map(n => model.getObjectByName(n)).filter(Boolean);
  root.add(model);
  return { root, model, body: model, wheels, box };
}
