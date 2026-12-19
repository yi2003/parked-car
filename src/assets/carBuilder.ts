// Sculpted parametric car generator. One code path feeds both the instant
// procedural fallback (detail 'low') and scripts/build-vehicles.ts, which
// exports the Draco .glb assets in public/models/vehicles/ (detail 'high').
//
// The body is a loft of superellipse cross-sections along +Z: plan-view
// superellipse nose/tail, a smooth crown line (hood → cowl → belt → deck),
// real wheel-arch openings, shoulder tumblehome, and a separate greenhouse loft
// whose faces are split into glass, A/B/C pillars, roof and seals. Lamps,
// grille, plates and door seams are thin patches that follow the body
// surface, so they never z-fight or float. Every part keeps the node contract
// of docs/BLENDER_ASSET_GUIDE.md:
//
//   <root>                      origin: ground, under rear-axle center, faces +Z
//   ├── body                    paint, glass, trim, lamps, interior shell
//   │   ├── interior            dash, binnacle, seats → steering column → steering_wheel
//   │   ├── light_head / light_brake / light_reverse / turn_L / turn_R
//   │   └── cam_driver, cam_mirror_L, cam_mirror_R, cam_mirror_rear, cam_backup
//   ├── steer_FL → wheel_FL     steering pivot (Y) → spinning wheel (X, centered on the axle)
//   ├── steer_FR → wheel_FR
//   ├── wheel_RL, wheel_RR
//   └── brakes_RL, brakes_RR    non-spinning rear calipers

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { CarSpec } from '../levels/vehicles';

export type Detail = 'high' | 'low';

// ---------------------------------------------------------------------------
// Materials (named: batching and the glTF files rely on the names)
// ---------------------------------------------------------------------------

export type MatName =
  | 'paint' | 'glass' | 'glass_front' | 'trim' | 'chrome' | 'under' | 'rubber' | 'rim' | 'brake' | 'caliper'
  | 'interior' | 'headliner' | 'dash' | 'seat' | 'wheel' | 'gauge' | 'screen' | 'accent'
  | 'lamp_head' | 'lamp_tail' | 'lamp_reverse' | 'lamp_turn' | 'plate' | 'plate_ink' | 'well' | 'mirror';

function makeMaterials(paint: number, sporty: boolean): Record<MatName, THREE.Material> {
  const std = (p: THREE.MeshStandardMaterialParameters) => new THREE.MeshStandardMaterial(p);
  const m: Record<MatName, THREE.Material> = {
    paint: new THREE.MeshPhysicalMaterial({ color: paint, metalness: 0.45, roughness: 0.36, clearcoat: 1, clearcoatRoughness: 0.06 }),
    glass: new THREE.MeshPhysicalMaterial({ color: 0x0c1318, metalness: 0, roughness: 0.03, transparent: true, opacity: 0.48, side: THREE.DoubleSide, depthWrite: false }),
    glass_front: new THREE.MeshPhysicalMaterial({ color: 0x18222a, metalness: 0, roughness: 0.03, transparent: true, opacity: 0.12, side: THREE.DoubleSide, depthWrite: false }),
    trim: std({ color: 0x15171a, roughness: 0.6, metalness: 0.1 }),
    chrome: std({ color: 0xdfe3e8, roughness: 0.12, metalness: 1 }),
    under: std({ color: 0x0c0d0f, roughness: 0.95 }),
    rubber: std({ color: 0x18191b, roughness: 0.88 }),
    rim: std({ color: sporty ? 0x2b2e33 : 0xc6cbd2, roughness: sporty ? 0.35 : 0.26, metalness: 0.9 }),
    brake: std({ color: 0x6a6d71, roughness: 0.42, metalness: 0.85 }),
    caliper: std({ color: sporty ? 0xd0201c : 0x2a2c30, roughness: 0.45, metalness: 0.3 }),
    interior: std({ color: 0x25262a, roughness: 0.88 }),
    headliner: std({ color: 0x4d5056, roughness: 0.95 }),
    dash: std({ color: 0x1a1b1e, roughness: 0.82, metalness: 0.05 }),
    seat: std({ color: 0x1f2023, roughness: 0.92 }),
    wheel: std({ color: 0x2e3034, roughness: 0.55 }),
    gauge: std({ color: 0x0b0e12, roughness: 0.3, emissive: 0x8fc8ff, emissiveIntensity: 0.45 }),
    screen: std({ color: 0x06080b, roughness: 0.12, metalness: 0.2, emissive: 0x24456a, emissiveIntensity: 0.55 }),
    accent: std({ color: 0xff8a00, roughness: 0.5, emissive: 0xff7a00, emissiveIntensity: 0.35 }),
    lamp_head: std({ color: 0xe6ecf2, roughness: 0.06, metalness: 0.3, emissive: 0xfff2da, emissiveIntensity: 0.4 }),
    lamp_tail: std({ color: 0x5c0609, roughness: 0.18, emissive: 0xff1e1e, emissiveIntensity: 0.35 }),
    lamp_reverse: std({ color: 0xd9dbde, roughness: 0.12, emissive: 0xffffff, emissiveIntensity: 0 }),
    lamp_turn: std({ color: 0x8a4c08, roughness: 0.16, emissive: 0xff9a1a, emissiveIntensity: 0 }),
    plate: std({ color: 0xebebe4, roughness: 0.5 }),
    plate_ink: std({ color: 0x1a2a52, roughness: 0.6 }),
    well: std({ color: 0x0a0a0b, roughness: 1, side: THREE.DoubleSide }),
    mirror: std({ color: 0xa9b2ba, roughness: 0.04, metalness: 1 }),
  };
  for (const [k, v] of Object.entries(m)) v.name = k;
  return m;
}

// ---------------------------------------------------------------------------
// Small math helpers
// ---------------------------------------------------------------------------

/** Monotone cubic (Fritsch–Carlson) interpolation through (x, y) points: no overshoot. */
function monotone(points: [number, number][]): (x: number) => number {
  const p = [...points].sort((a, b) => a[0] - b[0]);
  const n = p.length;
  const xs = p.map((q) => q[0]);
  const ys = p.map((q) => q[1]);
  const d: number[] = [];
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
  const m = new Array<number>(n);
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) {
      m[i] = m[i + 1] = 0;
      continue;
    }
    const a = m[i] / d[i];
    const b = m[i + 1] / d[i];
    const s = a * a + b * b;
    if (s > 9) {
      const t = 3 / Math.sqrt(s);
      m[i] = t * a * d[i];
      m[i + 1] = t * b * d[i];
    }
  }
  return (x) => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0;
    while (x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i];
    const t = (x - xs[i]) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
  };
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const spow = (x: number, e: number) => Math.sign(x) * Math.abs(x) ** e;

/** Build an indexed geometry from a grid of points (rows × cols) and a face filter. */
function gridGeometry(pts: THREE.Vector3[][], keep: (i: number, k: number) => boolean = () => true, closeRing = false): THREE.BufferGeometry {
  const rows = pts.length;
  const cols = pts[0].length;
  const pos = new Float32Array(rows * cols * 3);
  pts.forEach((row, i) => row.forEach((p, k) => p.toArray(pos, (i * cols + k) * 3)));
  const idx: number[] = [];
  const kMax = closeRing ? cols : cols - 1;
  for (let i = 0; i < rows - 1; i++)
    for (let k = 0; k < kMax; k++) {
      if (!keep(i, k)) continue;
      const k1 = (k + 1) % cols;
      const a = i * cols + k;
      const b = i * cols + k1;
      const c = (i + 1) * cols + k;
      const d = (i + 1) * cols + k1;
      idx.push(a, b, c, b, d, c);
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Copy only the faces listed in `tris` (vertex indices into a shared position/normal set). */
function subset(src: THREE.BufferGeometry, tris: number[], inset = 0, flip = false): THREE.BufferGeometry {
  const p = src.getAttribute('position') as THREE.BufferAttribute;
  const n = src.getAttribute('normal') as THREE.BufferAttribute;
  const out = new Float32Array(tris.length * 3);
  const nrm = new Float32Array(tris.length * 3);
  for (let t = 0; t < tris.length; t += 3) {
    for (let j = 0; j < 3; j++) {
      const v = tris[t + (flip ? 2 - j : j)];
      const o = (t + j) * 3;
      const s = flip ? -1 : 1;
      out[o] = p.getX(v) - n.getX(v) * inset;
      out[o + 1] = p.getY(v) - n.getY(v) * inset;
      out[o + 2] = p.getZ(v) - n.getZ(v) * inset;
      nrm[o] = n.getX(v) * s;
      nrm[o + 1] = n.getY(v) * s;
      nrm[o + 2] = n.getZ(v) * s;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(out, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  return g;
}

/** Collects geometry per (parent node, material) and merges each bucket into one mesh. */
class Parts {
  private buckets = new Map<THREE.Object3D, Map<MatName, THREE.BufferGeometry[]>>();
  add(parent: THREE.Object3D, mat: MatName, geo: THREE.BufferGeometry, m?: THREE.Matrix4) {
    let g = geo.index ? geo.toNonIndexed() : geo;
    if (g === geo && m) g = geo.clone();
    for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    // Degenerate faces (collapsed loft tips) can leave zero normals; glTF needs unit vectors.
    const n = g.getAttribute('normal') as THREE.BufferAttribute;
    for (let i = 0; i < n.count; i++) if (n.getX(i) ** 2 + n.getY(i) ** 2 + n.getZ(i) ** 2 < 1e-10) n.setXYZ(i, 0, 1, 0);
    if (m) g.applyMatrix4(m);
    let byMat = this.buckets.get(parent);
    if (!byMat) this.buckets.set(parent, (byMat = new Map()));
    const list = byMat.get(mat) ?? [];
    list.push(g);
    byMat.set(mat, list);
  }
  finalize(mats: Record<MatName, THREE.Material>) {
    for (const [parent, byMat] of this.buckets) {
      for (const [mat, list] of byMat) {
        const merged = list.length === 1 ? list[0] : mergeGeometries(list)!;
        const mesh = new THREE.Mesh(merged, mats[mat]);
        mesh.name = `${parent.name}_${mat}`;
        mesh.castShadow = !mat.startsWith('glass') && parent.name !== 'interior';
        mesh.receiveShadow = true;
        parent.add(mesh);
      }
    }
  }
}

const M4 = new THREE.Matrix4();
const at = (x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) =>
  M4.clone().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ')), new THREE.Vector3(sx, sy, sz));

// ---------------------------------------------------------------------------
// Per-model design parameters
// ---------------------------------------------------------------------------

interface Design {
  sill: number; // body bottom between the arches
  bottomFront: number; // bumper bottom at the nose / tail tips
  bottomRear: number;
  pFront: number; // plan-view superellipse exponents (higher = blunter corners)
  pRear: number;
  section: number; // cross-section superellipse exponent
  tumble: number; // shoulder tuck as a fraction of the half width
  top: [number, number][]; // lower-body crown line (z, y)
  gh: { wsBase: number; roofFront: number; roofRear: number; rearBase: number; inset: number; topInset: number };
  hatch: boolean;
  doors: 2 | 4;
  cladding: boolean;
  roofRails: boolean;
  bed?: { z0: number; z1: number };
  spokes: number;
  rimScale: number;
  nose: { head: [number, number]; grille: [number, number, number]; intake: [number, number, number]; plate: number };
  tail: { y: number; h: number; vertical: boolean; plate: number; bar: boolean };
}

function designFor(s: CarSpec): Design {
  const L = s.wheelbase;
  const f = L + s.frontOverhang;
  const r = -s.rearOverhang;
  switch (s.id) {
    case 'hatchback':
      return {
        sill: 0.19, bottomFront: 0.29, bottomRear: 0.37, pFront: 7, pRear: 12, section: 6.5, tumble: 0.07,
        top: [[r, 0.84], [r + 0.06, 0.97], [r + 0.22, 1.0], [L * 0.45, 0.96], [L * 0.74, 0.92], [L + 0.25, 0.85], [f - 0.2, 0.78], [f, 0.65]],
        gh: { wsBase: L * 0.74, roofFront: L * 0.39, roofRear: -0.4, rearBase: -0.73, inset: 0.88, topInset: 0.14 },
        hatch: true, doors: 4, cladding: false, roofRails: false, spokes: 6, rimScale: 0.64,
        nose: { head: [0.8, 0.075], grille: [0.36, 0.6, 0.3], intake: [0.06, 0.26, 0.55], plate: 0.26 },
        tail: { y: 0.92, h: 0.13, vertical: false, plate: 0.62, bar: false },
      };
    case 'suv':
      return {
        sill: 0.27, bottomFront: 0.4, bottomRear: 0.45, pFront: 8, pRear: 12, section: 7, tumble: 0.06,
        top: [[r, 0.98], [r + 0.07, 1.1], [r + 0.25, 1.12], [L * 0.45, 1.1], [L * 0.75, 1.06], [L + 0.25, 1.0], [f - 0.22, 0.94], [f, 0.8]],
        gh: { wsBase: L * 0.75, roofFront: L * 0.44, roofRear: -0.55, rearBase: -0.88, inset: 0.88, topInset: 0.13 },
        hatch: true, doors: 4, cladding: true, roofRails: true, spokes: 5, rimScale: 0.66,
        nose: { head: [0.8, 0.075], grille: [0.34, 0.7, 0.42], intake: [0.06, 0.24, 0.6], plate: 0.25 },
        tail: { y: 1.04, h: 0.12, vertical: false, plate: 0.56, bar: true },
      };
    case 'pickup':
      return {
        sill: 0.34, bottomFront: 0.5, bottomRear: 0.58, pFront: 12, pRear: 20, section: 9, tumble: 0.04,
        top: [[r, 1.15], [r + 0.04, 1.24], [L * 0.1, 1.25], [L * 0.5, 1.245], [L * 0.8, 1.22], [L + 0.15, 1.19], [f - 0.15, 1.14], [f, 1.01]],
        gh: { wsBase: L * 0.8, roofFront: 2.2, roofRear: 0.5, rearBase: 0.43, inset: 0.88, topInset: 0.13 },
        hatch: false, doors: 4, cladding: true, roofRails: false, bed: { z0: r + 0.06, z1: 0.36 }, spokes: 6, rimScale: 0.62,
        nose: { head: [0.82, 0.1], grille: [0.3, 0.78, 0.56], intake: [0.04, 0.2, 0.6], plate: 0.22 },
        tail: { y: 1.02, h: 0.34, vertical: true, plate: 0.42, bar: false },
      };
    case 'coupe':
      return {
        sill: 0.15, bottomFront: 0.19, bottomRear: 0.28, pFront: 7, pRear: 9, section: 5.5, tumble: 0.09,
        top: [[r, 0.72], [r + 0.08, 0.84], [r + 0.3, 0.87], [L * 0.45, 0.84], [L * 0.78, 0.8], [L + 0.3, 0.72], [f - 0.2, 0.64], [f, 0.5]],
        gh: { wsBase: L * 0.8, roofFront: L * 0.4, roofRear: 0.2, rearBase: -0.62, inset: 0.82, topInset: 0.2 },
        hatch: false, doors: 2, cladding: false, roofRails: false, spokes: 10, rimScale: 0.72,
        nose: { head: [0.74, 0.06], grille: [0.18, 0.46, 0.3], intake: [0.04, 0.16, 0.7], plate: 0.3 },
        tail: { y: 0.79, h: 0.06, vertical: false, plate: 0.45, bar: true },
      };
    case 'sedan':
    default:
      return {
        sill: 0.2, bottomFront: 0.3, bottomRear: 0.36, pFront: 8, pRear: 10, section: 6.5, tumble: 0.07,
        top: [[r, 0.78], [r + 0.1, 0.92], [r + 0.35, 0.985], [-0.5, 0.99], [L * 0.45, 0.965], [L * 0.76, 0.93], [L + 0.3, 0.86], [f - 0.22, 0.79], [f, 0.66]],
        gh: { wsBase: L * 0.76, roofFront: L * 0.42, roofRear: -0.02, rearBase: -0.62, inset: 0.88, topInset: 0.15 },
        hatch: false, doors: 4, cladding: false, roofRails: false, spokes: 5, rimScale: 0.66,
        nose: { head: [0.8, 0.07], grille: [0.38, 0.66, 0.34], intake: [0.06, 0.26, 0.6], plate: 0.27 },
        tail: { y: 0.82, h: 0.1, vertical: false, plate: 0.45, bar: true },
      };
  }
}

// ---------------------------------------------------------------------------
// Body surface model
// ---------------------------------------------------------------------------

class BodyShape {
  readonly f: number;
  readonly r: number;
  readonly zc: number;
  readonly W: number;
  readonly top: (z: number) => number;
  private bottomBase: (z: number) => number;
  readonly ra: number;
  readonly wheelY: number;
  readonly n: number;
  /** Fascias: the loft stops `bulge` short of each tip and a domed cap closes it. */
  readonly bulge = 0.035;
  readonly zEndF: number;
  readonly zEndR: number;

  constructor(readonly s: CarSpec, readonly d: Design) {
    this.f = s.wheelbase + s.frontOverhang;
    this.r = -s.rearOverhang;
    this.zc = (this.f + this.r) / 2;
    this.W = s.width;
    this.top = monotone(d.top);
    this.ra = s.wheelRadius + (s.id === 'pickup' ? 0.07 : 0.045);
    this.wheelY = s.wheelRadius;
    this.n = d.section;
    this.zEndF = this.f - this.bulge;
    this.zEndR = this.r + this.bulge;
    const L = s.wheelbase;
    this.bottomBase = monotone([
      [this.r, d.bottomRear],
      [this.r + s.rearOverhang * 0.55, d.sill + 0.02],
      [this.ra + 0.05, d.sill],
      [L - this.ra - 0.05, d.sill],
      [this.f - s.frontOverhang * 0.55, d.sill + 0.02],
      [this.f, d.bottomFront],
    ]);
  }

  halfW(z: number): number {
    const front = z >= this.zc;
    const u = front ? (z - this.zc) / (this.f - this.zc) : (this.zc - z) / (this.zc - this.r);
    const p = front ? this.d.pFront : this.d.pRear;
    return (this.W / 2) * Math.max(0, 1 - Math.min(1, Math.abs(u)) ** p) ** (1 / p);
  }

  /** Bottom of the lower body; `arch` selects the inside of a wheel opening at its exact edge. */
  bottom(z: number, arch?: boolean): number {
    let y = this.bottomBase(z);
    for (const zw of [0, this.s.wheelbase]) {
      const dz = Math.abs(z - zw);
      const inside = arch === undefined ? dz < this.ra : arch && dz <= this.ra + 1e-9;
      if (inside) y = Math.max(y, this.wheelY + Math.sqrt(Math.max(0, this.ra * this.ra - dz * dz)));
    }
    return y;
  }

  tumble(Y: number) {
    const t = this.d.tumble;
    return 1 - t * Math.max(0, Y) ** 2 - 0.5 * t * Math.max(0, -Y) ** 3;
  }

  point(z: number, X: number, Y: number, arch?: boolean): THREE.Vector3 {
    const y0 = this.bottom(z, arch);
    const y1 = this.top(z);
    return new THREE.Vector3(this.halfW(z) * X * this.tumble(Y), y0 + ((y1 - y0) * (Y + 1)) / 2, z);
  }

  /** Normalized section coordinate Y (-1 bottom … 1 top) → |X| on the outline. */
  private xOfY(Y: number) {
    const s = Math.abs(Y) ** (this.n / 2);
    return Math.sqrt(Math.max(0, 1 - s * s)) ** (2 / this.n);
  }

  /** Half width of the outer surface at (z, y); 0 when y is outside the section. */
  sideX(z: number, y: number): number {
    const y0 = this.bottom(z);
    const y1 = this.top(z);
    if (y <= y0 || y >= y1) return 0;
    const Y = (2 * (y - y0)) / (y1 - y0) - 1;
    return this.halfW(z) * this.xOfY(Y) * this.tumble(Y);
  }

  /** Height of the upper surface at (z, x). */
  topY(z: number, x: number): number {
    const hw = this.halfW(z);
    const y0 = this.bottom(z);
    const y1 = this.top(z);
    let Y = 0.95;
    for (let it = 0; it < 6; it++) {
      const X = Math.min(1, Math.abs(x) / Math.max(1e-6, hw * this.tumble(Y)));
      const c = X ** (this.n / 2);
      Y = Math.sqrt(Math.max(0, 1 - c * c)) ** (2 / this.n);
    }
    return y0 + ((y1 - y0) * (Y + 1)) / 2;
  }

  /** Point on the domed end cap: last loft ring shrunk by `s` toward its center, pushed out to the tip. */
  capPoint(end: 1 | -1, X: number, Y: number, s: number): THREE.Vector3 {
    const zE = end === 1 ? this.zEndF : this.zEndR;
    const p = this.point(zE, X, Y);
    const yc = (this.bottom(zE) + this.top(zE)) / 2;
    return new THREE.Vector3(p.x * s, yc + (p.y - yc) * s, zE + end * this.bulge * (1 - s * s));
  }

  /** Z of the nose (end = 1) or tail (end = -1) surface at (x, y); null outside. */
  endZ(x: number, y: number, end: 1 | -1): number | null {
    const zE = end === 1 ? this.zEndF : this.zEndR;
    const yc = (this.bottom(zE) + this.top(zE)) / 2;
    const g = (s: number) => s * this.sideX(zE, yc + (y - yc) / s) - Math.abs(x);
    if (g(1) >= 0) {
      let lo = 1e-4;
      let hi = 1;
      for (let it = 0; it < 40; it++) {
        const m = (lo + hi) / 2;
        if (g(m) >= 0) hi = m;
        else lo = m;
      }
      return zE + end * this.bulge * (1 - hi * hi);
    }
    let a = this.zc;
    let b = zE;
    if (this.sideX(a, y) < Math.abs(x)) {
      // Search inward from the tip for a station that contains the point.
      let found = false;
      for (let k = 1; k <= 20 && !found; k++) {
        const z = lerp(b, this.zc, k / 20);
        if (this.sideX(z, y) >= Math.abs(x)) {
          a = z;
          found = true;
        }
      }
      if (!found) return null;
    }
    for (let it = 0; it < 40; it++) {
      const m = (a + b) / 2;
      if (this.sideX(m, y) >= Math.abs(x)) a = m;
      else b = m;
    }
    return (a + b) / 2;
  }
}

/** Arc-length-uniform ring on the unit superellipse (starts at +X mid-height, goes up). */
function sectionRing(n: number, M: number, aspect = 0.45) {
  const N = 1440;
  const pts: [number, number][] = [];
  for (let i = 0; i <= N; i++) {
    const t = (2 * Math.PI * i) / N;
    pts.push([spow(Math.cos(t), 2 / n), spow(Math.sin(t), 2 / n)]);
  }
  const cum = [0];
  for (let i = 1; i <= N; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], (pts[i][1] - pts[i - 1][1]) * aspect));
  const X: number[] = [];
  const Y: number[] = [];
  let j = 0;
  for (let k = 0; k < M; k++) {
    const target = (cum[N] * k) / M;
    while (cum[j + 1] < target) j++;
    const t = (target - cum[j]) / Math.max(1e-9, cum[j + 1] - cum[j]);
    X.push(lerp(pts[j][0], pts[j + 1][0], t));
    Y.push(lerp(pts[j][1], pts[j + 1][1], t));
  }
  return { X, Y };
}

// ---------------------------------------------------------------------------
// Builder
// ---------------------------------------------------------------------------

export interface BuildOptions {
  color?: number;
  detail?: Detail;
}

export function buildCar(spec: CarSpec, opts: BuildOptions = {}): THREE.Group {
  const detail = opts.detail ?? 'high';
  const hi = detail === 'high';
  const d = designFor(spec);
  const shape = new BodyShape(spec, d);
  const mats = makeMaterials(opts.color ?? spec.bodyColor, spec.id === 'coupe');
  const parts = new Parts();
  const L = spec.wheelbase;
  const { f, r, W } = shape;

  const root = new THREE.Group();
  root.name = `${spec.id}`;
  const body = new THREE.Group();
  body.name = 'body';
  root.add(body);
  const interior = new THREE.Group();
  interior.name = 'interior';
  body.add(interior);
  const lightNode = (name: string) => {
    const g = new THREE.Group();
    g.name = name;
    body.add(g);
    return g;
  };
  const headNode = lightNode('light_head');
  const brakeNode = lightNode('light_brake');
  const revNode = lightNode('light_reverse');
  const turnL = lightNode('turn_L');
  const turnR = lightNode('turn_R');

  // ---- Greenhouse geometry helpers (also used by the lower body's cabin opening)
  const gh = d.gh;
  const ghXb = (z: number) => shape.halfW(z) * gh.inset;
  const ghBase = (z: number) => shape.topY(z, ghXb(z)) - 0.012;
  const height = spec.height;
  const roofLine = monotone([
    [gh.rearBase, ghBase(gh.rearBase)],
    [gh.roofRear, height - 0.028],
    [(gh.roofRear + gh.roofFront) / 2, height],
    [gh.roofFront, height - 0.02],
    [gh.wsBase, ghBase(gh.wsBase)],
  ]);
  const crown = 0.03;
  const zB = spec.driverSeat.z - 0.18; // B-pillar: just behind the driver's eye

  // ---- Lower body loft
  const ring = sectionRing(d.section, hi ? 44 : 30);
  const M = ring.X.length;
  type Station = { z: number; arch?: boolean };
  const zs: Station[] = [];
  const nEnd = hi ? 26 : 14;
  const phiF = Math.acos(((shape.zEndF - shape.zc) / (f - shape.zc)) ** (d.pFront / 2));
  const phiR = Math.acos(((shape.zc - shape.zEndR) / (shape.zc - r)) ** (d.pRear / 2));
  for (let i = 0; i <= nEnd; i++) {
    const t = i / nEnd;
    zs.push({ z: shape.zc + (f - shape.zc) * Math.cos(lerp(phiF, Math.PI / 2, t)) ** (2 / d.pFront) });
    zs.push({ z: shape.zc - (shape.zc - r) * Math.cos(lerp(phiR, Math.PI / 2, t)) ** (2 / d.pRear) });
  }
  const step = hi ? 0.1 : 0.18;
  for (let z = shape.zEndR + step; z < shape.zEndF - step; z += step) zs.push({ z });
  const arches = [0, L];
  let list = zs.filter((st) => arches.every((zw) => Math.abs(st.z - zw) > shape.ra + 0.02));
  const archN = hi ? 16 : 9;
  for (const zw of arches) {
    list.push({ z: zw - shape.ra, arch: false }, { z: zw - shape.ra, arch: true }, { z: zw + shape.ra, arch: true }, { z: zw + shape.ra, arch: false });
    for (let i = 1; i < archN; i++) list.push({ z: zw - shape.ra * Math.cos((i / archN) * Math.PI), arch: true });
  }
  // Stable sort keeps each arch edge's duplicate pair in outside→inside / inside→outside order.
  list.sort((a, b) => a.z - b.z);
  list = list.filter((s, i) => i === 0 || Math.abs(s.z - list[i - 1].z) > 0.004 || s.arch !== list[i - 1].arch);
  // Split into strips at duplicate stations so arch edges stay crisp.
  const strips: Station[][] = [[list[0]]];
  for (let i = 1; i < list.length; i++) {
    const prev = list[i - 1];
    const cur = list[i];
    if (Math.abs(cur.z - prev.z) < 1e-9) {
      strips.push([prev, cur]); // the vertical step face
      strips.push([cur]);
    } else strips[strips.length - 1].push(cur);
  }
  const cab0 = gh.rearBase + 0.015;
  const cab1 = gh.wsBase - 0.015;
  const shellOuter: THREE.BufferGeometry[] = [];
  const capS = hi ? [0.86, 0.7, 0.52, 0.34, 0.17, 0] : [0.75, 0.45, 0.18, 0];
  const capRows = (end: 1 | -1) => capS.map((sc) => ({ z: (end === 1 ? shape.zEndF : shape.zEndR) + end * shape.bulge * (1 - sc * sc), pts: ring.X.map((X, k) => shape.capPoint(end, X, ring.Y[k], sc)) }));
  const rowStrips = strips
    .filter((st) => st.length >= 2)
    .map((st) => st.map((sta) => ({ z: sta.z, pts: ring.X.map((X, k) => shape.point(sta.z, X, ring.Y[k], sta.arch)) })));
  rowStrips[0].unshift(...capRows(-1).reverse());
  rowStrips[rowStrips.length - 1].push(...capRows(1));
  for (const strip of rowStrips) {
    const pts = strip.map((row) => row.pts);
    const geo = gridGeometry(pts, () => true, true);
    const buckets = new Map<MatName, number[]>();
    const shell: number[] = [];
    const idx = geo.index!.array;
    for (let t = 0; t < idx.length; t += 6) {
      const a = idx[t];
      const i = Math.floor(a / M);
      const k = a % M;
      const k1 = (k + 1) % M;
      const zMid = (strip[i].z + strip[i + 1].z) / 2;
      const Ym = (ring.Y[k] + ring.Y[k1]) / 2;
      const pa = pts[i][k];
      const pb = pts[i + 1][k1];
      const xm = (pa.x + pb.x) / 2;
      const ym = (pa.y + pb.y) / 2;
      const inCabin = zMid > cab0 && zMid < cab1;
      if (inCabin && Ym > 0.3 && Math.abs(xm) < ghXb(zMid) - 0.015) continue; // open under the greenhouse
      let mat: MatName = 'paint';
      const tip = Math.abs(zMid - shape.zc) / (zMid > shape.zc ? f - shape.zc : shape.zc - r);
      if (Ym < -0.82) mat = 'under';
      else if (tip > 0.9 && Ym < -0.62) mat = 'trim';
      else if (d.cladding && Ym < 0.15 && ym < d.sill + 0.17) mat = 'trim';
      else if (d.cladding && ym > d.sill - 0.01) {
        for (const zw of arches) if (Math.hypot(zMid - zw, ym - shape.wheelY) < shape.ra + 0.065 && Ym < 0.6) mat = 'trim';
      }
      const tri = [idx[t], idx[t + 1], idx[t + 2], idx[t + 3], idx[t + 4], idx[t + 5]];
      const arr = buckets.get(mat) ?? [];
      arr.push(...tri);
      buckets.set(mat, arr);
      if (zMid > gh.rearBase && zMid < cab1 + 0.1) shell.push(...tri);
    }
    for (const [mat, tris] of buckets) parts.add(body, mat, subset(geo, tris));
    if (shell.length) shellOuter.push(subset(geo, shell, 0.014, true));
  }
  for (const g of shellOuter) parts.add(body, 'interior', g);

  // Wheel-well liners.
  for (const zw of arches)
    for (const sx of [1, -1]) {
      const liner = new THREE.CylinderGeometry(shape.ra - 0.006, shape.ra - 0.006, spec.tireWidth + 0.16, hi ? 24 : 14, 1, true, Math.PI, Math.PI);
      liner.rotateZ(-Math.PI / 2);
      parts.add(body, 'well', liner, at((sx * spec.track) / 2, shape.wheelY, zw));
    }

  // ---- Greenhouse loft
  const nGh = hi ? 46 : 24;
  const nSide = hi ? 5 : 3; // must match sideT below
  const nCorner = hi ? 4 : 3;
  const nRoof = hi ? 10 : 6;
  const ghZ: number[] = [];
  for (let i = 0; i <= nGh; i++) ghZ.push(lerp(gh.rearBase, gh.wsBase, i / nGh));
  for (const zk of [gh.roofRear, gh.roofFront]) if (!ghZ.some((z) => Math.abs(z - zk) < 0.01)) ghZ.push(zk);
  ghZ.sort((a, b) => a - b);
  const hMax = height - ghBase((gh.roofFront + gh.roofRear) / 2);
  const ghSection = (z: number): THREE.Vector3[] => {
    const yb = ghBase(z);
    const yTop = Math.max(yb + 0.006, roofLine(z));
    const H = yTop - yb;
    const xb = ghXb(z);
    const xt = xb - gh.topInset * clamp01(H / Math.max(0.05, hMax));
    const rr = Math.min(0.085, 0.4 * H);
    const yE = yTop - crown * clamp01(H / 0.2);
    const xc = xt - rr * 0.85;
    const half: THREE.Vector3[] = [];
    // Thin belt-molding and window-seal bands; the glass gets the rest.
    const sideT = hi ? [0, 0.045, 0.35, 0.65, 0.945] : [0, 0.045, 0.945];
    for (const t of sideT) half.push(new THREE.Vector3(lerp(xb, xt, t), lerp(yb, yE - rr, t), z));
    for (let i = 0; i < nCorner; i++) {
      const t = i / nCorner;
      // Quadratic Bezier (xt, yE - rr) → (xt, yE) → (xc, yE)
      const x = (1 - t) * (1 - t) * xt + 2 * (1 - t) * t * xt + t * t * xc;
      const y = (1 - t) * (1 - t) * (yE - rr) + 2 * (1 - t) * t * yE + t * t * yE;
      half.push(new THREE.Vector3(x, y, z));
    }
    const out = [...half];
    for (let i = 0; i <= nRoof; i++) {
      const x = lerp(xc, -xc, i / nRoof);
      out.push(new THREE.Vector3(x, yE + (yTop - yE) * (1 - (x / Math.max(1e-6, xc)) ** 2), z));
    }
    for (let i = half.length - 1; i >= 0; i--) out.push(new THREE.Vector3(-half[i].x, half[i].y, z));
    return out;
  };
  {
    const pts = ghZ.map(ghSection);
    const geo = gridGeometry(pts);
    const C = pts[0].length;
    const buckets = new Map<MatName, number[]>();
    const frame: number[] = [];
    const idx = geo.index!.array;
    for (let t = 0; t < idx.length; t += 6) {
      const a = idx[t];
      const i = Math.floor(a / C);
      const k = a % C;
      const zMid = (ghZ[i] + ghZ[i + 1]) / 2;
      const kk = k < C / 2 ? k : C - 2 - k; // mirror index: 0 = belt segment
      const part = kk < nSide ? 'side' : kk < nSide + nCorner ? 'corner' : 'roof';
      const zone = zMid > gh.roofFront + 0.01 ? 'ws' : zMid < gh.roofRear - 0.01 ? 'rear' : 'roof';
      let mat: MatName;
      if (part === 'roof') mat = zone === 'ws' ? 'glass_front' : zone === 'rear' ? 'glass' : 'paint';
      else if (part === 'corner') mat = zone === 'ws' && kk > nSide ? 'glass_front' : 'paint'; // slim A-pillars
      else {
        mat = 'glass';
        if (kk === nSide - 1) mat = zone === 'ws' ? 'paint' : 'trim'; // A-pillar / upper window seal
        if (kk === 0) mat = d.doors === 2 || spec.id === 'sedan' ? 'chrome' : 'trim'; // belt molding
        if (zMid > gh.wsBase - 0.1) mat = 'trim'; // mirror sail
        if (Math.abs(zMid - zB) < 0.055 && d.doors === 4) mat = 'trim'; // B-pillar
        if (!d.hatch && !d.bed && zMid < gh.roofRear + 0.14) mat = 'paint'; // sedan C-pillar sail
        if (d.hatch && zMid < gh.rearBase + 0.24) mat = 'paint'; // D-pillar
        if (d.bed && zMid < gh.roofRear + 0.04) mat = 'paint';
      }
      const tri = [idx[t], idx[t + 1], idx[t + 2], idx[t + 3], idx[t + 4], idx[t + 5]];
      const arr = buckets.get(mat) ?? [];
      arr.push(...tri);
      buckets.set(mat, arr);
      if (!mat.startsWith('glass')) frame.push(...tri);
    }
    for (const [mat, tris] of buckets) parts.add(body, mat, subset(geo, tris));
    parts.add(body, 'headliner', subset(geo, frame, 0.016, true));
  }

  // ---- Surface patches (lamps, grille, plates, seams)
  const patch = (
    nu: number,
    nv: number,
    P: (u: number, v: number) => THREE.Vector3 | null,
    offset: number,
    outward: THREE.Vector3 | ((p: THREE.Vector3) => THREE.Vector3),
  ): THREE.BufferGeometry | null => {
    const rows: THREE.Vector3[][] = [];
    for (let i = 0; i <= nv; i++) {
      const row: THREE.Vector3[] = [];
      for (let k = 0; k <= nu; k++) {
        const p = P(k / nu, i / nv);
        if (!p) return null;
        row.push(p);
      }
      rows.push(row);
    }
    let g = gridGeometry(rows);
    const n = g.getAttribute('normal') as THREE.BufferAttribute;
    const mid = rows[nv >> 1][nu >> 1];
    const ref = typeof outward === 'function' ? outward(mid) : outward;
    const c = Math.floor(n.count / 2);
    if (n.getX(c) * ref.x + n.getY(c) * ref.y + n.getZ(c) * ref.z < 0) {
      const idx = Array.from(g.index!.array);
      for (let t = 0; t < idx.length; t += 3) [idx[t + 1], idx[t + 2]] = [idx[t + 2], idx[t + 1]];
      g.setIndex(idx);
      g.computeVertexNormals();
    }
    const p = g.getAttribute('position') as THREE.BufferAttribute;
    const nn = g.getAttribute('normal') as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) p.setXYZ(i, p.getX(i) + nn.getX(i) * offset, p.getY(i) + nn.getY(i) * offset, p.getZ(i) + nn.getZ(i) * offset);
    g = g.toNonIndexed();
    return g;
  };
  const addPatch = (parent: THREE.Object3D, mat: MatName, g: THREE.BufferGeometry | null) => g && parts.add(parent, mat, g);
  const PZ = new THREE.Vector3(0, 0, 1);
  const NZ = new THREE.Vector3(0, 0, -1);
  const front = (x: number, y: number) => {
    const z = shape.endZ(x, y, 1);
    return z === null ? null : new THREE.Vector3(x, y, z);
  };
  const back = (x: number, y: number) => {
    const z = shape.endZ(x, y, -1);
    return z === null ? null : new THREE.Vector3(x, y, z);
  };
  const side = (sx: number) => (z: number, y: number) => {
    const x = shape.sideX(z, y);
    return x <= 0 ? null : new THREE.Vector3(sx * x, y, z);
  };
  const outwardFrom = (sx: number, end: number) => (p: THREE.Vector3) => new THREE.Vector3(sx * 0.6, 0, end).normalize().add(new THREE.Vector3(Math.sign(p.x) * 0.2, 0, 0));
  const pn = hi ? 1 : 0.6;
  const nU = (k: number) => Math.max(2, Math.round(k * pn));

  // License plate with a raised border and a 3×5 pixel-font registration.
  const GLYPHS: Record<string, string> = {
    P: '111101111100100', A: '010101111101101', R: '110101110101101', K: '101101110101101',
    '3': '111001011001111', D: '110101101101110', ' ': '000000000000000',
  };
  const plate = (parent: THREE.Object3D, surf: (x: number, y: number) => THREE.Vector3 | null, py: number, out: THREE.Vector3) => {
    addPatch(parent, 'plate', patch(6, 2, (u, v) => surf(lerp(-0.26, 0.26, u), py - 0.057 + v * 0.114), 0.012, out));
    const text = 'PARK 3D';
    const px = 0.0115;
    const x0 = -(text.length * 4 - 1) * px * 0.5;
    const g: THREE.BufferGeometry[] = [];
    [...text].forEach((ch, ci) => {
      const bits = GLYPHS[ch];
      for (let row = 0; row < 5; row++)
        for (let col = 0; col < 3; col++) {
          if (bits[row * 3 + col] !== '1') continue;
          const cx = x0 + (ci * 4 + col) * px * (out.z < 0 ? -1 : 1);
          const cy = py + 0.03 - row * px * 1.25;
          const q = patch(1, 1, (u, v) => surf(cx + (u - 0.5) * px * (out.z < 0 ? -1 : 1), cy - px * 1.25 + v * px * 1.25), 0.016, out);
          if (q) g.push(q);
        }
    });
    if (g.length) parts.add(parent, 'plate_ink', mergeGeometries(g)!);
  };

  // Nose fascia, measured on the face just behind the tip.
  const nz = f - 0.1;
  const ny0 = shape.bottom(nz);
  const ny1 = shape.top(nz);
  const fy = (frac: number) => lerp(ny0, ny1, frac);
  const xo = W / 2 - 0.07;
  for (const sx of [1, -1]) {
    const [hc, hh] = d.nose.head;
    const xi = Math.min(xo - 0.24, W / 2 - (spec.id === 'pickup' ? 0.62 : 0.5));
    // Swept headlight that wraps around the corner.
    addPatch(headNode, 'lamp_head', patch(nU(12), nU(4), (u, v) => front(sx * lerp(xi, xo, u), fy(hc) - hh / 2 + u * 0.025 + v * (hh + u * 0.02)), 0.006, outwardFrom(sx, 1)));
    // Dark housing rim around it.
    addPatch(body, 'trim', patch(nU(12), 2, (u, v) => front(sx * lerp(xi - 0.015, xo + 0.01, u), fy(hc) - hh / 2 - 0.014 + u * 0.025 + v * (hh + 0.028 + u * 0.02)), 0.003, outwardFrom(sx, 1)));
    // Turn signal under the outer corner.
    addPatch(sx > 0 ? turnL : turnR, 'lamp_turn', patch(nU(5), 2, (u, v) => front(sx * lerp(xo - 0.17, xo - 0.02, u), fy(hc) - hh / 2 - 0.045 + v * 0.025 + u * 0.02), 0.006, outwardFrom(sx, 1)));
    // Side mirror housings with mirror glass + stalk.
    const mz = spec.mirrorZ;
    const my = ghBase(mz) + 0.1;
    const mx = shape.sideX(mz, ghBase(mz) - 0.04) || shape.halfW(mz) * 0.95;
    const housing = new RoundedBoxGeometry(0.15, 0.11, 0.19, hi ? 3 : 2, 0.045);
    parts.add(body, 'paint', housing, at(sx * (mx + 0.1), my, mz, 0, sx * 0.12));
    const cap = new THREE.PlaneGeometry(0.125, 0.085);
    parts.add(body, 'mirror', cap, at(sx * (mx + 0.1) + sx * 0.012, my, mz - 0.097, 0, Math.PI + sx * 0.12));
    parts.add(body, 'trim', new THREE.BoxGeometry(0.1, 0.045, 0.08), at(sx * (mx + 0.03), my - 0.03, mz + 0.02));
  }
  // Grille with chrome bars, lower intake, plate.
  {
    const [g0, g1, gw] = d.nose.grille;
    const gx = (W / 2) * gw;
    addPatch(body, 'trim', patch(nU(14), nU(4), (u, v) => front(lerp(-gx, gx, u) * (1 - 0.08 * v), lerp(fy(g0), fy(g1), v)), 0.005, PZ));
    const bars = spec.id === 'pickup' ? 3 : spec.id === 'coupe' ? 0 : 2;
    for (let b = 1; b <= bars; b++) {
      const yb = lerp(fy(g0), fy(g1), b / (bars + 1));
      addPatch(body, 'chrome', patch(nU(14), 1, (u, v) => front(lerp(-gx * 0.96, gx * 0.96, u), yb - 0.008 + v * 0.016), 0.009, PZ));
    }
    const [i0, i1, iw] = d.nose.intake;
    addPatch(body, 'trim', patch(nU(14), 2, (u, v) => front(lerp(-iw, iw, u) * (W / 2), lerp(fy(i0), fy(i1), v)), 0.005, PZ));
    plate(body, front, fy(d.nose.plate), PZ);
  }
  // Tail.
  {
    const tz = r + 0.1;
    const ty0 = shape.bottom(tz);
    const th = d.tail.h;
    const ty = Math.min(d.tail.y, shape.top(shape.zEndR) - 0.03 - th / 2); // stay below the deck edge
    const txo = W / 2 - 0.05;
    for (const sx of [1, -1]) {
      const txi = d.tail.vertical ? txo - 0.13 : txo - (spec.id === 'coupe' ? 0.5 : 0.38);
      addPatch(brakeNode, 'lamp_tail', patch(nU(10), nU(4), (u, v) => back(sx * lerp(txi, txo, u), ty - th / 2 + v * th + (d.tail.vertical ? 0 : u * 0.015)), 0.006, outwardFrom(sx, -1)));
      addPatch(body, 'trim', patch(nU(10), 2, (u, v) => back(sx * lerp(txi - 0.012, txo + 0.008, u), ty - th / 2 - 0.012 + v * (th + 0.024) + (d.tail.vertical ? 0 : u * 0.015)), 0.003, outwardFrom(sx, -1)));
      const ry = d.tail.vertical ? ty - th / 2 + 0.09 : ty - th / 2 - 0.045;
      const rx0 = d.tail.vertical ? txi + 0.015 : txi + 0.03;
      addPatch(revNode, 'lamp_reverse', patch(3, 1, (u, v) => back(sx * lerp(rx0, rx0 + 0.1, u), ry + v * 0.035), d.tail.vertical ? 0.009 : 0.006, outwardFrom(sx, -1)));
      const tny = d.tail.vertical ? ty + th / 2 - 0.08 : ty - th / 2 - 0.045;
      addPatch(sx > 0 ? turnL : turnR, 'lamp_turn', patch(3, 1, (u, v) => back(sx * lerp(txo - 0.13, txo - 0.02, u), tny + v * 0.035), d.tail.vertical ? 0.009 : 0.006, outwardFrom(sx, -1)));
      // Exhaust tip.
      if (spec.id !== 'pickup' || sx < 0) {
        const ex = sx * (W / 2 - 0.36);
        const ey = ty0 + 0.07;
        const ez = shape.endZ(ex, ey + 0.02, -1);
        if (ez !== null && (spec.id === 'coupe' || sx < 0)) {
          const tip = new THREE.CylinderGeometry(0.038, 0.04, 0.12, hi ? 16 : 10, 1, true);
          tip.rotateX(Math.PI / 2);
          parts.add(body, 'chrome', tip, at(ex, ey, ez - 0.01));
          const inner = new THREE.CircleGeometry(0.034, hi ? 16 : 10);
          parts.add(body, 'under', inner, at(ex, ey, ez - 0.05, 0, Math.PI));
        }
      }
    }
    if (d.tail.bar) {
      const bx = W / 2 - (spec.id === 'coupe' ? 0.55 : 0.43);
      addPatch(brakeNode, 'lamp_tail', patch(nU(16), 1, (u, v) => back(lerp(-bx, bx, u), ty + th / 2 - 0.028 + v * 0.02), 0.005, NZ));
    }
    plate(body, back, lerp(ty0, ty - th / 2, d.tail.plate), NZ);
    // Diffuser / lower valance.
    addPatch(body, 'trim', patch(nU(14), 2, (u, v) => back(lerp(-1, 1, u) * (W / 2 - 0.3), ty0 + 0.015 + v * 0.07), 0.004, NZ));
  }

  // Door seams and handles. The B-pillar sits just behind the driver's eye;
  // rear doors wrap over the rear arch (cut line from the arch top to the belt).
  const beltAt = (z: number) => ghBase(z) - 0.015;
  const archTop = shape.wheelY + shape.ra + 0.02;
  const zFront = Math.min(gh.wsBase - 0.06, L - shape.ra - 0.12);
  const zRear = d.bed ? gh.rearBase + 0.06 : d.doors === 4 ? 0.08 : spec.driverSeat.z - 0.2;
  const seamLines: [number, number, number][] = [[zFront, d.sill + 0.04, beltAt(zFront)]]; // z, yLow, yHigh
  if (d.doors === 4) seamLines.push([zB, d.sill + 0.04, beltAt(zB)]);
  seamLines.push([zRear, Math.abs(zRear) < shape.ra ? archTop : d.sill + 0.04, beltAt(zRear)]);
  const handles = d.doors === 4 ? [zB + 0.16, zRear + 0.16] : [zRear + 0.2];
  for (const sx of [1, -1]) {
    for (const [z, y0, y1] of seamLines) addPatch(body, 'trim', patch(1, nU(8), (u, v) => side(sx)(z - 0.004 + u * 0.008, lerp(y0, y1, v)), 0.0025, new THREE.Vector3(sx, 0, 0)));
    for (const hz of handles) {
      const hy = beltAt(hz) - 0.11;
      addPatch(body, d.doors === 2 || spec.id === 'sedan' ? 'chrome' : 'paint', patch(3, 1, (u, v) => side(sx)(hz - 0.075 + u * 0.15, hy - 0.013 + v * 0.026), 0.009, new THREE.Vector3(sx, 0, 0)));
      addPatch(body, 'trim', patch(3, 1, (u, v) => side(sx)(hz - 0.08 + u * 0.16, hy - 0.018 + v * 0.036), 0.003, new THREE.Vector3(sx, 0, 0)));
    }
  }

  // Roof rails, pickup bed cover, rear spoiler lip.
  if (d.roofRails) {
    for (const sx of [1, -1]) {
      const z0 = gh.roofRear + 0.08;
      const z1 = gh.roofFront - 0.06;
      const x = ghXb((z0 + z1) / 2) - gh.topInset - 0.02;
      const rail = new RoundedBoxGeometry(0.035, 0.035, z1 - z0, 2, 0.012);
      parts.add(body, 'trim', rail, at(sx * x, height + 0.012, (z0 + z1) / 2));
      for (const zf of [z0 + 0.06, z1 - 0.06]) parts.add(body, 'trim', new THREE.BoxGeometry(0.03, 0.04, 0.05), at(sx * x, height - 0.01, zf));
    }
  }
  if (d.bed) {
    const bx = W / 2 - 0.08;
    addPatch(body, 'trim', patch(nU(8), nU(10), (u, v) => {
      const x = lerp(-bx, bx, u);
      const z = lerp(d.bed!.z0, d.bed!.z1, v);
      return new THREE.Vector3(x, shape.topY(z, x), z);
    }, 0.006, new THREE.Vector3(0, 1, 0)));
  }

  // ---- Interior (cockpit view)
  {
    const seat = spec.driverSeat;
    const eye = spec.eyeHeight;
    const belt = ghBase(seat.z + 0.6);
    const zDash = seat.z + 0.7;
    // Keep the dash under the sightline to the hood ahead of the front axle.
    const hoodZ = L + 0.2;
    const hoodY = shape.top(hoodZ);
    const sight = (z: number) => eye + ((hoodY - eye) * (z - seat.z)) / (hoodZ - seat.z);
    const dashTop = Math.min(belt - 0.005, sight(zDash) - 0.07);
    const zWs = gh.wsBase - 0.02;
    const wsY = ghBase(zWs);
    const dashW = 2 * (shape.halfW(zDash) * gh.inset - 0.04);
    const prof = new THREE.Shape();
    prof.moveTo(zDash, dashTop - 0.05);
    prof.quadraticCurveTo(zDash - 0.015, dashTop + 0.005, zDash + 0.06, dashTop);
    prof.quadraticCurveTo(lerp(zDash, zWs, 0.5), dashTop + 0.01, zWs, Math.min(dashTop - 0.01, wsY + 0.01));
    prof.lineTo(zWs - 0.06, dashTop - 0.4);
    prof.lineTo(zDash + 0.12, dashTop - 0.36);
    prof.quadraticCurveTo(zDash - 0.04, dashTop - 0.2, zDash, dashTop - 0.05);
    const dash = new THREE.ExtrudeGeometry(prof, { depth: dashW - 0.06, bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.02, bevelSegments: 2, curveSegments: hi ? 10 : 5 });
    dash.applyMatrix4(new THREE.Matrix4().makeRotationY(-Math.PI / 2));
    dash.translate(dashW / 2 - 0.03, 0, 0);
    parts.add(interior, 'dash', dash);
    // Instrument binnacle (hood over the cluster) and gauges.
    const bin = new THREE.CylinderGeometry(0.15, 0.15, 0.17, hi ? 20 : 12, 1, true, -Math.PI / 2, Math.PI);
    bin.rotateX(-Math.PI / 2); // upper half-shell, axis along Z
    parts.add(interior, 'dash', bin, at(seat.x, dashTop - 0.005, zDash + 0.1, 0, 0, 0, 1, 0.42, 1));
    for (const gx of [-0.06, 0.06]) {
      const gauge = new THREE.CircleGeometry(0.04, hi ? 24 : 12);
      parts.add(interior, 'gauge', gauge, at(seat.x + gx, dashTop + 0.028, zDash + 0.13, -0.3, Math.PI));
    }
    // Center touchscreen + console.
    parts.add(interior, 'screen', new RoundedBoxGeometry(0.26, 0.16, 0.02, 2, 0.008), at(0, dashTop + 0.055, zDash + 0.1, -0.35));
    // Air vents and a satin trim strip across the dash face.
    for (const vx of [-0.62, -0.16, 0.16, 0.62].map((v) => v * (dashW / 1.6))) parts.add(interior, 'trim', new RoundedBoxGeometry(0.17, 0.05, 0.05, 2, 0.012), at(vx, dashTop - 0.065, zDash - 0.02));
    parts.add(interior, 'chrome', new THREE.BoxGeometry(dashW - 0.2, 0.008, 0.02), at(0, dashTop - 0.105, zDash - 0.02));
    parts.add(interior, 'dash', new RoundedBoxGeometry(0.22, 0.2, 0.6, 2, 0.04), at(0, eye - 0.78, seat.z + 0.15));
    // Seats.
    const cushion = eye - 0.74;
    const seatRow = (z: number, xs: number[], width: number) => {
      for (const x of xs) {
        parts.add(interior, 'seat', new RoundedBoxGeometry(width, 0.13, 0.5, 2, 0.05), at(x, cushion, z + 0.02));
        parts.add(interior, 'seat', new RoundedBoxGeometry(width * 0.96, 0.64, 0.13, 2, 0.05), at(x, cushion + 0.34, z - 0.26, -0.2));
        parts.add(interior, 'seat', new RoundedBoxGeometry(0.26, 0.17, 0.1, 2, 0.04), at(x, cushion + 0.74, z - 0.35, -0.12));
      }
    };
    seatRow(seat.z, [seat.x, -seat.x], 0.5);
    if (d.doors === 4) seatRow(seat.z - 0.88, [0.36, -0.36], 0.58);
    // Steering column + wheel (local +Z is the column axis, toward the windshield).
    const column = new THREE.Group();
    column.name = 'steering_column';
    column.position.set(seat.x, eye - 0.4, seat.z + 0.52);
    column.rotation.x = 0.42;
    interior.add(column);
    parts.add(column, 'trim', new THREE.CylinderGeometry(0.03, 0.04, 0.32, 12).rotateX(Math.PI / 2), at(0, 0, 0.2));
    const sw = new THREE.Group();
    sw.name = 'steering_wheel';
    column.add(sw);
    parts.add(sw, 'wheel', new THREE.TorusGeometry(0.178, 0.019, hi ? 12 : 8, hi ? 48 : 28));
    parts.add(sw, 'seat', new THREE.CylinderGeometry(0.065, 0.07, 0.05, hi ? 20 : 12).rotateX(Math.PI / 2), at(0, 0, 0.012));
    for (const a of [0, Math.PI, -Math.PI / 2]) {
      const spoke = new RoundedBoxGeometry(0.13, 0.032, 0.022, 1, 0.01);
      parts.add(sw, 'trim', spoke, at(Math.cos(a) * 0.12, Math.sin(a) * 0.12, 0.008, 0, 0, a));
    }
    parts.add(sw, 'accent', new THREE.BoxGeometry(0.03, 0.028, 0.042), at(0, 0.178, 0));
    // Interior rear-view mirror at the top of the windshield.
    const rmZ = seat.z + 0.6;
    const rmY = roofLine(rmZ) - 0.05;
    parts.add(interior, 'trim', new RoundedBoxGeometry(0.17, 0.05, 0.026, 2, 0.012), at(0, rmY, rmZ));
    parts.add(interior, 'mirror', new THREE.PlaneGeometry(0.156, 0.038), at(0, rmY, rmZ - 0.014, 0, Math.PI));
    // Camera anchors (local +Z is the viewing direction).
    const anchor = (name: string, x: number, y: number, z: number, yaw = 0, pitch = 0) => {
      const o = new THREE.Object3D();
      o.name = name;
      o.position.set(x, y, z);
      o.rotation.set(pitch, yaw, 0, 'YXZ');
      body.add(o);
    };
    anchor('cam_driver', seat.x, eye, seat.z);
    const mz = spec.mirrorZ;
    const my = ghBase(mz) + 0.1;
    const mx = (shape.sideX(mz, ghBase(mz) - 0.04) || shape.halfW(mz) * 0.95) + 0.1;
    anchor('cam_mirror_L', mx + 0.012, my, mz - 0.125, Math.PI - 0.18, 0.04);
    anchor('cam_mirror_R', -mx - 0.012, my, mz - 0.125, Math.PI + 0.18, 0.04);
    anchor('cam_mirror_rear', 0, rmY, rmZ - 0.04, Math.PI, 0.03);
    const by = lerp(shape.bottom(r + 0.1), d.tail.y - d.tail.h / 2, d.tail.plate) + 0.1;
    anchor('cam_backup', 0, by, (shape.endZ(0, by, -1) ?? r) - 0.03, Math.PI, 0.55);
  }

  // ---- Wheels
  const wheel = wheelParts(spec, d, hi);
  const makeWheel = (name: string, left: boolean) => {
    const g = new THREE.Group();
    g.name = name;
    const flip = left ? at(0, 0, 0) : at(0, 0, 0, 0, Math.PI);
    parts.add(g, 'rubber', wheel.tire, flip);
    parts.add(g, 'rim', wheel.rim, flip);
    parts.add(g, 'brake', wheel.disc, flip);
    return g;
  };
  const caliper = (parent: THREE.Object3D, left: boolean) => {
    const rr = spec.wheelRadius * d.rimScale;
    const sx = left ? 1 : -1;
    parts.add(parent, 'caliper', new RoundedBoxGeometry(0.05, 0.14, 0.09, 1, 0.015), at(sx * 0.015, rr * 0.55, -rr * 0.5, -0.8));
  };
  const t = spec.track / 2;
  for (const [name, x, z, left, steer] of [
    ['FL', t, L, true, true],
    ['FR', -t, L, false, true],
    ['RL', t, 0, true, false],
    ['RR', -t, 0, false, false],
  ] as const) {
    const w = makeWheel(`wheel_${name}`, left);
    if (steer) {
      const pivot = new THREE.Group();
      pivot.name = `steer_${name}`;
      pivot.position.set(x, shape.wheelY, z);
      pivot.add(w);
      caliper(pivot, left);
      root.add(pivot);
    } else {
      w.position.set(x, shape.wheelY, z);
      const holder = new THREE.Group();
      holder.name = `brakes_${name}`;
      holder.position.copy(w.position);
      caliper(holder, left);
      root.add(w, holder);
    }
  }

  parts.finalize(mats);
  return root;
}

/** Tire (lathe with rounded shoulders + tread grooves), spoked rim, brake disc; outer face +X. */
function wheelParts(spec: CarSpec, d: Design, hi: boolean) {
  const R = spec.wheelRadius;
  const w = spec.tireWidth;
  const rimR = R * d.rimScale;
  const seg = hi ? 40 : 24;
  // Profile (radius, axial) from the inner bead to the outer bead.
  const prof: THREE.Vector2[] = [];
  const hw = w / 2;
  const push = (rad: number, ax: number) => prof.push(new THREE.Vector2(rad, ax));
  push(rimR * 0.98, -hw * 0.86);
  push(lerp(rimR, R, 0.45), -hw - 0.006);
  push(R - 0.035, -hw + 0.002);
  push(R - 0.012, -hw + 0.016);
  const grooves = hi ? [-0.45, 0, 0.45] : [];
  push(R, -hw + 0.04);
  for (const gq of grooves) {
    const ax = gq * hw;
    push(R, ax - 0.01);
    push(R - 0.008, ax - 0.006);
    push(R - 0.008, ax + 0.006);
    push(R, ax + 0.01);
  }
  push(R, hw - 0.04);
  push(R - 0.012, hw - 0.016);
  push(R - 0.035, hw - 0.002);
  push(lerp(rimR, R, 0.45), hw + 0.006);
  push(rimR * 0.98, hw * 0.86);
  const tire = new THREE.LatheGeometry(prof, seg);
  tire.rotateZ(-Math.PI / 2);

  // Rim face: disc with spoke windows, extruded and turned to face +X.
  const face = new THREE.Shape();
  face.absarc(0, 0, rimR, 0, Math.PI * 2, false);
  const N = d.spokes;
  const hubR = rimR * 0.3;
  for (let k = 0; k < N; k++) {
    const a0 = (k / N) * Math.PI * 2;
    const a1 = ((k + 1) / N) * Math.PI * 2;
    const wOut = (N > 6 ? 0.06 : 0.11) * (5 / N);
    const wIn = (N > 6 ? 0.16 : 0.3) * (5 / N);
    const hole = new THREE.Path();
    const outR = rimR * 0.86;
    const steps = hi ? 8 : 4;
    for (let i = 0; i <= steps; i++) {
      const a = lerp(a0 + wOut, a1 - wOut, i / steps);
      const p = [Math.cos(a) * outR, Math.sin(a) * outR] as const;
      if (i === 0) hole.moveTo(p[0], p[1]);
      else hole.lineTo(p[0], p[1]);
    }
    for (let i = steps; i >= 0; i--) {
      const a = lerp(a0 + wIn, a1 - wIn, i / steps);
      hole.lineTo(Math.cos(a) * hubR * 1.35, Math.sin(a) * hubR * 1.35);
    }
    face.holes.push(hole);
  }
  const rimFace = new THREE.ExtrudeGeometry(face, { depth: 0.024, bevelEnabled: true, bevelThickness: 0.006, bevelSize: 0.006, bevelSegments: 1, curveSegments: hi ? 36 : 20 });
  rimFace.rotateY(Math.PI / 2);
  rimFace.translate(hw * 0.42, 0, 0);
  const barrel = new THREE.CylinderGeometry(rimR * 0.985, rimR * 0.985, w * 0.86, seg, 1, true);
  barrel.rotateZ(Math.PI / 2);
  const lip = new THREE.TorusGeometry(rimR * 0.985, 0.008, 6, seg);
  lip.rotateY(Math.PI / 2);
  lip.translate(hw * 0.55, 0, 0);
  const hub = new THREE.CylinderGeometry(hubR * 0.55, hubR * 0.65, 0.03, hi ? 18 : 10);
  hub.rotateZ(Math.PI / 2);
  hub.translate(hw * 0.42 + 0.03, 0, 0);
  const rim = mergeGeometries([rimFace, barrel, lip, hub].map((g) => {
    const x = g.index ? g.toNonIndexed() : g;
    for (const k of Object.keys(x.attributes)) if (k !== 'position' && k !== 'normal') x.deleteAttribute(k);
    return x;
  }))!;
  const disc = new THREE.CylinderGeometry(rimR * 0.78, rimR * 0.78, 0.026, seg);
  disc.rotateZ(Math.PI / 2);
  disc.translate(-0.01, 0, 0);
  return { tire, rim, disc };
}
