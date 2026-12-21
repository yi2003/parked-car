// Metric vehicle roster. All lengths in meters, angles in radians unless noted.
// Reference point for every vehicle is the rear-axle center at ground level
// (matching the Blender .glb origin contract in docs/BLENDER_ASSET_GUIDE.md).

export type VehicleId = 'hatchback' | 'sedan' | 'es200' | 'suv' | 'pickup';

export interface VehicleSpec {
  id: VehicleId;
  name: string;
  classLabel: string;
  length: number;
  width: number; // body width excluding mirrors
  height: number;
  wheelbase: number;
  frontOverhang: number;
  rearOverhang: number;
  track: number; // wheel center to wheel center
  wheelRadius: number;
  tireWidth: number;
  maxSteerDeg: number; // bicycle-model (virtual center wheel) lock angle
  steeringTurnsLockToLock: number;
  chamfer: number; // bumper corner chamfer used by the OBB/SAT footprint
  eyeHeight: number;
  driverSeat: { x: number; z: number }; // relative to rear axle (+x = left, glTF)
  mirrorZ: number; // side mirror position along the car (from rear axle)
  bPillarZ: number;
  bodyColor: number;
  /**
   * Park-distance detection range per sensor group (m). Omitted = PDC_RANGE everywhere.
   * Real systems see less at the corners than in the middle of the bumper.
   */
  pdcRange?: { frontCentre: number; frontCorner: number; rearCentre: number; rearCorner: number };
}

const deg = Math.PI / 180;

export const VEHICLES: Record<VehicleId, VehicleSpec> = {
  hatchback: {
    id: 'hatchback', name: 'Compact Hatchback', classLabel: 'Golf-class',
    length: 4.28, width: 1.79, height: 1.45, wheelbase: 2.62,
    frontOverhang: 0.86, rearOverhang: 0.8, track: 1.54,
    wheelRadius: 0.315, tireWidth: 0.205, maxSteerDeg: 36, steeringTurnsLockToLock: 2.75,
    chamfer: 0.16, eyeHeight: 1.18, driverSeat: { x: 0.37, z: 0.95 },
    mirrorZ: 1.95, bPillarZ: 1.02, bodyColor: 0x2f6fd6,
  },
  sedan: {
    id: 'sedan', name: 'Midsize Sedan', classLabel: 'Camry-class',
    length: 4.88, width: 1.84, height: 1.44, wheelbase: 2.82,
    frontOverhang: 0.98, rearOverhang: 1.08, track: 1.58,
    wheelRadius: 0.33, tireWidth: 0.215, maxSteerDeg: 35, steeringTurnsLockToLock: 2.9,
    chamfer: 0.18, eyeHeight: 1.15, driverSeat: { x: 0.38, z: 1.0 },
    mirrorZ: 2.08, bPillarZ: 1.12, bodyColor: 0xb8bcc2,
  },
  es200: {
    // Lexus ES 200 (XZ10, 2018–): 4975 × 1865 × 1445 mm, wheelbase 2870 mm, 215/55 R17,
    // minimum turning radius 5.8 m (outer front wheel centre) → 34° virtual lock.
    id: 'es200', name: 'Lexus ES 200', classLabel: 'Executive sedan',
    length: 4.975, width: 1.865, height: 1.445, wheelbase: 2.87,
    frontOverhang: 1.08, rearOverhang: 1.025, track: 1.6,
    wheelRadius: 0.334, tireWidth: 0.215, maxSteerDeg: 34, steeringTurnsLockToLock: 2.7,
    chamfer: 0.18, eyeHeight: 1.12, driverSeat: { x: 0.38, z: 1.02 },
    mirrorZ: 2.12, bPillarZ: 1.14, bodyColor: 0x1f3460,
    // Lexus parking assist-sensor: front centre ≈ 100 cm, corners ≈ 60 cm, rear centre ≈ 150 cm.
    pdcRange: { frontCentre: 1.0, frontCorner: 0.6, rearCentre: 1.5, rearCorner: 0.6 },
  },
  suv: {
    id: 'suv', name: 'Midsize SUV', classLabel: 'Model Y / RAV4-class',
    length: 4.75, width: 1.92, height: 1.65, wheelbase: 2.89,
    frontOverhang: 0.92, rearOverhang: 0.94, track: 1.64,
    wheelRadius: 0.36, tireWidth: 0.235, maxSteerDeg: 34, steeringTurnsLockToLock: 2.9,
    chamfer: 0.18, eyeHeight: 1.32, driverSeat: { x: 0.4, z: 1.05 },
    mirrorZ: 2.12, bPillarZ: 1.18, bodyColor: 0x8a1f24,
  },
  pickup: {
    id: 'pickup', name: 'Full-Size Pickup', classLabel: 'F-150-class',
    length: 5.89, width: 2.03, height: 1.96, wheelbase: 3.69,
    frontOverhang: 0.99, rearOverhang: 1.21, track: 1.72,
    wheelRadius: 0.4, tireWidth: 0.265, maxSteerDeg: 32, steeringTurnsLockToLock: 3.0,
    chamfer: 0.2, eyeHeight: 1.45, driverSeat: { x: 0.43, z: 1.85 },
    mirrorZ: 2.95, bPillarZ: 2.05, bodyColor: 0x24303c,
  },
};

export const VEHICLE_LIST: VehicleSpec[] = Object.values(VEHICLES);

export const maxSteerRad = (v: CarSpec) => v.maxSteerDeg * deg;

/** Steering-wheel angle (rad) at full lock, e.g. 2.9 turns lock-to-lock → ±522°. */
export const maxWheelAngle = (v: CarSpec) => v.steeringTurnsLockToLock * Math.PI;

/** Overall steering ratio (hand-wheel angle / road-wheel angle). */
export const steeringRatio = (v: CarSpec) => maxWheelAngle(v) / maxSteerRad(v);

/** Longitudinal offset from the rear axle to the geometric center of the body. */
export const bodyCenterOffset = (v: CarSpec) => (v.wheelbase + v.frontOverhang - v.rearOverhang) / 2;

/** Curb-to-curb turning circle diameter (outer front tire) in meters. */
export function turningCircle(v: VehicleSpec): number {
  const R = v.wheelbase / Math.tan(maxSteerRad(v));
  const outer = R + v.track / 2 + v.tireWidth / 2;
  return 2 * Math.hypot(outer, v.wheelbase);
}

/** Every model the asset pipeline knows: the four drivable cars plus NPC-only bodies. */
export type ModelId = VehicleId | 'coupe';
export type CarSpec = Omit<VehicleSpec, 'id'> & { id: ModelId };

/** NPC-only luxury coupe (the "Luxury sports car" obstacles). Never driven by the player. */
export const LUXURY_COUPE: CarSpec = {
  id: 'coupe', name: 'Luxury Coupe', classLabel: 'GT-class',
  length: 4.52, width: 1.95, height: 1.24, wheelbase: 2.65,
  frontOverhang: 0.9, rearOverhang: 0.97, track: 1.66,
  wheelRadius: 0.34, tireWidth: 0.265, maxSteerDeg: 34, steeringTurnsLockToLock: 2.6,
  chamfer: 0.2, eyeHeight: 1.02, driverSeat: { x: 0.38, z: 0.62 },
  mirrorZ: 1.7, bPillarZ: 0.75, bodyColor: 0xd21f1f,
};

export const MODEL_SPECS: Record<ModelId, CarSpec> = { ...VEHICLES, coupe: LUXURY_COUPE };

/**
 * Pick a model for a parked-car obstacle footprint: luxury → coupe; others
 * vary deterministically between the classes whose length is close. Shared by
 * the renderer and the obstacle's collision outline.
 */
export function modelForObstacle(id: string, kind: string, length: number): ModelId {
  if (kind === 'luxury') return 'coupe';
  const options = (['sedan', 'suv', 'hatchback'] as const).filter((m) => Math.abs(MODEL_SPECS[m].length - length) < 0.45);
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return options.length ? options[h % options.length] : 'sedan';
}
