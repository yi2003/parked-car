import { describe, expect, it } from 'vitest';
import { FIXED_DT, MAX_FORWARD_SPEED, MAX_REVERSE_SPEED } from '../src/physics/ackermann';
import { AUTO_SHIFT_DELAY, InputManager } from '../src/game/input';
import { Simulation } from '../src/game/simulation';
import { buildScenario, getScenario } from '../src/levels/scenarios';
import { maxWheelAngle } from '../src/levels/vehicles';

/** Drive the real simulation with the keyboard mapping (no DOM: keys are set directly). */
function rig() {
  const sim = new Simulation(buildScenario(getScenario('suburban-parallel')), false);
  const interlocks: string[] = [];
  const input = new InputManager((a) => {
    if (a.type === 'shift') sim.shift(a.gear);
  });
  const keys = (input as unknown as { keys: Set<string> }).keys;
  /** Hold `held` for `secs` (or until `until`); `each` sees every step. Returns the time run. */
  const run = (held: string[], secs: number, until?: () => boolean, each?: () => void) => {
    keys.clear();
    held.forEach((k) => keys.add(k));
    let t = 0;
    for (; t < secs; t += FIXED_DT) {
      sim.input = input.sample(FIXED_DT, sim.state.steerWheel, sim.state.gear, sim.state.v);
      sim.step(FIXED_DT);
      for (const e of sim.events) if (e.type === 'interlock') interlocks.push(e.reason);
      sim.events.length = 0;
      each?.();
      if (until?.()) return t + FIXED_DT;
    }
    return t;
  };
  return { sim, input, run, interlocks };
}

describe('keyboard: hold to move, release to stop', () => {
  it('W accelerates progressively (capped at parking speed); releasing stops smoothly at 0 with no creep', () => {
    for (const key of ['KeyW', 'ArrowUp']) {
      const { sim, input, run } = rig();
      let v05 = 0;
      run([key], 6, undefined, () => {
        if (Math.abs(sim.time - 0.5) < FIXED_DT / 2) v05 = sim.state.v;
      });
      expect(sim.state.gear).toBe('D');
      expect(v05).toBeGreaterThan(0.3); // responsive
      expect(v05).toBeLessThan(1.2); // but a gentle, parking-speed build-up
      expect(sim.state.v).toBeLessThanOrEqual(MAX_FORWARD_SPEED + 1e-9);
      expect(sim.state.v).toBeGreaterThan(MAX_FORWARD_SPEED * 0.85);

      // Let go from ~20 km/h: brake lights on, stopped well inside a second, never reverses.
      let minV = Infinity;
      let lit = false;
      const t = run([], 3, () => sim.state.v === 0, () => {
        minV = Math.min(minV, sim.state.v);
        lit ||= input.braking;
      });
      expect(t).toBeLessThan(0.8);
      expect(minV).toBeGreaterThanOrEqual(0);
      expect(lit).toBe(true);
      // Zero creep, still in D.
      const z = sim.state.z;
      run([], 3);
      expect(sim.state.v).toBe(0);
      expect(sim.state.z).toBe(z);
      expect(sim.state.gear).toBe('D');
    }
  });

  it('a quick tap of W / S nudges the car a few centimetres, then it settles at 0', () => {
    for (const [key, sign] of [
      ['KeyW', 1],
      ['ArrowDown', -1],
    ] as const) {
      const { sim, run } = rig();
      run([], 0.5); // standing still for a moment
      const start = { x: sim.state.x, z: sim.state.z };
      run([key], 0.1);
      const settle = run([], 2, () => sim.state.v === 0);
      expect(settle).toBeLessThan(0.8);
      const moved = Math.hypot(sim.state.x - start.x, sim.state.z - start.z);
      expect(moved).toBeGreaterThan(0.02);
      expect(moved).toBeLessThan(0.12);
      expect(sim.state.gear).toBe(sign > 0 ? 'D' : 'R');
      run([], 1);
      expect(sim.state.v).toBe(0);
    }
  });

  it('a tap shorter than a frame (key down and up between samples) still nudges', () => {
    const { sim, input, run } = rig();
    run([], 0.5);
    const z = sim.state.z;
    const ev = { code: 'ArrowUp', repeat: false, target: null, preventDefault() {} };
    const h = input as unknown as { down: (e: unknown) => void; up: (e: unknown) => void };
    h.down(ev);
    h.up(ev);
    run([], 2, () => sim.state.v === 0 && sim.state.z !== z);
    expect(sim.state.v).toBe(0);
    expect(sim.state.z - z).toBeGreaterThan(0.02);
  });

  it('holding S from a standstill reverses in R at once (capped); releasing stops cleanly', () => {
    const { sim, run, interlocks } = rig();
    run([], 0.5);
    run(['KeyS'], 0.3);
    expect(sim.state.gear).toBe('R');
    expect(sim.state.v).toBeLessThan(-0.1);
    run(['ArrowDown'], 5);
    expect(sim.state.v).toBeGreaterThanOrEqual(-MAX_REVERSE_SPEED - 1e-9);
    expect(sim.state.v).toBeLessThan(-MAX_REVERSE_SPEED * 0.85);
    const t = run([], 2, () => sim.state.v === 0);
    expect(t).toBeLessThan(0.6);
    run([], 2);
    expect(sim.state.v).toBe(0);
    expect(sim.state.gear).toBe('R');
    expect(interlocks).toEqual([]);
  });

  it('S while rolling forward stops first, pauses briefly at 0, then reverses (and W while reversing likewise)', () => {
    const { sim, run, interlocks } = rig();
    run(['KeyW'], 2);
    expect(sim.state.v).toBeGreaterThan(1);

    let shiftedAtSpeed = false;
    let stopAt = -1;
    let shiftAt = -1;
    run(['KeyS'], 6, () => sim.state.v < -0.3, () => {
      if (sim.state.gear === 'R' && sim.state.v > 0.05) shiftedAtSpeed = true;
      if (stopAt < 0 && sim.state.v === 0) stopAt = sim.time;
      if (shiftAt < 0 && sim.state.gear === 'R') shiftAt = sim.time;
    });
    expect(shiftedAtSpeed).toBe(false);
    expect(sim.state.gear).toBe('R');
    expect(shiftAt - stopAt).toBeGreaterThanOrEqual(AUTO_SHIFT_DELAY - 1e-6);
    expect(shiftAt - stopAt).toBeLessThan(0.2);

    stopAt = shiftAt = -1;
    let shiftedBack = false;
    run(['ArrowUp'], 6, () => sim.state.v > 0.3, () => {
      if (sim.state.gear === 'D' && sim.state.v < -0.05) shiftedBack = true;
      if (stopAt < 0 && sim.state.v === 0) stopAt = sim.time;
      if (shiftAt < 0 && sim.state.gear === 'D') shiftAt = sim.time;
    });
    expect(shiftedBack).toBe(false);
    expect(sim.state.gear).toBe('D');
    expect(shiftAt - stopAt).toBeGreaterThanOrEqual(AUTO_SHIFT_DELAY - 1e-6);
    expect(shiftAt - stopAt).toBeLessThan(0.2);

    expect(sim.shifts).toBe(2);
    expect(interlocks).toEqual([]);
  });

  it('A / D: a tap turns the wheel a little, holding speeds up to reach full lock', () => {
    const { sim, run } = rig();
    run([], 0.5);
    run(['KeyA'], 0.1);
    const tap = sim.state.steerWheel;
    expect(tap).toBeGreaterThan(0);
    expect(tap).toBeLessThan((20 * Math.PI) / 180);
    run([], 0.3);
    expect(sim.state.steerWheel).toBe(tap); // no drift at a standstill
    run(['ArrowRight'], 0.1);
    expect(sim.state.steerWheel).toBeCloseTo(0, 1);
    run(['KeyD'], 3);
    expect(sim.state.steerWheel).toBeCloseTo(-maxWheelAngle(sim.spec), 3);
  });

  it('Easy steering reaches the same lock sooner, unwinds quicker and keeps a tap small', () => {
    const time = (mode: 'easy' | 'real') => {
      const { sim, input, run } = rig();
      input.steering = mode;
      const lock = maxWheelAngle(sim.spec);
      run(['KeyA'], 0.1);
      const tap = sim.state.steerWheel;
      run([], 0.1);
      const toLock = run(['KeyA'], 5, () => sim.state.steerWheel >= lock - 1e-6);
      run(['KeyA'], 0.5);
      expect(sim.state.steerWheel).toBeCloseTo(lock, 6); // same full lock in both
      const back = run(['KeyD'], 5, () => sim.state.steerWheel <= 0);
      return { tap, toLock, back };
    };
    const easy = time('easy');
    const real = time('real');
    expect(easy.tap).toBeLessThan((20 * Math.PI) / 180);
    expect(easy.toLock).toBeLessThan(real.toLock * 0.75);
    expect(easy.back).toBeLessThan(easy.toLock);
  });

  it('Space is an instant stop and never flips the gear; W/S leave P and N directly', () => {
    const { sim, run } = rig();
    run(['KeyW'], 1.5);
    const t = run(['Space', 'KeyS'], 4, () => sim.state.v === 0);
    expect(t).toBeLessThan(0.45);
    run(['Space', 'KeyS'], 1);
    expect(sim.state.v).toBe(0);
    expect(sim.state.gear).toBe('D');

    sim.shift('P');
    run(['KeyS'], 0.5);
    expect(sim.state.gear).toBe('R');
    expect(sim.state.v).toBeLessThan(0);
    run([], 1);
    sim.shift('N');
    run(['KeyW'], 0.5);
    expect(sim.state.gear).toBe('D');
    expect(sim.state.v).toBeGreaterThan(0);
  });
});
