// traffic: pickups and minibuses moving along the road. kinematic bodies, so the truck can hit
// them and they hold their line. he named "no cars" as one of the things missing.
import * as THREE from 'three';
import { roadPoints, ROAD_HALF } from './road.js?v=20261225n';
import { heightAt } from './terrain.js';
import { rng } from './noise.js';

const PAINT = [0xd8d5cc, 0x8f9aa3, 0xa8452f, 0x3d5a76, 0xc8b48a, 0x5d6b4a, 0xe0dcd2];

export function buildTraffic(RAPIER, world, count = 14, seed = 3131) {
  const rand = rng(seed);
  const group = new THREE.Group();
  group.name = 'traffic';
  const cars = [];

  const bodyGeo = new THREE.BoxGeometry(1.8, 1.0, 4.3);
  const cabGeo = new THREE.BoxGeometry(1.7, 0.85, 1.9);
  const glassMat = new THREE.MeshStandardMaterial({ color: 0x1b2530, roughness: 0.15, metalness: 0.5 });
  const tyreMat = new THREE.MeshStandardMaterial({ color: 0x111214, roughness: 0.95 });

  for (let i = 0; i < count; i++) {
    const paint = new THREE.MeshStandardMaterial({ color: PAINT[(rand() * PAINT.length) | 0], roughness: 0.55, metalness: 0.2 });
    const g = new THREE.Group();
    const body = new THREE.Mesh(bodyGeo, paint); body.position.y = 0.62; body.castShadow = true;
    const cab = new THREE.Mesh(cabGeo, paint); cab.position.set(0, 1.35, 0.35); cab.castShadow = true;
    const glass = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.55, 1.6), glassMat); glass.position.set(0, 1.45, 0.4);
    g.add(body, cab, glass);
    for (const sx of [-1, 1]) for (const sz of [-1.35, 1.35]) {
      const w = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.36, 0.22, 10).rotateZ(Math.PI / 2), tyreMat);
      w.position.set(sx * 0.82, 0.36, sz);
      g.add(w);
    }
    group.add(g);

    // half of them come toward the driver, on their own side of the road
    const dir = rand() < 0.5 ? 1 : -1;
    const t = rand();
    const speed = (11 + rand() * 9) * dir;
    const lane = dir > 0 ? ROAD_HALF * 0.5 : -ROAD_HALF * 0.5;
    const rb = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased());
    world.createCollider(RAPIER.ColliderDesc.cuboid(0.9, 0.7, 2.15), rb);
    cars.push({ g, t, speed, lane, rb });
  }

  function place(car) {
    const n = roadPoints.length - 1;
    const f = car.t * n;
    const i = Math.min(n - 1, Math.max(1, Math.floor(f)));
    const a = roadPoints[i], b = roadPoints[i + 1];
    const dx = b.x - a.x, dz = b.z - a.z, len = Math.hypot(dx, dz) || 1;
    const nx = -dz / len, nz = dx / len;
    const x = a.x + nx * car.lane, z = a.z + nz * car.lane;
    const y = heightAt(x, z);
    const heading = Math.atan2(dx, dz) + (car.speed < 0 ? Math.PI : 0);
    car.g.position.set(x, y, z);
    car.g.rotation.y = heading;
    car.rb.setNextKinematicTranslation({ x, y: y + 0.7, z });
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, heading, 0));
    car.rb.setNextKinematicRotation({ x: q.x, y: q.y, z: q.z, w: q.w });
  }
  cars.forEach(place);

  function update(dt) {
    for (const car of cars) {
      car.t += (car.speed * dt) / 4120;
      if (car.t > 0.999) car.t = 0.001;
      if (car.t < 0.001) car.t = 0.999;
      place(car);
    }
  }
  return { group, update, cars };
}
