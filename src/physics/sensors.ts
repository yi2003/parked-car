// 8-sensor ultrasonic park distance control (4 front + 4 rear) against hard
// obstacles (curbs sit below the sensor beam). Each sensor watches its own
// stretch of bumper — the body outline split into centre and corner zones —
// and reports the true gap between that stretch of bumper skin and the
// nearest obstacle in front of it, so there are no blind spots between
// sensors and a touch anywhere on the bumper reads 0. A sensor only sees
// things within its detection range and in front of its bumper zone.

import { localToWorld, worldToLocal, type Pose } from './ackermann';
import { aabbOf, aabbOverlap, footprintLocal, type Obstacle, type Vec2 } from './collision';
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

/** Bumper zone of one sensor: segments of the body outline it covers, with their outward normals. */
interface Zone {
  segs: { a: Vec2; b: Vec2; n: Vec2 }[];
  range: number;
}

/** Normals within this angle of straight ahead / behind count as bumper (the rest is flank). */
const BUMPER_ANGLE = (75 * Math.PI) / 180;
/** An obstacle counts when the gap points within this angle of the bumper's outward normal. */
const CONE = (65 * Math.PI) / 180;

const zoneCache = new WeakMap<VehicleSpec, Zone[]>();

/** The 8 bumper zones (same order as pdcSensors), in vehicle-local coordinates. */
export function pdcZones(spec: VehicleSpec): Zone[] {
  const hit = zoneCache.get(spec);
  if (hit) return hit;
  const body = footprintLocal(spec);
  const sensors = pdcSensors(spec);
  const r = spec.pdcRange;
  const ranges = r ? [r.frontCorner, r.frontCentre, r.frontCentre, r.frontCorner, r.rearCorner, r.rearCentre, r.rearCentre, r.rearCorner] : new Array(8).fill(PDC_RANGE);
  // Centre / corner split half-way between the inner and the corner sensor.
  const split = (Math.abs(sensors[0].x) + Math.abs(sensors[1].x)) / 2;
  const zones: Zone[] = sensors.map((_, i) => ({ segs: [], range: ranges[i] }));
  const cosB = Math.cos(BUMPER_ANGLE);
  for (let i = 0; i < body.length; i++) {
    const a = body[i];
    const b = body[(i + 1) % body.length];
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    if (len < 1e-6) continue;
    const n = { x: (b.z - a.z) / len, z: -(b.x - a.x) / len };
    const front = n.z > cosB;
    if (!front && n.z > -cosB) continue; // flank
    // Cut the edge at x = ±split and x = 0 so each piece belongs to exactly one zone.
    const cuts = [0, 1];
    for (const xc of [split, 0, -split]) {
      const t = (xc - a.x) / (b.x - a.x);
      if (t > 0 && t < 1) cuts.push(t);
    }
    cuts.sort((p, q) => p - q);
    for (let k = 0; k + 1 < cuts.length; k++) {
      const pa = { x: a.x + (b.x - a.x) * cuts[k], z: a.z + (b.z - a.z) * cuts[k] };
      const pb = { x: a.x + (b.x - a.x) * cuts[k + 1], z: a.z + (b.z - a.z) * cuts[k + 1] };
      const mx = (pa.x + pb.x) / 2;
      const col = mx > split ? 0 : mx > 0 ? 1 : mx > -split ? 2 : 3;
      zones[(front ? 0 : 4) + col].segs.push({ a: pa, b: pb, n });
    }
  }
  zoneCache.set(spec, zones);
  return zones;
}

function closestOnSeg(a: Vec2, b: Vec2, q: Vec2): Vec2 {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const t = Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.z - a.z) * dz) / (dx * dx + dz * dz || 1)));
  return { x: a.x + dx * t, z: a.z + dz * t };
}

function segsCross(a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean {
  const o = (p: Vec2, q: Vec2, r: Vec2) => (q.x - p.x) * (r.z - p.z) - (q.z - p.z) * (r.x - p.x);
  return o(a, b, c) * o(a, b, d) <= 0 && o(c, d, a) * o(c, d, b) <= 0;
}

/** Distances (m) for each of the 8 sensors; Infinity when nothing is within that sensor's range. */
export function computePdc(spec: VehicleSpec, pose: Pose, obstacles: Obstacle[]): number[] {
  const zones = pdcZones(spec);
  const reach = Math.max(...zones.map((z) => z.range)) + 0.05;
  const reachBox = aabbOf(
    [
      localToWorld(pose, spec.width / 2, spec.wheelbase + spec.frontOverhang),
      localToWorld(pose, -spec.width / 2, spec.wheelbase + spec.frontOverhang),
      localToWorld(pose, spec.width / 2, -spec.rearOverhang),
      localToWorld(pose, -spec.width / 2, -spec.rearOverhang),
    ],
    reach,
  );
  const near = obstacles.filter((o) => aabbOverlap(reachBox, o.aabb));
  // Work in the car's frame: obstacle outlines transformed once.
  const local = near.map((o) => o.poly.map((p) => worldToLocal(pose, p.x, p.z)));
  const cosC = Math.cos(CONE);
  return zones.map((zone) => {
    let best = Infinity;
    for (const poly of local) {
      for (const { a, b, n } of zone.segs) {
        for (let i = 0; i < poly.length; i++) {
          const c = poly[i];
          const d = poly[(i + 1) % poly.length];
          if (segsCross(a, b, c, d)) {
            best = 0;
            continue;
          }
          // Closest pair between the two segments is at one of the four end points.
          for (const [p, q] of [
            [closestOnSeg(a, b, c), c],
            [closestOnSeg(a, b, d), d],
            [a, closestOnSeg(c, d, a)],
            [b, closestOnSeg(c, d, b)],
          ] as const) {
            const gx = q.x - p.x;
            const gz = q.z - p.z;
            const g = Math.hypot(gx, gz);
            if (g >= best) continue;
            if (g > 1e-6 && (gx * n.x + gz * n.z) / g < cosC) continue; // beside / behind this zone
            best = g;
          }
        }
      }
    }
    return best <= zone.range ? best : Infinity;
  });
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
