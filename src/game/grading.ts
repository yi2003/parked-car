// Objective grading: lateral/longitudinal centering, heading error, curb
// distance (parallel), gear shifts, time and repair bill → S/A/B/C/F.

import { localToWorld, worldToLocal, wrapAngle, type Pose } from '../physics/ackermann';
import { pointInConvex, vehicleFootprint, wheelPatches, type Vec2 } from '../physics/collision';
import { bodyCenterOffset, type VehicleSpec } from '../levels/vehicles';
import type { Maneuver, ParkingTarget } from '../levels/scenarios';

export type Grade = 'S' | 'A' | 'B' | 'C' | 'F';

export interface ParkMetrics {
  inside: boolean;
  lateralCm: number; // body-center offset across the space
  longitudinalCm: number; // body-center offset along the space
  headingDeg: number;
  curbCm: number | null; // parallel only: tire sidewall to curb face
  frontGapCm: number | null;
  rearGapCm: number | null;
}

export interface GradeResult {
  grade: Grade;
  score: number;
  metrics: ParkMetrics;
  shifts: number;
  time: number;
  bill: number;
  notes: string[];
}

export const PAR_SHIFTS: Record<Maneuver, number> = {
  parallel: 3,
  'bay-reverse': 2,
  'angled-forward': 1,
  'turnaround-reverse': 4,
};

export function targetCorners(t: ParkingTarget, pad = 0): Vec2[] {
  const p = { x: t.cx, z: t.cz, heading: t.heading };
  const hw = t.width / 2 + pad;
  const hl = t.length / 2 + pad;
  return [localToWorld(p, hw, hl), localToWorld(p, -hw, hl), localToWorld(p, -hw, -hl), localToWorld(p, hw, -hl)];
}

export function measurePark(spec: VehicleSpec, pose: Pose, delta: number, t: ParkingTarget): ParkMetrics {
  const body = vehicleFootprint(spec, pose);
  // Small tolerance: a mirror's width of slack on painted lines.
  const zone = targetCorners(t, t.kind === 'parallel' ? 0.12 : 0.1);
  const inside = body.every((p) => pointInConvex(zone, p));
  const c = localToWorld(pose, 0, bodyCenterOffset(spec));
  let heading = t.heading;
  if (t.acceptReverse && Math.abs(wrapAngle(pose.heading - heading)) > Math.PI / 2) heading += Math.PI;
  const l = worldToLocal({ x: t.cx, z: t.cz, heading }, c.x, c.z);
  const headingDeg = Math.abs(wrapAngle(pose.heading - heading)) * (180 / Math.PI);
  let curbCm: number | null = null;
  let frontGapCm: number | null = null;
  let rearGapCm: number | null = null;
  if (t.kind === 'parallel' && t.curb) {
    // Closest tire-patch point to the curb face.
    const { p, n } = t.curb;
    let best = Infinity;
    for (const patch of wheelPatches(spec, pose, delta)) for (const q of patch) best = Math.min(best, (q.x - p.x) * n.x + (q.z - p.z) * n.z);
    curbCm = Math.round(best * 100);
    const halfSpace = t.length / 2;
    const halfCar = spec.length / 2;
    frontGapCm = Math.round((halfSpace - halfCar - l.z) * 100);
    rearGapCm = Math.round((halfSpace - halfCar + l.z) * 100);
  }
  return {
    inside,
    lateralCm: Math.round(Math.abs(l.x) * 100),
    longitudinalCm: Math.round(Math.abs(l.z) * 100),
    headingDeg: Math.round(headingDeg * 10) / 10,
    curbCm, frontGapCm, rearGapCm,
  };
}

export function gradePark(
  m: ParkMetrics,
  opts: { maneuver: Maneuver; shifts: number; time: number; parTime: number; bill: number; trafficAngry: boolean },
): GradeResult {
  const notes: string[] = [];
  let score = 100;
  const hd = Math.max(0, m.headingDeg - 1) * 4.5;
  if (hd > 0) notes.push(`Heading off by ${m.headingDeg.toFixed(1)}°`);
  score -= hd;
  if (m.curbCm !== null) {
    const off = m.curbCm < 10 ? 10 - m.curbCm : m.curbCm > 30 ? m.curbCm - 30 : 0;
    score -= off * 0.9;
    if (off > 0) notes.push(`Curb distance ${m.curbCm} cm (ideal 10–30 cm)`);
    const lp = Math.max(0, m.longitudinalCm - 25) * 0.35;
    if (lp > 0) notes.push(`Not centered between the cars (${m.longitudinalCm} cm off)`);
    score -= lp;
  } else {
    const lat = Math.max(0, m.lateralCm - 8) * 0.7;
    if (lat > 0) notes.push(`${m.lateralCm} cm off-center across the bay`);
    score -= lat;
    const lon = Math.max(0, m.longitudinalCm - 20) * 0.3;
    if (lon > 0) notes.push(`${m.longitudinalCm} cm off-center along the bay`);
    score -= lon;
  }
  const extraShifts = Math.max(0, opts.shifts - PAR_SHIFTS[opts.maneuver]);
  if (extraShifts) notes.push(`${extraShifts} extra gear change${extraShifts > 1 ? 's' : ''}`);
  score -= extraShifts * 3;
  const late = Math.max(0, opts.time - opts.parTime);
  if (late > 0) notes.push(`${late.toFixed(0)} s over par time`);
  score -= Math.min(20, late * 0.3);
  if (opts.trafficAngry) {
    score -= 8;
    notes.push('Blocked traffic until the driver lost patience');
  }
  if (opts.bill > 0) {
    score -= Math.min(40, 6 + opts.bill / 120);
    notes.push(`Repair bill $${opts.bill.toLocaleString('en-US')}`);
  }
  score = Math.max(0, Math.round(score));
  let grade: Grade = score >= 92 ? 'S' : score >= 82 ? 'A' : score >= 70 ? 'B' : score >= 55 ? 'C' : 'F';
  if (opts.bill > 0 && grade === 'S') grade = 'A';
  if (opts.bill >= 1000 && (grade === 'A' || grade === 'B')) grade = 'C';
  if (!m.inside || m.headingDeg > 12 || opts.bill >= 4000) grade = 'F';
  if (!m.inside) notes.unshift('Car is not inside the target space');
  if (!notes.length) notes.push('Textbook park. Instructor approved.');
  return { grade, score, metrics: m, shifts: opts.shifts, time: opts.time, bill: opts.bill, notes };
}
