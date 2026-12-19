// Ground-projected overlays: 4-wheel Ackermann path ribbons, front-overhang
// sweep + rear cut-in zones, rear-axle / B-pillar / mirror sightlines, target
// space highlight, backup-camera guidelines, demo path preview, and the 3D
// red contact markers + spark bursts.

import * as THREE from 'three';
import { integratePose, localToWorld, type Pose, type VehicleState } from '../physics/ackermann';
import type { Vec2 } from '../physics/collision';
import type { ParkingTarget } from '../levels/scenarios';
import type { VehicleSpec } from '../levels/vehicles';
import { LAYER_BACKUP, LAYER_OVERLAY } from './environment';
import { labelTexture, sparkTexture } from './textures';
import type { ContactMarker } from '../game/simulation';
import { targetCorners } from '../game/grading';

const Y = 0.012;

class Ribbon {
  readonly mesh: THREE.Mesh;
  private pos: Float32Array;
  constructor(private max: number, color: number, opacity: number, layer: number) {
    const g = new THREE.BufferGeometry();
    this.pos = new Float32Array(max * 2 * 3);
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    const idx: number[] = [];
    for (let i = 0; i < max - 1; i++) {
      const a = i * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    g.setIndex(idx);
    this.mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color, transparent: true, opacity, side: THREE.DoubleSide, depthWrite: false }));
    this.mesh.frustumCulled = false;
    this.mesh.layers.set(layer);
    this.mesh.renderOrder = 5;
  }
  /** Strip along a polyline with constant width. */
  line(pts: Vec2[], width: number, y = Y) {
    const n = Math.min(pts.length, this.max);
    for (let i = 0; i < n; i++) {
      const a = pts[Math.max(0, i - 1)];
      const b = pts[Math.min(n - 1, i + 1)];
      let nx = -(b.z - a.z);
      let nz = b.x - a.x;
      const l = Math.hypot(nx, nz) || 1;
      nx = (nx / l) * (width / 2);
      nz = (nz / l) * (width / 2);
      this.pos.set([pts[i].x + nx, y, pts[i].z + nz, pts[i].x - nx, y, pts[i].z - nz], i * 6);
    }
    this.finish(n);
  }
  /** Filled band between two polylines of equal length. */
  band(a: Vec2[], b: Vec2[], y = Y) {
    const n = Math.min(a.length, b.length, this.max);
    for (let i = 0; i < n; i++) this.pos.set([a[i].x, y, a[i].z, b[i].x, y, b[i].z], i * 6);
    this.finish(n);
  }
  private finish(n: number) {
    const g = this.mesh.geometry;
    (g.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    g.setDrawRange(0, Math.max(0, (n - 1) * 6));
    g.computeBoundingSphere();
  }
  dispose() {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}

interface Spark {
  p: THREE.Vector3;
  v: THREE.Vector3;
  life: number;
}

export class Overlays {
  readonly group = new THREE.Group();
  private wheelPaths: Ribbon[];
  private sweepOuter: Ribbon;
  private cutIn: Ribbon;
  private sightlines = new THREE.Group();
  private backup: Ribbon[];
  private backupBars: Ribbon[];
  private target = new THREE.Group();
  private targetFill: THREE.Mesh;
  private demoLine: THREE.Line | null = null;
  private markerGroup = new THREE.Group();
  private markerPool: THREE.Group[] = [];
  private sparks: Spark[] = [];
  private sparkPoints: THREE.Points;
  private sparkGeo: THREE.BufferGeometry;
  learnVisible = true;
  private disposables: { dispose(): void }[] = [];

  constructor(private spec: VehicleSpec, targetDef: ParkingTarget, showTarget: boolean) {
    this.group.name = 'overlays';
    const colors = [0x3ea6ff, 0x3ea6ff, 0xffa53e, 0xffa53e];
    this.wheelPaths = colors.map((c) => new Ribbon(64, c, 0.85, LAYER_OVERLAY));
    this.sweepOuter = new Ribbon(64, 0xff3b30, 0.28, LAYER_OVERLAY);
    this.cutIn = new Ribbon(64, 0xffd60a, 0.24, LAYER_OVERLAY);
    for (const r of [...this.wheelPaths, this.sweepOuter, this.cutIn]) this.group.add(r.mesh);

    // Sightlines (car-relative, rebuilt per vehicle).
    const lines: [number, string, number][] = [
      [0, 'rear axle', 0x00e5ff],
      [spec.bPillarZ, 'B-pillar', 0xb388ff],
      [spec.mirrorZ, 'mirror', 0x69f0ae],
    ];
    for (const [z, label, color] of lines) {
      const geo = new THREE.PlaneGeometry(12, 0.05);
      geo.rotateX(-Math.PI / 2);
      const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.75, depthWrite: false });
      const m = new THREE.Mesh(geo, mat);
      m.position.set(0, Y + 0.002, z);
      m.layers.set(LAYER_OVERLAY);
      this.sightlines.add(m);
      const spriteMat = new THREE.SpriteMaterial({ map: labelTexture(label, `#${new THREE.Color(color).getHexString()}`), depthTest: false, transparent: true });
      for (const sx of [1, -1]) {
        const sp = new THREE.Sprite(spriteMat);
        sp.scale.set(1.4, 0.35, 1);
        sp.position.set(sx * 4.6, 0.25, z);
        sp.layers.set(LAYER_OVERLAY);
        this.sightlines.add(sp);
      }
      this.disposables.push(geo, mat, spriteMat);
    }
    this.group.add(this.sightlines);

    // Backup camera guidelines (visible only to the backup camera).
    this.backup = [0xff3b30, 0xffd60a, 0x34c759, 0xff3b30, 0xffd60a, 0x34c759].map((c) => new Ribbon(24, c, 0.95, LAYER_BACKUP));
    this.backupBars = [0xff3b30, 0xffd60a, 0x34c759].map((c) => new Ribbon(2, c, 0.95, LAYER_BACKUP));
    for (const r of [...this.backup, ...this.backupBars]) this.group.add(r.mesh);

    // Target space.
    const corners = targetCorners(targetDef);
    const shape = new THREE.Shape(corners.map((c) => new THREE.Vector2(c.x, -c.z)));
    const fillGeo = new THREE.ShapeGeometry(shape);
    fillGeo.rotateX(-Math.PI / 2);
    const fillMat = new THREE.MeshBasicMaterial({ color: 0x34c759, transparent: true, opacity: 0.14, depthWrite: false });
    this.targetFill = new THREE.Mesh(fillGeo, fillMat);
    this.targetFill.position.y = 0.006;
    this.target.add(this.targetFill);
    const outline = new Ribbon(5, 0x34c759, 0.9, 0);
    outline.line([...corners, corners[0]], 0.07, 0.009);
    this.target.add(outline.mesh);
    this.target.visible = showTarget;
    this.disposables.push(fillGeo, fillMat, outline);
    this.group.add(this.target);

    this.group.add(this.markerGroup);
    this.sparkGeo = new THREE.BufferGeometry();
    this.sparkGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(240 * 3), 3).setUsage(THREE.DynamicDrawUsage));
    const sparkMat = new THREE.PointsMaterial({ size: 0.09, map: sparkTexture(), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, color: 0xffffff });
    this.sparkPoints = new THREE.Points(this.sparkGeo, sparkMat);
    this.sparkPoints.frustumCulled = false;
    this.group.add(this.sparkPoints);
    this.disposables.push(this.sparkGeo, sparkMat);
  }

  setLearnVisible(v: boolean) {
    this.learnVisible = v;
    for (const r of [...this.wheelPaths, this.sweepOuter, this.cutIn]) r.mesh.visible = v;
    this.sightlines.visible = v;
    if (this.demoLine) this.demoLine.visible = v;
  }

  setDemoPath(points: Vec2[] | null) {
    if (this.demoLine) {
      this.group.remove(this.demoLine);
      this.demoLine.geometry.dispose();
      (this.demoLine.material as THREE.Material).dispose();
      this.demoLine = null;
    }
    if (!points || points.length < 2) return;
    const geo = new THREE.BufferGeometry().setFromPoints(points.map((p) => new THREE.Vector3(p.x, 0.02, p.z)));
    const mat = new THREE.LineDashedMaterial({ color: 0xffffff, dashSize: 0.25, gapSize: 0.18, transparent: true, opacity: 0.8 });
    this.demoLine = new THREE.Line(geo, mat);
    this.demoLine.computeLineDistances();
    this.demoLine.layers.set(LAYER_OVERLAY);
    this.demoLine.visible = this.learnVisible;
    this.group.add(this.demoLine);
  }

  update(s: VehicleState, delta: number, markers: ContactMarker[], time: number, dt: number, backupActive: boolean) {
    const spec = this.spec;
    const dir = s.gear === 'R' ? -1 : s.gear === 'D' ? 1 : s.v < -0.05 ? -1 : 1;
    if (this.learnVisible) {
      const L = spec.wheelbase;
      const t = spec.track / 2;
      const hw = spec.width / 2;
      const front = L + spec.frontOverhang;
      const n = 48;
      const len = 7;
      const poses: Pose[] = [];
      for (let i = 0; i < n; i++) poses.push(integratePose(s, (dir * len * i) / (n - 1), delta, L));
      const hubs = [
        [t, L],
        [-t, L],
        [t, 0],
        [-t, 0],
      ];
      hubs.forEach(([x, z], k) => this.wheelPaths[k].line(poses.map((p) => localToWorld(p, x, z)), 0.07));
      const turning = Math.abs(delta) > 0.03;
      this.sweepOuter.mesh.visible = this.cutIn.mesh.visible = turning;
      if (turning) {
        const outerSide = delta > 0 ? -1 : 1; // left turn → right side is outside
        const nose = dir > 0 ? front : -spec.rearOverhang;
        const axle = dir > 0 ? L : 0;
        this.sweepOuter.band(
          poses.map((p) => localToWorld(p, outerSide * hw, nose)),
          poses.map((p) => localToWorld(p, outerSide * t, axle)),
        );
        this.cutIn.band(
          poses.map((p) => localToWorld(p, -outerSide * t, 0)),
          poses.map((p) => localToWorld(p, -outerSide * t, L)),
        );
      }
      this.sightlines.position.set(s.x, 0, s.z);
      this.sightlines.rotation.y = s.heading;
    }

    // Backup guides: curved by the current steering, 0.5 / 1.0 / 2.0 m from the bumper.
    for (const r of [...this.backup, ...this.backupBars]) r.mesh.visible = backupActive;
    if (backupActive) {
      const rear = -spec.rearOverhang;
      const hw = spec.width / 2 - 0.05;
      const stops = [0, 0.5, 1.0, 2.0];
      const at = (d: number, side: number) => localToWorld(integratePose(s, -d, delta, spec.wheelbase), side * hw, rear);
      for (let seg = 0; seg < 3; seg++) {
        for (const [k, side] of [
          [0, 1],
          [1, -1],
        ] as const) {
          const pts: Vec2[] = [];
          for (let i = 0; i <= 10; i++) pts.push(at(stops[seg] + ((stops[seg + 1] - stops[seg]) * i) / 10, side));
          this.backup[k * 3 + seg].line(pts, 0.06, 0.015);
        }
        this.backupBars[seg].line([at(stops[seg + 1], 1), at(stops[seg + 1], -1)], 0.06, 0.015);
      }
    }

    // Target pulse.
    (this.targetFill.material as THREE.MeshBasicMaterial).opacity = 0.1 + 0.07 * (0.5 + 0.5 * Math.sin(time * 3));

    // Contact markers.
    while (this.markerPool.length < markers.length) {
      const g = new THREE.Group();
      const sphere = new THREE.Mesh(new THREE.SphereGeometry(0.07, 14, 10), new THREE.MeshBasicMaterial({ color: 0xff2020 }));
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.16, 0.22, 28), new THREE.MeshBasicMaterial({ color: 0xff2020, transparent: true, opacity: 0.8, side: THREE.DoubleSide, depthWrite: false }));
      ring.rotation.x = -Math.PI / 2;
      ring.name = 'ring';
      const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 1, 6), new THREE.MeshBasicMaterial({ color: 0xff2020 }));
      stem.name = 'stem';
      g.add(sphere, ring, stem);
      this.markerPool.push(g);
      this.markerGroup.add(g);
    }
    this.markerPool.forEach((g, i) => {
      const m = markers[i];
      g.visible = !!m;
      if (!m) return;
      g.position.set(m.point.x, m.height, m.point.z);
      const age = time - m.t;
      const ring = g.getObjectByName('ring')!;
      ring.position.y = -m.height + 0.02;
      const pulse = 1 + 0.5 * ((age * 1.5) % 1);
      ring.scale.setScalar(pulse);
      const stem = g.getObjectByName('stem')!;
      stem.scale.y = m.height;
      stem.position.y = -m.height / 2;
    });

    // Sparks.
    const pos = this.sparkGeo.attributes.position as THREE.BufferAttribute;
    let k = 0;
    this.sparks = this.sparks.filter((p) => (p.life -= dt) > 0);
    for (const p of this.sparks) {
      p.v.y -= 9.8 * dt;
      p.p.addScaledVector(p.v, dt);
      if (p.p.y < 0.01) {
        p.p.y = 0.01;
        p.v.y *= -0.3;
        p.v.x *= 0.6;
        p.v.z *= 0.6;
      }
      if (k < 240) pos.setXYZ(k++, p.p.x, p.p.y, p.p.z);
    }
    this.sparkGeo.setDrawRange(0, k);
    pos.needsUpdate = true;
  }

  burst(point: Vec2, height: number, normal: Vec2, strength: number) {
    const n = Math.min(80, Math.round(20 + strength * 12));
    for (let i = 0; i < n; i++) {
      const v = new THREE.Vector3(normal.x * 1.5 + (Math.random() - 0.5) * 3, 1 + Math.random() * 2.5, normal.z * 1.5 + (Math.random() - 0.5) * 3);
      this.sparks.push({ p: new THREE.Vector3(point.x, height, point.z), v, life: 0.35 + Math.random() * 0.5 });
    }
  }

  dispose() {
    for (const r of [...this.wheelPaths, this.sweepOuter, this.cutIn, ...this.backup, ...this.backupBars]) r.dispose();
    for (const d of this.disposables) d.dispose();
    this.setDemoPath(null);
    this.markerPool.forEach((g) =>
      g.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh) {
          m.geometry.dispose();
          (m.material as THREE.Material).dispose();
        }
      }),
    );
  }
}
