// Kinematic Ackermann vehicle model, steering dynamics, automatic transmission
// with idle creep + gear interlock, and a visual-only suspension micro-spring.
//
// Planar conventions (shared by every physics module):
//   world ground plane = (x, z), heading θ measured from +Z toward +X,
//   forward unit vector = (sin θ, cos θ). The vehicle reference point is the
//   rear-axle center. Positive steer = left turn (θ increases), and the
//   vehicle's left side is local +X (glTF: +Y up, +Z forward, -X right).

import { maxSteerRad, maxWheelAngle, steeringRatio, type CarSpec, type VehicleSpec } from '../levels/vehicles';

export const FIXED_DT = 1 / 60;
export const KMH = 1 / 3.6;
export const CREEP_SPEED = 5 * KMH;
export const MAX_FORWARD_SPEED = 20 * KMH;
export const MAX_REVERSE_SPEED = 10 * KMH;
export const INTERLOCK_SPEED = 1.5 * KMH;

/** Hand-wheel rates (rad/s): about 1.7 s lock-to-lock rolling, slower when dry-steering. */
export const STEER_RATE_ROLLING = (620 * Math.PI) / 180;
export const STEER_RATE_STATIONARY = (430 * Math.PI) / 180;

const CREEP_ACCEL = 1.1;
const THROTTLE_ACCEL = 2.6;
const BRAKE_DECEL = 7.5;
const ROLLING_RESIST = 0.12;
const PARK_PAWL_DECEL = 12;

export type Gear = 'P' | 'R' | 'N' | 'D';
export const GEARS: Gear[] = ['P', 'R', 'N', 'D'];

export interface Pose {
  x: number;
  z: number;
  heading: number;
}

export interface VehicleState extends Pose {
  /** Signed longitudinal speed (m/s), negative when reversing. */
  v: number;
  /** Hand (steering) wheel angle in radians, positive = left. */
  steerWheel: number;
  gear: Gear;
  /** Accumulated wheel spin angles (rad) for FL, FR, RL, RR. */
  wheelSpin: [number, number, number, number];
  odometer: number;
}

export type SteerCommand =
  | { mode: 'rate'; value: number } // -1..1, keyboard style (hold to turn)
  | { mode: 'target'; value: number; active: boolean }; // absolute hand-wheel angle (touch wheel)

export interface DriverInput {
  throttle: number; // 0..1
  brake: number; // 0..1
  steer: SteerCommand;
}

export const idleInput = (): DriverInput => ({ throttle: 0, brake: 0, steer: { mode: 'rate', value: 0 } });

export function createVehicleState(pose: Pose, gear: Gear = 'D'): VehicleState {
  return { ...pose, v: 0, steerWheel: 0, gear, wheelSpin: [0, 0, 0, 0], odometer: 0 };
}

// ---------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------

/** Rear-axle turning radius R = L / tan(δ). Infinity when driving straight. */
export function turningRadius(wheelbase: number, delta: number): number {
  const t = Math.tan(delta);
  return Math.abs(t) < 1e-9 ? Infinity : wheelbase / t;
}

/**
 * Exact Ackermann front-wheel angles for a bicycle-model angle δ.
 * Satisfies cot(δ_out) − cot(δ_in) = track / wheelbase; the inner wheel always
 * steers more than the outer one.
 */
export function ackermannAngles(delta: number, wheelbase: number, track: number) {
  if (Math.abs(delta) < 1e-9) return { left: 0, right: 0, inner: 0, outer: 0 };
  const R = wheelbase / Math.tan(delta);
  const left = Math.atan(wheelbase / (R - track / 2));
  const right = Math.atan(wheelbase / (R + track / 2));
  const inner = delta > 0 ? left : right;
  const outer = delta > 0 ? right : left;
  return { left, right, inner, outer };
}

/** Road-wheel bicycle angle for the current hand-wheel position. */
export const roadWheelAngle = (spec: CarSpec, steerWheel: number) => steerWheel / steeringRatio(spec);

/** Advance a pose along an exact circular arc of signed length ds. */
export function integratePose(p: Pose, ds: number, delta: number, wheelbase: number): Pose {
  const k = Math.tan(delta) / wheelbase;
  if (Math.abs(k) < 1e-9) {
    return { x: p.x + ds * Math.sin(p.heading), z: p.z + ds * Math.cos(p.heading), heading: p.heading };
  }
  const h1 = p.heading + ds * k;
  return {
    x: p.x + (Math.cos(p.heading) - Math.cos(h1)) / k,
    z: p.z + (Math.sin(h1) - Math.sin(p.heading)) / k,
    heading: h1,
  };
}

/** World position of a point given in vehicle-local (lateral x [+left], longitudinal z) coordinates. */
export function localToWorld(p: Pose, lx: number, lz: number) {
  const s = Math.sin(p.heading);
  const c = Math.cos(p.heading);
  return { x: p.x + lz * s + lx * c, z: p.z + lz * c - lx * s };
}

/** Inverse of localToWorld. */
export function worldToLocal(p: Pose, wx: number, wz: number) {
  const dx = wx - p.x;
  const dz = wz - p.z;
  const s = Math.sin(p.heading);
  const c = Math.cos(p.heading);
  return { x: dx * c - dz * s, z: dx * s + dz * c };
}

export const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

// ---------------------------------------------------------------------------
// Steering dynamics
// ---------------------------------------------------------------------------

/**
 * Rate-limited hand wheel. Never snaps: keyboard input turns it at the rolling
 * or (slower) dry-steer rate; touch input chases its target at the same limits.
 * Caster self-centering acts only while rolling forward and the driver is not
 * holding the wheel; at 0 km/h there is no auto-centering at all.
 */
export function updateSteering(state: VehicleState, spec: VehicleSpec, cmd: SteerCommand, dt: number): number {
  const lim = maxWheelAngle(spec);
  const speed = Math.abs(state.v);
  const rate = speed < 0.15 ? STEER_RATE_STATIONARY : STEER_RATE_ROLLING;
  const before = state.steerWheel;
  let held: boolean;
  if (cmd.mode === 'rate') {
    state.steerWheel += clamp(cmd.value, -1, 1) * rate * dt;
    held = Math.abs(cmd.value) > 0.01;
  } else {
    const err = clamp(cmd.value, -lim, lim) - state.steerWheel;
    state.steerWheel += clamp(err, -rate * dt, rate * dt);
    held = cmd.active;
  }
  if (!held && state.v > 0.3) {
    // Caster trail torque: proportional to speed, gentle (≈90°/s at 10 km/h).
    const centering = Math.min(1.6, state.v * 0.55) * dt;
    const s = state.steerWheel;
    state.steerWheel = Math.abs(s) <= centering ? 0 : s - Math.sign(s) * centering;
  }
  state.steerWheel = clamp(state.steerWheel, -lim, lim);
  return (state.steerWheel - before) / dt; // hand-wheel rate, for tire-scrub audio
}

// ---------------------------------------------------------------------------
// Transmission & drivetrain
// ---------------------------------------------------------------------------

export interface ShiftResult {
  ok: boolean;
  reason?: string;
}

/**
 * Gear interlock: P, and any change of travel direction, need < 1.5 km/h.
 * Neutral can always be selected.
 */
export function requestShift(state: VehicleState, gear: Gear): ShiftResult {
  if (gear === state.gear) return { ok: true };
  const fast = Math.abs(state.v) >= INTERLOCK_SPEED;
  if (gear === 'P' && fast) return { ok: false, reason: 'Stop the car before selecting P' };
  if (gear === 'R' && state.v >= INTERLOCK_SPEED) return { ok: false, reason: 'Stop before shifting into R' };
  if (gear === 'D' && state.v <= -INTERLOCK_SPEED) return { ok: false, reason: 'Stop before shifting into D' };
  state.gear = gear;
  return { ok: true };
}

/** Advance longitudinal speed one step. Returns the longitudinal acceleration (m/s²). */
export function updateDrivetrain(state: VehicleState, input: DriverInput, dt: number): number {
  const v0 = state.v;
  const throttle = clamp(input.throttle, 0, 1);
  const brake = clamp(input.brake, 0, 1);
  const dir = state.gear === 'D' ? 1 : state.gear === 'R' ? -1 : 0;

  let drive = 0;
  if (dir !== 0) {
    const along = dir * state.v; // speed in the selected direction
    const vmax = dir > 0 ? MAX_FORWARD_SPEED : MAX_REVERSE_SPEED;
    // Torque-converter idle creep (fades out as it approaches ~5 km/h).
    if (along < CREEP_SPEED) drive += dir * CREEP_ACCEL * Math.min(1, (CREEP_SPEED - along) / (CREEP_SPEED * 0.6));
    // Progressive throttle curve with soft cap.
    if (throttle > 0) drive += dir * Math.pow(throttle, 1.4) * THROTTLE_ACCEL * Math.min(1, Math.max(0, (vmax - along) / (0.2 * vmax)));
  }

  let resist = ROLLING_RESIST + 0.006 * state.v * state.v + Math.pow(brake, 1.3) * BRAKE_DECEL;
  if (state.gear === 'P') resist += PARK_PAWL_DECEL;

  let v1 = state.v + drive * dt;
  const r = resist * dt;
  v1 = Math.abs(v1) <= r ? 0 : v1 - Math.sign(v1) * r;
  v1 = clamp(v1, -MAX_REVERSE_SPEED, MAX_FORWARD_SPEED);
  state.v = v1;
  return (v1 - v0) / dt;
}

/**
 * Advance pose for one step using the current speed and road-wheel angle.
 * Updates spin of each wheel by its own arc length (outer wheels roll farther).
 */
export function advanceVehicle(state: VehicleState, spec: VehicleSpec, dt: number): Pose {
  const delta = roadWheelAngle(spec, state.steerWheel);
  const ds = state.v * dt;
  const next = integratePose(state, ds, delta, spec.wheelbase);
  state.x = next.x;
  state.z = next.z;
  state.heading = next.heading;
  state.odometer += Math.abs(ds);
  spinWheels(state, spec, ds, delta);
  return next;
}

export function spinWheels(state: VehicleState, spec: VehicleSpec, ds: number, delta: number) {
  const R = turningRadius(spec.wheelbase, delta);
  const r = spec.wheelRadius;
  if (!isFinite(R)) {
    for (let i = 0; i < 4; i++) state.wheelSpin[i] += ds / r;
    return;
  }
  const t = spec.track / 2;
  const L = spec.wheelbase;
  const absR = Math.abs(R);
  // Signed radii: left wheels sit at R - t, right at R + t (R > 0 = left turn).
  const fl = Math.hypot(R - t, L) / absR;
  const fr = Math.hypot(R + t, L) / absR;
  const rl = Math.abs(R - t) / absR;
  const rr = Math.abs(R + t) / absR;
  state.wheelSpin[0] += (ds * fl) / r;
  state.wheelSpin[1] += (ds * fr) / r;
  state.wheelSpin[2] += (ds * rl) / r;
  state.wheelSpin[3] += (ds * rr) / r;
}

export const maxDelta = maxSteerRad;

// ---------------------------------------------------------------------------
// Suspension micro-feedback (visual only, never feeds back into planar physics)
// ---------------------------------------------------------------------------

export class SuspensionSpring {
  pitch = 0; // + = nose down (rad)
  roll = 0; // + = body leans toward the vehicle's right side (rad)
  heave = 0; // m
  private pv = 0;
  private rv = 0;
  private hv = 0;

  reset() {
    this.pitch = this.roll = this.heave = this.pv = this.rv = this.hv = 0;
  }

  /** a: longitudinal accel (m/s², + = speeding up forward), lat: lateral accel toward left (m/s²). */
  update(aLong: number, aLat: number, dt: number) {
    const pitchTarget = clamp(-aLong * 0.0042, -0.035, 0.035);
    const rollTarget = clamp(aLat * 0.0065, -0.04, 0.04);
    const k = 120;
    const c = 14;
    this.pv += (-k * (this.pitch - pitchTarget) - c * this.pv) * dt;
    this.rv += (-k * (this.roll - rollTarget) - c * this.rv) * dt;
    this.hv += (-180 * this.heave - 16 * this.hv) * dt;
    this.pitch += this.pv * dt;
    this.roll += this.rv * dt;
    this.heave += this.hv * dt;
  }

  /** Vertical jolt when a tire hits a curb. side: +1 left, -1 right; front: true for front axle. */
  bump(strength: number, side: number, front: boolean) {
    this.hv += 0.35 * strength;
    this.rv += side * 0.5 * strength;
    this.pv += (front ? -1 : 1) * 0.35 * strength;
  }
}

export function clamp(v: number, lo: number, hi: number) {
  return v < lo ? lo : v > hi ? hi : v;
}
