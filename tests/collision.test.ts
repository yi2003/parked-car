import { describe, expect, it } from 'vitest';
import { checkVehicle, footprintLocal, orientedRect, pointInConvex, satCollide, vehicleFootprint, aabbOf, type Obstacle } from '../src/physics/collision';
import { createVehicleState, FIXED_DT, integratePose, localToWorld, maxDelta, worldToLocal } from '../src/physics/ackermann';
import { MODEL_SPECS, VEHICLES, type ModelId } from '../src/levels/vehicles';
import { Simulation } from '../src/game/simulation';
import { buildScenario, getScenario, obstacleFromDef, poseForBodyCenter } from '../src/levels/scenarios';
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
      // Slow case: a light pedal (~2 km/h).
      sim.input = { throttle: throttle || 0.1, brake: 0, steer: { mode: 'rate', value: 0 } };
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

describe('body outlines (what you see is what you hit)', () => {
  it('each model outline is convex, counter-clockwise, symmetric and fills exactly its width × length box', () => {
    for (const id of Object.keys(MODEL_SPECS) as ModelId[]) {
      const s = MODEL_SPECS[id];
      const poly = footprintLocal(s);
      const xs = poly.map((p) => p.x);
      const zs = poly.map((p) => p.z);
      expect(Math.max(...xs)).toBeCloseTo(s.width / 2, 6);
      expect(Math.min(...xs)).toBeCloseTo(-s.width / 2, 6);
      expect(Math.min(...zs)).toBeCloseTo(-s.rearOverhang, 6);
      expect(Math.max(...zs)).toBeCloseTo(s.wheelbase + s.frontOverhang, 6);
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i];
        const b = poly[(i + 1) % poly.length];
        const c = poly[(i + 2) % poly.length];
        expect((b.x - a.x) * (c.z - b.z) - (b.z - a.z) * (c.x - b.x)).toBeGreaterThanOrEqual(-1e-9);
        // Mirror image is on the outline too.
        expect(poly.some((q) => Math.abs(q.x + a.x) < 1e-9 && Math.abs(q.z - a.z) < 1e-9)).toBe(true);
      }
      // Rounded corners: the box corner is well outside the body (the old chamfer left air there).
      expect(pointInConvex(poly, { x: s.width / 2 - s.chamfer * 0.5, z: s.wheelbase + s.frontOverhang - s.chamfer * 0.5 })).toBe(false);
      // A margin grows it outward everywhere.
      const grown = footprintLocal(s, 0.1);
      for (const p of poly) expect(pointInConvex(grown, p)).toBe(true);
      expect(Math.max(...grown.map((p) => p.x))).toBeCloseTo(s.width / 2 + 0.1, 2);
    }
  });

  it('corner to corner: no contact while the rounded bumpers visibly clear, contact once they meet', () => {
    // Player sedan reversing at an angle toward a parked coupe's front corner (the reported case).
    const b = buildScenario(getScenario('suburban-parallel'));
    const rear = b.layout.obstacles.find((o) => o.id === 'rear')!;
    const s = rear.shape as Extract<typeof rear.shape, { type: 'box' }>;
    const parked = obstacleFromDef(rear);
    const oldPoly = orientedRect(s.cx, s.cz, s.heading, s.w, s.l, 0.22);
    const old: Obstacle = { ...parked, poly: oldPoly, aabb: aabbOf(oldPoly) };
    const heading = -0.45; // nose out toward the street, tail toward the curb
    // Slide the car back along its axis until the outlines first touch.
    const poseAt = (d: number) => {
      const f = { x: Math.sin(heading), z: Math.cos(heading) };
      const x0 = s.cx - s.w / 2 - 0.35 - spec.width / 2;
      const z0 = s.cz + s.l / 2 + spec.rearOverhang + 0.6;
      return { x: x0 - f.x * d, z: z0 - f.z * d, heading };
    };
    const hits = (o: Obstacle, d: number) => checkVehicle({ obstacles: [o], curbs: [] }, spec, poseAt(d), 0).hard.length > 0;
    let dNew = 0;
    while (!hits(parked, dNew) && dNew < 3) dNew += 0.005;
    let dOld = 0;
    while (!hits(old, dOld) && dOld < 3) dOld += 0.005;
    expect(dNew).toBeLessThan(3);
    // The old chamfered boxes "collided" centimetres before the bodies met.
    expect(dNew - dOld).toBeGreaterThan(0.03);
    // At first contact the two outlines overlap by at most a millimetre or two.
    const body = vehicleFootprint(spec, poseAt(dNew));
    expect(satCollide(body, parked.poly)!.depth).toBeLessThan(0.006);
  });
});
