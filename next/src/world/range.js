// the far range: the skyline beyond the driveable ground. scenery only, nothing collides with
// it and it never touches the height field the truck drives on. its inner rows sit just under
// the real terrain and follow the same surface, so the join is continuous; from about 2.1 km it
// rises into dunes and rock, with the north the tall end, per his rule that the north is desert
// and mountains and the south is a low plain.
import * as THREE from 'three';
import { vnoise, fbm, smoothstep } from './noise.js';
import { heightAt } from './terrain.js';
import { groundColor } from './terrain.js';

function ridged2(x, z, s) {
  const n = vnoise(x + s * 13.7, z - s * 7.3);
  return 1 - Math.abs(n * 2 - 1);
}

export function buildRange() {
  const ROWS = 40, COLS = 480;
  const R0 = 10400, R1 = 15000;   // entirely outside the ground: the ring must never pass through the map
  const radius = (i) => R0 + (R1 - R0) * Math.pow(i / (ROWS - 1), 2.0);

  const pos = new Float32Array(ROWS * (COLS + 1) * 3);
  const col = new Float32Array(ROWS * (COLS + 1) * 3);
  const idx = [];
  const rock = new THREE.Color(0.400, 0.372, 0.330);
  const rockDark = new THREE.Color(0.232, 0.214, 0.192);
  const HAZE = new THREE.Color(0xcfc0a4);   // darker than the sky it sits under
  const c = new THREE.Color();

  for (let i = 0; i < ROWS; i++) {
    const r = radius(i);
    for (let j = 0; j <= COLS; j++) {
      const a = (j / COLS) * Math.PI * 2;
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      const k = i * (COLS + 1) + j;
      // the foot: the real ground, two metres under, so the range never pokes through terrain
      // the apron takes the ground's own height at the edge of the terrain, not the height under
      // the ring: past the ground mesh heightAt is undefined and the foot dropped below the
      // horizon, which opened a strip of sky between the plain and the hills.
      const rr = Math.min(r, 7000);
      // the foot sits at the ground's own height at the edge of the height field and is never
      // lifted: the ring is now far outside the map, so a foot at ground height is hidden behind
      // the ground's silhouette and the ridge above it reads as a continuous skyline.
      const foot = heightAt(Math.cos(a) * rr, Math.sin(a) * rr) - 0.6;
      const northness = smoothstep(-0.35, 0.80, Math.sin(a));
      const amp = 30 + northness * 360 + 70 * vnoise(a * 2.1, 7.1);
      // ridges in world space, three scales, so the range has real crags and not one repeated
      // ring of soft bumps
      let n = 0.50 * ridged2(x * 0.00055, z * 0.00055, 2.2);
      n += 0.28 * ridged2(x * 0.0016, z * 0.0016, 5.5);
      n += 0.26 * ridged2(x * 0.0042, z * 0.0042, 9.1);
      n += 0.11 * ridged2(x * 0.0110, z * 0.0110, 3.7);
      n += 0.08 * fbm(x * 0.011, z * 0.011, 2);
      const rise = smoothstep(4300, 5600, r);   // the hills start beyond anything the truck can reach: at 2100 m the ring began inside the drivable world, and from there it was a wall across the sky
      const peak = foot + rise * amp * (0.22 + 1.15 * n);
      // the skirt: the ring's bottom row sits 420 m under the foot, so its lower edge is hidden
      // behind the ground's own silhouette and no strip of sky can show beneath the hills
      const base = foot - 420;
      const h = base + (peak - base) * rise;
      pos[k * 3] = x; pos[k * 3 + 1] = h; pos[k * 3 + 2] = z;

      // albedo: warm dust-stone, varied by the same noise so it is not one tone, and matched to
      // the ground's own colour at the foot
      const t = 0.45 + 0.55 * (0.5 + 0.5 * fbm(x * 0.0035, z * 0.0035, 2));
      c.copy(rockDark).lerp(rock, Math.min(1, t));
      const cap = smoothstep(90, 380, h - foot);
      c.lerp(new THREE.Color(0.505, 0.478, 0.430), cap * 0.26);
      const footCol = groundColor(x, z);
      c.lerp(footCol, 1 - smoothstep(2050, 2900, r));   // the apron stays the plain's own colour until the hills actually rise, so no pale strip sits between them
      // distance takes contrast away and takes the value down: distant hills are darker than the
      // haze they sit in, never lighter. the last version lerped them up to the haze and made a
      // pale band.
      const far = smoothstep(2400, 7000, r);
      c.lerp(HAZE, far * 0.55);
      c.multiplyScalar((1 - 0.30 * far) * 0.60);   // hills sit BELOW the plain in value, not above
      // and the join at the foot is broken by the same haze, so there is no horizontal edge
      c.lerp(HAZE, (1 - smoothstep(2080, 2600, r)) * 0.46);
      col[k * 3] = c.r; col[k * 3 + 1] = c.g; col[k * 3 + 2] = c.b;
    }
  }
  for (let i = 0; i < ROWS - 1; i++) {
    for (let j = 0; j < COLS; j++) {
      const a = i * (COLS + 1) + j, b = a + 1, d = a + COLS + 1, e = d + 1;
      idx.push(a, d, b, b, d, e);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  g.computeBoundingSphere();
  const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.98, metalness: 0.0, flatShading: false, fog: true,
  }));
  mesh.frustumCulled = false;
  return mesh;
}
