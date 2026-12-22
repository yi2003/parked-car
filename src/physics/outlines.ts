// Top-down body outlines of the shipped car models, so collisions, parking
// sensors and the planner use the shape you actually see (rounded bumper
// corners) instead of a chamfered box that touched other cars "in the air".
//
// Measured from public/models/vehicles/<id>.glb: convex hull of the body shell
// between 0.12 m and 0.95 m (mirrors, number plates and exhaust tips left
// out), folded left/right symmetric and simplified to within 8 mm. Each list
// is the left half (+x) from the rear centre to the front centre, normalized:
// [x / half-width, (z − rear) / length]. Every outline fills exactly the
// spec's width × length box, so cars are never larger than before — only the
// corners lose the air.

import type { ModelId } from '../levels/vehicles';

type Half = readonly (readonly [number, number])[];

export const BODY_OUTLINES: Record<ModelId, Half> = {
  sedan: [[0, 0], [0.4096, 0.002], [0.7878, 0.0072], [0.8571, 0.0184], [0.9028, 0.0358], [0.927, 0.0543], [0.9848, 0.1363], [0.9988, 0.1793], [1, 0.2622], [0.9896, 0.8557], [0.9637, 0.8949], [0.9132, 0.9396], [0.8399, 0.9752], [0.7816, 0.9871], [0.73, 0.9929], [0.3795, 0.998], [0, 1]],
  suv: [[0, 0], [0.7281, 0.0054], [0.8466, 0.0074], [0.8797, 0.0136], [0.9278, 0.0369], [0.9875, 0.1105], [1, 0.2439], [0.9955, 0.8595], [0.9772, 0.8978], [0.9264, 0.9454], [0.8638, 0.9777], [0.7827, 0.9926], [0.4071, 0.998], [0, 1]],
  hatchback: [[0, 0], [0.7128, 0.006], [0.8288, 0.0082], [0.8681, 0.0153], [0.9292, 0.0435], [0.985, 0.1019], [1, 0.2286], [0.9975, 0.7414], [0.9826, 0.8605], [0.9425, 0.9063], [0.8919, 0.9404], [0.8361, 0.9661], [0.7771, 0.9813], [0.6968, 0.9918], [0.3623, 0.9978], [0, 1]],
  pickup: [[0, 0], [0.4623, 0.0016], [0.8971, 0.0073], [0.9295, 0.0178], [0.9486, 0.0358], [0.9931, 0.1321], [1, 0.181], [0.9986, 0.8564], [0.9882, 0.9016], [0.9515, 0.9448], [0.8946, 0.9781], [0.8599, 0.9875], [0.8126, 0.9941], [0.4226, 0.9984], [0, 1]],
  es200: [[0, 0], [0.4072, 0.0019], [0.7832, 0.007], [0.8529, 0.0182], [0.916, 0.0473], [0.983, 0.1229], [0.9982, 0.1591], [1, 0.2543], [0.9909, 0.8448], [0.9017, 0.9445], [0.8356, 0.9753], [0.7772, 0.9873], [0.7253, 0.993], [0.3772, 0.9981], [0, 1]],
  coupe: [[0, 0], [0.3922, 0.0021], [0.7542, 0.0078], [0.8407, 0.0233], [0.9, 0.0522], [0.9937, 0.1343], [1, 0.2955], [0.9989, 0.7187], [0.9752, 0.8833], [0.9464, 0.906], [0.8255, 0.9667], [0.7653, 0.9819], [0.714, 0.9893], [0.6837, 0.9922], [0.4785, 0.9962], [0, 1]],
};

/**
 * Full outline (counter-clockwise in x/z, like the chamfered box it replaces)
 * of model `id` stretched to half-width `hw` and `back` … `front` along z,
 * grown outward by `margin` (mitred, so it stays convex).
 */
export function outlinePolygon(id: ModelId, hw: number, back: number, front: number, margin = 0): { x: number; z: number }[] {
  const half = BODY_OUTLINES[id];
  const len = front - back;
  const left = half.map(([u, t]) => ({ x: u * hw, z: back + t * len }));
  // Left half runs rear → front on +x; the right half mirrors it front → rear.
  const right = left.slice(1, -1).reverse().map((p) => ({ x: -p.x, z: p.z }));
  const poly = [...left, ...right];
  if (margin === 0) return poly;
  const n = poly.length;
  const normal = (a: { x: number; z: number }, b: { x: number; z: number }) => {
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const l = Math.hypot(dx, dz) || 1;
    return { x: dz / l, z: -dx / l };
  };
  return poly.map((p, i) => {
    const n0 = normal(poly[(i - 1 + n) % n], p);
    const n1 = normal(p, poly[(i + 1) % n]);
    const k = margin / (1 + n0.x * n1.x + n0.z * n1.z);
    return { x: p.x + (n0.x + n1.x) * k, z: p.z + (n0.z + n1.z) * k };
  });
}
