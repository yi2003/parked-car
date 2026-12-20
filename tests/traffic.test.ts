import { describe, expect, it } from 'vitest';
import { FIXED_DT } from '../src/physics/ackermann';
import { aabbOf, satCollide, vehicleFootprint, type Polygon } from '../src/physics/collision';
import { Simulation, type SimEvent } from '../src/game/simulation';
import { TRAFFIC_TUNING, TrafficSystem, type TrafficConfig } from '../src/game/traffic';
import { buildScenario, getScenario, poseForBodyCenter, SCENARIOS } from '../src/levels/scenarios';
import { VEHICLES } from '../src/levels/vehicles';
import { ReplayRecorder } from '../src/replay/recorder';
import { ReplayPlayer } from '../src/replay/player';
import { solveDemo } from '../src/learn/demoSolver';

const sedan = VEHICLES.sedan;
/** A straight 120 m lane along +z at x = 0; the target space is far away (no hold-back). */
const LANE: TrafficConfig = {
  seed: 7,
  maxCars: 6,
  lanes: [{ id: 'l', path: [{ x: 0, z: -60 }, { x: 0, z: 60 }], halfWidth: 1.15, cruise: 8, interval: [1000, 1000], firstDelay: 0, mix: { taxi: 1 } }],
};
const FAR_TARGET = { kind: 'bay' as const, cx: 40, cz: 0, heading: 0, width: 2.5, length: 5, acceptReverse: false };

function rig(cfg = LANE, playerPose = { x: 0, z: 0, heading: 0 }) {
  const ts = new TrafficSystem(cfg, FAR_TARGET, vehicleFootprint(sedan, { x: 50, z: 0, heading: 0 }));
  const player = { poly: vehicleFootprint(sedan, playerPose), v: 0 };
  const events: SimEvent[] = [];
  let t = 0;
  const run = (secs: number, each?: () => void) => {
    for (let i = 0; i < Math.round(secs / FIXED_DT); i++) {
      t += FIXED_DT;
      ts.step(t, FIXED_DT, player, events);
      each?.();
    }
  };
  return { ts, player, events, run, time: () => t };
}

const rearOf = (poly: Polygon) => Math.min(...poly.map((p) => p.z));

/** One physics step with the player's foot on the brake (an idle car in D would creep away). */
function held(sim: Simulation) {
  sim.input = { throttle: 0, brake: 1, steer: { mode: 'rate', value: 0 } };
  sim.step(FIXED_DT);
}

describe('traffic lookahead braking', () => {
  it('stops smoothly 2.5–3.5 m behind a stopped player with its brake lights on, and never touches it', () => {
    const { ts, player, run } = rig();
    const car = () => ts.cars[0];
    let maxDecel = 0;
    let prev = 0;
    let overlapped = false;
    run(0.02);
    expect(ts.cars).toHaveLength(1);
    prev = car().v;
    run(20, () => {
      const c = car();
      if (c.v > 0.3) maxDecel = Math.max(maxDecel, (prev - c.v) / FIXED_DT);
      prev = c.v;
      if (satCollide(c.poly(), player.poly)) overlapped = true;
    });
    const c = car();
    expect(c.v).toBe(0);
    const gap = rearOf(player.poly) - (c.z + c.length / 2);
    expect(gap).toBeGreaterThanOrEqual(2.5);
    expect(gap).toBeLessThanOrEqual(3.5);
    expect(c.brake).toBe(true);
    expect(c.waiting).toBe(true);
    expect(maxDecel).toBeLessThan(TRAFFIC_TUNING.comfortDecel * 1.35); // smooth, no panic stop
    expect(overlapped).toBe(false);
    expect(ts.hud()?.waiting).toBe(true);
  });

  it('a following car stops behind the first one', () => {
    const cfg: TrafficConfig = { ...LANE, lanes: [{ ...LANE.lanes[0], interval: [4, 4] }] };
    const { ts, run } = rig(cfg);
    run(30);
    expect(ts.cars.length).toBeGreaterThanOrEqual(2);
    const [a, b] = [...ts.cars].sort((p, q) => q.s - p.s);
    expect(b.v).toBe(0);
    const gap = a.s - a.length / 2 - (b.s + b.length / 2);
    expect(gap).toBeGreaterThan(2.4);
    expect(gap).toBeLessThan(3.6);
    expect(b.waiting).toBe(false); // waiting on another car, not on the player
  });
});

describe('traffic yield / resume', () => {
  it('resumes to cruise speed once the player leaves the lane, then despawns past the end', () => {
    const { ts, player, run } = rig();
    run(20);
    const c = ts.cars[0];
    expect(c.v).toBe(0);
    player.poly = vehicleFootprint(sedan, { x: -6, z: 0, heading: 0 }); // pulled out of the lane
    run(8);
    expect(c.v).toBeCloseTo(8, 1);
    expect(c.brake).toBe(false);
    expect(ts.hud()).toBeNull();
    run(15);
    expect(ts.cars).toHaveLength(0);
    expect(ts.obstacles.every((o) => o.poly.length === 0)).toBe(true);
  });

  it('never rams a player that stops or crawls in its lane (any offset / angle)', () => {
    for (const [x, h] of [[0.9, 0], [-0.9, 0.3], [0.4, -0.5], [1.6, 0.2], [0, Math.PI / 2]]) {
      const { ts, player, run } = rig(LANE, { x, z: 0, heading: h });
      let hit = false;
      run(25, () => {
        for (const c of ts.cars) if (satCollide(c.poly(), player.poly)) hit = true;
      });
      expect(hit, `x=${x} h=${h}`).toBe(false);
    }
  });
});

describe('traffic horn', () => {
  it('honks (double tap + headlight flash) after 2.5 s blocked, then at most every 5 s', () => {
    const { ts, events, run, time } = rig();
    let stoppedAt = -1;
    const honks: number[] = [];
    const long: boolean[] = [];
    let flashed = false;
    run(45, () => {
      const c = ts.cars[0];
      if (stoppedAt < 0 && c.waiting) stoppedAt = time();
      if (c.flash) flashed = true;
      while (events.length) {
        const e = events.shift()!;
        if (e.type === 'horn') {
          honks.push(time());
          long.push(e.long);
          expect(e.at).toBeDefined();
        }
      }
    });
    // Double taps while the driver is patient; a long blast only once patience has run out.
    const outOfPatience = stoppedAt + TRAFFIC_TUNING.patienceSeconds;
    honks.forEach((h, i) => expect(long[i]).toBe(h >= outOfPatience));
    expect(long.slice(0, 3)).toEqual([false, false, false]);
    expect(stoppedAt).toBeGreaterThan(0);
    expect(honks.length).toBeGreaterThanOrEqual(3);
    expect(honks[0] - stoppedAt).toBeGreaterThanOrEqual(TRAFFIC_TUNING.honkAfter - 1e-6);
    expect(honks[0] - stoppedAt).toBeLessThan(TRAFFIC_TUNING.honkAfter + 0.1);
    for (let i = 1; i < honks.length; i++) expect(honks[i] - honks[i - 1]).toBeGreaterThanOrEqual(TRAFFIC_TUNING.honkCooldown - 1e-6);
    expect(flashed).toBe(true);
  });

  it('does not honk at a player who keeps moving out of the way', () => {
    const { ts, player, events, run } = rig();
    run(6);
    expect(ts.cars[0].v).toBeLessThan(8);
    player.poly = vehicleFootprint(sedan, { x: -6, z: 0, heading: 0 });
    run(10);
    expect(events.filter((e) => e.type === 'horn')).toHaveLength(0);
  });
});

describe('traffic in the levels', () => {
  it('never spawns on the player, in the target space, or right behind the start', () => {
    for (const def of SCENARIOS) {
      const b = buildScenario(def);
      if (!b.layout.traffic) continue;
      const sim = new Simulation(b, true);
      const start = vehicleFootprint(b.spec, b.layout.start);
      const sa = aabbOf(start, 10);
      for (const c of sim.traffic!.cars) {
        const p = c.poly();
        const a = aabbOf(p);
        expect(a.maxX < sa.minX || a.minX > sa.maxX || a.maxZ < sa.minZ || a.minZ > sa.maxZ, `${def.id}: car near the start`).toBe(true);
      }
      // A minute with the player sitting at the start: nobody drives into it or into the target space.
      const t = b.layout.target;
      const tp = vehicleFootprint(b.spec, poseForBodyCenter(b.spec, t.cx, t.cz, t.heading));
      for (let i = 0; i < 60 / FIXED_DT; i++) {
        held(sim);
        for (const c of sim.traffic!.cars) {
          expect(satCollide(c.poly(), start), `${def.id}: hit the start`).toBeNull();
          expect(satCollide(c.poly(), tp), `${def.id}: entered the target space`).toBeNull();
        }
      }
      expect(sim.bill, def.id).toBe(0);
    }
  });

  it('holds back before the target space while the player maneuvers into it', () => {
    const b = buildScenario(getScenario('suburban-parallel'));
    const sim = new Simulation(b, true);
    // Pulled up alongside the front car, stopped (about to reverse in).
    const gap = b.layout.target.length;
    Object.assign(sim.state, poseForBodyCenter(b.spec, 1.1, gap / 2 + 2.6, 0));
    let closest = Infinity;
    for (let i = 0; i < 70 / FIXED_DT; i++) {
      held(sim);
      for (const c of sim.traffic!.cars) if (c.lane?.def.id === 'lane0' && c.v === 0) closest = Math.min(closest, -(c.z + c.length / 2));
    }
    // Stopped before the space (z = -gap/2), not just behind the player's bumper.
    expect(closest).toBeLessThan(Infinity);
    expect(-closest).toBeLessThanOrEqual(-gap / 2 - 2.5);
    expect(sim.bill).toBe(0);
  });

  it('is deterministic for the same driving', () => {
    const snap = () => {
      const sim = new Simulation(buildScenario(getScenario('mall-bay')), true);
      for (let i = 0; i < 50 / FIXED_DT; i++) sim.step(FIXED_DT);
      return JSON.stringify(sim.traffic!.snapshot());
    };
    const a = snap();
    expect(a.length).toBeGreaterThan(10);
    expect(snap()).toBe(a);
  });

  it('switching traffic off clears the road at once; on brings cars back', () => {
    const sim = new Simulation(buildScenario(getScenario('suburban-parallel')), true);
    for (let i = 0; i < 5 / FIXED_DT; i++) sim.step(FIXED_DT);
    expect(sim.traffic!.cars.length).toBeGreaterThan(0);
    sim.traffic!.setEnabled(false);
    sim.step(FIXED_DT);
    expect(sim.traffic!.cars).toHaveLength(0);
    expect(sim.traffic!.obstacles.every((o) => o.poly.length === 0)).toBe(true);
    for (let i = 0; i < 20 / FIXED_DT; i++) sim.step(FIXED_DT);
    expect(sim.traffic!.cars).toHaveLength(0);
    sim.traffic!.setEnabled(true);
    for (let i = 0; i < 20 / FIXED_DT; i++) sim.step(FIXED_DT);
    expect(sim.traffic!.cars.length).toBeGreaterThan(0);
  });

  it('backing into a waiting traffic car is a normal contact: bill, label, no instant fail', () => {
    const b = buildScenario(getScenario('suburban-parallel'));
    const sim = new Simulation(b, true);
    Object.assign(sim.state, { x: 1.75, z: 0, heading: 0 });
    // Wait in the lane until a car from behind has stopped for us.
    for (let i = 0; i < 90 / FIXED_DT; i++) {
      held(sim);
      if (sim.traffic!.cars.some((c) => c.lane?.def.id === 'lane0' && c.waiting)) break;
    }
    const waiting = sim.traffic!.cars.find((c) => c.lane?.def.id === 'lane0' && c.waiting)!;
    expect(waiting).toBeDefined();
    sim.shift('R');
    const crashes: Extract<SimEvent, { type: 'crash' }>[] = [];
    for (let i = 0; i < 6 / FIXED_DT; i++) {
      sim.input = { throttle: 0.35, brake: 0, steer: { mode: 'rate', value: 0 } };
      sim.step(FIXED_DT);
      for (const e of sim.events) if (e.type === 'crash') crashes.push(e);
      sim.events.length = 0;
    }
    expect(crashes).toHaveLength(1);
    expect(crashes[0].label).toBe(waiting.label);
    expect(sim.bill).toBeGreaterThan(0);
    expect(sim.repairs[0].label).toContain('(traffic)');
    expect(sim.state.v).toBe(0);
  });
});

describe('traffic replay and Auto-Demo', () => {
  it('replays traffic poses and brake lights exactly on keyframes', () => {
    const b = buildScenario(getScenario('suburban-parallel'));
    const sim = new Simulation(b, true);
    Object.assign(sim.state, { x: 1.75, z: -2, heading: 0 });
    const rec = new ReplayRecorder({ scenarioId: 'suburban-parallel', vehicleId: 'sedan', mode: 'learn', trafficOn: true });
    type Row = [number, number, number, boolean];
    const rows = (cars: { uid: number; x: number; z: number; brake: boolean }[]): Row[] => cars.map((c): Row => [c.uid, c.x, c.z, c.brake]).sort((a, b) => a[0] - b[0]);
    const live: { t: number; cars: Row[] }[] = [];
    for (let i = 0; i < 45 / FIXED_DT; i++) {
      const e0 = sim.events.length;
      held(sim);
      rec.record(sim, false, e0);
      if (i % 97 === 0) live.push({ t: rec.duration, cars: rows(sim.traffic!.cars) });
      sim.events.length = 0;
    }
    const r = rec.finish('incomplete')!;
    expect(r.events.some((e) => e.kind === 'horn')).toBe(true);
    const player = new ReplayPlayer(r, new Simulation(b, false));
    for (const s of live) {
      player.seek(s.t);
      player.apply();
      const got = rows(player.sim.traffic!.cars);
      expect(got.map((r) => r[0])).toEqual(s.cars.map((r) => r[0]));
      got.forEach((r, k) => {
        expect(r[1]).toBeCloseTo(s.cars[k][1], 2);
        expect(r[2]).toBeCloseTo(s.cars[k][2], 2);
        expect(r[3]).toBe(s.cars[k][3]);
      });
    }
  });

  it('Auto-Demo: traffic queues before the demo path (no horn), never touches the demo car, and drives on afterwards', () => {
    for (const id of ['suburban-parallel', 'downtown-tight', 'mall-bay', 'angled-lot', 'pillar-trap', 'left-oneway', 'boss-pickup']) {
      const b = buildScenario(getScenario(id));
      const plan = solveDemo(b);
      const sim = new Simulation(b, true);
      const polys = plan.frames.filter((_, i) => i % 6 === 0).map((f) => vehicleFootprint(b.spec, f, 0.8));
      expect(sim.traffic!.holdForDemo(polys).length, id).toBeGreaterThan(0);
      let prevT = 0;
      let queued = 0;
      for (const f of plan.frames) {
        const dt = Math.max(1e-3, f.t - prevT);
        prevT = f.t;
        sim.time += dt;
        sim.stepTraffic(dt);
        sim.applyDemoFrame(f, dt);
        const me = vehicleFootprint(b.spec, sim.state);
        for (const c of sim.traffic!.cars) expect(satCollide(c.poly(), me), `${id} t=${f.t.toFixed(1)}`).toBeNull();
        queued = Math.max(queued, sim.traffic!.cars.filter((c) => c.v === 0).length);
      }
      expect(sim.bill).toBe(0);
      expect(sim.events.filter((e) => e.type === 'horn'), id).toHaveLength(0);
      if (id === 'suburban-parallel' || id === 'mall-bay') expect(queued, `${id}: cars wait for the demo`).toBeGreaterThan(0);
      // Demo over and the car parked out of the lane: the queue moves again.
      sim.traffic!.resumeLanes();
      const waiting = sim.traffic!.cars.filter((c) => c.v === 0).map((c) => c.uid);
      for (let i = 0; i < 20 / FIXED_DT; i++) {
        sim.time += FIXED_DT;
        sim.stepTraffic(FIXED_DT);
      }
      for (const uid of waiting) {
        const c = sim.traffic!.cars.find((c) => c.uid === uid);
        if (c) expect(c.v, `${id}: car ${uid} moving again`).toBeGreaterThan(0);
      }
      expect(sim.bill).toBe(0);
    }
  });
});
