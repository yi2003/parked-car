// Draws the ambient traffic (live or replay puppets) with pooled vehicle rigs
// built from the same .glb models as the player's car: per-car paint, a lit
// TAXI roof sign, a box body with a PARCELS band for the delivery van,
// Ackermann front wheels on curves, spinning wheels, brake lights and the
// double headlight flash. Bodies use the decimated `<id>.lod.glb` copies, which
// have no cabin contents (about a third of the full model's triangles).

import * as THREE from 'three';
import { disposeObject, makeRig, type VehicleRig } from '../assets/vehicleLoader';
import { ackermannAngles } from '../physics/ackermann';
import { MODEL_SPECS } from '../levels/vehicles';
import { TRAFFIC_STYLES, type TrafficCar, type TrafficStyleId } from '../game/traffic';
import { signAtlasTexture, signUv } from './textures';

interface Entry {
  rig: VehicleRig;
  style: TrafficStyleId;
  color: number;
}

export class TrafficRenderer {
  private live = new Map<number, Entry>();
  private pool: Entry[] = [];
  private extras: { dispose(): void }[] = [];
  private signMat: THREE.MeshStandardMaterial | null = null;

  constructor(
    private parent: THREE.Object3D,
    private headlights: () => number,
  ) {}

  private sign() {
    if (!this.signMat) {
      const t = signAtlasTexture();
      this.signMat = new THREE.MeshStandardMaterial({ map: t, emissiveMap: t, emissive: 0xffffff, emissiveIntensity: 0.8, roughness: 0.5 });
      this.extras.push(this.signMat);
    }
    return this.signMat;
  }

  private signPlane(text: 'TAXI' | 'PARCELS', w: number, h: number) {
    const [u0, v0, u1, v1] = signUv(text, w / h);
    const g = new THREE.PlaneGeometry(w, h);
    const uv = g.getAttribute('uv') as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, u0 + uv.getX(i) * (u1 - u0), v0 + uv.getY(i) * (v1 - v0));
    this.extras.push(g);
    return new THREE.Mesh(g, this.sign());
  }

  private build(style: TrafficStyleId, color: number): Entry {
    const st = TRAFFIC_STYLES[style];
    const spec = MODEL_SPECS[st.model];
    const rig = makeRig(spec, color, true);
    rig.root.getObjectByName('interior')?.removeFromParent();
    rig.root.name = `traffic-${style}`;
    // Add-ons live in their own group so disposing the rig never frees the shared sign atlas.
    const extra = new THREE.Group();
    extra.name = 'traffic-extras';
    rig.pivot.add(extra);
    if (st.roofSign) {
      // Lit two-sided TAXI sign on the roof, over the B-pillar.
      const sign = new THREE.Group();
      const geo = new THREE.BoxGeometry(0.66, 0.2, 0.22);
      const base = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0xf2c200, emissive: 0xf2c200, emissiveIntensity: 0.4, roughness: 0.5 }));
      this.extras.push(geo, base.material as THREE.Material);
      sign.add(base);
      for (const s of [-1, 1]) {
        const p = this.signPlane('TAXI', 0.6, 0.16);
        p.position.set(0, 0, s * 0.112);
        p.rotation.y = s === 1 ? 0 : Math.PI;
        sign.add(p);
      }
      sign.position.set(0, spec.height + 0.1 - spec.wheelRadius * 1.1, spec.bPillarZ - 0.15 - (spec.wheelbase + spec.frontOverhang - spec.rearOverhang) / 2);
      sign.rotation.y = Math.PI / 2;
      extra.add(sign);
    }
    if (st.cargoBox) {
      // Box body over the pickup bed: a small delivery van.
      const z0 = -spec.rearOverhang + 0.02;
      const z1 = spec.bPillarZ - 0.55;
      const w = spec.width - 0.02;
      const y0 = 0.62;
      const y1 = 2.32;
      const geo = new THREE.BoxGeometry(w, y1 - y0, z1 - z0);
      const mat = new THREE.MeshStandardMaterial({ color: 0xf4f4f0, roughness: 0.55 });
      this.extras.push(geo, mat);
      const boxM = new THREE.Mesh(geo, mat);
      boxM.castShadow = boxM.receiveShadow = true;
      const cy = (y0 + y1) / 2 - spec.wheelRadius * 1.1;
      const cz = (z0 + z1) / 2 - (spec.wheelbase + spec.frontOverhang - spec.rearOverhang) / 2;
      boxM.position.set(0, cy, cz);
      extra.add(boxM);
      for (const s of [-1, 1]) {
        const band = this.signPlane('PARCELS', (z1 - z0) * 0.86, 0.42);
        band.position.set((s * w) / 2 + s * 0.004, cy + 0.25, cz);
        band.rotation.y = (s * Math.PI) / 2;
        extra.add(band);
      }
      // Rear doors seam.
      const seam = new THREE.Mesh(new THREE.BoxGeometry(0.02, y1 - y0 - 0.1, 0.01), new THREE.MeshStandardMaterial({ color: 0x9aa0a6 }));
      this.extras.push(seam.geometry, seam.material as THREE.Material);
      seam.position.set(0, cy, cz - (z1 - z0) / 2 - 0.006);
      extra.add(seam);
    }
    return { rig, style, color };
  }

  private acquire(style: TrafficStyleId, color: number): Entry {
    const i = this.pool.findIndex((e) => e.style === style);
    let e: Entry;
    if (i >= 0) [e] = this.pool.splice(i, 1);
    else e = this.build(style, color);
    if (e.color !== color) {
      for (const m of e.rig.paint) m.color.setHex(color);
      e.color = color;
    }
    this.parent.add(e.rig.root);
    return e;
  }

  update(cars: readonly TrafficCar[], dt: number) {
    const seen = new Set<number>();
    const head = this.headlights();
    for (const c of cars) {
      seen.add(c.uid);
      let e = this.live.get(c.uid);
      if (!e) {
        e = this.acquire(c.style, c.color);
        this.live.set(c.uid, e);
      }
      const rig = e.rig;
      const spec = c.spec;
      const rear = c.rearAxle;
      rig.root.position.set(rear.x, 0, rear.z);
      rig.root.rotation.set(0, c.heading, 0);
      const a = ackermannAngles(c.steer, spec.wheelbase, spec.track);
      rig.steerFL.rotation.y = a.left;
      rig.steerFR.rotation.y = a.right;
      const spin = (c.v * dt) / spec.wheelRadius;
      for (const w of rig.wheels) w.rotation.x += spin;
      for (const m of rig.lights.brake) m.emissiveIntensity = c.brake ? 3.2 : 0.35;
      for (const m of rig.lights.head) m.emissiveIntensity = c.flash ? 7 : head;
    }
    for (const [uid, e] of this.live) {
      if (seen.has(uid)) continue;
      this.live.delete(uid);
      e.rig.root.removeFromParent();
      this.pool.push(e);
    }
  }

  dispose() {
    for (const e of [...this.live.values(), ...this.pool]) {
      e.rig.root.removeFromParent();
      e.rig.root.getObjectByName('traffic-extras')?.removeFromParent();
      disposeObject(e.rig.root);
    }
    this.live.clear();
    this.pool = [];
    for (const x of this.extras) x.dispose();
    this.extras = [];
    this.signMat = null;
  }
}
