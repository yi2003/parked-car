import { describe, expect, it } from 'vitest';
import { FIXED_DT } from '../src/physics/ackermann';
import { InputManager } from '../src/game/input';
import { Simulation } from '../src/game/simulation';
import { buildScenario, getScenario } from '../src/levels/scenarios';

/** Drive the real simulation with the keyboard mapping (no DOM: keys are set directly). */
function rig() {
  const sim = new Simulation(buildScenario(getScenario('suburban-parallel')), false);
  const interlocks: string[] = [];
  const input = new InputManager((a) => {
    if (a.type === 'shift') sim.shift(a.gear);
  });
  const keys = (input as unknown as { keys: Set<string> }).keys;
  const run = (held: string[], secs: number, until?: () => boolean) => {
    keys.clear();
    held.forEach((k) => keys.add(k));
    for (let t = 0; t < secs; t += FIXED_DT) {
      sim.input = input.sample(FIXED_DT, sim.state.steerWheel, sim.state.gear, sim.state.v);
      sim.step(FIXED_DT);
      for (const e of sim.events) if (e.type === 'interlock') interlocks.push(e.reason);
      sim.events.length = 0;
      if (until?.()) return;
    }
  };
  return { sim, run, interlocks };
}

describe('GTA-style keyboard driving', () => {
  it('S brakes to a stop, keeps holding reverses; W brakes, then drives forward again', () => {
    const { sim, run, interlocks } = rig();
    run(['KeyW'], 2);
    expect(sim.state.gear).toBe('D');
    expect(sim.state.v).toBeGreaterThan(1);

    // Hold S: brake while still rolling forward (no shift yet).
    run(['KeyS'], 6, () => sim.state.v === 0);
    expect(sim.state.v).toBe(0);
    expect(sim.state.gear).toBe('D');
    // Keep holding: drops into R after a short pause and reverses.
    run(['KeyS'], 2);
    expect(sim.state.gear).toBe('R');
    expect(sim.state.v).toBeLessThan(-0.5);

    // W while reversing is the brake; holding it at a standstill returns to D.
    run(['KeyW'], 6, () => sim.state.v === 0);
    expect(sim.state.gear).toBe('R');
    run(['KeyW'], 2);
    expect(sim.state.gear).toBe('D');
    expect(sim.state.v).toBeGreaterThan(0.5);

    expect(sim.shifts).toBe(2);
    expect(interlocks).toEqual([]);
  });

  it('Space is a handbrake and never flips the gear; W/S leave P directly', () => {
    const { sim, run } = rig();
    run(['KeyW'], 1.5);
    run(['Space', 'KeyS'], 4);
    expect(sim.state.v).toBe(0);
    expect(sim.state.gear).toBe('D');

    sim.shift('P');
    run(['KeyS'], 1);
    expect(sim.state.gear).toBe('R');
    expect(sim.state.v).toBeLessThan(0);
  });
});
