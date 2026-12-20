// Planar collision: vehicle body outline (outlines.ts) vs convex obstacles using
// the Separating Axis Theorem. Returns penetration normal/depth and an exact
// contact point. Curbs are a separate class of obstacle that only the tire
// contact patches can touch (the body overhangs a 0.15 m curb).

import { ackermannAngles, localToWorld, type Pose } from './ackermann';
import type { CarSpec, ModelId, VehicleSpec } from '../levels/vehicles';
import { BODY_OUTLINES, outlinePolygon } from './outlines';

export interface Vec2 {
  x: number;
  z: number;
}
export type Polygon = Vec2[];

export type ObstacleKind = 'car' | 'luxury' | 'pillar' | 'wall' | 'bollard' | 'npc' | 'bin';

export interface Obstacle {
  id: string;
  kind: ObstacleKind;
  label: string;
  poly: Polygon;
  height: number;
  /** Base repair cost (USD) for a light contact. */
  cost: number;
  aabb: AABB;
}

export interface Curb {
  id: string;
  poly: Polygon;
  height: number;
  aabb: AABB;
}

export interface AABB {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

export interface SatHit {
  /** Unit normal pointing from B toward A — moving A along it separates them. */
  normal: Vec2;
  depth: number;
  contact: Vec2;
}

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

export function aabbOf(poly: Polygon, pad = 0): AABB {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const p of poly) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.z < minZ) minZ = p.z;
    if (p.z > maxZ) maxZ = p.z;
  }
  return { minX: minX - pad, minZ: minZ - pad, maxX: maxX + pad, maxZ: maxZ + pad };
}

export const aabbOverlap = (a: AABB, b: AABB) =>
  a.minX <= b.maxX && a.maxX >= b.minX && a.minZ <= b.maxZ && a.maxZ >= b.minZ;

/** Oriented rectangle centered at (cx, cz), `length` along heading, `width` across. */
export function orientedRect(cx: number, cz: number, heading: number, width: number, length: number, chamfer = 0): Polygon {
  const pose = { x: cx, z: cz, heading };
  const hw = width / 2;
  const hl = length / 2;
  return chamferedLocal(hw, -hl, hl, chamfer).map((p) => localToWorld(pose, p.x, p.z));
}

/** A parked / passing car of model `id` stretched to a `width` × `length` box centered at (cx, cz). */
export function carOutline(id: ModelId, cx: number, cz: number, heading: number, width: number, length: number): Polygon {
  const pose = { x: cx, z: cz, heading };
  return outlinePolygon(id, width / 2, -length / 2, length / 2).map((p) => localToWorld(pose, p.x, p.z));
}

/** Regular polygon approximation of a circle (bollards, round columns). */
export function circlePoly(cx: number, cz: number, r: number, n = 10): Polygon {
  const out: Polygon = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    out.push({ x: cx + Math.cos(a) * r, z: cz + Math.sin(a) * r });
  }
  return out;
}

function chamferedLocal(hw: number, back: number, front: number, c: number): Polygon {
  if (c <= 0) {
    return [
      { x: hw, z: front },
      { x: -hw, z: front },
      { x: -hw, z: back },
      { x: hw, z: back },
    ];
  }
  return [
    { x: hw, z: front - c },
    { x: hw - c, z: front },
    { x: -hw + c, z: front },
    { x: -hw, z: front - c },
    { x: -hw, z: back + c },
    { x: -hw + c, z: back },
    { x: hw - c, z: back },
    { x: hw, z: back + c },
  ];
}

/**
 * Local-space body outline relative to the rear axle: the model's measured
 * top-down shape (see outlines.ts), or a chamfered box for unknown specs.
 */
export function footprintLocal(spec: VehicleSpec | CarSpec, margin = 0): Polygon {
  const hw = spec.width / 2;
  const back = -spec.rearOverhang;
  const front = spec.wheelbase + spec.frontOverhang;
  if (spec.id in BODY_OUTLINES) return outlinePolygon(spec.id, hw, back, front, margin);
  return chamferedLocal(hw + margin, back - margin, front + margin, spec.chamfer + margin * 0.4);
}

/** World-space chamfered OBB of the vehicle body. */
export function vehicleFootprint(spec: VehicleSpec, pose: Pose, margin = 0): Polygon {
  return footprintLocal(spec, margin).map((p) => localToWorld(pose, p.x, p.z));
}

export const WHEEL_NAMES = ['FL', 'FR', 'RL', 'RR'] as const;

/** Local hub positions [FL, FR, RL, RR] (x lateral +left, z longitudinal). */
export function wheelHubsLocal(spec: VehicleSpec): Vec2[] {
  const t = spec.track / 2;
  return [
    { x: t, z: spec.wheelbase },
    { x: -t, z: spec.wheelbase },
    { x: t, z: 0 },
    { x: -t, z: 0 },
  ];
}

/** Tire contact patches (rotated with Ackermann angles on the front axle). */
export function wheelPatches(spec: VehicleSpec, pose: Pose, delta: number, margin = 0): Polygon[] {
  const ang = ackermannAngles(delta, spec.wheelbase, spec.track);
  const hubs = wheelHubsLocal(spec);
  const yaw = [ang.left, ang.right, 0, 0];
  const len = spec.wheelRadius * 0.95 + margin * 2;
  const wid = spec.tireWidth + margin * 2;
  return hubs.map((h, i) => {
    const c = localToWorld(pose, h.x, h.z);
    return orientedRect(c.x, c.z, pose.heading + yaw[i], wid, len);
  });
}

// ---------------------------------------------------------------------------
// SAT
// ---------------------------------------------------------------------------

function project(poly: Polygon, ax: number, az: number) {
  let min = Infinity, max = -Infinity;
  for (const p of poly) {
    const d = p.x * ax + p.z * az;
    if (d < min) min = d;
    if (d > max) max = d;
  }
  return [min, max] as const;
}

function centroid(poly: Polygon): Vec2 {
  let x = 0, z = 0;
  for (const p of poly) {
    x += p.x;
    z += p.z;
  }
  return { x: x / poly.length, z: z / poly.length };
}

export function pointInConvex(poly: Polygon, p: Vec2, eps = 1e-9): boolean {
  let sign = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const cross = (b.x - a.x) * (p.z - a.z) - (b.z - a.z) * (p.x - a.x);
    if (Math.abs(cross) < eps) continue;
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

/**
 * Separating Axis Theorem for two convex polygons. Returns null when separated,
 * otherwise the minimum translation axis (from B to A), depth and contact point.
 */
export function satCollide(a: Polygon, b: Polygon): SatHit | null {
  let bestDepth = Infinity;
  let nx = 0, nz = 0;
  for (const poly of [a, b]) {
    for (let i = 0; i < poly.length; i++) {
      const p0 = poly[i];
      const p1 = poly[(i + 1) % poly.length];
      let ax = -(p1.z - p0.z);
      let az = p1.x - p0.x;
      const len = Math.hypot(ax, az);
      if (len < 1e-12) continue;
      ax /= len;
      az /= len;
      const [minA, maxA] = project(a, ax, az);
      const [minB, maxB] = project(b, ax, az);
      const overlap = Math.min(maxA, maxB) - Math.max(minA, minB);
      if (overlap <= 0) return null;
      if (overlap < bestDepth) {
        bestDepth = overlap;
        nx = ax;
        nz = az;
      }
    }
  }
  const ca = centroid(a);
  const cb = centroid(b);
  if ((ca.x - cb.x) * nx + (ca.z - cb.z) * nz < 0) {
    nx = -nx;
    nz = -nz;
  }
  // Contact: deepest vertex of A into B, and of B into A; use whichever lies inside.
  let va = a[0], vaMin = Infinity;
  for (const p of a) {
    const d = p.x * nx + p.z * nz;
    if (d < vaMin) {
      vaMin = d;
      va = p;
    }
  }
  let vb = b[0], vbMax = -Infinity;
  for (const p of b) {
    const d = p.x * nx + p.z * nz;
    if (d > vbMax) {
      vbMax = d;
      vb = p;
    }
  }
  const aIn = pointInConvex(b, va);
  const bIn = pointInConvex(a, vb);
  let contact: Vec2;
  if (aIn && !bIn) contact = { ...va };
  else if (bIn && !aIn) contact = { ...vb };
  else contact = { x: (va.x + vb.x) / 2, z: (va.z + vb.z) / 2 };
  return { normal: { x: nx, z: nz }, depth: bestDepth, contact };
}

// ---------------------------------------------------------------------------
// World queries
// ---------------------------------------------------------------------------

export interface CollisionWorld {
  obstacles: Obstacle[];
  curbs: Curb[];
}

export interface ObstacleContact extends SatHit {
  obstacle: Obstacle;
}

export interface CurbContact extends SatHit {
  curb: Curb;
  wheel: number; // index into WHEEL_NAMES
}

export interface VehicleContacts {
  hard: ObstacleContact[];
  curb: CurbContact[];
}

export function checkVehicle(world: CollisionWorld, spec: VehicleSpec, pose: Pose, delta: number, margin = 0): VehicleContacts {
  const body = vehicleFootprint(spec, pose, margin);
  const box = aabbOf(body);
  const hard: ObstacleContact[] = [];
  for (const o of world.obstacles) {
    if (!aabbOverlap(box, o.aabb)) continue;
    const hit = satCollide(body, o.poly);
    if (hit) hard.push({ ...hit, obstacle: o });
  }
  const curb: CurbContact[] = [];
  if (world.curbs.length) {
    const patches = wheelPatches(spec, pose, delta, margin);
    patches.forEach((patch, wheel) => {
      const pb = aabbOf(patch);
      for (const c of world.curbs) {
        if (!aabbOverlap(pb, c.aabb)) continue;
        const hit = satCollide(patch, c.poly);
        if (hit) curb.push({ ...hit, curb: c, wheel });
      }
    });
  }
  return { hard, curb };
}

export const anyContact = (c: VehicleContacts) => c.hard.length > 0 || c.curb.length > 0;

// ---------------------------------------------------------------------------
// Distance helpers (sensors, planner clearance field, grading)
// ---------------------------------------------------------------------------

/** Distance along a ray (origin o, unit dir d) to the polygon boundary, or Infinity. */
export function rayPolygon(o: Vec2, d: Vec2, poly: Polygon, maxDist: number): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const ex = b.x - a.x;
    const ez = b.z - a.z;
    const den = d.x * ez - d.z * ex;
    if (Math.abs(den) < 1e-12) continue;
    const wx = a.x - o.x;
    const wz = a.z - o.z;
    const t = (wx * ez - wz * ex) / den;
    const u = (wx * d.z - wz * d.x) / den;
    if (t >= 0 && t <= maxDist && u >= 0 && u <= 1 && t < best) best = t;
  }
  return best;
}

/** Euclidean distance from a point to a convex polygon (0 if inside). */
export function pointPolygonDistance(p: Vec2, poly: Polygon): number {
  if (pointInConvex(poly, p)) return 0;
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    best = Math.min(best, pointSegmentDistance(p, a, b));
  }
  return best;
}

export function pointSegmentDistance(p: Vec2, a: Vec2, b: Vec2): number {
  const ex = b.x - a.x;
  const ez = b.z - a.z;
  const l2 = ex * ex + ez * ez;
  let t = l2 > 0 ? ((p.x - a.x) * ex + (p.z - a.z) * ez) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(p.x - (a.x + ex * t), p.z - (a.z + ez * t));
}

/** Minimum distance between two convex polygons (0 when overlapping). */
export function polygonDistance(a: Polygon, b: Polygon): number {
  if (satCollide(a, b)) return 0;
  let best = Infinity;
  for (const p of a) best = Math.min(best, pointPolygonDistance(p, b));
  for (const p of b) best = Math.min(best, pointPolygonDistance(p, a));
  return best;
}
