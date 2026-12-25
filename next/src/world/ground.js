// the ground, with no road in it yet. this is the shape of Chad: dunes and gravel swells in
// the north, a flatter dusty middle, and a low green plain in the south.
import { fbm, smoothstep, vnoise } from './noise.js';

export const WORLD = 14000;         // metres across: the plain has to reach the hills at 7000 m, or a strip of sky shows between them
export const HALF = WORLD / 2;
export const GRID = 640;            // height field resolution, ~22 m cells at the 14 km span

export function baseHeight(x, z) {
  let h = 0;
  // broad swells
  h += (fbm(x * 0.00042 + 11.3, z * 0.00042 + 4.7, 4) - 0.5) * 34;
  h += (fbm(x * 0.0019 + 3.1, z * 0.0019 + 8.9, 3) - 0.5) * 5.2;
  // mid-scale swells, a few hundred metres across: what stops the horizon reading as a ruler
  h += (fbm(x * 0.0026 + 17.1, z * 0.0026 - 6.4, 3) - 0.5) * 16;
  h += (fbm(x * 0.0009 - 4.2, z * 0.0009 + 12.8, 2) - 0.5) * 14;
  // dunes in the north: long ridges running across the track
  const north = smoothstep(300, 1500, z);
  const ridge = Math.sin(z * 0.0125 + fbm(x * 0.0012, z * 0.0012, 2) * 9.0);
  h += north * (ridge * 1.9 + 1.1);
  h += north * (fbm(x * 0.006, z * 0.006, 2) - 0.5) * 2.4;
  // shallow wadis: the drainage lines that cross the plain and carry the dark soil with them
  {
    const wr = Math.abs(vnoise(x * 0.00085 + 21.3, z * 0.00085 - 4.4) - 0.5);
    h -= (1 - smoothstep(0.0, 0.045, wr)) * 0.9;
  }
  // the south is a low plain: flatten it out
  const south = smoothstep(-400, -1700, z);
  h *= 1 - 0.62 * south;
  h += south * (fbm(x * 0.003, z * 0.003, 2) - 0.5) * 1.6;
  return h;
}

// latitude: 0 in the far north, 1 in the far south. one function, used by ground colour,
// vegetation density and town style, so nothing drifts out of step.
export function latitude(z) {
  return smoothstep(1500, -1900, z);
}
export { vnoise };
