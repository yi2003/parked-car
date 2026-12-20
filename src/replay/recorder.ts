// Attempt recorder: one keyframe per fixed physics step (60 Hz) into a
// preallocated Float64Array, every traffic car's pose and lights into a
// parallel Float32Array (fixed slots), plus timeline events (contacts, horns)
// and the contact markers they left. Writing a frame is ~20 stores,
// so recording costs nothing measurable. The buffer is capped at
// MAX_REPLAY_SECONDS: when full, the oldest quarter is dropped and the
// timeline rebased, so an idle car never grows memory.

import { GEARS, type Gear } from '../physics/ackermann';
import type { Vec2 } from '../physics/collision';
import type { ContactMarker, SimEvent, Simulation } from '../game/simulation';
import { STYLE_IDS, TRAFFIC_SLOTS, type TrafficSnapshot } from '../game/traffic';
import type { VehicleId } from '../levels/vehicles';

export const MAX_REPLAY_SECONDS = 180;
export const REPLAY_HZ = 60;
/** Attempts shorter than this are not worth a replay. */
export const MIN_REPLAY_SECONDS = 0.5;
const MAX_FRAMES = MAX_REPLAY_SECONDS * REPLAY_HZ;

/** Field offsets inside one frame. */
export const F = {
  t: 0,
  x: 1,
  z: 2,
  heading: 3,
  steerWheel: 4,
  v: 5,
  gear: 6,
  spin: 7, // 7..10 FL FR RL RR
  pitch: 11,
  roll: 12,
  heave: 13,
  brakeLight: 14,
  throttle: 15,
  brake: 16,
  bill: 17,
  shifts: 18,
} as const;
export const STRIDE = 19;

/** Per traffic slot, inside the traffic buffer (uid 0 = empty slot). */
export const TF = { uid: 0, style: 1, color: 2, x: 3, z: 4, heading: 5, v: 6, steer: 7, lights: 8 } as const;
export const TSTRIDE = 9;
/** Traffic floats per frame. */
export const TFRAME = TRAFFIC_SLOTS * TSTRIDE;

export type ReplayEventKind = 'hard' | 'curb' | 'curb-soft' | 'horn';

export interface ReplayEvent {
  /** Seconds from the start of the replay. */
  t: number;
  kind: ReplayEventKind;
  label: string;
  cost: number;
  point?: Vec2;
  normal?: Vec2;
  speedKmh?: number;
  long?: boolean;
  at?: Vec2;
}

export type ReplayOutcome = 'pass' | 'fail' | 'incomplete';

export interface Replay {
  scenarioId: string;
  vehicleId: VehicleId;
  mode: 'learn' | 'challenge';
  /** Traffic was switched on when the attempt started. */
  trafficOn: boolean;
  frames: Float64Array;
  /** Traffic slots per frame (TFRAME floats each). */
  traffic: Float32Array;
  count: number;
  duration: number;
  /** Simulation clock at replay t = 0 (contact markers keep sim time). */
  t0: number;
  events: ReplayEvent[];
  markers: ContactMarker[];
  outcome: ReplayOutcome;
  result?: { grade: string; score: number; bill: number; time: number };
}

export interface ReplayMeta {
  scenarioId: string;
  vehicleId: VehicleId;
  mode: 'learn' | 'challenge';
  trafficOn: boolean;
}

export class ReplayRecorder {
  private buf = new Float64Array(MAX_FRAMES * STRIDE);
  private tbuf = new Float32Array(MAX_FRAMES * TFRAME);
  private n = 0;
  private t0 = 0;
  private events: ReplayEvent[] = [];
  private markers: ContactMarker[] = [];

  constructor(readonly meta: ReplayMeta) {}

  get frameCount() {
    return this.n;
  }

  get duration() {
    return this.n > 1 ? this.buf[(this.n - 1) * STRIDE + F.t] : 0;
  }

  /**
   * Store the state after one physics step. `fromEvent` is the index of the
   * first entry in `sim.events` produced by this step.
   */
  record(sim: Simulation, brakeLight: boolean, fromEvent = 0) {
    if (this.n === 0) this.t0 = sim.time;
    if (this.n >= MAX_FRAMES) this.trim();
    const s = sim.state;
    const o = this.n * STRIDE;
    const b = this.buf;
    const t = sim.time - this.t0;
    b[o + F.t] = t;
    b[o + F.x] = s.x;
    b[o + F.z] = s.z;
    b[o + F.heading] = s.heading;
    b[o + F.steerWheel] = s.steerWheel;
    b[o + F.v] = s.v;
    b[o + F.gear] = GEARS.indexOf(s.gear);
    for (let i = 0; i < 4; i++) b[o + F.spin + i] = s.wheelSpin[i];
    b[o + F.pitch] = sim.susp.pitch;
    b[o + F.roll] = sim.susp.roll;
    b[o + F.heave] = sim.susp.heave;
    b[o + F.brakeLight] = brakeLight ? 1 : 0;
    b[o + F.throttle] = sim.input.throttle;
    b[o + F.brake] = sim.input.brake;
    b[o + F.bill] = sim.bill;
    const to = this.n * TFRAME;
    this.tbuf.fill(0, to, to + TFRAME);
    for (const c of sim.traffic?.cars ?? []) {
      const q = to + c.slot * TSTRIDE;
      const tb = this.tbuf;
      tb[q + TF.uid] = c.uid;
      tb[q + TF.style] = STYLE_IDS.indexOf(c.style);
      tb[q + TF.color] = c.color;
      tb[q + TF.x] = c.x;
      tb[q + TF.z] = c.z;
      tb[q + TF.heading] = c.heading;
      tb[q + TF.v] = c.v;
      tb[q + TF.steer] = c.steer;
      tb[q + TF.lights] = (c.brake ? 1 : 0) | (c.flash ? 2 : 0);
    }
    b[o + F.shifts] = sim.shifts;
    this.n++;

    for (let i = fromEvent; i < sim.events.length; i++) {
      const e = this.toReplayEvent(sim.events[i], t);
      if (e) this.events.push(e);
    }
    // Markers created during this step carry this step's sim time.
    for (let i = sim.markers.length - 1; i >= 0 && sim.markers[i].t === sim.time; i--) this.markers.push(sim.markers[i]);
  }

  private toReplayEvent(e: SimEvent, t: number): ReplayEvent | null {
    switch (e.type) {
      case 'crash':
        return { t, kind: 'hard', label: e.label, cost: e.cost, point: e.point, normal: e.normal, speedKmh: e.speedKmh };
      case 'curb':
        return { t, kind: e.soft ? 'curb-soft' : 'curb', label: e.soft ? 'Tire touched the curb' : 'Curb rash', cost: e.soft ? 0 : 180, point: e.point, speedKmh: e.speedKmh };
      case 'horn':
        return { t, kind: 'horn', label: 'Horn', cost: 0, long: e.long, at: e.at };
      default:
        return null; // gear changes are read from the frames themselves
    }
  }

  /** Drop the oldest quarter of the buffer and rebase the timeline. */
  private trim() {
    const k = MAX_FRAMES / 4;
    const cut = this.buf[k * STRIDE + F.t];
    this.buf.copyWithin(0, k * STRIDE, this.n * STRIDE);
    this.tbuf.copyWithin(0, k * TFRAME, this.n * TFRAME);
    this.n -= k;
    for (let i = 0; i < this.n; i++) this.buf[i * STRIDE + F.t] -= cut;
    this.t0 += cut;
    this.events = this.events.filter((e) => e.t >= cut).map((e) => ({ ...e, t: e.t - cut }));
    this.markers = this.markers.filter((m) => m.t >= this.t0);
  }

  /** Close the attempt. Returns null when it is too short to be worth replaying. */
  finish(outcome: ReplayOutcome, result?: Replay['result']): Replay | null {
    if (this.n < 2 || this.duration < MIN_REPLAY_SECONDS) return null;
    return {
      ...this.meta,
      frames: this.buf.slice(0, this.n * STRIDE),
      traffic: this.tbuf.slice(0, this.n * TFRAME),
      count: this.n,
      duration: this.duration,
      t0: this.t0,
      events: this.events.slice(),
      markers: this.markers.slice(),
      outcome,
      result,
    };
  }
}

export const gearAt = (frames: Float64Array, i: number): Gear => GEARS[frames[i * STRIDE + F.gear]] ?? 'D';

/** Traffic cars at frame `i`, interpolated toward frame `j` by `k` where the same car is in both. */
export function trafficAt(r: Pick<Replay, 'traffic'>, i: number, j: number, k: number): (TrafficSnapshot & { slot: number })[] {
  const out: (TrafficSnapshot & { slot: number })[] = [];
  const t = r.traffic;
  for (let slot = 0; slot < TRAFFIC_SLOTS; slot++) {
    const a = i * TFRAME + slot * TSTRIDE;
    const b = j * TFRAME + slot * TSTRIDE;
    const uid = t[a + TF.uid];
    if (!uid) continue;
    const same = t[b + TF.uid] === uid;
    const L = (f: number) => (same ? t[a + f] + (t[b + f] - t[a + f]) * k : t[a + f]);
    const dh = same ? Math.atan2(Math.sin(t[b + TF.heading] - t[a + TF.heading]), Math.cos(t[b + TF.heading] - t[a + TF.heading])) : 0;
    const lights = t[(same && k >= 0.5 ? b : a) + TF.lights];
    out.push({
      slot,
      uid,
      style: STYLE_IDS[t[a + TF.style]] ?? 'sedan',
      color: t[a + TF.color],
      x: L(TF.x),
      z: L(TF.z),
      heading: t[a + TF.heading] + dh * k,
      v: L(TF.v),
      steer: L(TF.steer),
      brake: (lights & 1) === 1,
      flash: (lights & 2) === 2,
    });
  }
  return out;
}
