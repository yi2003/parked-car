// Ambient moving traffic: per-level lanes (polylines with rounded corners)
// spawn passing cars on a seeded schedule. Each car scans a corridor ahead of
// its bumper for the player and other traffic, brakes smoothly to a polite
// stop, waits with its brake lights on, and gives a double horn tap plus a
// headlight flash when the player holds it up. It never moves into the
// player's footprint, so a stopped player is never rammed from behind. When
// the player is maneuvering into the target space, cars that have not reached
// it yet hold back before the space instead of queueing right behind the
// bumper the player is about to reverse with. Pure logic, no rendering; the
// replay sim drives the same objects as puppets.

import { aabbOf, aabbOverlap, carOutline, orientedRect, satCollide, type AABB, type Obstacle, type Polygon, type Vec2 } from '../physics/collision';
import { bodyCenterOffset, MODEL_SPECS, type CarSpec, type ModelId } from '../levels/vehicles';
import type { ParkingTarget } from '../levels/scenarios';
import type { SimEvent } from './simulation';

export type TrafficStyleId = 'taxi' | 'sedan' | 'hatch' | 'suv' | 'van';

export interface TrafficStyle {
  model: ModelId;
  label: string;
  colors: number[];
  /** Lit TAXI sign on the roof. */
  roofSign?: boolean;
  /** Box body over the pickup bed (delivery van). */
  cargoBox?: boolean;
  cost: number;
}

export const TRAFFIC_STYLES: Record<TrafficStyleId, TrafficStyle> = {
  taxi: { model: 'sedan', label: 'Yellow taxi', colors: [0xf2b705], roofSign: true, cost: 1400 },
  sedan: { model: 'sedan', label: 'Passing sedan', colors: [0x1f3a5f, 0x8b8f96, 0xe8e8e4, 0x4a1c22, 0x2b2d31, 0x36573f], cost: 1250 },
  hatch: { model: 'hatchback', label: 'Passing hatchback', colors: [0xc0392b, 0x2f6fd6, 0xf0f0ea, 0x5c6b73, 0x9c7b3c], cost: 1100 },
  suv: { model: 'suv', label: 'Passing SUV', colors: [0x23272d, 0xd6d6d2, 0x4b5f73, 0x6e2b2b, 0x7a7f74], cost: 1500 },
  van: { model: 'pickup', label: 'Delivery van', colors: [0xf2f2ee], cargoBox: true, cost: 1600 },
};

/** Index order used when a style is written into a replay frame. */
export const STYLE_IDS = Object.keys(TRAFFIC_STYLES) as TrafficStyleId[];

export interface TrafficLaneDef {
  id: string;
  /** Polyline in driving order; interior corners are rounded with `radius`. */
  path: Vec2[];
  radius?: number;
  /** Half width of the corridor a car occupies and scans ahead. */
  halfWidth: number;
  /** Cruise speed, m/s. */
  cruise: number;
  /** Seconds between spawns (uniform in [min, max]). */
  interval: [number, number];
  /** Seconds before the first spawn. */
  firstDelay: number;
  /** Fractions along the lane where cars already drive when the level starts. */
  prefill?: number[];
  /** Relative weights of the styles this lane spawns. */
  mix: Partial<Record<TrafficStyleId, number>>;
}

export interface TrafficConfig {
  seed: number;
  maxCars: number;
  lanes: TrafficLaneDef[];
}

export const TRAFFIC_TUNING = {
  /** Bumper-to-bumper stop distance behind the player or another car (m). */
  stopGap: 3,
  /** Hold-back distance before the target space while the player maneuvers into it (m). */
  holdGap: 3,
  comfortDecel: 2.4,
  maxDecel: 6,
  accel: 1.6,
  latAccel: 1.8,
  lookMin: 12,
  /** Seconds a car waits on the player before it honks. */
  honkAfter: 2.5,
  /** Per-car honk cooldown (s). */
  honkCooldown: 5,
  /** Minimum gap between any two honks (s), so a queue never honks in chorus. */
  honkGap: 1.6,
  /** Seconds of waiting on the player until a driver runs out of patience. */
  patienceSeconds: 25,
  /** The player counts as maneuvering (hold-back applies) below this speed (m/s). */
  maneuverSpeed: 2.5,
  flashSeconds: 0.75,
} as const;

/** Replay slots: at most this many cars exist at once. */
export const TRAFFIC_SLOTS = 8;
const SAMPLE = 0.5;
const BOX = 2;

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** Arc-length parametrised lane centerline, sampled every 0.5 m. */
export class LanePath {
  readonly xs: number[] = [];
  readonly zs: number[] = [];
  readonly hs: number[] = [];
  /** Curvature (1/m), positive = turning left. */
  readonly ks: number[] = [];
  /** Speed cap from curvature, already ramped so a car can brake for each corner in time. */
  readonly vmax: number[] = [];
  readonly length: number;

  constructor(readonly def: TrafficLaneDef) {
    const pts = roundCorners(def.path, def.radius ?? 5);
    // Resample by arc length.
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
    const total = cum[cum.length - 1];
    const n = Math.max(2, Math.ceil(total / SAMPLE) + 1);
    let j = 0;
    for (let i = 0; i < n; i++) {
      const s = Math.min(total, i * SAMPLE);
      while (j < pts.length - 2 && cum[j + 1] < s) j++;
      const span = cum[j + 1] - cum[j] || 1;
      const k = (s - cum[j]) / span;
      this.xs.push(pts[j].x + (pts[j + 1].x - pts[j].x) * k);
      this.zs.push(pts[j].z + (pts[j + 1].z - pts[j].z) * k);
    }
    this.length = (n - 1) * SAMPLE;
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 1);
      const b = Math.min(n - 1, i + 1);
      this.hs.push(Math.atan2(this.xs[b] - this.xs[a], this.zs[b] - this.zs[a]));
    }
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 2);
      const b = Math.min(n - 1, i + 2);
      this.ks.push(b > a ? wrap(this.hs[b] - this.hs[a]) / ((b - a) * SAMPLE) : 0);
    }
    const t = TRAFFIC_TUNING;
    for (let i = 0; i < n; i++) this.vmax.push(Math.min(def.cruise, Math.sqrt(t.latAccel / Math.max(1e-4, Math.abs(this.ks[i])))));
    for (let i = n - 2; i >= 0; i--) this.vmax[i] = Math.min(this.vmax[i], Math.sqrt(this.vmax[i + 1] ** 2 + 2 * t.comfortDecel * SAMPLE));
  }

  private at(arr: number[], s: number) {
    const f = Math.max(0, Math.min(arr.length - 1, s / SAMPLE));
    const i = Math.min(arr.length - 2, Math.floor(f));
    return arr[i] + (arr[i + 1] - arr[i]) * (f - i);
  }

  pose(s: number): { x: number; z: number; heading: number } {
    const f = Math.max(0, Math.min(this.hs.length - 1, s / SAMPLE));
    const i = Math.min(this.hs.length - 2, Math.floor(f));
    const k = f - i;
    return { x: this.at(this.xs, s), z: this.at(this.zs, s), heading: this.hs[i] + wrap(this.hs[i + 1] - this.hs[i]) * k };
  }

  curvature(s: number) {
    return this.at(this.ks, s);
  }

  speedLimit(s: number) {
    return this.at(this.vmax, s);
  }

  /** Corridor box `BOX` m long starting `s0` along the lane. */
  box(s0: number): Polygon {
    const p = this.pose(s0 + BOX / 2);
    return orientedRect(p.x, p.z, p.heading, this.def.halfWidth * 2, BOX);
  }

  /** Arc length of the sample closest to `p`, with its distance. */
  project(p: Vec2): { s: number; d: number } {
    let best = Infinity;
    let bi = 0;
    for (let i = 0; i < this.xs.length; i++) {
      const d = (this.xs[i] - p.x) ** 2 + (this.zs[i] - p.z) ** 2;
      if (d < best) {
        best = d;
        bi = i;
      }
    }
    return { s: bi * SAMPLE, d: Math.sqrt(best) };
  }
}

/** Replace each interior corner with a quadratic curve of roughly `radius`. */
function roundCorners(path: Vec2[], radius: number): Vec2[] {
  if (path.length < 3) return path.slice();
  const out: Vec2[] = [path[0]];
  for (let i = 1; i < path.length - 1; i++) {
    const p = path[i];
    const a = path[i - 1];
    const b = path[i + 1];
    const la = Math.hypot(p.x - a.x, p.z - a.z);
    const lb = Math.hypot(b.x - p.x, b.z - p.z);
    const d0 = { x: (p.x - a.x) / la, z: (p.z - a.z) / la };
    const d1 = { x: (b.x - p.x) / lb, z: (b.z - p.z) / lb };
    const turn = Math.acos(Math.max(-1, Math.min(1, d0.x * d1.x + d0.z * d1.z)));
    const t = Math.min(radius * Math.tan(turn / 2), la / 2, lb / 2);
    const A = { x: p.x - d0.x * t, z: p.z - d0.z * t };
    const B = { x: p.x + d1.x * t, z: p.z + d1.z * t };
    for (let k = 0; k <= 16; k++) {
      const u = k / 16;
      const w0 = (1 - u) ** 2;
      const w1 = 2 * u * (1 - u);
      const w2 = u * u;
      out.push({ x: w0 * A.x + w1 * p.x + w2 * B.x, z: w0 * A.z + w1 * p.z + w2 * B.z });
    }
  }
  out.push(path[path.length - 1]);
  return out;
}

export class TrafficCar {
  /** Center of the body along the lane (live cars only). */
  s = 0;
  v = 0;
  x = 0;
  z = 0;
  heading = 0;
  /** Road-wheel angle for rendering (from the lane curvature). */
  steer = 0;
  brake = false;
  /** Headlights currently lit by the flash (already blinking). */
  flash = false;
  /** Stopped (or nearly) because of the player. */
  waiting = false;
  /** Slowing or stopped because of the player. */
  yielding = false;
  patience = 1;
  blockedT = 0;
  lastHonk = -1e9;
  flashUntil = -1e9;
  readonly spec: CarSpec;
  readonly length: number;
  readonly width: number;

  constructor(
    readonly uid: number,
    readonly slot: number,
    readonly style: TrafficStyleId,
    readonly color: number,
    readonly lane: LanePath | null,
  ) {
    this.spec = MODEL_SPECS[TRAFFIC_STYLES[style].model];
    this.length = this.spec.length;
    this.width = this.spec.width;
  }

  get label() {
    return TRAFFIC_STYLES[this.style].label;
  }

  /** Rear-axle position (the model origin). */
  get rearAxle(): Vec2 {
    const c = bodyCenterOffset(this.spec);
    return { x: this.x - Math.sin(this.heading) * c, z: this.z - Math.cos(this.heading) * c };
  }

  poly(): Polygon {
    return carOutline(this.spec.id, this.x, this.z, this.heading, this.width, this.length);
  }

  place(s: number) {
    const lane = this.lane!;
    const p = lane.pose(s);
    this.s = s;
    this.x = p.x;
    this.z = p.z;
    this.heading = p.heading;
    this.steer = Math.atan(this.spec.wheelbase * lane.curvature(s));
  }
}

/** One car in a replay frame. */
export interface TrafficSnapshot {
  uid: number;
  style: TrafficStyleId;
  color: number;
  x: number;
  z: number;
  heading: number;
  v: number;
  steer: number;
  brake: boolean;
  flash: boolean;
}

export interface TrafficPlayer {
  poly: Polygon;
  v: number;
}

interface LaneRuntime {
  path: LanePath;
  nextSpawn: number;
  /** Auto-Demo: stop line (front bumper) before the stretch the demo drives through; null when not held. */
  demoHoldS: number | null;
  /** Front-bumper stop line before the target space, when the lane passes it. */
  holdS: number | null;
  /** Corridor boxes around the target space (the player maneuvering there triggers the hold). */
  zone: { poly: Polygon; aabb: AABB }[];
  holdActive: boolean;
}

const FAR_AABB: AABB = aabbOf([{ x: 1e6, z: 1e6 }]);

export class TrafficSystem {
  cars: TrafficCar[] = [];
  /** Collision proxies, one per slot (empty when the slot is free). */
  readonly obstacles: Obstacle[];
  /** Some driver ran out of patience waiting on the player. */
  angry = false;
  private lanes: LaneRuntime[];
  private rng: () => number;
  private uid = 0;
  private t = 0;
  private lastHonk = -1e9;

  constructor(
    readonly config: TrafficConfig,
    target: ParkingTarget,
    playerStart: Polygon,
    public enabled = true,
  ) {
    this.rng = mulberry32(config.seed);
    this.obstacles = Array.from({ length: TRAFFIC_SLOTS }, (_, i) => ({
      id: `traffic${i}`, kind: 'npc' as const, label: 'Passing car', poly: [] as Polygon, height: 1.5, cost: 1250, aabb: FAR_AABB,
    }));
    const targetPoly = orientedRect(target.cx, target.cz, target.heading, target.width, target.length);
    this.lanes = config.lanes.map((def) => {
      const path = new LanePath(def);
      // Hold line: the target's extent along this lane, if the lane passes next to it.
      let holdS: number | null = null;
      const zone: LaneRuntime['zone'] = [];
      const proj = targetPoly.map((p) => path.project(p));
      if (Math.min(...proj.map((q) => q.d)) < 9) {
        const s0 = Math.min(...proj.map((q) => q.s));
        const s1 = Math.max(...proj.map((q) => q.s));
        holdS = s0 - TRAFFIC_TUNING.holdGap;
        for (let s = s0 - 1; s < s1 + 9; s += BOX) {
          const poly = path.box(s);
          zone.push({ poly, aabb: aabbOf(poly) });
        }
      }
      return { path, nextSpawn: def.firstDelay, demoHoldS: null, holdS, zone, holdActive: false };
    });
    if (enabled) this.prefill(playerStart, targetPoly);
  }

  /** Cars already on the road at t = 0, never behind the player in its own lane or near the target. */
  private prefill(player: Polygon, target: Polygon) {
    const pAabb = aabbOf(player, 8);
    const tAabb = aabbOf(target, 1);
    for (const lane of this.lanes) {
      const pr = lane.path.project({ x: (pAabb.minX + pAabb.maxX) / 2, z: (pAabb.minZ + pAabb.maxZ) / 2 });
      const sharesLane = pr.d < lane.path.def.halfWidth + 1.5;
      for (const f of lane.path.def.prefill ?? []) {
        if (this.cars.length >= this.config.maxCars) return;
        const s = f * lane.path.length;
        if (sharesLane && s < pr.s + 12) continue; // only ahead of the player, driving away
        const car = this.makeCar(lane, s);
        const a = aabbOf(car.poly(), 2);
        if (aabbOverlap(a, pAabb) || aabbOverlap(a, tAabb) || this.cars.some((c) => c.lane === lane.path && Math.abs(c.s - s) < 14)) {
          this.uid--;
          continue;
        }
        car.v = lane.path.speedLimit(s);
        this.add(car);
      }
    }
  }

  private pickStyle(lane: TrafficLaneDef): TrafficStyleId {
    const entries = STYLE_IDS.filter((id) => (lane.mix[id] ?? 0) > 0);
    const total = entries.reduce((a, id) => a + lane.mix[id]!, 0);
    let r = this.rng() * total;
    for (const id of entries) if ((r -= lane.mix[id]!) <= 0) return id;
    return entries[entries.length - 1] ?? 'sedan';
  }

  private makeCar(lane: LaneRuntime, s: number): TrafficCar {
    const style = this.pickStyle(lane.path.def);
    const colors = TRAFFIC_STYLES[style].colors;
    const color = colors[Math.floor(this.rng() * colors.length) % colors.length];
    const used = new Set(this.cars.map((c) => c.slot));
    let slot = 0;
    while (used.has(slot)) slot++;
    const car = new TrafficCar(++this.uid, slot, style, color, lane.path);
    car.place(s);
    return car;
  }

  private add(car: TrafficCar) {
    this.cars.push(car);
    const o = this.obstacles[car.slot];
    o.label = car.label;
    o.cost = TRAFFIC_STYLES[car.style].cost;
    o.height = car.spec.height;
    this.syncObstacle(car);
  }

  private syncObstacle(car: TrafficCar) {
    const o = this.obstacles[car.slot];
    o.poly = car.poly();
    o.aabb = aabbOf(o.poly);
  }

  private remove(car: TrafficCar) {
    this.cars = this.cars.filter((c) => c !== car);
    const o = this.obstacles[car.slot];
    o.poly = [];
    o.aabb = FAR_AABB;
  }

  clear() {
    for (const c of this.cars.slice()) this.remove(c);
  }

  /** Switch traffic on or off live. Off clears the road at once; on resumes the spawn schedule. */
  setEnabled(on: boolean) {
    if (on === this.enabled) return;
    this.enabled = on;
    if (!on) this.clear();
    else for (const l of this.lanes) l.nextSpawn = this.t + Math.min(3, l.path.def.firstDelay);
  }

  get laneIds() {
    return this.lanes.map((l) => l.path.def.id);
  }

  /** Per lane, the [first, last] arc length whose corridor any of `polys` touches. */
  private touched(polys: Polygon[]): Map<LaneRuntime, [number, number]> {
    const out = new Map<LaneRuntime, [number, number]>();
    const boxes = polys.map((p) => ({ p, a: aabbOf(p) }));
    for (const lane of this.lanes)
      for (let s = 0; s < lane.path.length; s += BOX) {
        const b = lane.path.box(s);
        const ab = aabbOf(b);
        if (!boxes.some((q) => aabbOverlap(q.a, ab) && !!satCollide(q.p, b))) continue;
        const r = out.get(lane);
        out.set(lane, r ? [r[0], s + BOX] : [s, s + BOX]);
      }
    return out;
  }

  /** Lanes whose corridor any of `polys` touches. */
  lanesTouching(polys: Polygon[]): string[] {
    return [...this.touched(polys).keys()].map((l) => l.path.def.id);
  }

  /**
   * Auto-Demo: the demo car follows a script and cannot yield, so traffic in
   * every lane its path (`polys`) crosses queues before that stretch, without
   * honking, until `resumeLanes`. Cars already inside or right before it are
   * removed; cars past it drive on. Returns the held lane ids.
   */
  holdForDemo(polys: Polygon[]): string[] {
    const T = TRAFFIC_TUNING;
    const hit = this.touched(polys);
    for (const [lane, [s0, s1]] of hit) {
      lane.demoHoldS = s0 - T.holdGap;
      for (const c of this.cars.filter((c) => c.lane === lane.path)) {
        const front = c.s + c.length / 2;
        const rear = c.s - c.length / 2;
        // Can it still stop at the line comfortably? Otherwise (or if it is in the stretch) it goes.
        const stopping = (c.v * c.v) / (2 * T.comfortDecel);
        if (rear <= s1 && front + stopping > lane.demoHoldS) this.remove(c);
      }
    }
    return [...hit.keys()].map((l) => l.path.def.id);
  }

  resumeLanes() {
    for (const lane of this.lanes) lane.demoHoldS = null;
  }

  /** Front-bumper distance to the first corridor box ahead that `test` hits, refined inside the box. */
  private scan(car: TrafficCar, look: number, test: (box: Polygon, ab: AABB) => Polygon | null): number {
    const lane = car.lane!;
    const front = car.s + car.length / 2;
    for (let d = 0; d < look; d += BOX) {
      if (front + d > lane.length + 6) break;
      const box = lane.box(front + d);
      const hit = test(box, aabbOf(box));
      if (!hit) continue;
      // Exact distance: the hit polygon's nearest point along the box axis.
      const p = lane.pose(front + d + BOX / 2);
      const fx = Math.sin(p.heading);
      const fz = Math.cos(p.heading);
      let near = BOX;
      for (const q of hit) {
        const along = (q.x - p.x) * fx + (q.z - p.z) * fz + BOX / 2;
        const lat = Math.abs((q.x - p.x) * fz - (q.z - p.z) * fx);
        if (lat < lane.def.halfWidth + 0.4) near = Math.min(near, Math.max(0, along));
      }
      return d + Math.min(near, BOX);
    }
    return Infinity;
  }

  private tryEnter(lane: LaneRuntime, player: TrafficPlayer): boolean {
    if (this.cars.length >= this.config.maxCars) return false;
    const s0 = 0.5 + 2.5;
    // Clear behind the spawn point and for a stretch ahead of it.
    for (let s = 0; s < s0 + 14; s += BOX) {
      const b = lane.path.box(s);
      if (satCollide(b, player.poly)) return false;
    }
    if (this.cars.some((c) => c.lane === lane.path && c.s - c.length / 2 < s0 + 14)) return false;
    const car = this.makeCar(lane, 0);
    car.place(car.length / 2 + 0.5);
    car.v = Math.min(lane.path.speedLimit(car.s), lane.path.def.cruise);
    this.add(car);
    return true;
  }

  step(t: number, dt: number, player: TrafficPlayer, events: SimEvent[]) {
    this.t = t;
    if (!this.enabled) {
      if (this.cars.length) this.clear();
      return;
    }
    const T = TRAFFIC_TUNING;
    for (const lane of this.lanes) {
      // No room to queue before a demo stop line that close to the lane start.
      if (t < lane.nextSpawn || (lane.demoHoldS !== null && lane.demoHoldS < 8)) continue;
      const [a, b] = lane.path.def.interval;
      lane.nextSpawn = this.tryEnter(lane, player) ? t + a + this.rng() * (b - a) : t + 1.5;
    }
    const pAabb = aabbOf(player.poly);
    const maneuvering = Math.abs(player.v) < T.maneuverSpeed;
    for (const lane of this.lanes) lane.holdActive = maneuvering && lane.holdS !== null && lane.zone.some((z) => aabbOverlap(z.aabb, pAabb) && !!satCollide(z.poly, player.poly));

    for (const car of this.cars.slice()) {
      const lane = this.lanes.find((l) => l.path === car.lane)!;
      const front = car.s + car.length / 2;
      const look = Math.max(T.lookMin, (car.v * car.v) / (2 * T.comfortDecel) + T.stopGap + 6);
      const dPlayer = this.scan(car, look, (box, ab) => (aabbOverlap(ab, pAabb) && satCollide(box, player.poly) ? player.poly : null));
      const others = this.cars.filter((c) => c !== car);
      const dCar = this.scan(car, look, (box, ab) => {
        for (const o of others) {
          const op = this.obstacles[o.slot];
          if (aabbOverlap(ab, op.aabb) && satCollide(box, op.poly)) return op.poly;
        }
        return null;
      });
      let gap = Math.min(dPlayer, dCar) - T.stopGap;
      let byPlayer = dPlayer <= dCar && isFinite(dPlayer);
      if (lane.demoHoldS !== null && front < lane.demoHoldS + 0.5 && lane.demoHoldS - front < gap) {
        // Waiting for the Auto-Demo to finish: patient, no horn.
        gap = Math.max(0, lane.demoHoldS - front);
        byPlayer = false;
      }
      if (lane.holdActive && lane.holdS !== null && front < lane.holdS + 1) {
        const dHold = Math.max(0, lane.holdS - front);
        // Only if the line can still be met at a reasonable deceleration (a car already past it carries on).
        if ((car.v < 0.5 || car.v * car.v < 9 * dHold) && dHold < gap) {
          gap = dHold;
          byPlayer = true;
        }
      }
      let target = lane.path.speedLimit(car.s);
      if (isFinite(gap)) target = Math.min(target, Math.sqrt(2 * T.comfortDecel * Math.max(0, gap)));
      const before = car.v;
      if (target < car.v) car.v = Math.max(target, car.v - T.maxDecel * dt);
      else car.v = Math.min(target, car.v + T.accel * dt);
      if (gap <= 0.02 && car.v < 0.15) car.v = 0;
      const ns = car.s + car.v * dt;
      if (ns !== car.s) {
        const prev = car.s;
        car.place(ns);
        // Never move into the player or another car.
        const poly = car.poly();
        const pa = aabbOf(poly);
        const blocked = (aabbOverlap(pa, pAabb) && satCollide(poly, player.poly)) || others.some((o) => aabbOverlap(pa, this.obstacles[o.slot].aabb) && satCollide(poly, this.obstacles[o.slot].poly));
        if (blocked) {
          car.place(prev);
          car.v = 0;
        }
      }
      const decel = (before - car.v) / dt;
      car.brake = decel > 0.4 || (car.v < 0.3 && isFinite(gap) && gap < 6);
      car.yielding = byPlayer && isFinite(gap) && gap < 20;
      car.waiting = byPlayer && car.v < 0.3 && isFinite(gap);
      if (car.waiting) {
        car.blockedT += dt;
        car.patience = Math.max(0, car.patience - dt / T.patienceSeconds);
        if (car.patience <= 0) this.angry = true;
      } else car.blockedT = Math.max(0, car.blockedT - dt * 2);
      if (car.waiting && car.blockedT >= T.honkAfter && t - car.lastHonk >= T.honkCooldown && t - this.lastHonk >= T.honkGap) {
        car.lastHonk = this.lastHonk = t;
        car.flashUntil = t + T.flashSeconds;
        events.push({ type: 'horn', long: car.patience <= 0, at: { x: car.x, z: car.z } });
      }
      // Two quick flashes.
      car.flash = t < car.flashUntil && Math.floor(((car.flashUntil - t) / T.flashSeconds) * 4) % 2 === 1;
      if (car.s - car.length / 2 > lane.path.length) this.remove(car);
      else this.syncObstacle(car);
    }
  }

  /** The car that is holding the player up the most (for the HUD), if any. */
  hud(): { waiting: boolean; patience: number } | null {
    const ys = this.cars.filter((c) => c.yielding);
    if (!ys.length) return null;
    return { waiting: ys.some((c) => c.waiting), patience: Math.min(...ys.map((c) => c.patience)) };
  }

  snapshot(): TrafficSnapshot[] {
    return this.cars.map((c) => ({ uid: c.uid, style: c.style, color: c.color, x: c.x, z: c.z, heading: c.heading, v: c.v, steer: c.steer, brake: c.brake, flash: c.flash }));
  }

  /** Replay: pose the cars from recorded snapshots (slots keep their indices). */
  setPuppet(list: (TrafficSnapshot & { slot: number })[]) {
    const keep = new Set(list.map((q) => q.uid));
    for (const c of this.cars.slice()) if (!keep.has(c.uid)) this.remove(c);
    for (const q of list) {
      let car = this.cars.find((c) => c.uid === q.uid);
      if (!car || car.slot !== q.slot) {
        if (car) this.remove(car);
        const clash = this.cars.find((c) => c.slot === q.slot);
        if (clash) this.remove(clash);
        car = new TrafficCar(q.uid, q.slot, q.style, q.color, null);
        this.cars.push(car);
        const o = this.obstacles[q.slot];
        o.label = car.label;
        o.height = car.spec.height;
      }
      car.x = q.x;
      car.z = q.z;
      car.heading = q.heading;
      car.v = q.v;
      car.steer = q.steer;
      car.brake = q.brake;
      car.flash = q.flash;
      this.syncObstacle(car);
    }
  }
}
