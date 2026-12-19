// Procedural vehicle fallback: the same sculpted generator that produces the
// shipped .glb files (src/assets/carBuilder.ts), at a lighter tessellation so
// it builds instantly. It follows the exact node contract of
// docs/BLENDER_ASSET_GUIDE.md, so the rest of the app cannot tell it apart
// from an exported model.

import type * as THREE from 'three';
import type { CarSpec } from '../levels/vehicles';
import { buildCar } from './carBuilder';

export function buildProceduralCar(spec: CarSpec, color = spec.bodyColor): THREE.Group {
  const root = buildCar(spec, { color, detail: 'low' });
  root.name = `${spec.id}_procedural`;
  return root;
}
