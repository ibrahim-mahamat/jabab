// one road, north to south, sampled once. everything else (the corridor, the town, the
// props, the camera) reads from these samples, so there is exactly one definition of where
// the road is.
import { baseHeight, HALF } from './ground.js';
import { clamp } from './noise.js';

const STEP = 8;                       // metres between samples
const Z0 = HALF - 1150, Z1 = -HALF + 1150;   // the road stops well short of the rim dunes
const N = Math.floor((Z0 - Z1) / STEP);

export const ROAD_HALF = 2.95;        // tarmac half width, 5.9 m surface

function centreX(z) {
  return 260 * Math.sin(z * 0.0011) + 90 * Math.sin(z * 0.0037 + 1.2);
}

export const roadPoints = (() => {
  const pts = [];
  for (let i = 0; i <= N; i++) {
    const z = Z0 - i * STEP;
    pts.push({ x: centreX(z), z, y: 0, t: i / N });
  }
  // elevation from the bare ground, then smoothed so the road is a road and not a profile
  // of every dune it crosses
  const raw = pts.map(p => baseHeight(p.x, p.z));
  const K = 26;
  for (let i = 0; i < pts.length; i++) {
    let s = 0, n = 0;
    for (let k = -K; k <= K; k++) {
      const j = clamp(i + k, 0, pts.length - 1);
      s += raw[j]; n++;
    }
    pts[i].y = s / n;
  }
  return pts;
})();

// the branches: loops that leave the trunk, run out across the plain on one side and rejoin it
// further south, so towns can sit off the main line - one on each side, so the network reads as
// left and right rather than one town hanging off a single loop.
function makeLoop(t0, t1, side, bulgeM) {
  const i0 = Math.round(t0 * (roadPoints.length - 1));
  const i1 = Math.round(t1 * (roadPoints.length - 1));
  const out = [];
  const n = i1 - i0;
  for (let k = 0; k <= n; k++) {
    const u = k / n;
    const a = roadPoints[i0 + k], b = roadPoints[Math.min(i0 + k + 1, roadPoints.length - 1)];
    const dx = b.x - a.x, dz = b.z - a.z;
    const len = Math.hypot(dx, dz) || 1;
    const nx = -dz / len, nz = dx / len;
    const bulge = side * bulgeM * Math.sin(Math.PI * u);
    out.push({ x: a.x + nx * bulge, z: a.z + nz * bulge, y: 0, t: u });
  }
  const raw = out.map(p => baseHeight(p.x, p.z));
  const K = 20;
  for (let i = 0; i < out.length; i++) {
    let sum = 0, cnt = 0;
    for (let k = -K; k <= K; k++) { const j = clamp(i + k, 0, out.length - 1); sum += raw[j]; cnt++; }
    out[i].y = sum / cnt;
  }
  return out;
}

export const branchPoints = makeLoop(0.20, 0.32, 1, 620);   // east of the trunk
export const branchPoints2 = makeLoop(0.44, 0.56, -1, 620);  // west of the trunk

export const roads = [roadPoints, branchPoints, branchPoints2];

// bucket index so distance queries are O(1) instead of a scan of 1000 points
const CELL = 48;
const buckets = new Map();
const key = (cx, cz) => cx * 100003 + cz;
for (const line of roads) for (const p of line) {
  const cx = Math.floor(p.x / CELL), cz = Math.floor(p.z / CELL);
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
    const k = key(cx + a, cz + b);
    let arr = buckets.get(k);
    if (!arr) buckets.set(k, arr = []);
    arr.push(p);
  }
}

export function nearestRoad(x, z) {
  const k = key(Math.floor(x / CELL), Math.floor(z / CELL));
  const arr = buckets.get(k);
  let best = null, bd = Infinity;
  if (arr) {
    for (const p of arr) {
      const dx = p.x - x, dz = p.z - z, d2 = dx * dx + dz * dz;
      if (d2 < bd) { bd = d2; best = p; }
    }
  } else {
    // outside the index (far from the road): coarse scan, cheap because it is rare
    for (const line of roads) for (let i = 0; i < line.length; i += 4) {
      const p = line[i];
      const dx = p.x - x, dz = p.z - z, d2 = dx * dx + dz * dz;
      if (d2 < bd) { bd = d2; best = p; }
    }
  }
  return { d: Math.sqrt(bd), y: best.y, t: best.t, px: best.x, pz: best.z };
}

export function roadDistance(x, z) { return nearestRoad(x, z).d; }

export function roadAt(t) {
  const i = clamp(Math.round(t * (roadPoints.length - 1)), 0, roadPoints.length - 1);
  const a = roadPoints[i], b = roadPoints[Math.min(i + 4, roadPoints.length - 1)];
  return { x: a.x, z: a.z, y: a.y, heading: Math.atan2(b.x - a.x, b.z - a.z) };
}

// distance from the corridor edge, in metres, and the road height there. this is what keeps
// the corridor empty by construction: a prop is placed at a lateral offset drawn from
// [clearance, far], so it can never land in the lane, no rejection loop involved.
export function corridorClearance(x, z) {
  return nearestRoad(x, z).d - ROAD_HALF;
}
