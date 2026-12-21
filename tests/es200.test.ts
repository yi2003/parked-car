import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import draco3d from 'draco3dgltf';
import { aabbOf, footprintLocal, type Obstacle, type Vec2 } from '../src/physics/collision';
import { computePdc, pdcSensors, pdcZones } from '../src/physics/sensors';
import { VEHICLES, maxSteerRad } from '../src/levels/vehicles';

const es = VEHICLES.es200;
const pose = { x: 0, z: 0, heading: 0 };
const back = -es.rearOverhang;
const front = es.wheelbase + es.frontOverhang;

const box = (id: string, x0: number, x1: number, z0: number, z1: number): Obstacle => {
  const poly: Vec2[] = [
    { x: x0, z: z0 },
    { x: x1, z: z0 },
    { x: x1, z: z1 },
    { x: x0, z: z1 },
  ];
  return { id, kind: 'wall', label: id, poly, height: 1, cost: 0, aabb: aabbOf(poly) };
};
/** Tilted square post of half-size h centred at (x, z). */
const post = (x: number, z: number, h = 0.06, a = 0.6): Obstacle => {
  const poly = [0, 1, 2, 3].map((k) => ({ x: x + h * Math.SQRT2 * Math.cos(a + (k * Math.PI) / 2), z: z + h * Math.SQRT2 * Math.sin(a + (k * Math.PI) / 2) }));
  return { id: 'post', kind: 'bollard', label: 'post', poly, height: 1, cost: 0, aabb: aabbOf(poly) };
};
const min = (a: number[]) => Math.min(...a);

describe('Lexus ES 200', () => {
  it('has the real car’s dimensions and turning circle', () => {
    expect(es.length).toBeCloseTo(4.975, 3);
    expect(es.width).toBeCloseTo(1.865, 3);
    expect(es.wheelbase + es.frontOverhang + es.rearOverhang).toBeCloseTo(es.length, 6);
    // Minimum turning radius 5.8 m, measured at the outer front wheel centre.
    const R = es.wheelbase / Math.tan(maxSteerRad(es));
    expect(Math.hypot(R + es.track / 2, es.wheelbase)).toBeCloseTo(5.8, 1);
  });

  it('radar: a wall behind reads the true gap from the bumper, within the 1.5 m rear-centre range', () => {
    for (const g of [0.05, 0.3, 0.5, 1.0, 1.45]) {
      const d = computePdc(es, pose, [box('wall', -3, 3, back - g - 0.3, back - g)]);
      expect(min(d.slice(4)), `gap ${g}`).toBeCloseTo(g, 3);
      expect(d[5]).toBeCloseTo(g, 3); // centre sensors
      expect(d[6]).toBeCloseTo(g, 3);
      expect(min(d.slice(0, 4))).toBe(Infinity);
      // Corners only within their 0.6 m.
      if (g > 0.6) expect(d[4]).toBe(Infinity);
    }
    expect(min(computePdc(es, pose, [box('wall', -3, 3, back - 1.9, back - 1.6)]))).toBe(Infinity);
  });

  it('radar: front centre sees 1.0 m, corners 0.6 m', () => {
    expect(computePdc(es, pose, [box('wall', -3, 3, front + 0.9, front + 1.2)])[1]).toBeCloseTo(0.9, 3);
    expect(min(computePdc(es, pose, [box('wall', -3, 3, front + 1.1, front + 1.4)]))).toBe(Infinity);
    // A post off the front-left corner, 0.4 m from the bumper skin.
    const body = footprintLocal(es);
    const corner = body.reduce((b, p) => (p.x - p.z * 0 > 0 && p.z > front - 0.3 && Math.hypot(p.x, p.z - front) > Math.hypot(b.x, b.z - front) ? p : b), { x: 0, z: front });
    const dir = Math.SQRT1_2;
    const d = computePdc(es, pose, [post(corner.x + (0.4 + 0.085) * dir, corner.z + (0.4 + 0.085) * dir)]);
    expect(d[0]).toBeGreaterThan(0.3);
    expect(d[0]).toBeLessThan(0.45);
  });

  it('radar: no blind spot — a thin post anywhere along the rear bumper reads its real distance', () => {
    const zones = pdcZones(es);
    for (const zone of zones.slice(4)) {
      for (const { a, b, n } of zone.segs) {
        const m = { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 };
        for (const g of [0, 0.2, 0.45]) {
          const h = 0.03;
          // Square post whose nearest face is g from the bumper along the outward normal.
          const c = { x: m.x + n.x * (g + h), z: m.z + n.z * (g + h) };
          const d = computePdc(es, pose, [post(c.x, c.z, h, Math.atan2(n.z, n.x) + Math.PI / 4)]);
          // Its nearest point is a face centre or a corner: within 1 cm of the true gap.
          expect(min(d)).toBeLessThan(g + 0.012);
          expect(min(d)).toBeGreaterThan(g - 0.012);
        }
      }
    }
  });

  it('radar: cars alongside the doors are not bumper obstacles', () => {
    const hw = es.width / 2;
    const d = computePdc(es, pose, [box('car', hw + 0.3, hw + 2.1, 0.2, 2.6), box('car2', -hw - 2.1, -hw - 0.3, 0.2, 2.6)]);
    expect(min(d)).toBe(Infinity);
  });

  it('the sensors sit on the body outline, inside their own zones', () => {
    const zones = pdcZones(es);
    pdcSensors(es).forEach((s, i) => {
      const dz = Math.min(
        ...zones[i].segs.map(({ a, b }) => {
          const t = Math.max(0, Math.min(1, ((s.x - a.x) * (b.x - a.x) + (s.z - a.z) * (b.z - a.z)) / ((b.x - a.x) ** 2 + (b.z - a.z) ** 2)));
          return Math.hypot(a.x + (b.x - a.x) * t - s.x, a.z + (b.z - a.z) * t - s.z);
        }),
      );
      expect(dz, s.id).toBeLessThan(0.002);
    });
  });

  it('backup camera: centred in the boot-lid garnish above the plate, looking back and down', async () => {
    const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'draco3d.decoder': await draco3d.createDecoderModule() });
    const doc = await io.readBinary(readFileSync('public/models/vehicles/es200.glb'));
    const nodes = doc.getRoot().listNodes();
    const cam = nodes.find((n) => n.getName() === 'cam_backup')!;
    const m = cam.getWorldMatrix();
    const [x, y, z] = [m[12], m[13], m[14]];
    expect(Math.abs(x)).toBeLessThan(0.005);
    expect(z).toBeLessThan(back + 0.05); // at the tail
    expect(z).toBeGreaterThan(back - 0.04);
    expect(y).toBeGreaterThan(0.7); // on the boot lid, above the number plate
    expect(y).toBeLessThan(0.95);
    // View direction = local +Z: backward (−z) and pitched down ~34°.
    const fwd = [m[8], m[9], m[10]];
    expect(fwd[2]).toBeLessThan(-0.8);
    expect(Math.abs(fwd[0])).toBeLessThan(1e-3);
    expect(Math.asin(-fwd[1])).toBeCloseTo(0.6, 2);
  });
});
