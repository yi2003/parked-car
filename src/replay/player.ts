// Replay playback: interpolates recorded keyframes into a dedicated
// Simulation instance (never stepped) so the renderer, HUD, audio and
// overlays work exactly as in live driving while the real attempt stays
// untouched. Position, spin and suspension are lerped and heading takes the
// shortest arc, so playback is smooth at any speed or scrub position.

import { wrapAngle } from '../physics/ackermann';
import type { Simulation } from '../game/simulation';
import { F, gearAt, STRIDE, type Replay, type ReplayEvent } from './recorder';

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
/** Contact markers stay on screen this long after the hit (matches live driving). */
const MARKER_SECONDS = 12;

export class ReplayPlayer {
  t = 0;
  speed = 1;
  loop = false;
  playing = true;
  /** Current brake-light / bill / shift readouts for the HUD. */
  brakeLight = false;
  bill = 0;
  shifts = 0;

  constructor(
    readonly replay: Replay,
    readonly sim: Simulation,
  ) {}

  get duration() {
    return this.replay.duration;
  }

  get atEnd() {
    return this.t >= this.duration - 1e-6;
  }

  /**
   * Advance playback by `dt` real seconds. Returns the timeline events crossed
   * (for sounds and sparks) plus synthetic gear-change events.
   */
  advance(dt: number): (ReplayEvent | { kind: 'shift'; t: number })[] {
    if (!this.playing) return [];
    const from = this.t;
    let to = from + dt * this.speed;
    const out: (ReplayEvent | { kind: 'shift'; t: number })[] = [];
    if (to >= this.duration) {
      if (this.loop) {
        out.push(...this.crossed(from, this.duration));
        to -= this.duration;
        this.t = to;
        out.push(...this.crossed(-1, to));
        return out;
      }
      to = this.duration;
      this.playing = false;
    }
    this.t = to;
    out.push(...this.crossed(from, to));
    return out;
  }

  seek(t: number) {
    this.t = Math.max(0, Math.min(this.duration, t));
  }

  private crossed(from: number, to: number) {
    const out: (ReplayEvent | { kind: 'shift'; t: number })[] = this.replay.events.filter((e) => e.t > from && e.t <= to);
    const a = this.index(Math.max(0, from));
    const b = this.index(to);
    const f = this.replay.frames;
    for (let i = a + 1; i <= b; i++) if (f[i * STRIDE + F.gear] !== f[(i - 1) * STRIDE + F.gear]) out.push({ kind: 'shift', t: f[i * STRIDE + F.t] });
    return out;
  }

  /** Last frame index with time ≤ t. */
  private index(t: number) {
    const f = this.replay.frames;
    let lo = 0;
    let hi = this.replay.count - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (f[mid * STRIDE + F.t] <= t) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  /** Write the interpolated pose at the current time into the replay Simulation. */
  apply() {
    const f = this.replay.frames;
    const i = this.index(this.t);
    const j = Math.min(i + 1, this.replay.count - 1);
    const a = i * STRIDE;
    const b = j * STRIDE;
    const span = f[b + F.t] - f[a + F.t];
    const k = span > 0 ? Math.min(1, Math.max(0, (this.t - f[a + F.t]) / span)) : 0;
    const L = (field: number) => lerp(f[a + field], f[b + field], k);
    const near = k < 0.5 ? a : b;

    const sim = this.sim;
    const s = sim.state;
    s.x = L(F.x);
    s.z = L(F.z);
    s.heading = f[a + F.heading] + wrapAngle(f[b + F.heading] - f[a + F.heading]) * k;
    s.steerWheel = L(F.steerWheel);
    s.v = L(F.v);
    s.gear = gearAt(f, k < 0.5 ? i : j);
    for (let w = 0; w < 4; w++) s.wheelSpin[w] = L(F.spin + w);
    sim.susp.pitch = L(F.pitch);
    sim.susp.roll = L(F.roll);
    sim.susp.heave = L(F.heave);
    sim.input = { throttle: L(F.throttle), brake: L(F.brake), steer: { mode: 'rate', value: 0 } };
    sim.time = this.replay.t0 + this.t;

    const npc = sim.traffic;
    if (npc) {
      const st = f[near + F.npcState];
      npc.active = st === 1;
      npc.gone = st === 2;
      npc.s = L(F.npcS);
      npc.v = L(F.npcV);
    }
    sim.markers = this.replay.markers.filter((m) => m.t <= sim.time && sim.time - m.t < MARKER_SECONDS);
    sim.refreshPdc();

    this.brakeLight = f[near + F.brakeLight] === 1;
    this.bill = f[near + F.bill];
    this.shifts = f[near + F.shifts];
  }

  /** Rear-axle path samples for the trajectory ribbon. */
  path(step = 3): { x: number; z: number; heading: number; reverse: boolean }[] {
    const f = this.replay.frames;
    const out: { x: number; z: number; heading: number; reverse: boolean }[] = [];
    for (let i = 0; i < this.replay.count; i += step) {
      const o = i * STRIDE;
      const p = { x: f[o + F.x], z: f[o + F.z], heading: f[o + F.heading], reverse: f[o + F.v] < -0.01 || gearAt(f, i) === 'R' };
      const last = out[out.length - 1];
      if (!last || Math.hypot(p.x - last.x, p.z - last.z) > 0.04) out.push(p);
    }
    return out;
  }
}
