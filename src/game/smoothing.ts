// Physics runs in fixed 60 Hz steps, but a 120/144 Hz screen draws in between
// them. StepSmoother remembers the pose before the latest step and lets the
// renderer draw the car and the traffic part-way toward the new one, so motion
// is even at any refresh rate. The simulation itself is never changed.

import { wrapAngle } from '../physics/ackermann';
import type { Simulation } from './simulation';

interface Moving {
  x: number;
  z: number;
  heading: number;
}

/** A jump this big (m) in one step is a teleport, not motion. */
const TELEPORT = 1;

const mix = (a: number, b: number, k: number) => a + (b - a) * k;

export class StepSmoother {
  private sim: Simulation | null = null;
  private car = { x: 0, z: 0, heading: 0, steerWheel: 0, pitch: 0, roll: 0, heave: 0 };
  private spin = [0, 0, 0, 0];
  private traffic = new Map<number, Moving & { steer: number }>();

  /** Call right before every physics step. */
  capture(sim: Simulation) {
    this.sim = sim;
    const s = sim.state;
    this.car = { x: s.x, z: s.z, heading: s.heading, steerWheel: s.steerWheel, pitch: sim.susp.pitch, roll: sim.susp.roll, heave: sim.susp.heave };
    for (let i = 0; i < 4; i++) this.spin[i] = s.wheelSpin[i];
    this.traffic.clear();
    for (const c of sim.traffic?.cars ?? []) this.traffic.set(c.uid, { x: c.x, z: c.z, heading: c.heading, steer: c.steer });
  }

  /** Forget the last step (level loaded, demo or replay took over). */
  clear() {
    this.sim = null;
  }

  /** Run `draw` with `sim` posed `k` (0..1) of the way through its latest step, then put it back. */
  draw(sim: Simulation, k: number, draw: () => void) {
    if (this.sim !== sim || k >= 1) return draw();
    const undo: (() => void)[] = [];
    const blend = (now: Moving, before: Moving) => {
      const { x, z, heading } = now;
      if (Math.hypot(x - before.x, z - before.z) > TELEPORT) return false;
      undo.push(() => Object.assign(now, { x, z, heading }));
      now.x = mix(before.x, x, k);
      now.z = mix(before.z, z, k);
      now.heading = before.heading + wrapAngle(heading - before.heading) * k;
      return true;
    };

    const s = sim.state;
    if (blend(s, this.car)) {
      const { steerWheel } = s;
      const spin = [...s.wheelSpin];
      const { pitch, roll, heave } = sim.susp;
      undo.push(() => {
        s.steerWheel = steerWheel;
        for (let i = 0; i < 4; i++) s.wheelSpin[i] = spin[i];
        Object.assign(sim.susp, { pitch, roll, heave });
      });
      s.steerWheel = mix(this.car.steerWheel, steerWheel, k);
      for (let i = 0; i < 4; i++) s.wheelSpin[i] = mix(this.spin[i], spin[i], k);
      sim.susp.pitch = mix(this.car.pitch, pitch, k);
      sim.susp.roll = mix(this.car.roll, roll, k);
      sim.susp.heave = mix(this.car.heave, heave, k);
    }
    for (const c of sim.traffic?.cars ?? []) {
      const before = this.traffic.get(c.uid);
      if (!before || !blend(c, before)) continue;
      const { steer } = c;
      undo.push(() => (c.steer = steer));
      c.steer = mix(before.steer, steer, k);
    }
    try {
      draw();
    } finally {
      for (const u of undo) u();
    }
  }
}
