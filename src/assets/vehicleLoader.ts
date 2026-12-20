// Vehicle asset pipeline: loads /models/vehicles/<id>.glb (Draco supported)
// following the Blender export contract, and falls back to the procedural
// builder whenever the file is missing, invalid or still loading. Dropping a
// compliant .glb into public/models/vehicles/ needs no code changes.
// preloadVehicleModels() warms the cache at startup so the first level is
// built straight from the .glb files (player car, parked cars and traffic).

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { ackermannAngles, roadWheelAngle, type SuspensionSpring, type VehicleState } from '../physics/ackermann';
import { bodyCenterOffset, MODEL_SPECS, type CarSpec, type ModelId } from '../levels/vehicles';
import { buildProceduralCar } from './proceduralCar';

/** Render layer for the cabin interior (enabled on the main cameras only). */
export const LAYER_INTERIOR = 4;

export const CAMERA_ANCHORS = ['cam_driver', 'cam_mirror_L', 'cam_mirror_R', 'cam_mirror_rear', 'cam_backup'] as const;
export type CameraAnchor = (typeof CAMERA_ANCHORS)[number];
export const REQUIRED_NODES = ['body', 'wheel_FL', 'wheel_FR', 'wheel_RL', 'wheel_RR'] as const;

export interface VehicleRig {
  root: THREE.Group;
  /** Suspension pivot inserted above `body` at the car's center. */
  pivot: THREE.Group;
  body: THREE.Object3D;
  steerFL: THREE.Object3D;
  steerFR: THREE.Object3D;
  wheels: [THREE.Object3D, THREE.Object3D, THREE.Object3D, THREE.Object3D];
  steeringWheel: THREE.Object3D | null;
  lights: {
    head: THREE.MeshStandardMaterial[];
    brake: THREE.MeshStandardMaterial[];
    reverse: THREE.MeshStandardMaterial[];
    turnL: THREE.MeshStandardMaterial[];
    turnR: THREE.MeshStandardMaterial[];
  };
  /** Body paint materials (recolorable per instance). */
  paint: THREE.MeshStandardMaterial[];
  anchors: Record<CameraAnchor, THREE.Object3D>;
  source: 'glb' | 'procedural';
  warnings: string[];
}

let dracoLoader: DRACOLoader | null = null;
function gltfLoader() {
  const loader = new GLTFLoader();
  if (!dracoLoader) {
    dracoLoader = new DRACOLoader();
    dracoLoader.setDecoderPath(`${import.meta.env.BASE_URL}draco/`);
  }
  loader.setDRACOLoader(dracoLoader);
  return loader;
}

/** Light groups accept the guide's names and the common Blender aliases. */
const LIGHT_NODES = {
  head: ['light_head', 'headlights'],
  brake: ['light_brake', 'brakelights'],
  reverse: ['light_reverse', 'reverselights'],
  turnL: ['turn_L'],
  turnR: ['turn_R'],
} as const;

function emissiveMaterials(nodes: (THREE.Object3D | undefined)[]): THREE.MeshStandardMaterial[] {
  const out: THREE.MeshStandardMaterial[] = [];
  for (const node of nodes) node?.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    // Clone so toggling one car's brake lights never affects shared materials.
    const mats = Array.isArray(m.material) ? m.material : [m.material];
    const cloned = mats.map((x) => {
      const c = (x as THREE.Material).clone() as THREE.MeshStandardMaterial;
      if (c.emissive && c.emissive.getHex() === 0) c.emissive.setHex(c.color?.getHex() ?? 0xffffff);
      out.push(c);
      return c;
    });
    m.material = Array.isArray(m.material) ? cloned : cloned[0];
  });
  return out;
}

/** Clone the paint material(s) so recoloring one car never touches another. */
function paintMaterials(root: THREE.Object3D, color?: number): THREE.MeshStandardMaterial[] {
  const map = new Map<THREE.Material, THREE.MeshStandardMaterial>();
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || Array.isArray(m.material) || m.material.name !== 'paint') return;
    let c = map.get(m.material);
    if (!c) {
      c = m.material.clone() as THREE.MeshStandardMaterial;
      if (color !== undefined) c.color.setHex(color);
      map.set(m.material, c);
    }
    m.material = c;
  });
  return [...map.values()];
}

/** Wrap an existing node in a pivot group at the same place (keeps world transform). */
function wrapInPivot(node: THREE.Object3D, name: string): THREE.Group {
  const parent = node.parent!;
  const pivot = new THREE.Group();
  pivot.name = name;
  pivot.position.copy(node.position);
  parent.add(pivot);
  pivot.updateMatrixWorld(true);
  pivot.attach(node);
  return pivot;
}

/** Turn a loaded or procedural scene graph into a rig; patches missing optional nodes. */
export function rigFromObject(spec: CarSpec, root: THREE.Group, source: VehicleRig['source'], color?: number): VehicleRig {
  const warnings: string[] = [];
  const find = (n: string) => root.getObjectByName(n);
  for (const n of REQUIRED_NODES) if (!find(n)) throw new Error(`missing required node "${n}"`);
  const body = find('body')!;
  const wheels = (['wheel_FL', 'wheel_FR', 'wheel_RL', 'wheel_RR'] as const).map((n) => find(n)!) as VehicleRig['wheels'];
  const steerFL = find('steer_FL') ?? (warnings.push('steer_FL missing — pivot generated'), wrapInPivot(wheels[0], 'steer_FL'));
  const steerFR = find('steer_FR') ?? (warnings.push('steer_FR missing — pivot generated'), wrapInPivot(wheels[1], 'steer_FR'));

  // Sanity-check wheel placement against the metric spec.
  root.updateMatrixWorld(true);
  const fl = new THREE.Vector3();
  wheels[0].getWorldPosition(fl);
  if (Math.abs(fl.z - spec.wheelbase) > 0.08) warnings.push(`wheel_FL at z=${fl.z.toFixed(2)} m, spec wheelbase ${spec.wheelbase} m`);

  // Suspension pivot at the body's center, roughly at the roll axis height.
  const pivot = new THREE.Group();
  pivot.name = 'suspension_pivot';
  pivot.position.set(0, spec.wheelRadius * 1.1, bodyCenterOffset(spec));
  root.add(pivot);
  pivot.updateMatrixWorld(true);
  pivot.attach(body);

  const anchors = {} as Record<CameraAnchor, THREE.Object3D>;
  const defaults: Record<CameraAnchor, [number, number, number, number, number]> = {
    cam_driver: [spec.driverSeat.x, spec.eyeHeight, spec.driverSeat.z, 0, 0],
    cam_mirror_L: [spec.width / 2 + 0.13, spec.eyeHeight - 0.18, spec.mirrorZ - 0.1, Math.PI - 0.18, 0.04],
    cam_mirror_R: [-spec.width / 2 - 0.13, spec.eyeHeight - 0.18, spec.mirrorZ - 0.1, Math.PI + 0.18, 0.04],
    cam_mirror_rear: [0, spec.height - 0.15, spec.driverSeat.z + 0.45, Math.PI, 0.03],
    cam_backup: [0, 0.95, -spec.rearOverhang, Math.PI, 0.55],
  };
  for (const n of CAMERA_ANCHORS) {
    let a = find(n);
    if (!a) {
      warnings.push(`${n} missing — default anchor used`);
      a = new THREE.Object3D();
      a.name = n;
      const [x, y, z, yaw, pitch] = defaults[n];
      a.position.set(x, y, z);
      a.rotation.set(pitch, yaw, 0, 'YXZ');
      body.add(a);
    }
    anchors[n] = a;
  }
  const light = (k: keyof typeof LIGHT_NODES) => emissiveMaterials(LIGHT_NODES[k].map((n) => find(n)));
  const lights = { head: light('head'), brake: light('brake'), reverse: light('reverse'), turnL: light('turnL'), turnR: light('turnR') };
  const paint = paintMaterials(root, color);
  if (!find('steering_wheel')) warnings.push('steering_wheel missing');
  // Cabin furniture renders for the driver / outside cameras but not in the
  // mirror and backup feeds, which stay unobstructed.
  find('interior')?.traverse((o) => o.layers.set(LAYER_INTERIOR));
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const mat = Array.isArray(m.material) ? m.material[0] : m.material;
    m.castShadow = !(mat.transparent || /interior|steering/.test(m.parent?.name ?? '') || m.parent?.parent?.name === 'interior');
    m.receiveShadow = true;
  });
  return { root, pivot, body, steerFL, steerFR, wheels, steeringWheel: find('steering_wheel') ?? null, lights, paint, anchors, source, warnings };
}

export function buildProceduralRig(spec: CarSpec, color?: number): VehicleRig {
  return rigFromObject(spec, buildProceduralCar(spec, color), 'procedural');
}

const glbCache = new Map<string, Promise<THREE.Group | null>>();
const loaded = new Map<string, THREE.Group>();

/**
 * Fetch + parse /models/vehicles/<id>.glb (or the `<id>.lod.glb` background
 * copy: no cabin contents, decimated, same node contract). Resolves null when
 * absent or invalid (retried on the next call).
 */
export function fetchVehicleGlb(id: ModelId, lod = false): Promise<THREE.Group | null> {
  const key = lod ? `${id}.lod` : id;
  let p = glbCache.get(key);
  if (!p) {
    const url = `${import.meta.env.BASE_URL}models/vehicles/${key}.glb`;
    p = fetch(url, { method: 'HEAD' })
      .then((r) => {
        const type = r.headers.get('content-type') ?? '';
        if (!r.ok || type.includes('text/html')) return null; // dev servers answer index.html for missing files
        return gltfLoader()
          .loadAsync(url)
          .then((g) => {
            const scene = g.scene as THREE.Group;
            try {
              rigFromObject(MODEL_SPECS[id], scene.clone(true), 'glb'); // contract check
            } catch (e) {
              console.warn(`[vehicleLoader] ${key}.glb does not follow the Blender contract: ${(e as Error).message}`);
              return null;
            }
            loaded.set(key, scene);
            return scene;
          });
      })
      .catch((e) => {
        console.warn(`[vehicleLoader] ${key}.glb failed to load, using ${lod ? 'the full model' : 'procedural model'}`, e);
        return null;
      })
      .then((scene) => {
        if (!scene) glbCache.delete(key); // a file dropped in later is picked up on the next level load
        return scene;
      });
    glbCache.set(key, p);
  }
  return p;
}

/** Warm the model cache (all drivable cars, plus their background LODs). Never rejects; gives up after `timeoutMs`. */
export function preloadVehicleModels(timeoutMs = 6000): Promise<void> {
  const ids = Object.keys(MODEL_SPECS) as ModelId[];
  const all = Promise.all(ids.flatMap((id) => [fetchVehicleGlb(id), fetchVehicleGlb(id, true)])).then(() => undefined);
  return Promise.race([all, new Promise<void>((r) => setTimeout(r, timeoutMs))]);
}

/**
 * The parsed .glb scene for a model if it is already loaded. `lod` prefers
 * the background copy (parked and passing cars) and falls back to the full one.
 */
export function loadedModel(id: ModelId, lod = false): THREE.Group | null {
  return (lod ? loaded.get(`${id}.lod`) : undefined) ?? loaded.get(id) ?? null;
}

/** A rig for `spec`: from the cached .glb (its LOD with `lod`) when available, otherwise procedural. */
export function makeRig(spec: CarSpec, color?: number, lod = false): VehicleRig {
  const scene = loadedModel(spec.id, lod);
  if (scene) {
    try {
      const rig = rigFromObject(spec, scene.clone(true), 'glb', color);
      if (rig.warnings.length) console.info(`[vehicleLoader] ${spec.id}.glb:`, rig.warnings.join('; '));
      return rig;
    } catch {
      // fall through to the procedural body
    }
  }
  return buildProceduralRig(spec, color);
}

/**
 * Returns a rig immediately (the .glb when cached, else procedural); when the
 * .glb arrives later, `onUpgrade` receives a rig built from it.
 */
export function loadVehicle(spec: CarSpec, onUpgrade: (rig: VehicleRig) => void): VehicleRig {
  const rig = makeRig(spec);
  if (rig.source === 'procedural')
    fetchVehicleGlb(spec.id).then((scene) => {
      if (scene) onUpgrade(makeRig(spec));
    });
  return rig;
}

export interface LightState {
  brake: boolean;
  reverse: boolean;
  headIntensity: number;
}

/** Drive every animated node from the simulation state. */
export function applyVehicleState(rig: VehicleRig, spec: CarSpec, s: VehicleState, susp: SuspensionSpring, lights: LightState) {
  rig.root.position.set(s.x, 0, s.z);
  rig.root.rotation.set(0, s.heading, 0);
  const delta = roadWheelAngle(spec, s.steerWheel);
  const a = ackermannAngles(delta, spec.wheelbase, spec.track);
  rig.steerFL.rotation.y = a.left;
  rig.steerFR.rotation.y = a.right;
  for (let i = 0; i < 4; i++) rig.wheels[i].rotation.x = s.wheelSpin[i];
  if (rig.steeringWheel) rig.steeringWheel.rotation.z = -s.steerWheel; // left turn = counter-clockwise from the seat
  rig.pivot.rotation.set(susp.pitch, 0, susp.roll);
  rig.pivot.position.y = spec.wheelRadius * 1.1 + susp.heave;
  for (const m of rig.lights.brake) m.emissiveIntensity = lights.brake ? 3.2 : 0.35;
  for (const m of rig.lights.reverse) m.emissiveIntensity = lights.reverse ? 2.6 : 0;
  for (const m of rig.lights.head) m.emissiveIntensity = lights.headIntensity;
}

/** Dispose a rig. Geometry shared with the cached .glb template is kept alive. */
export function disposeObject(root: THREE.Object3D) {
  const shared = new Set<unknown>();
  for (const t of loaded.values())
    t.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      shared.add(m.geometry);
      (Array.isArray(m.material) ? m.material : [m.material]).forEach((x) => shared.add(x));
    });
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.geometry && !shared.has(m.geometry)) m.geometry.dispose();
    const mats = m.material ? (Array.isArray(m.material) ? m.material : [m.material]) : [];
    for (const x of mats) {
      if (shared.has(x)) continue;
      for (const v of Object.values(x)) if (v instanceof THREE.Texture) v.dispose();
      x.dispose();
    }
  });
}
