// Detailed driver's-view cockpit, built at runtime from Three.js geometry and
// procedural textures and fitted to each body with the cabin measurements in
// cabinMetrics.ts. It replaces the .glb's simple cabin on the player's car only
// (exterior untouched):
//   • sculpted two-tier dash: anti-glare upper pad with a stitched lip, satin
//     trim strip, knee bolster, glovebox with latch, four louvred vents;
//   • instrument binnacle with a live canvas cluster (tach, speedo, MID);
//   • 3-spoke wheel (grip bolsters, 12 o'clock stripe, airbag hub with badge,
//     thumb buttons) on a column shroud with stalks; it turns with the wheel;
//   • bezel-mounted infotainment screen with buttons and knobs, centre console
//     with shifter and lit P R N D strip, cupholders, armrest, seats;
//   • fabric A-pillar trims (tweeters, grab handle), header, visors, interior
//     mirror, door cards (sill, body-colour flange, armrest, pull, switches,
//     speaker), wipers and windshield frit.
// Static parts are merged per material (about 15 draw calls); everything lives
// on the interior render layer, so mirror and backup feeds never show it.

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { CarSpec } from '../../levels/vehicles';
import type { Lighting } from '../../levels/scenarios';
import { LAYER_INTERIOR, type VehicleRig } from '../../assets/vehicleLoader';
import { doorAt, measureCabin, wsAt, type CabinMetrics } from './cabinMetrics';
import { brushedTexture, fritTexture, grainTexture, leatherTexture, perforatedTexture, stitchTexture, weaveTexture } from './cockpitTextures';
import { CockpitDisplayState, drawCluster, drawEmblem, drawGearStrip, drawScreen, type CockpitReading } from './cockpitDisplays';

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (e0: number, e1: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

type MatKey = 'soft' | 'leather' | 'brushed' | 'chrome' | 'gloss' | 'fabric' | 'vent' | 'rubber' | 'stitch' | 'perf' | 'frit' | 'mirror' | 'accent' | 'paint' | 'seat';

/** Lighting-dependent fill so the cabin never goes muddy against a bright sky. */
const CABIN_FILL: Record<Lighting, number> = { day: 0.05, overcast: 0.07, dusk: 0.1, garage: 0.12 };
const GLOW: Record<Lighting, number> = { day: 1.15, overcast: 1.0, dusk: 0.85, garage: 0.85 };

function canvas(w: number, h: number): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

/** Give a geometry the attribute set every merged batch shares (position, normal, uv, color). */
function prep(g: THREE.BufferGeometry, color = 0xffffff): THREE.BufferGeometry {
  let geo = g.index ? g.toNonIndexed() : g;
  if (geo !== g) g.dispose();
  if (!geo.getAttribute('normal')) geo.computeVertexNormals();
  const n = geo.getAttribute('position').count;
  if (!geo.getAttribute('uv')) geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 2), 2));
  if (!geo.getAttribute('color')) {
    const c = new THREE.Color(color);
    const a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) c.toArray(a, i * 3);
    geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  }
  for (const k of Object.keys(geo.attributes)) if (!['position', 'normal', 'uv', 'color'].includes(k)) geo.deleteAttribute(k);
  geo = geo.clearGroups() ?? geo;
  return geo;
}

/** Indexed grid surface; f(u, v) → point, col(u, v) → vertex color. UVs in metres × `uvScale`. */
function grid(nu: number, nv: number, f: (u: number, v: number) => THREE.Vector3, col: (u: number, v: number) => number, uvScale = 8): THREE.BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  const cols: number[] = [];
  const c = new THREE.Color();
  const pts: THREE.Vector3[][] = [];
  for (let j = 0; j <= nv; j++) {
    const row: THREE.Vector3[] = [];
    for (let i = 0; i <= nu; i++) row.push(f(i / nu, j / nv));
    pts.push(row);
  }
  // Arc-length UVs so textures don't stretch.
  const vLen: number[][] = pts.map(() => []);
  for (let i = 0; i <= nu; i++) {
    let acc = 0;
    for (let j = 0; j <= nv; j++) {
      if (j) acc += pts[j][i].distanceTo(pts[j - 1][i]);
      vLen[j][i] = acc;
    }
  }
  for (let j = 0; j <= nv; j++) {
    let acc = 0;
    for (let i = 0; i <= nu; i++) {
      if (i) acc += pts[j][i].distanceTo(pts[j][i - 1]);
      const p = pts[j][i];
      pos.push(p.x, p.y, p.z);
      uv.push(acc * uvScale, vLen[j][i] * uvScale);
      c.setHex(col(i / nu, j / nv));
      cols.push(c.r, c.g, c.b);
    }
  }
  const idx: number[] = [];
  for (let j = 0; j < nv; j++)
    for (let i = 0; i < nu; i++) {
      const a = j * (nu + 1) + i;
      const b = a + 1;
      const d = a + nu + 1;
      const e = d + 1;
      idx.push(a, d, b, b, d, e);
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  OPEN.add(g);
  return g;
}

/** Open surfaces from grid(): add() turns them toward the driver's eye. */
const OPEN = new WeakSet<THREE.BufferGeometry>();

function flipWinding(g: THREE.BufferGeometry) {
  const idx = g.index!;
  for (let i = 0; i < idx.count; i += 3) {
    const b = idx.getX(i + 1);
    idx.setX(i + 1, idx.getX(i + 2));
    idx.setX(i + 2, b);
  }
  g.computeVertexNormals();
}

function triNormal(g: THREE.BufferGeometry, t: number, a: THREE.Vector3) {
  const p = g.getAttribute('position');
  const i = g.index!;
  a.fromBufferAttribute(p, i.getX(t * 3));
  const b = new THREE.Vector3().fromBufferAttribute(p, i.getX(t * 3 + 1)).sub(a);
  const c = new THREE.Vector3().fromBufferAttribute(p, i.getX(t * 3 + 2)).sub(a);
  return b.cross(c);
}

/** Make an open indexed surface face `eye` (by majority of its triangles). */
function faceToward(g: THREE.BufferGeometry, eye: THREE.Vector3) {
  OPEN.delete(g);
  const a = new THREE.Vector3();
  let score = 0;
  const n = g.index!.count / 3;
  for (let t = 0; t < n; t++) score += Math.sign(triNormal(g, t, a).dot(eye.clone().sub(a)));
  if (score < 0) flipWinding(g);
  return g;
}

/** Make a closed indexed surface face outward (positive signed volume about its centroid). */
function faceOutward(g: THREE.BufferGeometry) {
  OPEN.delete(g);
  g.computeBoundingBox();
  const c = g.boundingBox!.getCenter(new THREE.Vector3());
  const a = new THREE.Vector3();
  let vol = 0;
  const n = g.index!.count / 3;
  for (let t = 0; t < n; t++) vol += triNormal(g, t, a).dot(a.sub(c));
  if (vol < 0) flipWinding(g);
  return g;
}

/** Tube with an arbitrary closed cross-section (`sec` in the local [side, up] plane) along a path. */
function sweep(path: THREE.Vector3[], up: (i: number) => THREE.Vector3, sec: [number, number][], uvScale = 8): THREE.BufferGeometry {
  const g = grid(
    sec.length - 1,
    path.length - 1,
    (u, v) => {
      const i = Math.round(v * (path.length - 1));
      const k = Math.round(u * (sec.length - 1));
      const t = path[Math.min(path.length - 1, i + 1)].clone().sub(path[Math.max(0, i - 1)]).normalize();
      const n = up(i).clone().sub(t.clone().multiplyScalar(up(i).dot(t))).normalize();
      const side = new THREE.Vector3().crossVectors(t, n).normalize();
      return path[i].clone().addScaledVector(side, sec[k][0]).addScaledVector(n, sec[k][1]);
    },
    () => 0xffffff,
    uvScale,
  );
  OPEN.delete(g);
  // Outward when the first triangle's normal points away from the path.
  const a = new THREE.Vector3();
  if (triNormal(g, 0, a).dot(a.clone().sub(path[0])) < 0) flipWinding(g);
  return g;
}

/** Rounded-rectangle (optionally with a rounded-rectangle hole) shape centred on the origin. */
function roundedShape(w: number, h: number, r: number, hole?: [number, number, number]): THREE.Shape {
  const path = (p: THREE.Path, w: number, h: number, r: number, cw: boolean) => {
    const x = -w / 2;
    const y = -h / 2;
    if (!cw) {
      p.moveTo(x + r, y);
      p.lineTo(x + w - r, y);
      p.quadraticCurveTo(x + w, y, x + w, y + r);
      p.lineTo(x + w, y + h - r);
      p.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
      p.lineTo(x + r, y + h);
      p.quadraticCurveTo(x, y + h, x, y + h - r);
      p.lineTo(x, y + r);
      p.quadraticCurveTo(x, y, x + r, y);
    } else {
      p.moveTo(x + r, y);
      p.quadraticCurveTo(x, y, x, y + r);
      p.lineTo(x, y + h - r);
      p.quadraticCurveTo(x, y + h, x + r, y + h);
      p.lineTo(x + w - r, y + h);
      p.quadraticCurveTo(x + w, y + h, x + w, y + h - r);
      p.lineTo(x + w, y + r);
      p.quadraticCurveTo(x + w, y, x + w - r, y);
      p.lineTo(x + r, y);
    }
  };
  const s = new THREE.Shape();
  path(s, w, h, r, false);
  if (hole) {
    const hp = new THREE.Path();
    path(hp, hole[0], hole[1], hole[2], true);
    s.holes.push(hp);
  }
  return s;
}

function extrude(shape: THREE.Shape, depth: number, bevel = 0, curveSegments = 3): THREE.BufferGeometry {
  return new THREE.ExtrudeGeometry(shape, {
    depth,
    curveSegments,
    bevelEnabled: bevel > 0,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 1,
  });
}

/** Rescale a grid's UVs to 0…1 (displays map a whole canvas). */
function normalizeUv(g: THREE.BufferGeometry) {
  const uv = g.getAttribute('uv') as THREE.BufferAttribute;
  let mu = 0;
  let mv = 0;
  for (let i = 0; i < uv.count; i++) {
    mu = Math.max(mu, uv.getX(i));
    mv = Math.max(mv, uv.getY(i));
  }
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) / (mu || 1), uv.getY(i) / (mv || 1));
}

/** Matrix that puts local +Z along `normal` and local +Y along `up` at `p`. */
function frame(p: THREE.Vector3, normal: THREE.Vector3, up: THREE.Vector3): THREE.Matrix4 {
  const z = normal.clone().normalize();
  const x = new THREE.Vector3().crossVectors(up, z).normalize();
  const y = new THREE.Vector3().crossVectors(z, x).normalize();
  return new THREE.Matrix4().makeBasis(x, y, z).setPosition(p);
}

export interface CockpitOptions {
  level: string;
  lighting: Lighting;
}

export class Cockpit {
  readonly group = new THREE.Group();
  /** Rotating steering wheel (driven through rig.steeringWheel). */
  readonly wheel = new THREE.Group();
  readonly metrics: CabinMetrics;
  readonly state = new CockpitDisplayState();
  private mats = {} as Record<MatKey, THREE.MeshStandardMaterial>;
  private parts = new Map<MatKey, THREE.BufferGeometry[]>();
  private wheelParts = new Map<MatKey, THREE.BufferGeometry[]>();
  private displays: { canvas: HTMLCanvasElement; tex: THREE.CanvasTexture; draw: () => void; kind: 'cluster' | 'screen' | 'strip' }[] = [];
  private level: string;
  /** Key layout values (model frame), exposed for tests. */
  readonly layout: { dashTop: number; zDash: number; sight: (z: number) => number; wheelCenter: THREE.Vector3 };

  constructor(
    private rig: VehicleRig,
    private spec: CarSpec,
    opts: CockpitOptions,
  ) {
    this.level = opts.level;
    const m = (this.metrics = measureCabin(rig, spec));
    this.group.name = 'cockpit';
    this.makeMaterials(opts.lighting);

    const E = m.eye;
    const ex = E.x;
    const zD = Math.min(E.z + 0.7, wsAt(m, m.wsBase, ex).z - 0.2);
    const sight = (z: number) => E.y + ((m.hood.y - E.y) * (z - E.z)) / (m.hood.z - E.z);
    const T = Math.min(m.belt - 0.005, sight(zD) - 0.07);
    const wheelCenter = V(ex, E.y - 0.42, E.z + 0.5);
    this.layout = { dashTop: T, zDash: zD, sight, wheelCenter };

    this.buildDash(m, T, zD, sight);
    this.buildWheel(wheelCenter);
    this.buildConsole(m, zD);
    this.buildSeats(m);
    for (const s of [1, -1] as const) this.buildDoor(m, s, zD);
    this.buildPillarsAndHeader(m);
    this.buildWindshieldBits(m);
    this.finish();

    // Fit into the body (the model frame and the body's local frame may differ).
    this.attach();
  }

  // -------------------------------------------------------------------------
  // Materials

  private makeMaterials(lighting: Lighting) {
    const grain = grainTexture();
    const leather = leatherTexture();
    const weave = weaveTexture();
    const brushed = brushedTexture();
    const fill = new THREE.Color(0x8a96a8).multiplyScalar(CABIN_FILL[lighting]);
    const std = (o: THREE.MeshStandardMaterialParameters) => new THREE.MeshStandardMaterial({ vertexColors: true, emissive: fill, ...o });
    const paint = this.rig.paint[0] as THREE.MeshStandardMaterial | undefined;
    this.mats = {
      soft: std({ color: 0xffffff, roughness: 0.85, metalness: 0, bumpMap: grain, bumpScale: 0.06 }),
      leather: std({ color: 0xffffff, roughness: 0.6, metalness: 0, bumpMap: leather, bumpScale: 0.1 }),
      seat: std({ color: 0xffffff, roughness: 0.8, bumpMap: weave, bumpScale: 0.12 }),
      fabric: std({ color: 0xffffff, roughness: 0.95, bumpMap: weave, bumpScale: 0.12 }),
      brushed: std({ color: 0xb9bfc7, roughness: 0.55, metalness: 0.75, roughnessMap: brushed, emissive: 0x000000 }),
      chrome: std({ color: 0xd8dde3, roughness: 0.2, metalness: 0.9, emissive: 0x000000 }),
      gloss: new THREE.MeshPhysicalMaterial({ vertexColors: true, color: 0x0b0c0e, roughness: 0.12, metalness: 0.1, clearcoat: 1, clearcoatRoughness: 0.05, emissive: fill }),
      vent: std({ color: 0xffffff, roughness: 0.9 }),
      rubber: std({ color: 0x0d0d0e, roughness: 0.75, emissive: 0x000000 }),
      stitch: new THREE.MeshStandardMaterial({ map: stitchTexture(), transparent: true, alphaTest: 0.4, roughness: 0.8, vertexColors: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }),
      perf: std({ map: perforatedTexture(), roughness: 0.8 }),
      frit: new THREE.MeshBasicMaterial({ map: fritTexture(), transparent: true, depthWrite: false, vertexColors: true, polygonOffset: true, polygonOffsetFactor: -2 }) as unknown as THREE.MeshStandardMaterial,
      mirror: std({ color: 0x9aa4ae, roughness: 0.04, metalness: 1, emissive: 0x000000 }),
      accent: std({ color: 0xff8a1f, roughness: 0.5, emissive: 0x3a1600 }),
      paint: paint ?? std({ color: this.spec.bodyColor, roughness: 0.35, metalness: 0.4 }),
    };
    this.mats.stitch.map!.repeat.set(1, 1);
  }

  private add(key: MatKey, g: THREE.BufferGeometry, color = 0xffffff, m?: THREE.Matrix4, target = this.parts) {
    if (m) g.applyMatrix4(m);
    if (OPEN.has(g)) faceToward(g, target === this.parts ? this.metrics.eye : new THREE.Vector3(0, 0, -1));
    const list = target.get(key) ?? [];
    list.push(prep(g, color));
    target.set(key, list);
  }

  // -------------------------------------------------------------------------
  // Dashboard

  private buildDash(m: CabinMetrics, T: number, zD: number, sight: (z: number) => number) {
    const E = m.eye;
    const ex = E.x;
    const WL = doorAt(m, 1, zD + 0.1, T - 0.1) + 0.012;
    const WR = doorAt(m, -1, zD + 0.1, T - 0.1) + 0.012;
    const Wm = Math.max(WL, WR);
    const knee = (x: number) => Math.exp(-(((x - ex) / 0.17) ** 2));
    const top = (x: number) => T - 0.014 * (x / Wm) ** 2;
    const lipZ = (x: number) => zD + 0.06 * Math.abs(x / Wm) ** 3;
    /** Profile rows (z, y) at lateral x, from the hidden underside up over the lip to the windshield. */
    const rows = (x: number): [number, number][] => {
      const zl = lipZ(x);
      const t = top(x);
      const kb = knee(x);
      const ws = wsAt(m, m.wsBase, x);
      const wz = ws.z;
      const wy = ws.y;
      return [
        [zl + 0.34, t - 0.47],
        [zl + 0.16, t - 0.46],
        [zl + 0.085 - 0.03 * kb, t - 0.43],
        [zl + 0.06 - 0.045 * kb, t - 0.385],
        [zl + 0.045 - 0.05 * kb, t - 0.3],
        [zl + 0.04 - 0.035 * kb, t - 0.225],
        [zl + 0.034, t - 0.188],
        [zl + 0.046, t - 0.172],
        [zl + 0.034, t - 0.156],
        [zl + 0.018, t - 0.12],
        [zl + 0.004, t - 0.07],
        [zl - 0.012, t - 0.036],
        [zl - 0.022, t - 0.017],
        [zl - 0.016, t - 0.004],
        [zl, t],
        [zl + 0.06, t + 0.006],
        [lerp(zl, wz, 0.45), t + 0.004],
        [wz - 0.06, Math.min(t, wy + 0.025)],
        [wz + 0.012, wy - 0.012],
      ];
    };
    const NV = 18;
    const rowColor = (j: number, x: number) => {
      if (j <= 6) {
        const k = knee(x);
        return k > 0.35 && j >= 3 && j <= 5 ? 0x464a52 : 0x3a3e45;
      }
      if (j === 7) return 0x141518;
      if (j <= 11) return 0x2c2f34;
      return 0x222428;
    };
    const point = (x: number, v: number) => {
      const r = rows(x);
      const j = Math.max(0, Math.min(NV - 1e-6, v));
      const i = Math.floor(j);
      const f = j - i;
      return V(x, lerp(r[i][1], r[i + 1][1], f), lerp(r[i][0], r[i + 1][0], f));
    };
    this.dashPoint = point;
    const xAt = (u: number) => lerp(WL, -WR, u);
    this.add(
      'soft',
      grid(32, NV, (u, v) => point(xAt(u), v * NV), (u, v) => rowColor(Math.round(v * NV), xAt(u))),
    );

    // Stitched seam along the lip and the satin trim strip between the tiers.
    const seamPath: THREE.Vector3[] = [];
    const stripPath: THREE.Vector3[] = [];
    for (let i = 0; i <= 40; i++) {
      const x = lerp(WL - 0.03, -WR + 0.03, i / 40);
      seamPath.push(point(x, 12.6).add(V(0, 0, -0.0015)));
      stripPath.push(point(x, 7).add(V(0, 0, -0.004)));
    }
    this.add('stitch', grid(40, 1, (u, v) => seamPath[Math.round(u * 40)].clone().add(V(0, (v - 0.5) * 0.006, 0)), () => 0xc9ccd1, 1 / 0.012));
    this.add('brushed', sweep(stripPath, () => V(0, 1, 0), [[0, -0.007], [0.004, -0.006], [0.006, 0], [0.004, 0.006], [0, 0.007], [-0.002, 0], [0, -0.007]], 3));

    // Glovebox lid (passenger side) with a dark shut-line border and a satin latch.
    const gx0 = -0.17;
    const gx1 = -Math.min(WR - 0.12, 0.62);
    const lid = (inset: number, out: number, color: number) =>
      this.add('soft', grid(10, 4, (u, v) => point(lerp(gx0 - inset, gx1 + inset, u), lerp(2.6 + inset * 25, 5.4 - inset * 25, v)).add(V(0, 0, -out)), () => color));
    lid(0, 0.0025, 0x111214);
    lid(0.006, 0.006, 0x41454d);
    const latchAt = point((gx0 + gx1) / 2, 5.0);
    this.add('chrome', new RoundedBoxGeometry(0.11, 0.016, 0.012, 1, 0.005), 0xffffff, frame(latchAt.add(V(0, 0, -0.012)), V(0, 0.25, -1), V(0, 1, 0)));

    // Knee bolster stitching (driver side, lower tier).
    const kneePath: THREE.Vector3[] = [];
    for (let i = 0; i <= 12; i++) kneePath.push(point(lerp(ex + 0.16, ex - 0.16, i / 12), 5.6).add(V(0, 0, -0.002)));
    this.add('stitch', grid(12, 1, (u, v) => kneePath[Math.round(u * 12)].clone().add(V(0, (v - 0.5) * 0.005, 0)), () => 0xb8bcc2, 1 / 0.012));

    // Vents: two flanking the screen, one at each outer end.
    const ventXs = [0.19, -0.19, WL - 0.11, -(WR - 0.11)];
    for (const x of ventXs) this.buildVent(point, x, 9.6);

    // Instrument binnacle: a low anti-glare hood standing proud of the dash lip,
    // kept well under the eye → bonnet sightline.
    const hw = 0.18;
    const y0 = T - 0.035;
    const outerH = Math.max(0.09, Math.min(0.118, sight(zD - 0.05) - 0.05 - y0));
    const wall = 0.016;
    const hz = zD - 0.085;
    const arch = new THREE.Shape();
    const archPts = (w: number, h: number, r: number) => {
      const pts: THREE.Vector2[] = [];
      pts.push(new THREE.Vector2(-w, 0));
      for (let i = 0; i <= 6; i++) {
        const a = Math.PI - (i / 6) * (Math.PI / 2);
        pts.push(new THREE.Vector2(-w + r + Math.cos(a) * r, h - r + Math.sin(a) * r));
      }
      for (let i = 0; i <= 6; i++) {
        const a = Math.PI / 2 - (i / 6) * (Math.PI / 2);
        pts.push(new THREE.Vector2(w - r + Math.cos(a) * r, h - r + Math.sin(a) * r));
      }
      pts.push(new THREE.Vector2(w, 0));
      return pts;
    };
    const outer = archPts(hw, outerH, 0.045);
    const inner = archPts(hw - wall, outerH - wall, 0.03).reverse();
    arch.setFromPoints([...outer, ...inner]);
    this.add('soft', extrude(arch, 0.15, 0.004, 3), 0x1e2023, new THREE.Matrix4().makeTranslation(ex, y0, hz));
    // Dark recess behind the dials.
    const back = new THREE.PlaneGeometry(2 * (hw - wall), outerH - wall);
    this.add('vent', back, 0x07080a, new THREE.Matrix4().makeRotationY(Math.PI).setPosition(ex, y0 + (outerH - wall) / 2, hz + 0.11));
    this.add('vent', new THREE.PlaneGeometry(2 * (hw - wall), 0.12), 0x07080a, new THREE.Matrix4().makeRotationX(-Math.PI / 2).setPosition(ex, y0 + 0.002, hz + 0.06));

    // Live cluster face: gently curved, tilted back toward the eye.
    const fw = 2 * (hw - wall) - 0.012;
    const fh = Math.min(outerH - wall - 0.008, fw / 3.2);
    const fy = y0 + 0.004 + fh / 2;
    const face = grid(24, 4, (u, v) => {
      const x = ex + (0.5 - u) * fw;
      const y = fy + (v - 0.5) * fh;
      const k = (x - ex) / (fw / 2);
      return V(x, y, hz + 0.07 + 0.02 * k * k + (y - fy) * 0.3);
    }, () => 0xffffff, 1);
    faceToward(face, E);
    normalizeUv(face);
    this.addDisplay('cluster', face, 1024, Math.round(1024 / (fw / fh)), (c) => drawCluster(c, this.state), 1);

    // Centre stack: screen pod on the dash top, bezel, screen, buttons and knobs.
    const sw = 0.23;
    const sh = 0.138;
    const sc = V(0, T + 0.04, zD + 0.01);
    const look = V(ex * 0.35, E.y + 0.05, E.z - 0.2).sub(sc).normalize();
    const sm = frame(sc, look, V(0, 1, 0));
    this.add('soft', new RoundedBoxGeometry(sw + 0.03, sh * 0.6, 0.08, 2, 0.02), 0x1e2023, new THREE.Matrix4().makeTranslation(0, T + 0.005, zD + 0.06));
    this.add('gloss', extrude(roundedShape(sw + 0.022, sh + 0.022, 0.012), 0.014, 0.002), 0x0b0c0e, sm.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0, -0.0145)));
    this.add('chrome', extrude(roundedShape(sw + 0.03, sh + 0.03, 0.015, [sw + 0.02, sh + 0.02, 0.012]), 0.004), 0xffffff, sm.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0, -0.022)));
    const screenGeo = new THREE.PlaneGeometry(sw, sh);
    screenGeo.applyMatrix4(sm.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0, 0.0018)));
    this.addDisplay('screen', screenGeo, 640, 384, (c) => drawScreen(c, this.state, { clock: clock(), level: this.level }), 1);

    // Climate / media shortcut row and two rotary knobs under the screen.
    const rowAt = point(0, 9.2);
    const rn = this.dashNormal(0, 9.2);
    const rm = frame(rowAt.clone().addScaledVector(rn, 0.004), rn, V(0, 1, 0));
    this.add('gloss', extrude(roundedShape(0.27, 0.05, 0.012), 0.006, 0.002), 0x0b0c0e, rm);
    for (let i = 0; i < 6; i++) {
      const bx = -0.075 + i * 0.03;
      this.add('soft', new RoundedBoxGeometry(0.024, 0.016, 0.008, 1, 0.003), 0x34373d, rm.clone().multiply(new THREE.Matrix4().makeTranslation(bx, 0.002, 0.011)));
      this.add('accent', new THREE.PlaneGeometry(0.01, 0.0018), 0xffffff, rm.clone().multiply(new THREE.Matrix4().makeTranslation(bx, -0.003, 0.0152)));
    }
    for (const kx of [-0.115, 0.115]) {
      const knob = new THREE.CylinderGeometry(0.017, 0.018, 0.02, 24);
      knob.rotateX(Math.PI / 2);
      this.add('brushed', knob, 0xffffff, rm.clone().multiply(new THREE.Matrix4().makeTranslation(kx, 0, 0.016)));
      const ring = new THREE.TorusGeometry(0.0185, 0.0025, 4, 20);
      this.add('chrome', ring, 0xffffff, rm.clone().multiply(new THREE.Matrix4().makeTranslation(kx, 0, 0.007)));
    }
  }

  private dashPoint: (x: number, v: number) => THREE.Vector3 = () => V(0, 0, 0);

  /** Outward (toward the driver) normal of the dash face. */
  private dashNormal(x: number, v: number): THREE.Vector3 {
    const du = this.dashPoint(x - 0.01, v).sub(this.dashPoint(x + 0.01, v));
    const dv = this.dashPoint(x, v + 0.1).sub(this.dashPoint(x, v - 0.1));
    const n = new THREE.Vector3().crossVectors(du, dv).normalize();
    return n.z > 0 ? n.negate() : n;
  }

  private buildVent(point: (x: number, v: number) => THREE.Vector3, x: number, v: number) {
    const p = point(x, v);
    const n = this.dashNormal(x, v);
    const mtx = frame(p.clone().addScaledVector(n, 0.002), n, V(0, 1, 0));
    const w = 0.105;
    const h = 0.05;
    this.add('chrome', extrude(roundedShape(w, h, 0.013, [w - 0.012, h - 0.012, 0.008]), 0.006), 0xffffff, mtx);
    this.add('vent', new THREE.PlaneGeometry(w - 0.012, h - 0.012), 0x050607, mtx.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0, 0.001)));
    for (let i = 0; i < 4; i++) {
      const slat = new THREE.BoxGeometry(w - 0.016, 0.003, 0.012);
      slat.rotateX(-0.25);
      this.add('vent', slat, 0x2a2c30, mtx.clone().multiply(new THREE.Matrix4().makeTranslation(0, -0.0135 + i * 0.009, 0.006)));
    }
    this.add('chrome', new THREE.BoxGeometry(0.012, 0.008, 0.006), 0xffffff, mtx.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0, 0.012)));
  }

  // -------------------------------------------------------------------------
  // Steering wheel and column

  private buildWheel(center: THREE.Vector3) {
    const column = new THREE.Group();
    column.name = 'steering_column';
    column.position.copy(center);
    column.rotation.x = 0.42;
    this.group.add(column);
    this.wheel.name = 'steering_wheel';
    column.add(this.wheel);
    const W = this.wheelParts;
    const R = 0.182;
    const grip = (t: number) => Math.exp(-((t / 0.38) ** 2)) + Math.exp(-(((t - Math.PI) / 0.38) ** 2)) + Math.exp(-(((t + Math.PI) / 0.38) ** 2));
    const flat = (t: number) => Math.exp(-(((t + Math.PI / 2) / 0.45) ** 2));
    const rimR = (t: number) => R - 0.014 * flat(t);
    const rim = (t0: number, t1: number, grow: number, nu: number) =>
      grid(nu, 10, (u, v) => {
        const t = lerp(t0, t1, u);
        const p = v * Math.PI * 2;
        const a = 0.0155 + 0.0045 * grip(t) + grow;
        const b = 0.019 + 0.003 * grip(t) + grow;
        const r = rimR(t) + a * Math.cos(p);
        return V(Math.cos(t) * r, Math.sin(t) * r, b * Math.sin(p));
      }, () => 0x1b1c1f, 30);
    const rimOut = (t0: number, t1: number, grow: number, nu: number) => faceOutward(rim(t0, t1, grow, nu));
    this.add('leather', rimOut(-Math.PI, Math.PI, 0, 64), 0x1b1c1f, undefined, W);
    this.add('accent', rimOut(Math.PI / 2 - 0.07, Math.PI / 2 + 0.07, 0.0008, 6), 0xffffff, undefined, W);

    // Spokes (leather) with satin inserts, and thumb-button clusters.
    const spoke = (pts: [number, number][]) => {
      const s = new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)));
      return extrude(s, 0.014, 0.004, 2);
    };
    for (const side of [1, -1]) {
      const x0 = side * 0.058;
      const x1 = side * (R - 0.01);
      this.add('leather', spoke([[x0, -0.034], [x1, -0.022], [x1, 0.008], [x0, 0.016]]), 0x202125, new THREE.Matrix4().makeTranslation(0, 0, -0.026), W);
      this.add('brushed', spoke([[x0 + side * 0.012, -0.03], [x1 - side * 0.02, -0.021], [x1 - side * 0.02, -0.014], [x0 + side * 0.012, -0.02]]), 0xffffff, new THREE.Matrix4().makeTranslation(0, 0, -0.033), W);
      for (let i = 0; i < 3; i++) {
        const bx = side * (0.078 + i * 0.019);
        this.add('gloss', new THREE.BoxGeometry(0.015, 0.012, 0.006), 0x111215, new THREE.Matrix4().makeTranslation(bx, 0.0, -0.034), W);
      }
      const roller = new THREE.CylinderGeometry(0.006, 0.006, 0.012, 12);
      roller.rotateZ(Math.PI / 2);
      this.add('chrome', roller, 0xffffff, new THREE.Matrix4().makeTranslation(side * 0.088, -0.014, -0.034), W);
    }
    this.add('leather', spoke([[-0.026, -0.05], [-0.016, -(R - 0.024)], [0.016, -(R - 0.024)], [0.026, -0.05]]), 0x202125, new THREE.Matrix4().makeTranslation(0, 0, -0.026), W);
    this.add('brushed', spoke([[-0.008, -0.06], [-0.006, -(R - 0.03)], [0.006, -(R - 0.03)], [0.008, -0.06]]), 0xffffff, new THREE.Matrix4().makeTranslation(0, 0, -0.033), W);

    // Airbag hub, rear housing and badge.
    this.add('leather', extrude(roundedShape(0.132, 0.1, 0.034), 0.028, 0.008, 6), 0x1e1f22, new THREE.Matrix4().makeTranslation(0, -0.006, -0.046), W);
    const housing = new THREE.CylinderGeometry(0.058, 0.064, 0.05, 20);
    housing.rotateX(Math.PI / 2);
    this.add('soft', housing, 0x16171a, new THREE.Matrix4().makeTranslation(0, -0.004, 0.012), W);
    const emblemCanvas = canvas(256, 64);
    if (emblemCanvas) {
      drawEmblem(emblemCanvas.getContext('2d')!);
      const tex = new THREE.CanvasTexture(emblemCanvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 4;
      const badge = new THREE.Mesh(new THREE.PlaneGeometry(0.068, 0.017), new THREE.MeshStandardMaterial({ map: tex, transparent: true, metalness: 0.6, roughness: 0.3, polygonOffset: true, polygonOffsetFactor: -2 }));
      badge.rotation.y = Math.PI;
      badge.position.set(0, -0.004, -0.0565);
      badge.name = 'wheel-badge';
      this.wheel.add(badge);
    }

    // Column shroud and stalks (fixed: they don't turn with the wheel).
    const shroud = new THREE.CylinderGeometry(0.046, 0.056, 0.26, 18);
    shroud.rotateX(Math.PI / 2);
    shroud.scale(1.2, 1, 1);
    this.add('soft', shroud, 0x1b1c1f, new THREE.Matrix4().compose(center, new THREE.Quaternion().setFromEuler(column.rotation), new THREE.Vector3(1, 1, 1)).multiply(new THREE.Matrix4().makeTranslation(0, -0.01, 0.17)));
    for (const side of [1, -1]) {
      const stalk = new THREE.CylinderGeometry(0.006, 0.0075, 0.15, 10);
      stalk.rotateZ(Math.PI / 2);
      stalk.translate(side * 0.11, 0, 0);
      const tip = new THREE.CylinderGeometry(0.0105, 0.0105, 0.032, 14);
      tip.rotateZ(Math.PI / 2);
      tip.translate(side * 0.19, 0, 0);
      const cm = new THREE.Matrix4().compose(center, new THREE.Quaternion().setFromEuler(column.rotation), new THREE.Vector3(1, 1, 1)).multiply(new THREE.Matrix4().makeTranslation(0, 0.008, 0.075).multiply(new THREE.Matrix4().makeRotationZ(side * -0.18)));
      this.add('rubber', stalk, 0x161719, cm);
      this.add('rubber', tip, 0x1d1e21, cm.clone());
    }
  }

  // -------------------------------------------------------------------------
  // Centre console, shifter, cupholders, armrest

  private buildConsole(m: CabinMetrics, zD: number) {
    const E = m.eye;
    const top = E.y - 0.5;
    const path = [V(0, top, zD + 0.04), V(0, top, E.z + 0.68), V(0, top - 0.035, E.z + 0.46), V(0, top - 0.05, E.z + 0.24), V(0, top - 0.02, E.z - 0.05), V(0, top - 0.01, E.z - 0.42)];
    const sec: [number, number][] = [[0.12, -0.3], [0.125, -0.06], [0.118, -0.012], [0.1, 0], [0, 0.004], [-0.1, 0], [-0.118, -0.012], [-0.125, -0.06], [-0.12, -0.3]];
    const fine: THREE.Vector3[] = [];
    for (let i = 0; i < path.length - 1; i++) for (let k = 0; k < 4; k++) fine.push(path[i].clone().lerp(path[i + 1], k / 4));
    fine.push(path[path.length - 1]);
    const g = sweep(fine, () => V(0, 1, 0), sec, 8);
    // Darker sides, satin-black top.
    const col = g.getAttribute('color') as THREE.BufferAttribute;
    const pos = g.getAttribute('position') as THREE.BufferAttribute;
    const c = new THREE.Color();
    for (let i = 0; i < col.count; i++) {
      c.setHex(pos.getY(i) > top - 0.07 ? 0x26282c : 0x303338);
      col.setXYZ(i, c.r, c.g, c.b);
    }
    this.add('soft', g);
    // Shifter: boot, lever collar, leather knob with a satin ring.
    const sz = E.z + 0.6;
    const sy = top + 0.002;
    const boot = new THREE.CylinderGeometry(0.022, 0.045, 0.04, 20);
    this.add('leather', boot, 0x18191b, new THREE.Matrix4().makeTranslation(0, sy + 0.02, sz));
    const knob = new THREE.LatheGeometry(
      [[0.0, 0.0], [0.016, 0.0], [0.018, 0.02], [0.026, 0.045], [0.028, 0.06], [0.022, 0.072], [0.0, 0.076]].map(([r, y]) => new THREE.Vector2(r, y)),
      24,
    );
    this.add('leather', knob, 0x1c1d20, new THREE.Matrix4().makeRotationX(-0.25).setPosition(0, sy + 0.036, sz - 0.005));
    const ring = new THREE.TorusGeometry(0.0255, 0.0028, 6, 24);
    ring.rotateX(Math.PI / 2);
    this.add('chrome', ring, 0xffffff, new THREE.Matrix4().makeRotationX(-0.25).setPosition(0, sy + 0.036 + 0.05 * Math.cos(0.25), sz - 0.005 + 0.05 * Math.sin(0.25)));
    // Lit P R N D strip on a satin plate beside the shifter.
    const plate = new THREE.Matrix4().makeRotationX(-Math.PI / 2 + 0.3).setPosition(-0.07, sy + 0.006, sz + 0.005);
    this.add('gloss', extrude(roundedShape(0.042, 0.13, 0.01), 0.004, 0.0015), 0x0b0c0e, plate);
    const strip = new THREE.PlaneGeometry(0.03, 0.115);
    strip.applyMatrix4(plate.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0, 0.0062)));
    this.addDisplay('strip', strip, 128, 512, (c) => drawGearStrip(c, this.state.gear), 1);
    // Cupholders.
    for (const x of [0.045, -0.045]) {
      const cup = new THREE.CircleGeometry(0.036, 24);
      cup.rotateX(-Math.PI / 2);
      this.add('vent', cup, 0x070809, new THREE.Matrix4().makeTranslation(x, top - 0.034 + 0.006, E.z + 0.38));
      const rim = new THREE.TorusGeometry(0.037, 0.003, 4, 20);
      rim.rotateX(Math.PI / 2);
      this.add('chrome', rim, 0xffffff, new THREE.Matrix4().makeTranslation(x, top - 0.034 + 0.007, E.z + 0.38));
    }
    // Armrest lid.
    this.add('leather', new RoundedBoxGeometry(0.2, 0.05, 0.36, 2, 0.02), 0x1f2023, new THREE.Matrix4().makeTranslation(0, top + 0.01, E.z - 0.2));
  }

  // -------------------------------------------------------------------------
  // Seats

  private buildSeats(m: CabinMetrics) {
    const E = m.eye;
    const cushion = E.y - 0.74;
    const seat = (x: number, z: number, width: number) => {
      const mtx = (px: number, py: number, pz: number, rx = 0) => new THREE.Matrix4().makeRotationX(rx).setPosition(px, py, pz);
      this.add('seat', new RoundedBoxGeometry(width, 0.13, 0.5, 1, 0.05), 0x25272b, mtx(x, cushion, z + 0.02));
      this.add('seat', new RoundedBoxGeometry(width * 0.9, 0.64, 0.12, 1, 0.05), 0x2b2d31, mtx(x, cushion + 0.36, z - 0.27, -0.2));
      for (const s of [1, -1]) this.add('seat', new RoundedBoxGeometry(0.07, 0.5, 0.16, 1, 0.03), 0x1f2124, mtx(x + s * width * 0.45, cushion + 0.34, z - 0.25, -0.2));
      this.add('seat', new RoundedBoxGeometry(0.26, 0.17, 0.1, 1, 0.04), 0x25272b, mtx(x, cushion + 0.76, z - 0.36, -0.12));
    };
    seat(E.x, E.z, 0.5);
    seat(-E.x, E.z, 0.5);
    if (m.rearCabin) {
      this.add('seat', new RoundedBoxGeometry(1.2, 0.13, 0.5, 1, 0.05), 0x25272b, new THREE.Matrix4().makeTranslation(0, cushion, E.z - 0.86));
      this.add('seat', new RoundedBoxGeometry(1.16, 0.58, 0.12, 1, 0.05), 0x2b2d31, new THREE.Matrix4().makeRotationX(-0.2).setPosition(0, cushion + 0.33, E.z - 1.13));
    }
  }

  // -------------------------------------------------------------------------
  // Door cards

  private buildDoor(m: CabinMetrics, s: 1 | -1, zD: number) {
    const E = m.eye;
    const z0 = E.z - 0.55;
    const z1 = zD + 0.1;
    const y0 = E.y - 0.92;
    const y1 = m.belt - 0.004;
    const surf = (z: number, y: number) => s * (doorAt(m, s, z, y) - 0.012);
    const color = (y: number) => (y > E.y - 0.43 ? 0x2a2c30 : y > E.y - 0.5 ? 0x4c5057 : 0x303338);
    this.add('soft', grid(12, 10, (u, v) => {
      const z = lerp(z0, z1, u);
      const y = lerp(y0, y1, v);
      // Gentle sculpting: the upper panel leans in toward the sill.
      const lean = smooth(E.y - 0.45, y1, y) * 0.02;
      return V(surf(z, y) - s * lean, y, z);
    }, (_u, v) => color(lerp(y0, y1, v))));
    // Sill cap along the belt and the body-coloured window flange above it.
    const sill: THREE.Vector3[] = [];
    const flange: THREE.Vector3[] = [];
    for (let i = 0; i <= 12; i++) {
      const z = lerp(z0, z1 - 0.06, i / 12);
      sill.push(V(surf(z, y1) - s * 0.03, y1 - 0.004, z));
      flange.push(V(s * (doorAt(m, s, z, y1) + 0.008), y1 + 0.004, z));
    }
    this.add('soft', sweep(sill, () => V(0, 1, 0), [[-0.032, -0.02], [-0.03, 0], [-0.015, 0.012], [0.01, 0.012], [0.028, 0.004], [0.034, -0.012]].map(([a, b]) => [a * s, b] as [number, number]), 8), 0x232528);
    this.add('paint', grid(12, 1, (u, v) => flange[Math.round(u * 12)].clone().add(V(-s * 0.003 * v, 0.012 * v, 0)), () => 0xffffff));
    // Armrest bolster, pull handle, window switches (driver), speaker.
    const ay = E.y - 0.56;
    const az = E.z - 0.08;
    const ax = surf(az, ay) - s * 0.045;
    this.add('leather', new RoundedBoxGeometry(0.075, 0.06, 0.72, 2, 0.025), 0x24262a, new THREE.Matrix4().makeTranslation(ax, ay, az));
    const pull = new THREE.TorusGeometry(0.06, 0.0075, 6, 12, Math.PI);
    pull.rotateY(Math.PI / 2);
    this.add('chrome', pull, 0xffffff, new THREE.Matrix4().makeRotationX(Math.PI / 2).setPosition(surf(E.z + 0.18, E.y - 0.4) - s * 0.025, E.y - 0.4, E.z + 0.18));
    if (s === 1) {
      const pm = new THREE.Matrix4().makeTranslation(ax, ay + 0.034, E.z + 0.17);
      this.add('gloss', new RoundedBoxGeometry(0.05, 0.012, 0.13, 1, 0.004), 0x0b0c0e, pm);
      for (let i = 0; i < 4; i++)
        this.add('soft', new RoundedBoxGeometry(0.016, 0.01, 0.022, 1, 0.003), 0x3a3d43, pm.clone().multiply(new THREE.Matrix4().makeTranslation(((i % 2) - 0.5) * 0.022, 0.008, (Math.floor(i / 2) - 0.5) * 0.05)));
    }
    const spk = new THREE.CircleGeometry(0.075, 28);
    spk.rotateY((-s * Math.PI) / 2);
    const sz = E.z + 0.32;
    const sy = E.y - 0.78;
    this.add('perf', spk, 0x6d7178, new THREE.Matrix4().makeTranslation(surf(sz, sy) - s * 0.004, sy, sz));
    const sr = new THREE.TorusGeometry(0.076, 0.004, 4, 24);
    sr.rotateY(Math.PI / 2);
    this.add('chrome', sr, 0xffffff, new THREE.Matrix4().makeTranslation(surf(sz, sy) - s * 0.004, sy, sz));
  }

  // -------------------------------------------------------------------------
  // A-pillars, header, visors, interior mirror

  private buildPillarsAndHeader(m: CabinMetrics) {
    const E = m.eye;
    for (const s of [1, -1] as const) {
      const secs = m.pillar[s];
      if (secs.length < 2) continue;
      const rows = secs.map((p) => {
        const n = E.clone().sub(p.m).normalize();
        return [p.a.clone().addScaledVector(n, 0.006), p.a.clone().lerp(p.m, 0.5).addScaledVector(n, 0.014), p.m.clone().addScaledVector(n, 0.02), p.m.clone().lerp(p.b, 0.5).addScaledVector(n, 0.014), p.b.clone().addScaledVector(n, 0.006)];
      });
      this.add('fabric', grid(4, rows.length - 1, (u, v) => rows[Math.round(v * (rows.length - 1))][Math.round(u * 4)].clone(), () => 0x7d8188, 10));
      // Tweeter grille at the pillar base.
      const base = secs[0];
      const n0 = E.clone().sub(base.m).normalize();
      const tw = new THREE.CircleGeometry(0.024, 20);
      this.add('perf', tw, 0x5f636a, frame(base.m.clone().addScaledVector(n0, 0.022), n0, V(0, 1, 0)));
      if (s === -1 && secs.length >= 4) {
        // Passenger grab handle half-way up.
        const mid = secs[Math.floor(secs.length / 2)];
        const nm = E.clone().sub(mid.m).normalize();
        const along = secs[secs.length - 1].m.clone().sub(secs[0].m).normalize();
        const h = new THREE.TorusGeometry(0.05, 0.008, 8, 16, Math.PI);
        this.add('soft', h, 0x2a2c30, frame(mid.m.clone().addScaledVector(nm, 0.022), nm, along));
      }
    }
    // Header strip across the top of the windshield.
    const top = m.wsTop;
    const toward = (p: THREE.Vector3) => E.clone().sub(p).setY(0).normalize();
    this.add('fabric', grid(top.length - 1, 1, (u, v) => {
      const p = top[Math.round(u * (top.length - 1))].clone();
      const t = toward(p);
      return v === 0 ? p.clone().add(V(0, -0.014, 0)).addScaledVector(t, 0.012) : p.clone().add(V(0, -0.004, 0)).addScaledVector(t, 0.07);
    }, () => 0x8c9096, 10));
    // Sun visors folded against the headliner.
    for (const s of [1, -1]) {
      const p = wsAt(m, top, s * Math.abs(E.x));
      const t = toward(p);
      const c = p.clone().addScaledVector(t, 0.13).add(V(0, -0.012, 0));
      c.y = Math.min(c.y, m.roof - 0.016);
      this.add('fabric', new RoundedBoxGeometry(0.34, 0.022, 0.16, 1, 0.009), 0x8a8e94, new THREE.Matrix4().makeTranslation(c.x, c.y, c.z));
    }
    // Interior mirror on a short stalk from the header.
    const hc = wsAt(m, top, 0);
    const t0 = toward(hc);
    const mc = hc.clone().addScaledVector(t0, 0.06).add(V(0, -0.075, 0));
    const stalk = new THREE.CylinderGeometry(0.007, 0.009, 0.07, 10);
    this.add('soft', stalk, 0x1d1e21, new THREE.Matrix4().makeTranslation(mc.x, mc.y + 0.03, mc.z));
    const facing = E.clone().sub(mc).normalize();
    const mm = frame(mc, facing, V(0, 1, 0));
    this.add('soft', new RoundedBoxGeometry(0.25, 0.068, 0.035, 2, 0.016), 0x1d1e21, mm);
    this.add('mirror', extrude(roundedShape(0.234, 0.054, 0.014), 0.002), 0xffffff, mm.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0, 0.0165)));
  }

  // -------------------------------------------------------------------------
  // Wipers and windshield frit

  private buildWindshieldBits(m: CabinMetrics) {
    const glass = (x: number) => {
      const b = wsAt(m, m.wsBase, x);
      const t = wsAt(m, m.wsTop, x);
      const up = t.clone().sub(b).normalize();
      const out = new THREE.Vector3().crossVectors(V(1, 0, 0), up).normalize();
      if (out.z < 0) out.negate();
      return { b, up, out };
    };
    const blade = (xa: number, xb: number) => {
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i <= 8; i++) {
        const x = lerp(xa, xb, i / 8);
        const g = glass(x);
        pts.push(g.b.clone().addScaledVector(g.up, 0.03 + 0.02 * (i / 8)).addScaledVector(g.out, 0.012));
      }
      const g0 = glass(xa);
      this.add('rubber', sweep(pts, () => g0.out, [[-0.006, 0], [0, 0.007], [0.006, 0], [0, -0.004], [-0.006, 0]], 4), 0x0c0c0d);
    };
    blade(0.6, 0.02);
    blade(-0.04, -0.6);
    const xs = m.wsX;
    this.add('frit', grid(xs.length - 1, 1, (u, v) => {
      const g = glass(lerp(xs[0], xs[xs.length - 1], u));
      return g.b.clone().addScaledVector(g.up, -0.01 + v * 0.06).addScaledVector(g.out, -0.004);
    }, () => 0xffffff, 1));
    const fu = this.mats.frit.map!;
    fu.repeat.set(24, 1);
  }

  // -------------------------------------------------------------------------
  // Displays

  private addDisplay(kind: 'cluster' | 'screen' | 'strip', geo: THREE.BufferGeometry, w: number, h: number, draw: (c: CanvasRenderingContext2D) => void, intensity: number) {
    const cv = canvas(w, h);
    const mat = new THREE.MeshStandardMaterial({ color: 0x000000, roughness: kind === 'screen' ? 0.12 : 0.3, metalness: 0, emissive: 0xffffff, emissiveIntensity: intensity });
    if (cv) {
      const tex = new THREE.CanvasTexture(cv);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 8;
      mat.emissiveMap = tex;
      const ctx = cv.getContext('2d')!;
      this.displays.push({ canvas: cv, tex, kind, draw: () => draw(ctx) });
      draw(ctx);
    } else mat.emissive.setHex(0x0c1420);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = `cockpit-${kind}`;
    this.group.add(mesh);
  }

  setGlow(lighting: Lighting) {
    for (const d of this.displays) {
      const mesh = this.group.getObjectByName(`cockpit-${d.kind}`) as THREE.Mesh | undefined;
      if (mesh) (mesh.material as THREE.MeshStandardMaterial).emissiveIntensity = GLOW[lighting];
    }
  }

  // -------------------------------------------------------------------------

  private finish() {
    const merge = (map: Map<MatKey, THREE.BufferGeometry[]>, parent: THREE.Object3D, tag: string) => {
      for (const [key, list] of map) {
        const g = mergeGeometries(list, false);
        list.forEach((x) => x.dispose());
        if (!g) continue;
        const mesh = new THREE.Mesh(g, this.mats[key]);
        mesh.name = `cockpit-${tag}-${key}`;
        parent.add(mesh);
      }
      map.clear();
    };
    merge(this.parts, this.group, 'static');
    merge(this.wheelParts, this.wheel, 'wheel');
    this.group.traverse((o) => {
      o.layers.set(LAYER_INTERIOR);
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh) {
        mesh.castShadow = false;
        mesh.receiveShadow = !mesh.name.includes('cluster') && !mesh.name.includes('screen') && !mesh.name.includes('strip');
      }
    });
  }

  /** Hide the .glb's simple cabin, mount the cockpit in the body and take over the steering wheel. */
  private attach() {
    const rig = this.rig;
    const interior = rig.root.getObjectByName('interior');
    interior?.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) o.visible = false;
    });
    // Body-local = model frame mapped through the body's rest transform.
    const pos = rig.root.position.clone();
    const rot = rig.root.rotation.clone();
    const pPos = rig.pivot.position.clone();
    const pRot = rig.pivot.rotation.clone();
    rig.root.position.set(0, 0, 0);
    rig.root.rotation.set(0, 0, 0);
    rig.pivot.position.set(0, this.spec.wheelRadius * 1.1, rig.pivot.position.z);
    rig.pivot.rotation.set(0, 0, 0);
    rig.root.updateMatrixWorld(true);
    const inv = rig.body.matrixWorld.clone().invert();
    rig.root.position.copy(pos);
    rig.root.rotation.copy(rot);
    rig.pivot.position.copy(pPos);
    rig.pivot.rotation.copy(pRot);
    rig.root.updateMatrixWorld(true);
    inv.decompose(this.group.position, this.group.quaternion, this.group.scale);
    rig.body.add(this.group);
    rig.steeringWheel = this.wheel;
  }

  /** Feed the live state; displays redraw (≤ 20 Hz, only on change) while the driver's view is active. */
  update(r: CockpitReading, dt: number, now: number, active: boolean) {
    this.state.step(r, dt);
    if (!active) return;
    for (const d of this.displays) {
      const key = d.kind === 'cluster' ? this.state.clusterKey() : d.kind === 'screen' ? this.state.screenKey(clock(), this.level) : this.state.gear;
      if (!this.state.due(d.kind, key, now)) continue;
      d.draw();
      d.tex.needsUpdate = true;
    }
  }

  setLevel(name: string) {
    this.level = name;
  }

  /** Triangle count of the whole cockpit. */
  triangles(): number {
    let n = 0;
    this.group.traverse((o) => {
      const g = (o as THREE.Mesh).geometry;
      if (!(o as THREE.Mesh).isMesh || !g) return;
      n += (g.index ? g.index.count : g.getAttribute('position').count) / 3;
    });
    return n;
  }
}

function clock(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
