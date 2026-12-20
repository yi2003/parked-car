// Measures the cabin of a vehicle rig from the inside so the procedural
// cockpit fits any body (.glb or procedural fallback): windshield base and top
// edges, belt line, door-card surfaces, A-pillar sections, roof height and the
// hood sightline. Rays are cast from the driver's eye against a triangle soup
// of the exterior meshes (the cabin furniture is ignored). One measurement per
// model is cached; it takes a few tens of milliseconds.

import * as THREE from 'three';
import type { CarSpec } from '../../levels/vehicles';
import type { VehicleRig } from '../../assets/vehicleLoader';

export type V3 = THREE.Vector3;

/** What a ray hit first: nothing, an opaque part, the windshield or other glass. */
export const enum Hit {
  None = 0,
  Solid = 1,
  Windshield = 2,
  Glass = 3,
}

export interface PillarSection {
  /** Pillar edge next to the windshield. */
  a: V3;
  /** Pillar edge next to the side window. */
  b: V3;
  /** Inner pillar surface half-way between them. */
  m: V3;
}

export interface CabinMetrics {
  eye: V3;
  /** Lateral sample positions (model x, +left) for the windshield edges. */
  wsX: number[];
  /** Windshield bottom edge (on the glass) at each `wsX`. */
  wsBase: V3[];
  /** Windshield top edge at each `wsX`. */
  wsTop: V3[];
  /** Side-window sill height. */
  belt: number;
  /** Headliner height above the driver. */
  roof: number;
  /** Hood point the driver must still see over the dash (front of the hood). */
  hood: V3;
  /** Door-card surface |x| sampled on a z × y grid, per side (+1 left, -1 right). */
  doorZ: number[];
  doorY: number[];
  doorX: Record<1 | -1, number[][]>;
  /** A-pillar sections from the belt up, per side. */
  pillar: Record<1 | -1, PillarSection[]>;
  /** A second-row cabin exists (headliner above the rear seats). */
  rearCabin: boolean;
}

interface Soup {
  tri: Float32Array;
  kind: Uint8Array;
  count: number;
}

function classify(name: string): Hit {
  if (name === 'glass_front') return Hit.Windshield;
  if (name.startsWith('glass')) return Hit.Glass;
  return Hit.Solid;
}

/** World-space triangles of the exterior (no cabin furniture, no wheels, no lamp lenses) near the cabin. */
function buildSoup(rig: VehicleRig, box: THREE.Box3): Soup {
  const out: number[] = [];
  const kinds: number[] = [];
  const skip = (o: THREE.Object3D) => {
    for (let p: THREE.Object3D | null = o; p; p = p.parent) if (/^(interior|wheel_|steer_|brakes_|light_|turn_)/.test(p.name)) return true;
    return false;
  };
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const tb = new THREE.Box3();
  rig.root.updateMatrixWorld(true);
  rig.root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || skip(mesh)) return;
    const g = mesh.geometry;
    const pos = g.getAttribute('position') as THREE.BufferAttribute;
    const idx = g.index;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const groups = g.groups.length ? g.groups : [{ start: 0, count: idx ? idx.count : pos.count, materialIndex: 0 }];
    for (const grp of groups) {
      const kind = classify(mats[grp.materialIndex ?? 0]?.name ?? '');
      for (let i = grp.start; i < grp.start + grp.count; i += 3) {
        const i0 = idx ? idx.getX(i) : i;
        const i1 = idx ? idx.getX(i + 1) : i + 1;
        const i2 = idx ? idx.getX(i + 2) : i + 2;
        a.fromBufferAttribute(pos, i0).applyMatrix4(mesh.matrixWorld);
        b.fromBufferAttribute(pos, i1).applyMatrix4(mesh.matrixWorld);
        c.fromBufferAttribute(pos, i2).applyMatrix4(mesh.matrixWorld);
        tb.makeEmpty().expandByPoint(a).expandByPoint(b).expandByPoint(c);
        if (!tb.intersectsBox(box)) continue;
        out.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
        kinds.push(kind);
      }
    }
  });
  return { tri: new Float32Array(out), kind: new Uint8Array(kinds), count: kinds.length };
}

/** Nearest two-sided hit along a ray (Möller–Trumbore). */
function cast(s: Soup, o: V3, d: V3): { kind: Hit; t: number } {
  let best = Infinity;
  let kind = Hit.None;
  const T = s.tri;
  for (let i = 0; i < s.count; i++) {
    const k = i * 9;
    const e1x = T[k + 3] - T[k], e1y = T[k + 4] - T[k + 1], e1z = T[k + 5] - T[k + 2];
    const e2x = T[k + 6] - T[k], e2y = T[k + 7] - T[k + 1], e2z = T[k + 8] - T[k + 2];
    const px = d.y * e2z - d.z * e2y, py = d.z * e2x - d.x * e2z, pz = d.x * e2y - d.y * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (det > -1e-9 && det < 1e-9) continue;
    const inv = 1 / det;
    const tx = o.x - T[k], ty = o.y - T[k + 1], tz = o.z - T[k + 2];
    const u = (tx * px + ty * py + tz * pz) * inv;
    if (u < 0 || u > 1) continue;
    const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
    const v = (d.x * qx + d.y * qy + d.z * qz) * inv;
    if (v < 0 || u + v > 1) continue;
    const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
    if (t > 1e-4 && t < best) {
      best = t;
      kind = s.kind[i];
    }
  }
  return { kind, t: best };
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/**
 * Scan a one-parameter family of rays and return the edges where the first-hit
 * class changes from `from` to `to` (refined by bisection), as hit points on the
 * `to` side. `dir(p)` maps the parameter to a ray direction.
 */
function edge(s: Soup, o: V3, dir: (p: number) => V3, p0: number, p1: number, steps: number, test: (prev: Hit, cur: Hit) => boolean, side: 'before' | 'after'): { p: number; point: V3 } | null {
  let prevP = p0;
  let prev = cast(s, o, dir(p0)).kind;
  for (let i = 1; i <= steps; i++) {
    const p = lerp(p0, p1, i / steps);
    const cur = cast(s, o, dir(p)).kind;
    if (test(prev, cur)) {
      let lo = prevP;
      let hi = p;
      for (let k = 0; k < 8; k++) {
        const mid = (lo + hi) / 2;
        const km = cast(s, o, dir(mid)).kind;
        if (km === prev) lo = mid;
        else hi = mid;
      }
      const pe = side === 'before' ? lo : hi;
      const d = dir(pe);
      const r = cast(s, o, d);
      if (!isFinite(r.t)) return null;
      return { p: pe, point: o.clone().addScaledVector(d, r.t) };
    }
    prev = cur;
    prevP = p;
  }
  return null;
}

const cache = new Map<string, CabinMetrics>();

/** Cabin measurements in the car's model frame (cached per model and source). */
export function measureCabin(rig: VehicleRig, spec: CarSpec): CabinMetrics {
  const key = `${spec.id}:${rig.source}`;
  const hit = cache.get(key);
  if (hit) return hit;
  // Measure at rest at the origin, whatever the rig is doing right now.
  const pos = rig.root.position.clone();
  const rot = rig.root.rotation.clone();
  const pPos = rig.pivot.position.clone();
  const pRot = rig.pivot.rotation.clone();
  rig.root.position.set(0, 0, 0);
  rig.root.rotation.set(0, 0, 0);
  rig.pivot.position.set(0, spec.wheelRadius * 1.1, rig.pivot.position.z);
  rig.pivot.rotation.set(0, 0, 0);
  const m = measure(rig, spec);
  rig.root.position.copy(pos);
  rig.root.rotation.copy(rot);
  rig.pivot.position.copy(pPos);
  rig.pivot.rotation.copy(pRot);
  rig.root.updateMatrixWorld(true);
  cache.set(key, m);
  return m;
}

function measure(rig: VehicleRig, spec: CarSpec): CabinMetrics {
  rig.root.updateMatrixWorld(true);
  const eye = new THREE.Vector3();
  rig.anchors.cam_driver.getWorldPosition(eye);
  const halfW = spec.width / 2;
  const nose = spec.wheelbase + spec.frontOverhang;
  const box = new THREE.Box3(new THREE.Vector3(-halfW - 0.1, eye.y - 0.95, eye.z - 1.0), new THREE.Vector3(halfW + 0.1, eye.y + 0.8, eye.z + 1.6));
  const soup = buildSoup(rig, box);
  const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z).normalize();
  const down = new THREE.Vector3(0, -1, 0);

  // Hood: the front of the bonnet (the dash must stay under the line from the eye to it).
  const hoodZ = nose - Math.min(0.45, spec.frontOverhang * 0.5);
  const hoodSoup = buildSoup(rig, new THREE.Box3(new THREE.Vector3(eye.x * 0.6 - 0.05, 0, hoodZ - 0.05), new THREE.Vector3(eye.x * 0.6 + 0.05, eye.y + 1, hoodZ + 0.05)));
  const hr = cast(hoodSoup, new THREE.Vector3(eye.x * 0.6, eye.y + 0.8, hoodZ), down);
  const hood = new THREE.Vector3(eye.x * 0.6, isFinite(hr.t) ? eye.y + 0.8 - hr.t : eye.y - 0.35, hoodZ);

  // Windshield edges at several lateral positions.
  const span = halfW - 0.3;
  const wsX = [-1, -0.66, -0.33, 0, 0.33, 0.66, 1].map((k) => k * span);
  const wsBase: V3[] = [];
  const wsTop: V3[] = [];
  for (const x of wsX) {
    const o = new THREE.Vector3(x, eye.y, eye.z);
    const dir = (p: number) => V(0, Math.sin(p), Math.cos(p));
    const base = edge(soup, o, dir, -0.9, 0.5, 24, (a, b) => a !== Hit.Windshield && b === Hit.Windshield, 'after');
    const top = edge(soup, o, dir, 1.25, 0, 24, (a, b) => a !== Hit.Windshield && b === Hit.Windshield, 'after');
    wsBase.push(base?.point ?? new THREE.Vector3(x, eye.y - 0.2, eye.z + 1.0));
    wsTop.push(top?.point ?? new THREE.Vector3(x, eye.y + 0.22, eye.z + 0.45));
  }

  // Belt line: highest point below the side glass, in the front door.
  let belt = eye.y - 0.2;
  {
    const z = eye.z + 0.45;
    const found: number[] = [];
    for (const s of [1, -1]) {
      let glass = false;
      for (let y = eye.y + 0.15; y > eye.y - 0.6; y -= 0.01) {
        const k = cast(soup, new THREE.Vector3(0, y, z), new THREE.Vector3(s, 0, 0)).kind;
        if (k === Hit.Glass) glass = true;
        else if (glass && k === Hit.Solid) {
          found.push(y + 0.005);
          break;
        }
      }
    }
    if (found.length) belt = Math.min(...found);
  }

  // Door-card surfaces.
  const zDash = eye.z + 0.7;
  const doorZ = [eye.z - 0.5, eye.z - 0.2, eye.z + 0.1, eye.z + 0.4, eye.z + 0.65, zDash + 0.15];
  const doorY = [eye.y - 0.9, eye.y - 0.7, eye.y - 0.5, eye.y - 0.32, belt - 0.12, belt - 0.02];
  const doorX = { 1: [] as number[][], [-1]: [] as number[][] } as Record<1 | -1, number[][]>;
  for (const s of [1, -1] as const) {
    for (const z of doorZ) {
      const row: number[] = [];
      for (const y of doorY) {
        const r = cast(soup, new THREE.Vector3(0, y, z), new THREE.Vector3(s, 0, 0));
        row.push(isFinite(r.t) && r.t < halfW + 0.05 ? r.t : halfW - 0.1);
      }
      doorX[s].push(row);
    }
  }

  // A-pillars: horizontal sweeps from the eye's position at increasing heights.
  const pillar = { 1: [] as PillarSection[], [-1]: [] as PillarSection[] } as Record<1 | -1, PillarSection[]>;
  for (const s of [1, -1] as const) {
    const sideTop = wsTop[s === 1 ? wsTop.length - 1 : 0].y;
    for (let i = 0; i < 8; i++) {
      const y = lerp(belt + 0.03, sideTop - 0.02, i / 7);
      const o = new THREE.Vector3(eye.x, y, eye.z);
      const dir = (p: number) => V(s * Math.sin(p), 0, Math.cos(p));
      const a = edge(soup, o, dir, 0, 1.9, 24, (p, c) => p === Hit.Windshield && c !== Hit.Windshield, 'after');
      if (!a) continue;
      const b = edge(soup, o, dir, a.p, Math.min(1.9, a.p + 0.6), 12, (p, c) => p !== Hit.Glass && c === Hit.Glass, 'before');
      // A wide "pillar" is the roof rail above the side window, not the A-pillar.
      if (!b || b.point.distanceTo(a.point) > 0.2) continue;
      const mid = (a.p + b.p) / 2;
      const rm = cast(soup, o, dir(mid));
      if (!isFinite(rm.t)) continue;
      pillar[s].push({ a: a.point, b: b.point, m: o.clone().addScaledVector(dir(mid), rm.t) });
    }
  }

  const roofHit = cast(soup, eye.clone(), new THREE.Vector3(0, 1, 0));
  const roof = isFinite(roofHit.t) ? eye.y + roofHit.t : eye.y + 0.22;
  const rear = cast(soup, new THREE.Vector3(0, eye.y, eye.z - 0.85), new THREE.Vector3(0, 1, 0));
  const rearCabin = isFinite(rear.t) && rear.t < 0.45;

  return { eye, wsX, wsBase, wsTop, belt, roof, hood, doorZ, doorY, doorX, pillar, rearCabin };
}

/** Piecewise-linear lookup along the windshield samples. */
export function wsAt(m: CabinMetrics, list: V3[], x: number): V3 {
  const xs = m.wsX;
  if (x <= xs[0]) return list[0].clone();
  for (let i = 1; i < xs.length; i++)
    if (x <= xs[i]) return list[i - 1].clone().lerp(list[i], (x - xs[i - 1]) / (xs[i] - xs[i - 1]));
  return list[list.length - 1].clone();
}

/** Bilinear door-card |x| at (z, y) for a side. */
export function doorAt(m: CabinMetrics, side: 1 | -1, z: number, y: number): number {
  const f = (arr: number[], v: number) => {
    if (v <= arr[0]) return [0, 0] as const;
    for (let i = 1; i < arr.length; i++) if (v <= arr[i]) return [i - 1, (v - arr[i - 1]) / (arr[i] - arr[i - 1])] as const;
    return [arr.length - 2, 1] as const;
  };
  const [i, ti] = f(m.doorZ, z);
  const [j, tj] = f(m.doorY, y);
  const g = m.doorX[side];
  const a = lerp(g[i][j], g[i][j + 1], tj);
  const b = lerp(g[i + 1][j], g[i + 1][j + 1], tj);
  return lerp(a, b, ti);
}
