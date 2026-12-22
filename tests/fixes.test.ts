import { afterEach, describe, expect, it, vi } from 'vitest';
import { FIXED_DT } from '../src/physics/ackermann';
import { checkVehicle } from '../src/physics/collision';
import { Simulation } from '../src/game/simulation';
import { StepSmoother } from '../src/game/smoothing';
import { measurePark } from '../src/game/grading';
import { solveDemoAnyFit } from '../src/learn/demoSolver';
import { buildScenario, carFits, getScenario, SCENARIOS } from '../src/levels/scenarios';
import { VEHICLE_LIST } from '../src/levels/vehicles';

describe('every car in every level', () => {
  it('only the pickup is ruled out, where it is longer than the space, never the level’s own car', () => {
    const out = SCENARIOS.flatMap((d) => VEHICLE_LIST.filter((v) => !carFits(d, v.id)).map((v) => `${d.index}:${v.id}`));
    expect(out).toEqual(['3:pickup', '4:pickup', '5:pickup', '7:pickup']);
    for (const d of SCENARIOS) expect(carFits(d, d.vehicle)).toBe(true);
  });

  for (const d of SCENARIOS)
    for (const v of VEHICLE_LIST) {
      if (!carFits(d, v.id)) continue;
      it(`level ${d.index} · ${v.id}: the Auto-Demo parks without touching anything`, async () => {
        await new Promise((r) => setTimeout(r)); // the solves block; let the test runner report in between
        const w = buildScenario(d, v.id);
        const plan = solveDemoAnyFit(w);
        expect(plan.found, plan.reason).toBe(true);
        for (const f of plan.frames) {
          const c = checkVehicle({ obstacles: w.obstacles, curbs: w.curbs }, w.spec, f, 0);
          expect(c.hard.length).toBe(0);
        }
        const end = plan.frames[plan.frames.length - 1];
        expect(measurePark(w.spec, end, 0, w.layout.target).inside).toBe(true);
      });
    }
});

describe('drawing between physics steps', () => {
  it('poses the car part-way through the step and puts it back', () => {
    const sim = new Simulation(buildScenario(getScenario('suburban-parallel')), true);
    const sm = new StepSmoother();
    sim.input = { throttle: 1, brake: 0, steer: { mode: 'rate', value: 0.5 } };
    for (let i = 0; i < 30; i++) {
      sm.capture(sim);
      if (i < 29) sim.step(FIXED_DT);
    }
    const a = structuredClone(sim.state);
    sim.step(FIXED_DT);
    const b = structuredClone(sim.state);
    expect(b.z).not.toBe(a.z);
    sm.draw(sim, 0.25, () => {
      expect(sim.state.z).toBeCloseTo(a.z + (b.z - a.z) * 0.25, 9);
      expect(sim.state.steerWheel).toBeCloseTo(a.steerWheel + (b.steerWheel - a.steerWheel) * 0.25, 9);
      expect(sim.state.wheelSpin[0]).toBeCloseTo(a.wheelSpin[0] + (b.wheelSpin[0] - a.wheelSpin[0]) * 0.25, 9);
    });
    expect(sim.state).toEqual(b);
    // Teleported or forgotten: drawn exactly where it is.
    sim.state.x += 5;
    const x = sim.state.x;
    sm.draw(sim, 0.25, () => expect(sim.state.x).toBe(x));
    sm.clear();
    sim.state.x = b.x;
    sm.draw(sim, 0.25, () => expect(sim.state.z).toBe(b.z));
  });
});

describe('demo worker', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('a crashed worker fails the request, and the next one gets a fresh worker', async () => {
    const made: { onmessage?: (e: unknown) => void; onerror?: () => void; msgs: { reqId: number }[] }[] = [];
    vi.stubGlobal(
      'Worker',
      class {
        msgs: { reqId: number }[] = [];
        constructor() {
          made.push(this);
        }
        postMessage(m: { reqId: number }) {
          this.msgs.push(m);
        }
        terminate() {}
      },
    );
    const { requestDemo } = await import('../src/learn/demoClient');
    const first = requestDemo('suburban-parallel', 'sedan');
    made[0].onerror!();
    expect((await first).found).toBe(false);
    await Promise.resolve();
    const second = requestDemo('suburban-parallel', 'sedan');
    expect(made).toHaveLength(2);
    made[1].onmessage!({ data: { reqId: made[1].msgs[0].reqId, plan: { found: true } } });
    expect((await second).found).toBe(true);
  });
});
