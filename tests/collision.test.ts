import { describe, expect, it } from 'vitest';
import { checkVehicle, orientedRect, satCollide, vehicleFootprint, aabbOf, type Obstacle } from '../src/physics/collision';
import { createVehicleState, FIXED_DT, integratePose, localToWorld, maxDelta, worldToLocal } from '../src/physics/ackermann';
import { VEHICLES } from '../src/levels/vehicles';
import { Simulation } from '../src/game/simulation';
import { buildScenario, getScenario, poseForBodyCenter } from '../src/levels/scenarios';
import { computePdc } from '../src/physics/sensors';

const spec = VEHICLES.sedan;
const box = (id: string, cx: number, cz: number, w: number, l: number, heading = 0): Obstacle => {
  const poly = orientedRect(cx, cz, heading, w, l);
  return { id, kind: 'pillar', label: 'Concrete pillar', poly, height: 2.4, cost: 650, aabb: aabbOf(poly) };
};

describe('SAT collision', () => {
  const front = spec.wheelbase + spec.frontOverhang;

  it('detects the front overhang to the centimeter with the right normal and contact point', () => {
    const pose = { x: 0, z: 0, heading: 0 };
    const wallAt = (gap: number) => box('w', 0, front + gap + 0.5, 3, 1);
    expect(checkVehicle({ obstacles: [wallAt(0.01)], curbs: [] }, spec, pose, 0).hard).toHaveLength(0);
    const hit = checkVehicle({ obstacles: [wallAt(-0.02)], curbs: [] }, spec, pose, 0).hard[0];
    expect(hit).toBeDefined();
    expect(hit.depth).toBeCloseTo(0.02, 6);
    expect(hit.normal.z).toBeCloseTo(-1, 6); // push the car backwards
    expect(hit.contact.z).toBeCloseTo(front - 0.02, 1);
  });

  it('respects chamfered bumper corners', () => {
    const pose = { x: 0, z: 0, heading: 0 };
    // A thin post just off the corner: inside the OBB's square corner, outside the chamfer.
    const c = spec.chamfer;
    const post = box('p', spec.width / 2 - c * 0.2, front - c * 0.2, 0.04, 0.04);
    expect(satCollide(vehicleFootprint(spec, pose), post.poly)).toBeNull();
    const sq = orientedRect(spec.wheelbase / 2 + (spec.frontOverhang - spec.rearOverhang) / 2, 0, 0, spec.width, spec.length);
    void sq;
  });

  it('catches front-overhang swing that the wheel paths miss', () => {
    // Full-left turn: an obstacle just outside the outer front wheel path but inside the
    // front-corner sweep must be hit by the body, not by any wheel.
    const d = maxDelta(spec);
    const R = spec.wheelbase / Math.tan(d);
    const outerWheel = Math.hypot(R + spec.track / 2, spec.wheelbase);
    const corner = Math.hypot(R + spec.width / 2, front);
    const r = (outerWheel + 0.25 + corner) / 2;
    expect(r).toBeGreaterThan(outerWheel + 0.2);
    expect(r).toBeLessThan(corner);
    // Place the post on that radius about the ICR, 60° into the turn.
    const ang = Math.PI / 3;
    const post = box('p', R - r * Math.cos(ang), r * Math.sin(ang), 0.1, 0.1);
    let p = { x: 0, z: 0, heading: 0 };
    let hit = null;
    for (let i = 0; i < 200 && !hit; i++) {
      p = integratePose(p, 0.02, d, spec.wheelbase);
      hit = checkVehicle({ obstacles: [post], curbs: [] }, spec, p, d).hard[0] ?? null;
    }
    expect(hit).not.toBeNull();
    const local = worldToLocal(p, hit!.contact.x, hit!.contact.z);
    expect(local.z).toBeGreaterThan(spec.wheelbase); // ahead of the front axle → overhang
    expect(local.x).toBeLessThan(0); // outer (right) side in a left turn
  });

  it('stops the car on contact, bills the obstacle and never penetrates', () => {
    const b = buildScenario(getScenario('pillar-trap'));
    const sim = new Simulation(b, false);
    // The right-hand pillar flanking the target bay, approached head-on from the aisle (−X).
    const pillar = b.obstacles.find((o) => o.kind === 'pillar' && o.aabb.maxX < 0 && o.aabb.minZ > 0 && o.aabb.minZ < 2)!;
    const face = pillar.aabb.maxX;
    const pz = (pillar.aabb.minZ + pillar.aabb.maxZ) / 2;
    Object.assign(sim.state, poseForBodyCenter(spec, face + 1 + spec.length / 2, pz - 0.5, -Math.PI / 2));
    sim.input = { throttle: 0.8, brake: 0, steer: { mode: 'rate', value: 0 } };
    for (let i = 0; i < 240; i++) sim.step(FIXED_DT);
    expect(sim.repairs.length).toBe(1);
    expect(sim.repairs[0].label).toMatch(/pillar/i);
    expect(sim.bill).toBeGreaterThanOrEqual(390);
    expect(sim.state.v).toBe(0);
    const hard = checkVehicle({ obstacles: b.obstacles, curbs: [] }, spec, sim.state, 0).hard;
    for (const h of hard) expect(h.depth).toBeLessThan(0.002);
    expect(sim.markers[0].kind).toBe('hard');
    // PDC reads (near) zero in front.
    expect(Math.min(...computePdc(spec, sim.state, b.obstacles).slice(0, 4))).toBeLessThan(0.1);
  });

  it('curb: slow contact is a soft stop, fast contact is curb rash ($180)', () => {
    for (const [throttle, expectBill] of [
      [0, 0],
      [1, 180],
    ] as const) {
      const b = buildScenario(getScenario('suburban-parallel'));
      const sim = new Simulation(b, false);
      const curbX = b.layout.target.curb!.p.x;
      // Angle toward the curb (to the right) in the empty gap.
      Object.assign(sim.state, { x: curbX + 2.6, z: -2.2, heading: -0.5 });
      sim.state.v = throttle ? 1.6 : 0.4;
      // Slow case: feather the brake against idle creep (~2 km/h).
      sim.input = { throttle, brake: throttle ? 0 : 0.2, steer: { mode: 'rate', value: 0 } };
      for (let i = 0; i < 200; i++) sim.step(FIXED_DT);
      expect(sim.bill).toBe(expectBill);
      expect(sim.markers.some((m) => m.kind === 'curb')).toBe(true);
      expect(sim.state.v).toBe(0);
    }
  });

  it('local/world transforms round-trip', () => {
    const p = { x: 3, z: -2, heading: 1.1 };
    const w = localToWorld(p, 0.4, 2.2);
    const l = worldToLocal(p, w.x, w.z);
    expect(l.x).toBeCloseTo(0.4, 12);
    expect(l.z).toBeCloseTo(2.2, 12);
    void createVehicleState;
  });
});
