// Trajectory ribbon for replay review: a flat strip along the rear-axle path
// (cyan driving forward, orange reversing) with red dots where contacts
// happened. One mesh, one draw call, on the overlay layer so mirrors and the
// backup camera never show it.

import * as THREE from 'three';
import { LAYER_OVERLAY } from '../render/environment';
import type { Vec2 } from '../physics/collision';

const FORWARD = new THREE.Color(0x3fd0ff);
const REVERSE = new THREE.Color(0xff9a3c);
const HIT = new THREE.Color(0xff3b30);

export function buildTrail(path: { x: number; z: number; heading: number; reverse: boolean }[], hits: Vec2[], width = 0.14): THREE.Mesh | null {
  if (path.length < 2) return null;
  const pos: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];
  const y = 0.028;
  path.forEach((p, i) => {
    // Rear-axle motion is always along the heading, so the normal comes straight from it.
    const nx = Math.cos(p.heading) * (width / 2);
    const nz = -Math.sin(p.heading) * (width / 2);
    pos.push(p.x + nx, y, p.z + nz, p.x - nx, y, p.z - nz);
    const c = p.reverse ? REVERSE : FORWARD;
    col.push(c.r, c.g, c.b, c.r, c.g, c.b);
    if (i > 0) {
      const a = (i - 1) * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  });
  // Contact dots: small 12-sided discs.
  for (const h of hits) {
    const base = pos.length / 3;
    pos.push(h.x, y + 0.002, h.z);
    col.push(HIT.r, HIT.g, HIT.b);
    for (let k = 0; k < 12; k++) {
      const a = (k / 12) * Math.PI * 2;
      pos.push(h.x + Math.cos(a) * 0.16, y + 0.002, h.z + Math.sin(a) * 0.16);
      col.push(HIT.r, HIT.g, HIT.b);
      idx.push(base, base + 1 + k, base + 1 + ((k + 1) % 12));
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setIndex(idx);
  const mat = new THREE.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -6,
    toneMapped: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'replay-trail';
  mesh.renderOrder = 2;
  mesh.layers.set(LAYER_OVERLAY);
  return mesh;
}

export function disposeTrail(mesh: THREE.Mesh) {
  mesh.removeFromParent();
  mesh.geometry.dispose();
  (mesh.material as THREE.Material).dispose();
}
