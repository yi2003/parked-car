// 8-sensor ultrasonic park distance control (4 front + 4 rear). Each sensor
// casts a narrow fan of rays against hard obstacles (curbs sit below the
// sensor beam). Distances are measured from the bumper skin.

import { localToWorld, type Pose } from './ackermann';
import { aabbOf, aabbOverlap, footprintLocal, rayPolygon, type Obstacle, type Vec2 } from './collision';
import type { VehicleSpec } from '../levels/vehicles';

export const PDC_RANGE = 1.5;
export const PDC_YELLOW = 0.8;
export const PDC_RED = 0.35;
export const PDC_SOLID = 0.3;

export type PdcZone = 'none' | 'green' | 'yellow' | 'red';

export interface PdcSensor {
  id: string;
  front: boolean;
  /** Local position (x lateral +left, z longitudinal from rear axle). */
  x: number;
  z: number;
  /** Aim angle relative to the car's longitudinal axis (rad, + = toward left). */
  aim: number;
}

function closestOnOutline(poly: Vec2[], q: Vec2): Vec2 {
  let best = q;
  let bd = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const t = Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.z - a.z) * dz) / (dx * dx + dz * dz || 1)));
    const p = { x: a.x + dx * t, z: a.z + dz * t };
    const d = Math.hypot(p.x - q.x, p.z - q.z);
    if (d < bd) {
      bd = d;
      best = p;
    }
  }
  return best;
}

/** Sensor order: front L-outer, L-inner, R-inner, R-outer, then rear in the same order. */
export function pdcSensors(spec: VehicleSpec): PdcSensor[] {
  const hw = spec.width / 2;
  const front = spec.wheelbase + spec.frontOverhang;
  const back = -spec.rearOverhang;
  const c = spec.chamfer;
  const inner = hw * 0.34;
  // Sensors sit on the body outline (corner ones on the rounded bumper corner).
  const body = footprintLocal(spec);
  const mk = (id: string, isFront: boolean, x: number, z: number, aim: number): PdcSensor => {
    const p = closestOnOutline(body, { x, z });
    return { id, front: isFront, x: p.x, z: p.z, aim };
  };
  const oa = (48 * Math.PI) / 180;
  return [
    mk('FLo', true, hw - c * 0.5, front - c * 0.5, oa),
    mk('FLi', true, inner, front, 0.08),
    mk('FRi', true, -inner, front, -0.08),
    mk('FRo', true, -hw + c * 0.5, front - c * 0.5, -oa),
    mk('RLo', false, hw - c * 0.5, back + c * 0.5, Math.PI - oa),
    mk('RLi', false, inner, back, Math.PI - 0.08),
    mk('RRi', false, -inner, back, Math.PI + 0.08),
    mk('RRo', false, -hw + c * 0.5, back + c * 0.5, Math.PI + oa),
  ];
}

const FAN = [-0.42, -0.28, -0.14, 0, 0.14, 0.28, 0.42];

/** Distances (m) for each of the 8 sensors; Infinity when nothing is within range. */
export function computePdc(spec: VehicleSpec, pose: Pose, obstacles: Obstacle[], range = PDC_RANGE + 0.3): number[] {
  const sensors = pdcSensors(spec);
  const out: number[] = [];
  const reachBox = aabbOf(
    [
      localToWorld(pose, spec.width, spec.wheelbase + spec.frontOverhang + range),
      localToWorld(pose, -spec.width, spec.wheelbase + spec.frontOverhang + range),
      localToWorld(pose, spec.width, -spec.rearOverhang - range),
      localToWorld(pose, -spec.width, -spec.rearOverhang - range),
    ],
    range,
  );
  const near = obstacles.filter((o) => aabbOverlap(reachBox, o.aabb));
  for (const s of sensors) {
    const o = localToWorld(pose, s.x, s.z);
    let best = Infinity;
    for (const f of FAN) {
      const a = pose.heading + s.aim + f;
      const d = { x: Math.sin(a), z: Math.cos(a) };
      for (const ob of near) {
        const t = rayPolygon(o, d, ob.poly, range);
        if (t < best) best = t;
      }
    }
    out.push(best);
  }
  return out;
}

export function pdcZone(d: number): PdcZone {
  if (d < PDC_RED) return 'red';
  if (d < PDC_YELLOW) return 'yellow';
  if (d < PDC_RANGE) return 'green';
  return 'none';
}

/**
 * Beep period in seconds for the closest reading: slow at 1.5 m, accelerating,
 * then 0 (solid tone) under 0.30 m. Infinity = silent.
 */
export function beepPeriod(d: number): number {
  if (!(d < PDC_RANGE)) return Infinity;
  if (d < PDC_SOLID) return 0;
  const t = (d - PDC_SOLID) / (PDC_RANGE - PDC_SOLID);
  return 0.09 + t * 0.62;
}
