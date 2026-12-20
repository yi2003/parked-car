import { describe, expect, it } from 'vitest';
import {
  ackermannAngles,
  createVehicleState,
  autoStopDecel,
  KMH,
  FIXED_DT,
  idleInput,
  integratePose,
  MAX_FORWARD_SPEED,
  MAX_REVERSE_SPEED,
  requestShift,
  roadWheelAngle,
  STEER_RATE_ROLLING,
  STEER_RATE_STATIONARY,
  turningRadius,
  updateDrivetrain,
  updateSteering,
  advanceVehicle,
} from '../src/physics/ackermann';
import { maxSteerRad, maxWheelAngle, VEHICLE_LIST, VEHICLES } from '../src/levels/vehicles';

describe('Ackermann geometry', () => {
  it('turning radius is L / tan(δ)', () => {
    for (const v of VEHICLE_LIST) {
      const d = maxSteerRad(v);
      expect(turningRadius(v.wheelbase, d)).toBeCloseTo(v.wheelbase / Math.tan(d), 10);
    }
    expect(turningRadius(2.8, 0)).toBe(Infinity);
  });

  it('integrated motion at constant steer traces a circle of radius L/tan(δ) about the ICR', () => {
    const v = VEHICLES.sedan;
    const d = maxSteerRad(v);
    const R = turningRadius(v.wheelbase, d);
    let p = { x: 0, z: 0, heading: 0 };
    // ICR lies on the rear-axle line, on the left (+x) for a left turn.
    const icr = { x: R, z: 0 };
    for (let i = 0; i < 400; i++) {
      p = integratePose(p, 0.05, d, v.wheelbase);
      expect(Math.hypot(p.x - icr.x, p.z - icr.z)).toBeCloseTo(R, 6);
    }
  });

  it('inner front wheel steers more than the outer and satisfies cot(δo) − cot(δi) = W/L', () => {
    for (const v of VEHICLE_LIST) {
      for (const sign of [1, -1]) {
        const d = sign * maxSteerRad(v) * 0.7;
        const a = ackermannAngles(d, v.wheelbase, v.track);
        expect(Math.abs(a.inner)).toBeGreaterThan(Math.abs(a.outer));
        expect(sign > 0 ? a.left : a.right).toBe(a.inner);
        const lhs = 1 / Math.tan(Math.abs(a.outer)) - 1 / Math.tan(Math.abs(a.inner));
        expect(lhs).toBeCloseTo(v.track / v.wheelbase, 9);
      }
    }
  });

  it('outer wheels spin farther than inner wheels in a turn', () => {
    const v = VEHICLES.hatchback;
    const s = createVehicleState({ x: 0, z: 0, heading: 0 });
    s.steerWheel = maxWheelAngle(v); // full left
    s.v = 1;
    for (let i = 0; i < 60; i++) advanceVehicle(s, v, FIXED_DT);
    const [fl, fr, rl, rr] = s.wheelSpin;
    expect(fr).toBeGreaterThan(fl);
    expect(rr).toBeGreaterThan(rl);
    expect(fl).toBeGreaterThan(rl); // fronts travel farther than rears
  });
});

describe('steering dynamics', () => {
  it('is rate limited (no snap) and takes ~1.5–2.5 s lock-to-lock, slower when stationary', () => {
    const v = VEHICLES.sedan;
    const lim = maxWheelAngle(v);
    expect((lim * 2) / (2 * Math.PI)).toBeGreaterThanOrEqual(2.75);
    expect((lim * 2) / (2 * Math.PI)).toBeLessThanOrEqual(3.0);
    const s = createVehicleState({ x: 0, z: 0, heading: 0 });
    s.steerWheel = -lim;
    updateSteering(s, v, { mode: 'target', value: lim, active: true }, FIXED_DT);
    expect(s.steerWheel + lim).toBeCloseTo(STEER_RATE_STATIONARY * FIXED_DT, 9); // one step only
    let t = FIXED_DT;
    while (s.steerWheel < lim - 1e-9) {
      updateSteering(s, v, { mode: 'target', value: lim, active: true }, FIXED_DT);
      t += FIXED_DT;
    }
    expect(t).toBeGreaterThan(2.0); // dry steer is slow
    s.v = 2;
    s.steerWheel = -lim;
    t = 0;
    while (s.steerWheel < lim - 1e-9) {
      updateSteering(s, v, { mode: 'target', value: lim, active: true }, FIXED_DT);
      t += FIXED_DT;
    }
    expect(t).toBeGreaterThan(1.4);
    expect(t).toBeLessThan(2.2);
    expect(STEER_RATE_ROLLING).toBeGreaterThan(STEER_RATE_STATIONARY);
  });

  it('self-centers only while rolling forward, never at 0 km/h', () => {
    const v = VEHICLES.sedan;
    const s = createVehicleState({ x: 0, z: 0, heading: 0 });
    s.steerWheel = 3;
    for (let i = 0; i < 120; i++) updateSteering(s, v, { mode: 'rate', value: 0 }, FIXED_DT);
    expect(s.steerWheel).toBe(3);
    s.v = -1.5; // reversing: no caster return
    for (let i = 0; i < 60; i++) updateSteering(s, v, { mode: 'rate', value: 0 }, FIXED_DT);
    expect(s.steerWheel).toBe(3);
    s.v = 2;
    for (let i = 0; i < 60; i++) updateSteering(s, v, { mode: 'rate', value: 0 }, FIXED_DT);
    expect(s.steerWheel).toBeLessThan(3);
    expect(s.steerWheel).toBeGreaterThan(0); // subtle, not instant
    expect(roadWheelAngle(v, maxWheelAngle(v))).toBeCloseTo(maxSteerRad(v), 9);
  });
});

describe('transmission', () => {
  it('has no idle creep: stationary in D and R with no pedal', () => {
    for (const gear of ['D', 'R'] as const) {
      const s = createVehicleState({ x: 0, z: 0, heading: 0 }, gear);
      for (let i = 0; i < 600; i++) updateDrivetrain(s, idleInput(), FIXED_DT);
      expect(s.v).toBe(0);
    }
  });

  it('releasing the pedal stops smoothly from parking speeds in 0.35–0.6 s', () => {
    for (const [kmh, lo, hi] of [
      [8, 0.25, 0.45],
      [15, 0.45, 0.62],
    ] as const) {
      const s = createVehicleState({ x: 0, z: 0, heading: 0 }, 'D');
      s.v = kmh * KMH;
      let t = 0;
      let prevA = 0;
      let maxJerkStep = 0;
      while (s.v > 0 && t < 3) {
        const a = updateDrivetrain(s, idleInput(), FIXED_DT);
        if (t > 0) maxJerkStep = Math.max(maxJerkStep, Math.abs(a - prevA));
        prevA = a;
        t += FIXED_DT;
      }
      expect(s.v).toBe(0);
      expect(t).toBeGreaterThan(lo);
      expect(t).toBeLessThan(hi);
      // The last bit eases off (no slam into zero).
      expect(autoStopDecel(0)).toBeLessThan(3);
      expect(maxJerkStep).toBeLessThan(6);
      // And it stays stopped.
      for (let i = 0; i < 120; i++) updateDrivetrain(s, idleInput(), FIXED_DT);
      expect(s.v).toBe(0);
    }
  });

  it('a partial pedal settles on a proportional speed without overshoot', () => {
    const s = createVehicleState({ x: 0, z: 0, heading: 0 }, 'R');
    let peak = 0;
    for (let i = 0; i < 600; i++) {
      updateDrivetrain(s, { ...idleInput(), throttle: 0.4 }, FIXED_DT);
      peak = Math.max(peak, -s.v);
    }
    expect(-s.v).toBeCloseTo(0.4 * MAX_REVERSE_SPEED, 3);
    expect(peak).toBeLessThanOrEqual(0.4 * MAX_REVERSE_SPEED + 1e-9);
  });

  it('holds still on a light brake and in P/N', () => {
    const s = createVehicleState({ x: 0, z: 0, heading: 0 }, 'D');
    for (let i = 0; i < 120; i++) updateDrivetrain(s, { ...idleInput(), brake: 0.3 }, FIXED_DT);
    expect(s.v).toBe(0);
    for (const g of ['P', 'N'] as const) {
      const p = createVehicleState({ x: 0, z: 0, heading: 0 }, g);
      for (let i = 0; i < 120; i++) updateDrivetrain(p, { ...idleInput(), throttle: 1 }, FIXED_DT);
      expect(p.v).toBe(0);
    }
  });

  it('caps speed at ~20 km/h forward and ~10 km/h reverse', () => {
    const f = createVehicleState({ x: 0, z: 0, heading: 0 }, 'D');
    const r = createVehicleState({ x: 0, z: 0, heading: 0 }, 'R');
    for (let i = 0; i < 1800; i++) {
      updateDrivetrain(f, { ...idleInput(), throttle: 1 }, FIXED_DT);
      updateDrivetrain(r, { ...idleInput(), throttle: 1 }, FIXED_DT);
    }
    expect(f.v).toBeLessThanOrEqual(MAX_FORWARD_SPEED + 1e-9);
    expect(f.v).toBeGreaterThan(MAX_FORWARD_SPEED * 0.85);
    expect(-r.v).toBeLessThanOrEqual(MAX_REVERSE_SPEED + 1e-9);
  });

  it('gear interlock blocks D↔R and P above 1.5 km/h', () => {
    const s = createVehicleState({ x: 0, z: 0, heading: 0 }, 'D');
    s.v = 3 / 3.6;
    expect(requestShift(s, 'R').ok).toBe(false);
    expect(requestShift(s, 'P').ok).toBe(false);
    expect(s.gear).toBe('D');
    expect(requestShift(s, 'N').ok).toBe(true);
    s.gear = 'R';
    s.v = -2 / 3.6;
    expect(requestShift(s, 'D').ok).toBe(false);
    s.v = -1 / 3.6;
    expect(requestShift(s, 'D').ok).toBe(true);
    s.v = 1.2 / 3.6;
    expect(requestShift(s, 'P').ok).toBe(true);
    expect(s.gear).toBe('P');
  });
});
