import { describe, expect, it, vi } from 'vitest';
import { FIXED_DT, MAX_FORWARD_SPEED, MAX_REVERSE_SPEED } from '../src/physics/ackermann';
import { InputManager, STICK, drivePedal, driveZone, steerCurve } from '../src/game/input';
import { Simulation } from '../src/game/simulation';
import { buildScenario, getScenario } from '../src/levels/scenarios';
import { maxWheelAngle } from '../src/levels/vehicles';

/** Drive the real simulation with the on-screen sticks (values written the way the React UI does). */
function rig() {
  const sim = new Simulation(buildScenario(getScenario('suburban-parallel')), false);
  const interlocks: string[] = [];
  const input = new InputManager(
    (a) => {
      if (a.type === 'shift') sim.shift(a.gear);
    },
    () => sim.spec,
  );
  input.setSticks(true);
  const run = (stick: { x?: number; y?: number }, secs: number, until?: () => boolean) => {
    input.sticks.x = stick.x ?? 0;
    input.sticks.xHeld = stick.x !== undefined;
    input.sticks.y = stick.y ?? 0;
    input.sticks.yHeld = stick.y !== undefined;
    for (let t = 0; t < secs; t += FIXED_DT) {
      sim.input = input.sample(FIXED_DT, sim.state.steerWheel, sim.state.gear, sim.state.v);
      sim.step(FIXED_DT);
      for (const e of sim.events) if (e.type === 'interlock') interlocks.push(e.reason);
      sim.events.length = 0;
      if (until?.()) return;
    }
  };
  return { sim, input, run, interlocks };
}

describe('stick curves', () => {
  it('steering has a centre deadzone and a precision curve that reaches full lock', () => {
    expect(steerCurve(0.05)).toBe(0);
    expect(steerCurve(-STICK.steerDeadzone)).toBe(0);
    expect(steerCurve(1)).toBe(1);
    expect(steerCurve(-1)).toBe(-1);
    // Half travel gives clearly less than half lock (fine control near centre).
    expect(steerCurve(0.5)).toBeGreaterThan(0.3);
    expect(steerCurve(0.5)).toBeLessThan(0.5);
  });

  it('drive axis: up forward, centre band brake, down reverse', () => {
    expect(driveZone(0.5)).toBe('fwd');
    expect(driveZone(0.18)).toBe('brake');
    expect(driveZone(-0.1)).toBe('brake');
    expect(driveZone(-0.19)).toBe('rev');
    expect(drivePedal(0.18)).toBe(0);
    expect(drivePedal(1)).toBe(1);
    expect(drivePedal(-0.6)).toBeGreaterThan(0);
  });
});

describe('dual-stick driving', () => {
  it('forward → centre brake → reverse → forward, with automatic D/R and no interlock errors', () => {
    const { sim, run, interlocks } = rig();
    // Push up: drives forward in D.
    run({ y: 0.8 }, 2.5);
    expect(sim.state.gear).toBe('D');
    expect(sim.state.v).toBeGreaterThan(1);

    // Let go: smooth stop, then held (no creep).
    run({}, 6, () => sim.state.v === 0);
    expect(sim.state.v).toBe(0);
    run({}, 2);
    expect(sim.state.v).toBe(0);
    expect(sim.state.gear).toBe('D');

    // Pull down from a standstill: R right away, then reverses.
    run({ y: -0.7 }, 2.5);
    expect(sim.state.gear).toBe('R');
    expect(sim.state.v).toBeLessThan(-0.5);

    // Push up while still reversing: brakes to a stop first, then D and forward.
    run({ y: 0.7 }, 6, () => sim.state.gear === 'D');
    expect(sim.state.gear).toBe('D');
    expect(Math.abs(sim.state.v)).toBeLessThan(0.1);
    run({ y: 0.7 }, 1.5);
    expect(sim.state.v).toBeGreaterThan(0.5);

    // Pull down while rolling forward: brakes, never shifts at speed, then reverses.
    let shiftedAtSpeed = false;
    run({ y: -1 }, 6, () => {
      if (sim.state.gear === 'R' && sim.state.v > 0.1) shiftedAtSpeed = true;
      return sim.state.v < -0.3;
    });
    expect(shiftedAtSpeed).toBe(false);
    expect(sim.state.gear).toBe('R');

    expect(interlocks).toEqual([]);
    expect(sim.shifts).toBe(3);
  });

  it('the centre band brakes like letting go', () => {
    const { sim, run } = rig();
    run({ y: 0.9 }, 2);
    run({ y: 0.1 }, 6, () => sim.state.v === 0);
    expect(sim.state.v).toBe(0);
    run({ y: -0.15 }, 1.5);
    expect(sim.state.v).toBe(0);
    expect(sim.state.gear).toBe('D');
  });

  it('left stick steers to a target and springs back to centre on release', () => {
    const { sim, run } = rig();
    const lock = maxWheelAngle(sim.spec);
    run({ x: 1, y: 0.4 }, 3);
    expect(sim.state.steerWheel).toBeCloseTo(-lock, 2); // stick right = turn right = negative
    run({ x: -0.5 }, 3);
    expect(sim.state.steerWheel).toBeCloseTo(lock * steerCurve(0.5), 2);
    run({}, 3);
    expect(Math.abs(sim.state.steerWheel)).toBeLessThan(1e-3);
  });

  it('a keyboard key takes over from the sticks', () => {
    const { sim, input, run } = rig();
    const keys = (input as unknown as { keys: Set<string> }).keys;
    keys.add('KeyW');
    run({}, 2);
    keys.clear();
    expect(sim.state.v).toBeGreaterThan(0.5);
    // Keyboard owns the pedals now; letting go of W stops the same way.
    run({}, 1);
    expect(sim.state.v).toBe(0);
    // Touching the drive stick again hands control back.
    run({ y: 0.6 }, 1.5);
    expect(sim.state.v).toBeGreaterThan(0.5);
    run({ y: 0 }, 1, () => sim.state.v === 0);
    expect(sim.state.v).toBe(0);
  });

  it('speed follows the deflection both ways, and letting go stops cleanly with no creep', () => {
    const { sim, run } = rig();
    const settled: number[] = [];
    for (const y of [0.35, 0.7, 1]) {
      run({ y }, 4);
      settled.push(sim.state.v);
    }
    // Slight push crawls, full push reaches the forward cap.
    expect(settled[0]).toBeGreaterThan(0.1);
    expect(settled[0]).toBeLessThan(1.2);
    expect(settled[1]).toBeGreaterThan(settled[0] + 0.5);
    expect(settled[2]).toBeCloseTo(MAX_FORWARD_SPEED, 2);
    let minV = Infinity;
    const t0 = sim.time;
    run({}, 3, () => sim.state.v === 0);
    const stopT = sim.time - t0;
    expect(stopT).toBeLessThan(0.8);
    run({}, 2, undefined);
    minV = Math.min(minV, sim.state.v);
    expect(sim.state.v).toBe(0);
    expect(minV).toBe(0);

    const back: number[] = [];
    for (const y of [-0.4, -1]) {
      run({ y }, 4);
      back.push(sim.state.v);
    }
    expect(sim.state.gear).toBe('R');
    expect(back[0]).toBeLessThan(0);
    expect(back[0]).toBeGreaterThan(back[1] + 0.5);
    expect(back[1]).toBeCloseTo(-MAX_REVERSE_SPEED, 2);
    const t1 = sim.time;
    run({ y: 0.05 }, 3, () => sim.state.v === 0); // inside the centre band
    expect(sim.time - t1).toBeLessThan(0.6);
    const z = sim.state.z;
    run({}, 2);
    expect(sim.state.z).toBe(z);
  });
});

describe('gamepad', () => {
  it('uses the same mapping: left stick X steers, right stick Y drives (up = forward), Y button cycles the camera', () => {
    const axes = [0, 0, 0, 0];
    const buttons = Array.from({ length: 16 }, () => ({ pressed: false }));
    vi.stubGlobal('navigator', { getGamepads: () => [{ connected: true, axes, buttons }] });
    try {
      const sim = new Simulation(buildScenario(getScenario('suburban-parallel')), false);
      const actions: string[] = [];
      const input = new InputManager(
        (a) => {
          actions.push(a.type);
          if (a.type === 'shift') sim.shift(a.gear);
        },
        () => sim.spec,
      );
      const run = (secs: number) => {
        for (let t = 0; t < secs; t += FIXED_DT) {
          input.pollGamepad();
          sim.input = input.sample(FIXED_DT, sim.state.steerWheel, sim.state.gear, sim.state.v);
          sim.step(FIXED_DT);
          sim.events.length = 0;
        }
      };
      axes[0] = 0.4; // gentle right (full lock would run into the curb)
      axes[3] = -0.8; // stick pushed up (gamepads report up as negative)
      run(1.5);
      expect(sim.state.v).toBeGreaterThan(0.5);
      expect(sim.state.steerWheel).toBeLessThan(-0.5);
      axes[0] = 0;
      axes[3] = 0; // centre: brake and hold
      run(6);
      expect(sim.state.v).toBe(0);
      axes[3] = 0.8; // pulled down: reverse
      run(2);
      expect(sim.state.gear).toBe('R');
      expect(sim.state.v).toBeLessThan(0);
      buttons[3].pressed = true;
      run(0.1);
      expect(actions.filter((a) => a === 'camera')).toHaveLength(1);
      axes[3] = 0;
      run(2);
      buttons[0].pressed = true; // A: park
      run(0.1);
      expect(sim.state.gear).toBe('P');
      buttons[1].pressed = buttons[9].pressed = true;
      run(0.1);
      expect(actions.filter((a) => a === 'close')).toHaveLength(1);
      expect(actions.filter((a) => a === 'reset')).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('touch steering wheel', () => {
  it('follows the finger 1:1 up to full lock, stays put when let go, and double-tap straightens it', () => {
    const { sim, input, run } = rig();
    const lim = maxWheelAngle(sim.spec);
    const wheel = (held: boolean, target = 0) => {
      input.wheel.held = held;
      input.wheel.target = target;
    };
    // Turn it to 90° left: the hand wheel goes exactly there.
    wheel(true, Math.PI / 2);
    run({}, 1.5);
    expect(sim.state.steerWheel).toBeCloseTo(Math.PI / 2, 3);
    // Let go at a standstill: it stays exactly there.
    wheel(false);
    run({}, 1);
    expect(sim.state.steerWheel).toBeCloseTo(Math.PI / 2, 3);
    // Past the stop: clamped to full lock.
    wheel(true, -lim * 3);
    run({}, 4);
    expect(sim.state.steerWheel).toBeCloseTo(-lim, 3);
    wheel(false);
    run({}, 0.5);
    expect(sim.state.steerWheel).toBeCloseTo(-lim, 3);
    // Double tap: back to straight ahead by itself.
    input.wheel.center = true;
    run({}, 4);
    expect(sim.state.steerWheel).toBeCloseTo(0, 3);
    expect(input.wheel.center).toBe(false);
  });

  it('the drive stick still works while the wheel holds its angle', () => {
    const { sim, input, run } = rig();
    input.wheel.held = true;
    input.wheel.target = 1;
    run({ y: 0.6 }, 2);
    expect(sim.state.v).toBeGreaterThan(0.5);
    expect(sim.state.steerWheel).toBeCloseTo(1, 3); // held: no self-centring
    // Let go while rolling forward: it self-centres gradually (caster), never jumps.
    input.wheel.held = false;
    let prev = sim.state.steerWheel;
    for (let i = 0; i < 6; i++) {
      run({ y: 0.6 }, 0.05);
      expect(sim.state.steerWheel).toBeLessThanOrEqual(prev + 1e-9);
      expect(prev - sim.state.steerWheel).toBeLessThan(0.15);
      prev = sim.state.steerWheel;
    }
    expect(sim.state.steerWheel).toBeGreaterThan(0.4);
  });
});
