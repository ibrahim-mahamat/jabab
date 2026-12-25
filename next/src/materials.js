// real materials. every major surface takes an albedo, a normal and a roughness map from a CC0
// set (Poly Haven), not a flat colour with a tiled canvas under it. that is the difference
// between a surface and cardboard.
import * as THREE from 'three';

const loader = new THREE.TextureLoader();

function tex(file, { srgb = false, repeat = 1, aniso = 4 } = {}) {
  const t = loader.load(`tex/${file}`);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.repeat.set(repeat, repeat);
  t.anisotropy = aniso;
  return t;
}

export const MATS = {};

// one set per surface: [albedo, normal, roughness]
export function loadMaterials() {
  MATS.sand = {
    map: tex('aerial_sand_alb.jpg', { srgb: true, aniso: 8 }),
    normalMap: tex('aerial_sand_nrm.jpg', { aniso: 8 }),
    roughnessMap: tex('aerial_sand_rgh.jpg', { aniso: 8 }),
  };
  MATS.gravel = {
    map: tex('gravel_alb.jpg', { srgb: true }),
    normalMap: tex('gravel_nrm.jpg'),
    roughnessMap: tex('gravel_rgh.jpg'),
  };
  MATS.asphalt = {
    map: tex('asphalt_03_alb.jpg', { srgb: true, aniso: 8 }),
    normalMap: tex('asphalt_03_nrm.jpg', { aniso: 8 }),
    roughnessMap: tex('asphalt_03_rgh.jpg', { aniso: 8 }),
  };
  MATS.mud = {
    map: tex('clay_plaster_alb.jpg', { srgb: true }),
    normalMap: tex('clay_plaster_nrm.jpg'),
    roughnessMap: tex('clay_plaster_rgh.jpg'),
  };
  MATS.metal = {
    map: tex('corrugated_iron_alb.jpg', { srgb: true }),
    normalMap: tex('corrugated_iron_nrm.jpg'),
    roughnessMap: tex('corrugated_iron_rgh.jpg'),
  };
  return MATS;
}

// the maps use the geometry's own uv, so a set that tiles at a different world size needs its
// own cloned textures (three shares uv per material, not per map).
export function tiled(set, repeat) {
  const out = {};
  for (const [k, t] of Object.entries(set)) {
    const c = t.clone();
    c.needsUpdate = true;
    c.wrapS = c.wrapT = THREE.RepeatWrapping;
    c.repeat.set(repeat, repeat);
    out[k] = c;
  }
  return out;
}
