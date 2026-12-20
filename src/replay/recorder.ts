// Attempt recorder: one keyframe per fixed physics step (60 Hz) into a
// preallocated Float64Array, plus timeline events (contacts, horn, headlight
// flashes) and the contact markers they left. Writing a frame is ~20 stores,
// so recording costs nothing measurable. The buffer is capped at
// MAX_REPLAY_SECONDS: when full, the oldest quarter is dropped and the
// timeline rebased, so an idle car never grows memory.

import { GEARS, type Gear } from '../physics/ackermann';
import type { Vec2 } from '../physics/collision';
import type { ContactMarker, SimEvent, Simulation } from '../game/simulation';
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
  npcS: 17,
  npcV: 18,
  npcState: 19, // 0 waiting to spawn, 1 driving, 2 gone
  bill: 20,
  shifts: 21,
} as const;
export const STRIDE = 22;

export type ReplayEventKind = 'hard' | 'curb' | 'curb-soft' | 'horn' | 'flash';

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
}

export type ReplayOutcome = 'pass' | 'fail' | 'incomplete';

export interface Replay {
  scenarioId: string;
  vehicleId: VehicleId;
  mode: 'learn' | 'challenge';
  traffic: boolean;
  frames: Float64Array;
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
  traffic: boolean;
}

export class ReplayRecorder {
  private buf = new Float64Array(MAX_FRAMES * STRIDE);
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
    const npc = sim.traffic;
    b[o + F.npcS] = npc?.s ?? 0;
    b[o + F.npcV] = npc?.v ?? 0;
    b[o + F.npcState] = !npc || (!npc.active && !npc.gone) ? 0 : npc.gone ? 2 : 1;
    b[o + F.bill] = sim.bill;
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
        return { t, kind: 'horn', label: 'Horn', cost: 0, long: e.long };
      case 'flash':
        return { t, kind: 'flash', label: 'Headlight flash', cost: 0 };
      default:
        return null; // gear changes are read from the frames themselves
    }
  }

  /** Drop the oldest quarter of the buffer and rebase the timeline. */
  private trim() {
    const k = MAX_FRAMES / 4;
    const cut = this.buf[k * STRIDE + F.t];
    this.buf.copyWithin(0, k * STRIDE, this.n * STRIDE);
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
