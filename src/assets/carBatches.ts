// Instancing support for parked / NPC cars: flattens a vehicle model (the
// loaded .glb, or the procedural body when the file is missing) into four
// merged geometries — paint, glass, matte and shiny parts — so a whole lot of
// parked cars costs four draw calls per model. Paint takes per-instance color;
// the other parts bake their material colors into vertex colors. Parts that
// can't be seen from outside (cabin shells, calipers) are dropped and the
// wheels come from the same generator at its lighter tessellation. Bodies come
// from the decimated `<id>.lod.glb` when present (about a third of the full
// model's triangles).

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { MODEL_SPECS, type CarSpec, type ModelId } from '../levels/vehicles';
import { loadedModel } from './vehicleLoader';
import { buildProceduralCar } from './proceduralCar';

export interface CarBatch {
  /** Middle of the left mirror housing in car space (the right one is its mirror image). */
  mirror: THREE.Vector3 | null;
  spec: CarSpec;
  source: 'glb' | 'procedural';
  paint: THREE.BufferGeometry;
  glass: THREE.BufferGeometry;
  matte: THREE.BufferGeometry;
  shiny: THREE.BufferGeometry;
}

type Part = 'paint' | 'glass' | 'matte' | 'shiny';
const SHINY = new Set(['chrome', 'rim', 'mirror', 'lamp_housing']);
// lamp_glass is the clear cover over each lamp unit: merged into the tinted glass batch it would hide the lamps.
const SKIP = new Set(['brake', 'caliper', 'interior', 'headliner', 'gauge', 'screen', 'accent', 'lamp_glass']);
const WHEELS = /^(wheel|steer|brakes)_(FL|FR|RL|RR)$/;

function underNode(o: THREE.Object3D, test: (name: string) => boolean): boolean {
  for (let p: THREE.Object3D | null = o.parent; p; p = p.parent) if (test(p.name)) return true;
  return false;
}

function partOf(mat: THREE.Material): Part | null {
  if (SKIP.has(mat.name)) return null;
  if (mat.name === 'paint') return 'paint';
  if (mat.name.startsWith('glass') || (mat.transparent && mat.opacity < 0.9)) return 'glass';
  return SHINY.has(mat.name) ? 'shiny' : 'matte';
}

const cache = new Map<string, CarBatch>();

/** Middle of a side mirror housing, from the position of its camera (offsets as in carBuilder.ts). */
export function mirrorHousing(cam: THREE.Vector3): THREE.Vector3 {
  return new THREE.Vector3(cam.x + Math.sign(cam.x) * 0.088, cam.y, cam.z + 0.125);
}

export function carBatch(id: ModelId): CarBatch {
  const glb = loadedModel(id, true);
  const key = `${id}:${glb ? (glb === loadedModel(id) ? 'glb' : 'lod') : 'procedural'}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const spec = MODEL_SPECS[id];
  const root = glb ?? buildProceduralCar(spec);
  const lite = glb ? buildProceduralCar(spec) : root;
  root.updateMatrixWorld(true);
  lite.updateMatrixWorld(true);
  const lists: Record<Part, THREE.BufferGeometry[]> = { paint: [], glass: [], matte: [], shiny: [] };
  const collect = (mesh: THREE.Mesh) => {
    const mat = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial;
    const part = partOf(mat);
    if (!part) return;
    const g = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
    for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
    g.applyMatrix4(mesh.matrixWorld);
    if (part === 'matte' || part === 'shiny') {
      // Lamps read as lit-ish lenses: blend some emissive into the base color.
      const c = mat.color.clone();
      if (mat.emissive) c.add(mat.emissive.clone().multiplyScalar(Math.min(1, mat.emissiveIntensity) * 0.6));
      const n = g.getAttribute('position').count;
      const col = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) c.toArray(col, i * 3);
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    }
    lists[part].push(g);
  };
  // Seats, dash and steering wheel are invisible from outside at parking distances.
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh && !underNode(mesh, (n) => n === 'interior' || WHEELS.test(n))) collect(mesh);
  });
  lite.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh && underNode(mesh, (n) => WHEELS.test(n))) collect(mesh);
  });
  const merge = (l: THREE.BufferGeometry[]) => {
    const m = l.length ? mergeGeometries(l)! : new THREE.BufferGeometry();
    l.forEach((x) => x.dispose());
    return m;
  };
  const anchor = root.getObjectByName('cam_mirror_L') ?? lite.getObjectByName('cam_mirror_L');
  const batch: CarBatch = {
    mirror: anchor ? mirrorHousing(anchor.getWorldPosition(new THREE.Vector3())) : null,
    spec,
    source: glb ? 'glb' : 'procedural',
    paint: merge(lists.paint),
    glass: merge(lists.glass),
    matte: merge(lists.matte),
    shiny: merge(lists.shiny),
  };
  lite.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    m.geometry.dispose();
    for (const mat of ([] as THREE.Material[]).concat(m.material)) {
      (mat as THREE.MeshStandardMaterial).map?.dispose();
      mat.dispose();
    }
  });
  cache.set(key, batch);
  return batch;
}

/** Materials shared by every parked-car batch (created per environment, disposed with it). */
export function batchMaterials() {
  return {
    paint: new THREE.MeshPhysicalMaterial({ color: 0xffffff, metalness: 0.45, roughness: 0.38, clearcoat: 1, clearcoatRoughness: 0.08 }),
    glass: new THREE.MeshPhysicalMaterial({ color: 0x0c1318, roughness: 0.04, transparent: true, opacity: 0.72, depthWrite: false, side: THREE.DoubleSide }),
    matte: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.72, metalness: 0.05 }),
    shiny: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.22, metalness: 0.9 }),
  };
}

export { modelForObstacle } from '../levels/vehicles';
