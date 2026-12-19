import { describe, expect, it } from 'vitest';
import { SCENARIOS, buildScenario } from '../src/levels/scenarios';
import { solveDemo } from '../src/learn/demoSolver';
import { checkVehicle } from '../src/physics/collision';
import { MAX_FORWARD_SPEED, MAX_REVERSE_SPEED, roadWheelAngle, STEER_RATE_ROLLING, INTERLOCK_SPEED } from '../src/physics/ackermann';
import { gradePark, measurePark } from '../src/game/grading';
import { Simulation } from '../src/game/simulation';

describe('Auto-Demo solves every scenario with $0 damage', () => {
  for (const def of SCENARIOS) {
    it(`${def.index}. ${def.name} (${def.vehicle})`, () => {
      const b = buildScenario(def);
      const plan = solveDemo(b);
      expect(plan.found, plan.reason).toBe(true);
      expect(plan.frames.length).toBeGreaterThan(60);

      // Replay through the game's own simulation state and the exact SAT checker.
      const sim = new Simulation(b, false);
      let prev = plan.frames[0];
      for (const f of plan.frames) {
        sim.applyDemoFrame(f, 1 / 60);
        const c = checkVehicle(b, b.spec, sim.state, roadWheelAngle(b.spec, f.steerWheel));
        expect(c.hard.map((h) => h.obstacle.label), `t=${f.t.toFixed(2)}`).toEqual([]);
        expect(c.curb.length, `curb at t=${f.t.toFixed(2)}`).toBe(0);
        // Physically valid playback: speed caps, steering-rate limit, interlock-safe shifts.
        expect(f.v).toBeLessThanOrEqual(MAX_FORWARD_SPEED + 1e-6);
        expect(f.v).toBeGreaterThanOrEqual(-MAX_REVERSE_SPEED - 1e-6);
        const dt = f.t - prev.t;
        if (dt > 1e-6) expect(Math.abs(f.steerWheel - prev.steerWheel) / dt).toBeLessThanOrEqual(STEER_RATE_ROLLING * 1.02);
        if (f.gear !== prev.gear) expect(Math.abs(prev.v)).toBeLessThan(INTERLOCK_SPEED);
        prev = f;
      }
      expect(sim.bill).toBe(0);
      const last = plan.frames[plan.frames.length - 1];
      expect(last.gear).toBe('P');
      const m = measurePark(b.spec, last, roadWheelAngle(b.spec, last.steerWheel), b.layout.target);
      expect(m.inside).toBe(true);
      const g = gradePark(m, { maneuver: def.maneuver, shifts: plan.shifts, time: plan.duration, parTime: def.parTime, bill: 0, trafficAngry: false });
      expect(['S', 'A', 'B']).toContain(g.grade);
    });
  }
});
