// Auto-Demo solver: Hybrid A* over (x, z, heading, road-wheel angle) using the
// same Ackermann arc integrator as the game, with a steering rate limit per
// meter traveled (so the steering wheel never snaps) and dry-steering allowed
// only while stopped at a gear change. The geometric path is then turned into
// a 60 Hz timeline with realistic acceleration, speed caps and stationary
// dry-steer/shift pauses, which the engine plays back frame by frame.

import {
  integratePose,
  localToWorld,
  STEER_RATE_ROLLING,
  STEER_RATE_STATIONARY,
  worldToLocal,
  wrapAngle,
  type Gear,
  type Pose,
} from '../physics/ackermann';
import { footprintLocal, pointPolygonDistance, wheelHubsLocal, type Curb, type Obstacle, type Vec2 } from '../physics/collision';
import { bodyCenterOffset, maxSteerRad, steeringRatio, type VehicleSpec } from '../levels/vehicles';
import type { ParkingTarget, ScenarioLayout } from '../levels/scenarios';
import { reedsSheppLength } from './reedsShepp';

// ---------------------------------------------------------------------------
// Clearance fields
// ---------------------------------------------------------------------------

/** Distance-to-nearest-obstacle grid (meters), capped. Outside bounds = 0. */
export class ClearanceField {
  readonly res: number;
  readonly x0: number;
  readonly z0: number;
  readonly nx: number;
  readonly nz: number;
  readonly data: Float32Array;

  constructor(bounds: { minX: number; maxX: number; minZ: number; maxZ: number }, polys: Vec2[][], res = 0.05, cap = 1.6, boundsAreWalls = true) {
    this.res = res;
    this.x0 = bounds.minX - 0.5;
    this.z0 = bounds.minZ - 0.5;
    this.nx = Math.ceil((bounds.maxX - bounds.minX + 1) / res) + 1;
    this.nz = Math.ceil((bounds.maxZ - bounds.minZ + 1) / res) + 1;
    this.data = new Float32Array(this.nx * this.nz).fill(cap);
    // Bounds act as walls.
    if (boundsAreWalls) {
      for (let j = 0; j < this.nz; j++) {
        const z = this.z0 + j * res;
        for (let i = 0; i < this.nx; i++) {
          const x = this.x0 + i * res;
          const d = Math.min(x - bounds.minX, bounds.maxX - x, z - bounds.minZ, bounds.maxZ - z);
          const k = j * this.nx + i;
          this.data[k] = Math.min(this.data[k], Math.max(0, d));
        }
      }
    }
    for (const poly of polys) {
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const p of poly) {
        minX = Math.min(minX, p.x);
        maxX = Math.max(maxX, p.x);
        minZ = Math.min(minZ, p.z);
        maxZ = Math.max(maxZ, p.z);
      }
      const i0 = Math.max(0, Math.floor((minX - cap - this.x0) / res));
      const i1 = Math.min(this.nx - 1, Math.ceil((maxX + cap - this.x0) / res));
      const j0 = Math.max(0, Math.floor((minZ - cap - this.z0) / res));
      const j1 = Math.min(this.nz - 1, Math.ceil((maxZ + cap - this.z0) / res));
      for (let j = j0; j <= j1; j++) {
        const z = this.z0 + j * res;
        for (let i = i0; i <= i1; i++) {
          const k = j * this.nx + i;
          const d = pointPolygonDistance({ x: this.x0 + i * res, z }, poly);
          if (d < this.data[k]) this.data[k] = d;
        }
      }
    }
  }

  /** Bilinear sample; 0 outside the grid. */
  at(x: number, z: number): number {
    const fx = (x - this.x0) / this.res;
    const fz = (z - this.z0) / this.res;
    const i = Math.floor(fx);
    const j = Math.floor(fz);
    if (i < 0 || j < 0 || i >= this.nx - 1 || j >= this.nz - 1) return 0;
    const tx = fx - i;
    const tz = fz - j;
    const k = j * this.nx + i;
    const d = this.data;
    return (d[k] * (1 - tx) + d[k + 1] * tx) * (1 - tz) + (d[k + this.nx] * (1 - tx) + d[k + this.nx + 1] * tx) * tz;
  }
}

// ---------------------------------------------------------------------------
// Planner
// ---------------------------------------------------------------------------

export interface PlannerOptions {
  bodyMargin: number; // min clearance between body and hard obstacles (m)
  curbMargin: number; // min clearance between tire and curb (m)
  step: number; // primitive arc length (m)
  xyRes: number;
  headingBins: number;
  maxExpansions: number;
  timeBudgetMs: number;
  heuristicWeight: number;
  reversePenalty: number;
  switchPenalty: number;
  steerRatePerMeter: number; // road-wheel rad per meter traveled
  startLateral: number;
  startHeading: number;
}

export const DEFAULT_PLANNER: PlannerOptions = {
  bodyMargin: 0.1,
  curbMargin: 0.06,
  step: 0.5,
  xyRes: 0.15,
  headingBins: 72,
  maxExpansions: 400000,
  timeBudgetMs: 25000,
  heuristicWeight: 1.4,
  reversePenalty: 1.25,
  switchPenalty: 4,
  steerRatePerMeter: (48 * Math.PI) / 180,
  startLateral: 0.3,
  startHeading: (3 * Math.PI) / 180,
};

interface PNode {
  x: number;
  z: number;
  heading: number;
  delta: number;
  dir: number; // +1, -1, 0 (root)
  target: number; // steer target used to reach this node
  fromDelta: number; // steer angle at the start of the primitive (after any dry-steer)
  len: number;
  g: number;
  f: number;
  parent: PNode | null;
}

export interface PathSample {
  x: number;
  z: number;
  heading: number;
  delta: number;
  dir: number;
}

export interface PlanResult {
  found: boolean;
  samples: PathSample[][]; // one array per leg (constant direction)
  expansions: number;
  ms: number;
  reason?: string;
}

class Heap<T> {
  private a: T[] = [];
  constructor(private key: (t: T) => number) {}
  get size() {
    return this.a.length;
  }
  push(v: T) {
    const a = this.a;
    a.push(v);
    let i = a.length - 1;
    const kv = this.key(v);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.key(a[p]) <= kv) break;
      a[i] = a[p];
      i = p;
    }
    a[i] = v;
  }
  pop(): T | undefined {
    const a = this.a;
    if (!a.length) return undefined;
    const top = a[0];
    const last = a.pop()!;
    if (a.length) {
      let i = 0;
      const kl = this.key(last);
      for (;;) {
        const l = 2 * i + 1;
        if (l >= a.length) break;
        const r = l + 1;
        const c = r < a.length && this.key(a[r]) < this.key(a[l]) ? r : l;
        if (this.key(a[c]) >= kl) break;
        a[i] = a[c];
        i = c;
      }
      a[i] = last;
    }
    return top;
  }
}

/** Perimeter sample points of the chamfered footprint (local coords). */
function perimeterSamples(spec: VehicleSpec, spacing: number): Vec2[] {
  const poly = footprintLocal(spec, 0);
  const out: Vec2[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    const n = Math.max(1, Math.ceil(len / spacing));
    for (let k = 0; k < n; k++) out.push({ x: a.x + ((b.x - a.x) * k) / n, z: a.z + ((b.z - a.z) * k) / n });
  }
  return out;
}

export interface PlannerWorld {
  spec: VehicleSpec;
  layout: ScenarioLayout;
  obstacles: Obstacle[];
  curbs: Curb[];
}

export class DemoPlanner {
  readonly opt: PlannerOptions;
  private field: ClearanceField;
  private curbField: ClearanceField | null;
  private perim: Vec2[];
  private hubs: Vec2[];
  private coverCircles: { z: number; r: number }[];
  private holo: { data: Float64Array; nx: number; nz: number; res: number; x0: number; z0: number } | null = null;
  private maxDelta: number;
  private radius: number;

  constructor(private w: PlannerWorld, opt: Partial<PlannerOptions> = {}) {
    this.opt = { ...DEFAULT_PLANNER, ...opt };
    const b = w.layout.bounds;
    this.field = new ClearanceField(b, w.obstacles.map((o) => o.poly));
    this.curbField = w.curbs.length ? new ClearanceField(b, w.curbs.map((c) => c.poly), 0.05, 1.0, false) : null;
    this.perim = perimeterSamples(w.spec, 0.09);
    this.hubs = wheelHubsLocal(w.spec);
    this.maxDelta = maxSteerRad(w.spec);
    this.radius = w.spec.wheelbase / Math.tan(this.maxDelta);
    const s = w.spec;
    // Three circles covering the body for a cheap early-out.
    const len = s.length / 3;
    const r = Math.hypot(len / 2, s.width / 2);
    this.coverCircles = [0, 1, 2].map((k) => ({ z: -s.rearOverhang + len * (k + 0.5), r }));
  }

  /** True if the pose is collision free with the planner's safety margins. */
  free(p: Pose, delta: number): boolean {
    const m = this.opt.bodyMargin;
    const s = Math.sin(p.heading);
    const c = Math.cos(p.heading);
    let easy = true;
    for (const cc of this.coverCircles) {
      const d = this.field.at(p.x + cc.z * s, p.z + cc.z * c);
      if (d < cc.r + m) {
        easy = false;
        break;
      }
    }
    if (!easy) {
      for (const q of this.perim) {
        if (this.field.at(p.x + q.z * s + q.x * c, p.z + q.z * c - q.x * s) < m) return false;
      }
    }
    if (this.curbField) {
      const need = Math.hypot(this.w.spec.tireWidth / 2, this.w.spec.wheelRadius * 0.5) + this.opt.curbMargin;
      for (const h of this.hubs) {
        if (this.curbField.at(p.x + h.z * s + h.x * c, p.z + h.z * c - h.x * s) < need) return false;
      }
    }
    void delta;
    return true;
  }

  goalPose(t: ParkingTarget): Pose {
    const off = bodyCenterOffset(this.w.spec);
    return { x: t.cx - Math.sin(t.heading) * off, z: t.cz - Math.cos(t.heading) * off, heading: t.heading };
  }

  /** Error of a rear-axle pose relative to the target's ideal pose, in the target frame. */
  goalError(p: Pose, t: ParkingTarget) {
    const off = bodyCenterOffset(this.w.spec);
    const c = localToWorld(p, 0, off);
    let heading = t.heading;
    if (t.acceptReverse && Math.abs(wrapAngle(p.heading - t.heading)) > Math.PI / 2) heading += Math.PI;
    const l = worldToLocal({ x: t.cx, z: t.cz, heading }, c.x, c.z);
    return { lat: l.x, long: l.z, dh: wrapAngle(p.heading - heading) };
  }

  private buildHolonomic(goal: Pose) {
    const b = this.w.layout.bounds;
    const res = 0.3;
    const x0 = b.minX;
    const z0 = b.minZ;
    const nx = Math.ceil((b.maxX - b.minX) / res) + 1;
    const nz = Math.ceil((b.maxZ - b.minZ) / res) + 1;
    const data = new Float64Array(nx * nz).fill(Infinity);
    const clearance = Math.min(this.w.spec.width / 2, this.w.spec.rearOverhang) * 0.85;
    const freeCell = (i: number, j: number) => this.field.at(x0 + i * res, z0 + j * res) >= clearance;
    const gi = Math.round((goal.x - x0) / res);
    const gj = Math.round((goal.z - z0) / res);
    const heap = new Heap<[number, number]>((e) => e[0]);
    if (gi >= 0 && gj >= 0 && gi < nx && gj < nz) {
      data[gj * nx + gi] = 0;
      heap.push([0, gj * nx + gi]);
    }
    const nb = [
      [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
      [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2],
    ];
    while (heap.size) {
      const [d, k] = heap.pop()!;
      if (d > data[k]) continue;
      const i = k % nx;
      const j = (k - i) / nx;
      for (const [di, dj, c] of nb) {
        const ii = i + di;
        const jj = j + dj;
        if (ii < 0 || jj < 0 || ii >= nx || jj >= nz) continue;
        const kk = jj * nx + ii;
        const nd = d + c * res;
        if (nd < data[kk] && (freeCell(ii, jj) || nd < 1.2)) {
          data[kk] = nd;
          heap.push([nd, kk]);
        }
      }
    }
    this.holo = { data, nx, nz, res, x0, z0 };
  }

  private holoAt(x: number, z: number) {
    const h = this.holo!;
    const i = Math.round((x - h.x0) / h.res);
    const j = Math.round((z - h.z0) / h.res);
    if (i < 0 || j < 0 || i >= h.nx || j >= h.nz) return 1e3;
    const v = h.data[j * h.nx + i];
    return isFinite(v) ? v : 1e3;
  }

  /**
   * Drive one primitive: steer chases `target` at the per-meter rate while the
   * pose follows exact arcs in 5 cm sub-steps. Calls `visit` on every sub-step;
   * returns null if the collision check fails.
   */
  rollout(
    from: { x: number; z: number; heading: number; delta: number },
    dir: number,
    target: number,
    length: number,
    check: boolean,
    visit?: (s: PathSample) => void,
  ) {
    const sub = 0.05;
    const n = Math.max(1, Math.round(length / sub));
    const ds = length / n;
    const rate = this.opt.steerRatePerMeter * ds;
    let p: Pose = { x: from.x, z: from.z, heading: from.heading };
    let delta = from.delta;
    const L = this.w.spec.wheelbase;
    for (let i = 1; i <= n; i++) {
      const err = target - delta;
      delta += Math.abs(err) <= rate ? err : Math.sign(err) * rate;
      p = integratePose(p, dir * ds, delta, L);
      if (check && (i % 2 === 0 || i === n) && !this.free(p, delta)) return null;
      visit?.({ ...p, delta, dir });
    }
    return { ...p, delta };
  }

  /** Cheap clearance estimate: how much room the body has beyond its cover circles. */
  private slack(p: Pose): number {
    const s = Math.sin(p.heading);
    const c = Math.cos(p.heading);
    let m = Infinity;
    for (const cc of this.coverCircles) m = Math.min(m, this.field.at(p.x + cc.z * s, p.z + cc.z * c) - cc.r);
    return m;
  }

  /**
   * Backward ("unparking") Hybrid A*: the search starts from the exact parked
   * pose and drives out until it reaches the start lane (same heading, within
   * a few decimeters laterally). The tight part of the maneuver is explored
   * first and cheaply; the path is then time-reversed for playback, and the
   * demo begins from the path's first pose. Scenario waypoints (e.g. "nose
   * into the loading dock") split the search into stages, last waypoint first.
   */
  plan(start: Pose): PlanResult {
    const t0 = performance.now();
    const target = this.w.layout.target;
    const goal = this.goalPose(target);
    if (!this.free(goal, 0)) return { found: false, samples: [], expansions: 0, ms: 0, reason: 'parked pose in collision' };
    let node: PNode = { ...goal, delta: 0, dir: 0, target: 0, fromDelta: 0, len: 0, g: 0, f: 0, parent: null };
    let expansions = 0;
    const stages = [...(this.w.layout.waypoints ?? [])].reverse().map((w) => ({ pose: w.pose, pos: w.posTol, head: w.headingTol, isStart: false }));
    stages.push({ pose: start, pos: this.opt.startLateral, head: this.opt.startHeading, isStart: true });
    for (const st of stages) {
      const r = this.search(node, st.pose, (n) => {
        if (Math.abs(wrapAngle(n.heading - st.pose.heading)) > st.head) return false;
        const l = worldToLocal(st.pose, n.x, n.z);
        return st.isStart ? Math.abs(l.x) <= st.pos && l.z >= -4 && l.z <= 5 : Math.hypot(l.x, l.z) <= st.pos;
      }, t0);
      expansions += r.expansions;
      if (!r.node) {
        return { found: false, samples: [], expansions, ms: performance.now() - t0, reason: r.reason };
      }
      node = r.node;
    }
    return { found: true, samples: this.reconstruct(node), expansions, ms: performance.now() - t0 };
  }

  private search(root: PNode, to: Pose, done: (n: PNode) => boolean, t0: number): { node: PNode | null; expansions: number; reason?: string } {
    const o = this.opt;
    this.buildHolonomic(to);
    const b = this.w.layout.bounds;
    const NX = Math.ceil((b.maxX - b.minX) / o.xyRes) + 2;
    const NH = o.headingBins;
    const ND = 5;
    const keyOf = (n: { x: number; z: number; heading: number; delta: number }, dir: number) => {
      const ix = Math.floor((n.x - b.minX) / o.xyRes);
      const iz = Math.floor((n.z - b.minZ) / o.xyRes);
      let ih = Math.round((wrapAngle(n.heading) / (2 * Math.PI)) * NH) % NH;
      if (ih < 0) ih += NH;
      const id = Math.min(ND - 1, Math.max(0, Math.round((n.delta / this.maxDelta + 1) * 2)));
      return (((iz * NX + ix) * NH + ih) * ND + id) * 2 + (dir > 0 ? 1 : 0);
    };
    const h = (n: Pose) => Math.max(reedsSheppLength(n, to, this.radius), this.holoAt(n.x, n.z));
    const g0 = root.g;
    root.f = g0 + o.heuristicWeight * h(root);
    const open = new Heap<PNode>((n) => n.f);
    open.push(root);
    const closed = new Map<number, number>();
    const steers = [-1, -0.5, 0, 0.5, 1].map((k) => k * this.maxDelta);
    let expansions = 0;
    let closest = root;
    let closestH = Infinity;

    while (open.size) {
      const n = open.pop()!;
      const k = keyOf(n, n.dir);
      const seen = closed.get(k);
      if (seen !== undefined && seen <= n.g) continue;
      closed.set(k, n.g);
      if (n !== root && done(n)) return { node: n, expansions };
      if (++expansions > o.maxExpansions || (expansions % 512 === 0 && performance.now() - t0 > o.timeBudgetMs)) break;
      const hn = h(n);
      if (hn < closestH) {
        closestH = hn;
        closest = n;
      }
      const sl = this.slack(n);
      const step = sl > 0.7 ? o.step * 1.6 : sl > 0.25 ? o.step : o.step * 0.5;
      for (const dir of [1, -1]) {
        const switching = n.dir !== 0 && n.dir !== dir;
        const dry = n.dir === 0 || switching; // stopped: the wheel may be turned in place
        for (const tgt of steers) {
          const fromDelta = dry ? tgt : n.delta;
          const end = this.rollout({ x: n.x, z: n.z, heading: n.heading, delta: fromDelta }, dir, tgt, step, true);
          if (!end) continue;
          // Search direction +1 is reverse gear once the path is time-reversed.
          let g = n.g + step * (dir > 0 ? o.reversePenalty : 1);
          if (switching) g += o.switchPenalty + 0.6 * (Math.abs(tgt - n.delta) / this.maxDelta);
          g += 0.15 * step * (Math.abs(tgt) / this.maxDelta);
          if (!dry) g += 0.6 * (Math.abs(tgt - n.target) / this.maxDelta);
          const child: PNode = { ...end, dir, target: tgt, fromDelta, len: step, g, f: 0, parent: n };
          const cs = closed.get(keyOf(child, dir));
          if (cs !== undefined && cs <= g) continue;
          child.f = g + o.heuristicWeight * h(child);
          open.push(child);
        }
      }
    }
    const c = closest;
    return {
      node: null,
      expansions,
      reason: `no path within search budget (closest h=${closestH.toFixed(2)} at ${c.x.toFixed(2)},${c.z.toFixed(2)},${((c.heading * 180) / Math.PI).toFixed(0)}°)`,
    };
  }

  /** Re-integrate the node chain exactly, then time-reverse it into forward legs. */
  private reconstruct(last: PNode): PathSample[][] {
    const chain: PNode[] = [];
    for (let n: PNode | null = last; n; n = n.parent) chain.push(n);
    chain.reverse(); // root (parked) → start
    const legs: PathSample[][] = [];
    let cur: PathSample[] = [];
    let state = { x: chain[0].x, z: chain[0].z, heading: chain[0].heading, delta: chain[0].delta };
    for (let i = 1; i < chain.length; i++) {
      const n = chain[i];
      if (chain[i - 1].dir !== n.dir) {
        if (cur.length) legs.push(cur);
        cur = [{ ...state, delta: n.fromDelta, dir: n.dir }];
      }
      state = this.rollout({ ...state, delta: n.fromDelta }, n.dir, n.target, n.len, false, (s) => cur.push(s))!;
    }
    if (cur.length) legs.push(cur);
    // Time reversal: leg order and sample order flip, travel direction flips.
    return legs.reverse().map((leg) => leg.reverse().map((s) => ({ ...s, dir: -s.dir })));
  }
}

// ---------------------------------------------------------------------------
// Timeline
// ---------------------------------------------------------------------------

export interface DemoFrame {
  t: number;
  x: number;
  z: number;
  heading: number;
  steerWheel: number;
  v: number;
  gear: Gear;
}

export interface DemoLeg {
  t0: number;
  t1: number;
  gear: Gear;
  label: string;
}

export interface DemoPlan {
  found: boolean;
  frames: DemoFrame[];
  legs: DemoLeg[];
  duration: number;
  shifts: number;
  expansions: number;
  ms: number;
  reason?: string;
}

const DEMO_FWD = 1.6;
const DEMO_REV = 1.05;
const DEMO_ACCEL = 0.9;
const SHIFT_PAUSE = 0.45;

function describeLeg(leg: PathSample[], dir: number, maxDelta: number): string {
  const verb = dir > 0 ? 'Forward' : 'Reverse';
  const phases: { name: string; len: number }[] = [];
  for (let i = 1; i < leg.length; i++) {
    const k = leg[i].delta / maxDelta;
    const name = k > 0.8 ? 'full left' : k > 0.25 ? 'half left' : k < -0.8 ? 'full right' : k < -0.25 ? 'half right' : 'straight';
    const last = phases[phases.length - 1];
    if (last && last.name === name) last.len += 0.05;
    else phases.push({ name, len: 0.05 });
  }
  const merged = phases.filter((p) => p.len >= 0.3 || phases.length === 1);
  const total = (leg.length - 1) * 0.05;
  const seq = merged.map((p) => `${p.name} ${p.len.toFixed(1)} m`).join(' → ');
  return `${verb} ${total.toFixed(1)} m: ${seq || 'straight'}`;
}

/** Convert legs of path samples into a 60 Hz playback timeline. */
export function buildTimeline(spec: VehicleSpec, legs: PathSample[][], startGear: Gear = 'D'): Omit<DemoPlan, 'expansions' | 'ms' | 'found'> {
  const ratio = steeringRatio(spec);
  const frames: DemoFrame[] = [];
  const demoLegs: DemoLeg[] = [];
  const fps = 60;
  let t = 0;
  let gear: Gear = startGear;
  let shifts = 0;
  let pose: PathSample | null = legs[0]?.[0] ?? null;
  if (!pose) return { frames, legs: demoLegs, duration: 0, shifts: 0 };
  let wheel = 0; // hand-wheel angle at t
  const push = (p: { x: number; z: number; heading: number }, sw: number, v: number, g: Gear) =>
    frames.push({ t, x: p.x, z: p.z, heading: p.heading, steerWheel: sw, v, gear: g });

  const holdAndSteer = (to: number, label: string, g: Gear) => {
    const t0 = t;
    const rate = STEER_RATE_STATIONARY / fps;
    while (Math.abs(to - wheel) > 1e-6) {
      const err = to - wheel;
      wheel += Math.abs(err) <= rate ? err : Math.sign(err) * rate;
      push(pose!, wheel, 0, g);
      t += 1 / fps;
    }
    if (t > t0) demoLegs.push({ t0, t1: t, gear: g, label });
  };
  const pause = (secs: number, g: Gear) => {
    const n = Math.round(secs * fps);
    for (let i = 0; i < n; i++) {
      push(pose!, wheel, 0, g);
      t += 1 / fps;
    }
  };

  push(pose, 0, 0, gear);
  for (const leg of legs) {
    const dir = leg[leg.length - 1].dir;
    const want: Gear = dir > 0 ? 'D' : 'R';
    if (want !== gear) {
      pause(SHIFT_PAUSE * 0.5, gear);
      gear = want;
      shifts++;
      pause(SHIFT_PAUSE * 0.5, gear);
    }
    holdAndSteer(leg[0].delta * ratio, 'Dry-steer while stopped', gear);
    // Cumulative distance and per-sample speed limit (accel/decel + steering rate).
    const n = leg.length;
    const ds = 0.05;
    const vmax = dir > 0 ? DEMO_FWD : DEMO_REV;
    const steerRate = STEER_RATE_ROLLING / ratio; // max road-wheel rad/s
    const vlim = new Float64Array(n).fill(vmax);
    // Steering-rate limit applies to both ends of each 5 cm segment.
    for (let i = 1; i < n; i++) {
      const dd = Math.abs(leg[i].delta - leg[i - 1].delta) / ds; // rad per meter
      if (dd > 1e-6) {
        const lim = (steerRate * 0.95) / dd;
        vlim[i] = Math.min(vlim[i], lim);
        vlim[i - 1] = Math.min(vlim[i - 1], lim);
      }
    }
    // Start/stop from rest, then forward/backward passes enforce the acceleration limit.
    vlim[0] = Math.min(vlim[0], 0.15);
    vlim[n - 1] = Math.min(vlim[n - 1], 0.06);
    for (let i = 1; i < n; i++) vlim[i] = Math.min(vlim[i], Math.sqrt(vlim[i - 1] ** 2 + 2 * DEMO_ACCEL * ds));
    for (let i = n - 2; i >= 0; i--) vlim[i] = Math.min(vlim[i], Math.sqrt(vlim[i + 1] ** 2 + 2 * DEMO_ACCEL * ds));
    for (let i = 0; i < n; i++) vlim[i] = Math.max(vlim[i], 0.06);
    // Time at each sample.
    const ts = new Float64Array(n);
    for (let i = 1; i < n; i++) ts[i] = ts[i - 1] + ds / ((vlim[i] + vlim[i - 1]) / 2);
    const legStart = t;
    const legDur = ts[n - 1];
    let j = 0;
    for (let tt = 1 / fps; tt < legDur; tt += 1 / fps) {
      while (j < n - 2 && ts[j + 1] < tt) j++;
      const a = leg[j];
      const b = leg[j + 1];
      const u = (tt - ts[j]) / (ts[j + 1] - ts[j]);
      const p = {
        x: a.x + (b.x - a.x) * u,
        z: a.z + (b.z - a.z) * u,
        heading: a.heading + wrapAngle(b.heading - a.heading) * u,
      };
      const delta = a.delta + (b.delta - a.delta) * u;
      wheel = delta * ratio;
      const v = (vlim[j] + (vlim[j + 1] - vlim[j]) * u) * dir;
      t = legStart + tt;
      push(p, wheel, v, gear);
    }
    pose = leg[n - 1];
    wheel = pose.delta * ratio;
    t = legStart + legDur;
    push(pose, wheel, 0, gear);
    t += 1 / fps;
    demoLegs.push({ t0: legStart, t1: t, gear, label: describeLeg(leg, dir, maxSteerRad(spec)) });
  }
  holdAndSteer(0, 'Straighten the wheel while stopped', gear);
  pause(0.35, gear);
  if (gear !== 'P') shifts++;
  gear = 'P';
  const tP = t;
  pause(0.6, 'P');
  demoLegs.push({ t0: tP, t1: t, gear: 'P', label: 'Shift to P — parked' });
  return { frames, legs: demoLegs, duration: t, shifts };
}

export function solveDemo(world: PlannerWorld, start?: Pose, opts: Partial<PlannerOptions> = {}): DemoPlan {
  const planner = new DemoPlanner(world, opts);
  const s = start ?? world.layout.start;
  const res = planner.plan(s);
  if (!res.found) return { found: false, frames: [], legs: [], duration: 0, shifts: 0, expansions: res.expansions, ms: res.ms, reason: res.reason };
  const tl = buildTimeline(world.spec, res.samples, 'D');
  return { found: true, ...tl, expansions: res.expansions, ms: res.ms };
}

/** Tried in turn when the default search finds nothing: closer to the obstacles, then in finer steps too. */
const TIGHT_FIT: Partial<PlannerOptions>[] = [
  { bodyMargin: 0.05, curbMargin: 0.03, timeBudgetMs: 10000 },
  { bodyMargin: 0.05, curbMargin: 0.03, step: 0.25, xyRes: 0.08, headingBins: 180, timeBudgetMs: 15000 },
];

/** solveDemo with retries for tight spaces. */
export function solveDemoAnyFit(world: PlannerWorld): DemoPlan {
  let plan = solveDemo(world);
  for (const opts of TIGHT_FIT) {
    if (plan.found) break;
    plan = solveDemo(world, undefined, opts);
  }
  return plan;
}

/** Frame at time t (linear interpolation). */
export function sampleDemo(plan: DemoPlan, t: number): DemoFrame | null {
  const f = plan.frames;
  if (!f.length) return null;
  if (t <= f[0].t) return f[0];
  if (t >= f[f.length - 1].t) return f[f.length - 1];
  const i = Math.min(f.length - 2, Math.max(0, Math.floor(t * 60)));
  let k = i;
  while (k > 0 && f[k].t > t) k--;
  while (k < f.length - 2 && f[k + 1].t < t) k++;
  const a = f[k];
  const b = f[k + 1];
  const u = (t - a.t) / Math.max(1e-6, b.t - a.t);
  return {
    t,
    x: a.x + (b.x - a.x) * u,
    z: a.z + (b.z - a.z) * u,
    heading: a.heading + wrapAngle(b.heading - a.heading) * u,
    steerWheel: a.steerWheel + (b.steerWheel - a.steerWheel) * u,
    v: a.v + (b.v - a.v) * u,
    gear: u < 0.5 ? a.gear : b.gear,
  };
}
