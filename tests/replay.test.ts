import { describe, expect, it } from 'vitest';
import { FIXED_DT } from '../src/physics/ackermann';
import { Simulation } from '../src/game/simulation';
import { buildScenario, getScenario, poseForBodyCenter } from '../src/levels/scenarios';
import { F, MAX_REPLAY_SECONDS, ReplayRecorder, STRIDE } from '../src/replay/recorder';
import { ReplayPlayer } from '../src/replay/player';
import { videoFileName, formatBytes } from '../src/video/videoExporter';

const META = { scenarioId: 'pillar-trap', vehicleId: 'sedan' as const, mode: 'challenge' as const, trafficOn: false };

/** Drive head-on into the pillar next to the target bay (same setup as the collision test). */
function crashRun() {
  const b = buildScenario(getScenario('pillar-trap'), 'sedan');
  const sim = new Simulation(b, false);
  const pillar = b.obstacles.find((o) => o.kind === 'pillar' && o.aabb.maxX < 0 && o.aabb.minZ > 0 && o.aabb.minZ < 2)!;
  const pz = (pillar.aabb.minZ + pillar.aabb.maxZ) / 2;
  Object.assign(sim.state, poseForBodyCenter(b.spec, pillar.aabb.maxX + 1 + b.spec.length / 2, pz - 0.5, -Math.PI / 2));
  const rec = new ReplayRecorder(META);
  for (let i = 0; i < 240; i++) {
    sim.input = { throttle: 0.8, brake: 0, steer: { mode: 'rate', value: i < 30 ? 0.6 : 0 } };
    const e0 = sim.events.length;
    sim.step(FIXED_DT);
    rec.record(sim, false, e0);
  }
  return { b, sim, rec };
}

describe('replay recorder / player', () => {
  it('records one frame per step plus the contact event and marker', () => {
    const { sim, rec } = crashRun();
    const r = rec.finish('fail', { grade: 'F', score: 0, bill: sim.bill, time: sim.time })!;
    expect(r.count).toBe(240);
    expect(r.duration).toBeCloseTo(239 * FIXED_DT, 6);
    const hits = r.events.filter((e) => e.kind === 'hard');
    expect(hits).toHaveLength(1);
    expect(hits[0].cost).toBe(sim.bill);
    expect(hits[0].point).toBeDefined();
    expect(r.markers).toHaveLength(1);
    // Last frame matches the live state exactly.
    const o = (r.count - 1) * STRIDE;
    expect(r.frames[o + F.x]).toBe(sim.state.x);
    expect(r.frames[o + F.heading]).toBe(sim.state.heading);
    expect(r.frames[o + F.bill]).toBe(sim.bill);
  });

  it('plays back exactly on keyframes and interpolates between them', () => {
    const { b, rec } = crashRun();
    const r = rec.finish('fail')!;
    const player = new ReplayPlayer(r, new Simulation(b, false));
    const at = (i: number) => r.frames[i * STRIDE + F.x];
    player.seek(r.frames[50 * STRIDE + F.t]);
    player.apply();
    expect(player.sim.state.x).toBeCloseTo(at(50), 9);
    player.seek((r.frames[50 * STRIDE + F.t] + r.frames[51 * STRIDE + F.t]) / 2);
    player.apply();
    expect(player.sim.state.x).toBeCloseTo((at(50) + at(51)) / 2, 9);
    expect(player.sim.state.steerWheel).not.toBe(0);
  });

  it('re-fires timeline events once while playing, stops at the end, and loops', () => {
    const { b, rec } = crashRun();
    const r = rec.finish('fail')!;
    const player = new ReplayPlayer(r, new Simulation(b, false));
    player.speed = 2;
    const seen: string[] = [];
    while (player.playing) for (const e of player.advance(1 / 30)) seen.push(e.kind);
    expect(seen.filter((k) => k === 'hard')).toHaveLength(1);
    expect(player.atEnd).toBe(true);

    player.loop = true;
    player.playing = true;
    player.seek(r.duration - 0.05);
    player.advance(0.1);
    expect(player.playing).toBe(true);
    expect(player.t).toBeLessThan(0.2);
  });

  it('caps memory: long sessions keep at most MAX_REPLAY_SECONDS, rebased to t = 0', () => {
    const b = buildScenario(getScenario('suburban-parallel'), 'sedan');
    const sim = new Simulation(b, false);
    const rec = new ReplayRecorder({ ...META, scenarioId: 'suburban-parallel' });
    const steps = Math.round((MAX_REPLAY_SECONDS + 40) / FIXED_DT);
    for (let i = 0; i < steps; i++) {
      sim.step(FIXED_DT);
      rec.record(sim, true);
    }
    const r = rec.finish('incomplete')!;
    expect(r.duration).toBeLessThanOrEqual(MAX_REPLAY_SECONDS);
    expect(r.duration).toBeGreaterThan(MAX_REPLAY_SECONDS * 0.7);
    expect(r.frames[F.t]).toBe(0);
    expect(r.t0 + r.duration).toBeCloseTo(sim.time, 6);
  });

  it('ignores empty and near-zero attempts', () => {
    const rec = new ReplayRecorder(META);
    expect(rec.finish('incomplete')).toBeNull();
    const sim = new Simulation(buildScenario(getScenario('pillar-trap'), 'sedan'), false);
    for (let i = 0; i < 10; i++) {
      sim.step(FIXED_DT);
      rec.record(sim, false);
    }
    expect(rec.finish('incomplete')).toBeNull();
  });
});

describe('video file naming', () => {
  it('follows parksim-<level>-<pass|fail|live>-<YYYYMMDD-HHMMSS>.<ext>', () => {
    const d = new Date(2026, 11, 20, 9, 5, 7);
    expect(videoFileName('suburban-parallel', 'fail', 'mp4', d)).toBe('parksim-suburban-parallel-fail-20261220-090507.mp4');
    expect(videoFileName('Pillar Trap!', 'live', 'webm', d)).toBe('parksim-pillar-trap-live-20261220-090507.webm');
    expect(formatBytes(4.2 * 1024 * 1024)).toBe('4.2 MB');
  });
});
