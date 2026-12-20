// Fixed-step simulation: driver input → steering → drivetrain → arc pose
// update → SAT collision response (curbs vs hard obstacles) → damage, PDC,
// suspension and traffic pressure. Pure logic, no rendering.

import {
  advanceVehicle,
  createVehicleState,
  FIXED_DT,
  idleInput,
  integratePose,
  localToWorld,
  requestShift,
  roadWheelAngle,
  spinWheels,
  SuspensionSpring,
  updateDrivetrain,
  updateSteering,
  worldToLocal,
  wrapAngle,
  type DriverInput,
  type Gear,
  type Pose,
  type ShiftResult,
  type VehicleState,
} from '../physics/ackermann';
import {
  aabbOf,
  checkVehicle,
  orientedRect,
  satCollide,
  vehicleFootprint,
  WHEEL_NAMES,
  type CollisionWorld,
  type Obstacle,
  type Vec2,
} from '../physics/collision';
import { computePdc } from '../physics/sensors';
import { REPAIR_COSTS, type BuiltScenario } from '../levels/scenarios';
import { bodyCenterOffset, type VehicleSpec } from '../levels/vehicles';
import type { DemoFrame } from '../learn/demoSolver';

export type SimEvent =
  | { type: 'shift'; gear: Gear }
  | { type: 'interlock'; reason: string }
  | { type: 'curb'; soft: boolean; speedKmh: number; point: Vec2; wheel: number }
  | { type: 'crash'; speedKmh: number; point: Vec2; normal: Vec2; label: string; cost: number; explanation: string }
  | { type: 'horn'; long: boolean }
  | { type: 'flash' };

export interface RepairItem {
  label: string;
  cost: number;
  t: number;
}

export interface ContactMarker {
  point: Vec2;
  height: number;
  t: number;
  kind: 'curb' | 'hard';
  explanation: string;
}

// ---------------------------------------------------------------------------
// Traffic pressure NPC
// ---------------------------------------------------------------------------

export class TrafficCar {
  s = 0;
  v = 0;
  patience = 1;
  active = false;
  gone = false;
  waiting = false;
  angry = false;
  readonly length = 4.6;
  readonly width = 1.82;
  private dir: Vec2;
  private total: number;
  private lastFlash = 0;
  private lastHorn = 0;
  readonly obstacle: Obstacle;

  constructor(private lane: { from: Vec2; to: Vec2; halfWidth: number; delay: number }) {
    const dx = lane.to.x - lane.from.x;
    const dz = lane.to.z - lane.from.z;
    this.total = Math.hypot(dx, dz);
    this.dir = { x: dx / this.total, z: dz / this.total };
    this.obstacle = { id: 'npc', kind: 'npc', label: 'Waiting commuter car', poly: [], height: 1.48, cost: REPAIR_COSTS.npc, aabb: aabbOf([{ x: 1e6, z: 1e6 }]) };
  }

  get heading() {
    return Math.atan2(this.dir.x, this.dir.z);
  }

  /** Center pose of the NPC body. */
  get pose(): Pose {
    return { x: this.lane.from.x + this.dir.x * this.s, z: this.lane.from.z + this.dir.z * this.s, heading: this.heading };
  }

  step(t: number, dt: number, player: Vec2[], events: SimEvent[]) {
    if (this.gone) return;
    if (!this.active) {
      if (t < this.lane.delay) return;
      this.active = true;
      this.s = 0;
      this.v = 6;
    }
    // Look ahead for the player inside the lane corridor.
    const front = this.s + this.length / 2;
    const look = 14;
    const c = this.pose;
    const ahead = localToWorld(c, 0, this.length / 2 + look / 2);
    const corridor = orientedRect(ahead.x, ahead.z, this.heading, this.lane.halfWidth * 2, look);
    let stopAt = Infinity;
    if (satCollide(corridor, player)) {
      let nearest = Infinity;
      for (const p of player) {
        const along = (p.x - this.lane.from.x) * this.dir.x + (p.z - this.lane.from.z) * this.dir.z;
        const lat = Math.abs((p.x - this.lane.from.x) * -this.dir.z + (p.z - this.lane.from.z) * this.dir.x);
        if (along > front - 0.5 && lat < this.lane.halfWidth + 0.6) nearest = Math.min(nearest, along);
      }
      if (isFinite(nearest)) stopAt = nearest - 2.6;
    }
    const cruise = 6.5;
    const gap = stopAt - front;
    let targetV = cruise;
    if (isFinite(gap)) targetV = Math.max(0, Math.min(cruise, Math.sqrt(Math.max(0, 2 * 3 * gap))));
    this.v += Math.max(-4 * dt, Math.min(2 * dt, targetV - this.v));
    if (gap < 0.05 && this.v < 0.3) this.v = 0;
    this.s += this.v * dt;
    this.waiting = this.v < 0.2 && isFinite(gap);
    if (this.waiting) {
      this.patience = Math.max(0, this.patience - dt / 15);
      if (this.patience < 0.6 && t - this.lastFlash > 2.2) {
        this.lastFlash = t;
        events.push({ type: 'flash' });
      }
      if (this.patience < 0.35 && t - this.lastHorn > (this.patience <= 0 ? 1.3 : 2.6)) {
        this.lastHorn = t;
        events.push({ type: 'horn', long: this.patience <= 0 });
      }
      if (this.patience <= 0) this.angry = true;
    }
    if (this.s > this.total) {
      this.gone = true;
      this.active = false;
    }
    const pose = this.pose;
    this.obstacle.poly = this.active ? orientedRect(pose.x, pose.z, pose.heading, this.width, this.length, 0.22) : [];
    this.obstacle.aabb = this.active ? aabbOf(this.obstacle.poly) : aabbOf([{ x: 1e6, z: 1e6 }]);
  }
}

// ---------------------------------------------------------------------------
// Contact explanations (Learn Mode diagnostics)
// ---------------------------------------------------------------------------

export function explainContact(spec: VehicleSpec, state: VehicleState, point: Vec2, label: string, curb: boolean, wheel = -1): string {
  const local = worldToLocal(state, point.x, point.z);
  const frontZ = spec.wheelbase;
  const side = local.x > 0 ? 'left' : 'right';
  const delta = roadWheelAngle(spec, state.steerWheel);
  const turning = Math.abs(delta) > 0.08 ? (delta > 0 ? 'left' : 'right') : null;
  const reversing = state.v < -0.01 || state.gear === 'R';
  if (curb) {
    const w = WHEEL_NAMES[wheel] ?? '';
    const isRear = w.startsWith('R');
    if (isRear && turning && reversing)
      return `Your ${w === 'RL' ? 'rear-left' : 'rear-right'} tire climbed the curb. Reversing with ${turning} lock swings the rear in tight — straighten earlier or stay ~1 m wider before turning in.`;
    if (isRear && turning)
      return `Rear-wheel cut-in: in a ${turning} turn the rear wheels track inside the fronts. Give the curb more room before you start turning.`;
    return `The ${side} tire hit the curb. Watch the curb in your ${side} mirror and stop when it touches the bottom edge of the glass (~20 cm).`;
  }
  if (local.z > frontZ + spec.frontOverhang * 0.4) {
    const corner = Math.abs(local.x) > spec.width * 0.3 ? `front-${side} corner` : 'front bumper';
    if (turning && ((turning === 'left' && side === 'right') || (turning === 'right' && side === 'left')))
      return `Front overhang swing: turning ${turning}, your ${corner} swept outward into the ${label}. The nose swings wider than the wheels — begin the turn later or add a forward-reverse adjustment.`;
    return `Your ${corner} touched the ${label}. Stop when the PDC tone goes solid (< 30 cm).`;
  }
  if (local.z < -spec.rearOverhang * 0.4) {
    const corner = Math.abs(local.x) > spec.width * 0.3 ? `rear-${side} corner` : 'rear bumper';
    return `Your ${corner} hit the ${label} while ${reversing ? 'reversing' : 'moving'}. Check the backup camera's red line (0.5 m) and stop at the solid PDC tone.`;
  }
  if (turning && ((turning === side) === reversing))
    return `The ${side} side scraped the ${label}. The rear axle pivots around the inside of the turn — the car body sweeps sideways more than it looks from the seat.`;
  return `The ${side} side touched the ${label}. Keep at least 30 cm of side clearance; use your ${side} mirror's ground sightline.`;
}

// ---------------------------------------------------------------------------
// Simulation
// ---------------------------------------------------------------------------

const DEBOUNCE = 0.8;

export class Simulation {
  state: VehicleState;
  readonly susp = new SuspensionSpring();
  input: DriverInput = idleInput();
  time = 0;
  shifts = 0;
  repairs: RepairItem[] = [];
  markers: ContactMarker[] = [];
  pdc: number[] = new Array(8).fill(Infinity);
  steerRate = 0;
  accel = 0;
  traffic: TrafficCar | null;
  events: SimEvent[] = [];
  private lastContact = new Map<string, number>();
  private world: CollisionWorld;
  private pdcTimer = 0;

  constructor(readonly built: BuiltScenario, readonly trafficEnabled: boolean) {
    this.state = createVehicleState(built.layout.start, 'D');
    this.traffic = trafficEnabled && built.layout.traffic ? new TrafficCar(built.layout.traffic) : null;
    this.world = { obstacles: this.traffic ? [...built.obstacles, this.traffic.obstacle] : built.obstacles, curbs: built.curbs };
  }

  get spec() {
    return this.built.spec;
  }

  get delta() {
    return roadWheelAngle(this.spec, this.state.steerWheel);
  }

  get bill() {
    return this.repairs.reduce((a, r) => a + r.cost, 0);
  }

  shift(gear: Gear): ShiftResult {
    const before = this.state.gear;
    const r = requestShift(this.state, gear);
    if (!r.ok) this.events.push({ type: 'interlock', reason: r.reason! });
    else if (before !== gear) {
      this.shifts++;
      this.events.push({ type: 'shift', gear });
    }
    return r;
  }

  step(dt = FIXED_DT) {
    const s = this.state;
    const spec = this.spec;
    this.time += dt;
    this.steerRate = updateSteering(s, spec, this.input.steer, dt);
    this.accel = updateDrivetrain(s, this.input, dt);
    const prev: Pose = { x: s.x, z: s.z, heading: s.heading };
    const prevContacts = checkVehicle(this.world, spec, prev, this.delta);
    advanceVehicle(s, spec, dt);
    if (s.v !== 0) this.resolveContacts(prev, prevContacts, dt);

    const aLat = s.v * s.v * (Math.tan(this.delta) / spec.wheelbase);
    this.susp.update(this.accel, aLat, dt);

    if (this.traffic) this.traffic.step(this.time, dt, vehicleFootprint(spec, s), this.events);
    this.pdcTimer -= dt;
    if (this.pdcTimer <= 0) {
      this.pdcTimer = 1 / 20;
      this.pdc = computePdc(spec, s, this.world.obstacles);
    }
    this.markers = this.markers.filter((m) => this.time - m.t < 12);
  }

  private resolveContacts(prev: Pose, prevContacts: ReturnType<typeof checkVehicle>, dt: number) {
    const s = this.state;
    const spec = this.spec;
    const delta = this.delta;
    const c = checkVehicle(this.world, spec, s, delta);
    // Only new or deepening contacts block motion (lets the car back away freely).
    const deeper = (id: string, depth: number, list: { depth: number; id: string }[]) => {
      const p = list.find((q) => q.id === id);
      return !p || depth > p.depth + 1e-4;
    };
    const prevHard = prevContacts.hard.map((h) => ({ id: h.obstacle.id, depth: h.depth }));
    const prevCurb = prevContacts.curb.map((h) => ({ id: `${h.curb.id}:${h.wheel}`, depth: h.depth }));
    const hard = c.hard.filter((h) => deeper(h.obstacle.id, h.depth, prevHard));
    const curb = c.curb.filter((h) => deeper(`${h.curb.id}:${h.wheel}`, h.depth, prevCurb));
    if (!hard.length && !curb.length) return;

    const speedKmh = Math.abs(s.v) * 3.6;
    // Bisect along the arc to the last collision-free fraction of this step.
    const ds = s.v * dt;
    let lo = 0;
    let hi = 1;
    const blocked = (p: Pose) => {
      const cc = checkVehicle(this.world, spec, p, delta);
      return cc.hard.some((h) => deeper(h.obstacle.id, h.depth, prevHard)) || cc.curb.some((h) => deeper(`${h.curb.id}:${h.wheel}`, h.depth, prevCurb));
    };
    let best = prev;
    for (let i = 0; i < 6; i++) {
      const mid = (lo + hi) / 2;
      const p = integratePose(prev, ds * mid, delta, spec.wheelbase);
      if (blocked(p)) hi = mid;
      else {
        lo = mid;
        best = p;
      }
    }
    // Undo the wheel spin for the blocked part of the step.
    spinWheels(s, spec, -ds * (1 - lo), delta);
    s.x = best.x;
    s.z = best.z;
    s.heading = best.heading;
    s.v = 0;

    if (hard.length) {
      const h = hard.reduce((a, b) => (b.depth > a.depth ? b : a));
      const key = h.obstacle.id;
      const last = this.lastContact.get(key) ?? -1e9;
      this.lastContact.set(key, this.time);
      if (this.time - last > DEBOUNCE) {
        const scale = Math.min(3, Math.max(0.6, 0.6 + 0.25 * speedKmh));
        const cost = Math.round((h.obstacle.cost * scale) / 10) * 10;
        const explanation = explainContact(spec, s, h.contact, h.obstacle.label, false);
        this.repairs.push({ label: describeDamage(h.obstacle.kind, h.obstacle.label, speedKmh), cost, t: this.time });
        this.markers.push({ point: h.contact, height: Math.min(h.obstacle.height, 0.55), t: this.time, kind: 'hard', explanation });
        this.events.push({ type: 'crash', speedKmh, point: h.contact, normal: h.normal, label: h.obstacle.label, cost, explanation });
      }
    } else {
      const h = curb[0];
      const key = `${h.curb.id}:${h.wheel}`;
      const last = this.lastContact.get(key) ?? -1e9;
      this.lastContact.set(key, this.time);
      if (this.time - last > DEBOUNCE) {
        const soft = speedKmh < 3;
        const wheelLocal = h.wheel;
        this.susp.bump(soft ? 0.6 : 1.4, wheelLocal % 2 === 0 ? 1 : -1, wheelLocal < 2);
        const explanation = explainContact(spec, s, h.contact, 'curb', true, h.wheel);
        if (!soft) this.repairs.push({ label: 'Curb rash (alloy wheel)', cost: REPAIR_COSTS.curb, t: this.time });
        this.markers.push({ point: h.contact, height: 0.15, t: this.time, kind: 'curb', explanation });
        this.events.push({ type: 'curb', soft, speedKmh, point: h.contact, wheel: h.wheel });
      }
    }
  }

  /** Apply an Auto-Demo frame (kinematic playback through the same state). */
  applyDemoFrame(f: DemoFrame, dt: number) {
    const s = this.state;
    const dx = f.x - s.x;
    const dz = f.z - s.z;
    const fwd = dx * Math.sin(s.heading) + dz * Math.cos(s.heading);
    const dist = Math.hypot(dx, dz) * Math.sign(fwd || 1);
    if (Math.abs(dist) < 2) spinWheels(s, this.spec, dist, roadWheelAngle(this.spec, f.steerWheel));
    const vPrev = s.v;
    s.x = f.x;
    s.z = f.z;
    s.heading = f.heading;
    s.steerWheel = f.steerWheel;
    s.v = f.v;
    if (s.gear !== f.gear) this.events.push({ type: 'shift', gear: f.gear });
    s.gear = f.gear;
    this.accel = dt > 0 ? (f.v - vPrev) / dt : 0;
    const aLat = s.v * s.v * (Math.tan(this.delta) / this.spec.wheelbase);
    this.susp.update(this.accel, aLat, Math.max(dt, 1e-3));
    this.pdc = computePdc(this.spec, s, this.world.obstacles);
  }

  /** Recompute parking sensors for the current pose (used by kinematic replay). */
  refreshPdc() {
    this.pdc = computePdc(this.spec, this.state, this.world.obstacles);
  }

  /** Body-center pose (for camera targeting and grading). */
  bodyCenter(): Vec2 {
    return localToWorld(this.state, 0, bodyCenterOffset(this.spec));
  }

  headingErrorTo(h: number) {
    return wrapAngle(this.state.heading - h);
  }
}

function describeDamage(kind: string, label: string, kmh: number) {
  const sev = kmh < 2 ? 'scuff' : kmh < 5 ? 'dent' : 'impact';
  switch (kind) {
    case 'pillar':
      return `Concrete pillar ${sev}`;
    case 'wall':
      return `${label} ${sev}`;
    case 'luxury':
      return `Luxury sports car ${sev} (paint + sensor)`;
    case 'npc':
      return `Waiting commuter car ${sev}`;
    case 'car':
      return `Adjacent commuter car ${sev}`;
    default:
      return `${label} ${sev}`;
  }
}
