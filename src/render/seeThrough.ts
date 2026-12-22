// See-through cabin for the driver's view: the frame is drawn once with only the
// front of the player's car (hood, fenders, lamps), kept as a texture, and blended
// over the finished picture toward both sides of the driver. Doors, pillars and the
// far half of the dashboard turn to tinted glass, so the car parked alongside, the
// curb and your own front corner stay in sight; the gauges, the wheel and the road
// ahead are untouched. A line round the body, with a pole on each front
// corner, shows exactly where the car ends. Working from two finished pictures avoids the sorting trouble of
// really transparent bodywork.

import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { outlinePolygon } from '../physics/outlines';
import { mirrorHousing } from '../assets/carBatches';
import type { VehicleSpec } from '../levels/vehicles';

/**
 * Where the car fades: angles (rad) away from straight ahead, per side. The passenger
 * side starts earlier, because the dashboard there hides the car alongside.
 */
export const SEE_THROUGH = { right: [0.2, 0.55], left: [0.6, 0.95], strength: 0.45 } as const;

/** Share of the outside picture (0..1) in a direction `yaw` rad to the right (− = left) of the car's nose. */
export function seeThroughAt(yaw: number) {
  const [a, b] = yaw > 0 ? SEE_THROUGH.right : SEE_THROUGH.left;
  return SEE_THROUGH.strength * THREE.MathUtils.smoothstep(Math.abs(yaw), a, b);
}

/**
 * The edge drawn round the body (m, opacities): a line at hood height (`y`, share of the
 * car's height, so tall cars get a taller one), a faint wall from
 * there to the ground, and a pole standing on each front corner, as some real cars have.
 */
const EDGE = { y: 0.52, width: 0.03, color: 0x5fe3ff, line: 0.9, wall: [0.15, 0.03], pole: { height: 0.25, width: 0.022 }, nose: 0.45 } as const;

/**
 * Lining up with the parked car's mirror (m, rad): how far it is looked for, how close counts
 * as level, and how far the view may turn to keep it on screen.
 */
export const MIRROR_AIM = { gap: 3.2, reach: 4, level: 0.12, look: 1.5, margin: 0.1, maxLook: 0.4, off: 0xffb020, on: 0x3ddc6e } as const;

/** The parked car's mirror beside you, in your car's space. */
export interface MirrorAim {
  own: THREE.Vector3;
  pos: THREE.Vector3;
  heading: number;
  /** How far it is ahead of your own mirror (m, − = behind). */
  ahead: number;
  level: boolean;
}

/** The nearest mirror (all in your car's space) to the right of your own, on a car standing parallel to yours. */
export function pickMirror(own: THREE.Vector3, mirrors: { pos: THREE.Vector3; heading: number }[]): MirrorAim | null {
  let best: MirrorAim | null = null;
  let near = Infinity;
  for (const { pos, heading } of mirrors) {
    const gap = own.x - pos.x;
    const ahead = pos.z - own.z;
    if (gap < 0 || gap > MIRROR_AIM.gap || Math.abs(ahead) > MIRROR_AIM.reach || Math.abs(Math.cos(heading)) < 0.9) continue;
    const d = Math.hypot(gap, ahead);
    if (d < near) {
      near = d;
      best = { own, pos, heading, ahead, level: Math.abs(ahead) < MIRROR_AIM.level };
    }
  }
  return best;
}

/** Parts that would only clutter the view under the hood. */
const NOT_FRONT = /^(interior|cockpit|wheel_|steer_|brakes_)/;

interface CarParts {
  /** Copies of the exterior, cut off behind the base of the windshield. */
  front: THREE.Mesh[];
  /** That cut, in car space and in the world. */
  cut: THREE.Plane;
  cutWorld: THREE.Plane;
  edge: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  mirror: THREE.Group;
}

export class SeeThrough {
  private car: THREE.Object3D | null = null;
  private parts: CarParts | null = null;
  private aim = this.makeAim();
  private outside: THREE.FramebufferTexture | null = null;
  private size = new THREE.Vector2();
  private scene = new THREE.Scene();
  private quad: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private hidden: THREE.Object3D[] = [];

  constructor() {
    const v2 = (p: readonly [number, number]) => new THREE.Vector2(p[0], p[1]);
    const material = new THREE.ShaderMaterial({
      uniforms: {
        outside: { value: null },
        carFromView: { value: new THREE.Matrix3() },
        tanHalf: { value: new THREE.Vector2() },
        right: { value: v2(SEE_THROUGH.right) },
        left: { value: v2(SEE_THROUGH.left) },
        strength: { value: SEE_THROUGH.strength },
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }`,
      // Both pictures are already tone-mapped screen colors: no further conversion here.
      fragmentShader: `
        uniform sampler2D outside;
        uniform mat3 carFromView;
        uniform vec2 tanHalf, right, left;
        uniform float strength;
        varying vec2 vUv;
        void main() {
          vec3 d = carFromView * vec3((vUv * 2.0 - 1.0) * tanHalf, -1.0);
          float yaw = atan(-d.x, d.z); // the car's left is +x
          vec2 edge = yaw > 0.0 ? right : left;
          gl_FragColor = vec4(texture2D(outside, vUv).rgb, strength * smoothstep(edge.x, edge.y, abs(yaw)));
        }`,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad, this.aim.group);
  }

  /** The hood and the edge line for this car (made once per model). */
  private partsOf(car: THREE.Object3D, spec: VehicleSpec): CarParts {
    if (this.parts && this.car === car) return this.parts;
    this.disposeParts();
    car.updateMatrixWorld(true);
    const toCar = car.matrixWorld.clone().invert();
    const reach = (m: THREE.Mesh) => {
      if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
      return m.geometry.boundingBox!.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(toCar, m.matrixWorld)).max.z;
    };
    const exterior: THREE.Mesh[] = [];
    let cowl = spec.wheelbase * 0.75;
    const walk = (o: THREE.Object3D) => {
      if (NOT_FRONT.test(o.name)) return;
      const m = o as THREE.Mesh;
      if (m.isMesh && !Array.isArray(m.material)) {
        if (m.material.name === 'glass_front') cowl = reach(m);
        else if (!/^(well|under|interior|headliner|glass|trim)/.test(m.material.name)) exterior.push(m);
      }
      o.children.forEach(walk);
    };
    walk(car);
    const cut = new THREE.Plane(new THREE.Vector3(0, 0, 1), -cowl);
    const cutWorld = cut.clone();
    const front = exterior
      .filter((m) => reach(m) > cowl && !(m.parent as THREE.Mesh).isMesh)
      .map((m) => {
        const material = (m.material as THREE.Material).clone();
        material.clippingPlanes = [cutWorld];
        const copy = new THREE.Mesh(m.geometry, material);
        copy.receiveShadow = m.receiveShadow;
        copy.visible = false;
        // Beside the original, not under it: hiding a mesh hides its children too.
        copy.applyMatrix4(m.matrix);
        m.parent!.add(copy);
        return copy;
      });
    this.car = car;
    return (this.parts = { front, cut, cutWorld, edge: this.edgeLine(spec), mirror: this.mirrorOutline(car) });
  }

  /** The edge round the body. Its sides fade out where the cabin is solid; the nose and the poles, seen over the dash, never do. */
  private edgeLine(spec: VehicleSpec) {
    const back = -spec.rearOverhang;
    const ring = (margin: number) => outlinePolygon(spec.id, spec.width / 2, back, back + spec.length, margin);
    const inner = ring(0);
    const outer = ring(EDGE.width);
    const front = back + spec.length;
    const pos: number[] = [];
    const look: number[] = []; // opacity, 1 = never fades
    const quad = (c: [number, number, number][], alpha: number[], keep: number[]) => {
      for (const k of [0, 1, 2, 0, 2, 3]) {
        pos.push(...c[k]);
        look.push(alpha[k], keep[k]);
      }
    };
    const { line: a, wall, pole } = EDGE;
    const y = EDGE.y * spec.height;
    const top = y + pole.height;
    const isNose = (z: number) => (z > front - EDGE.nose ? 1 : 0);
    for (let i = 0; i < inner.length; i++) {
      const j = (i + 1) % inner.length;
      const [p, q, P, Q] = [inner[i], inner[j], outer[i], outer[j]];
      const [kp, kq] = [isNose(p.z), isNose(q.z)];
      quad([[p.x, y, p.z], [P.x, y, P.z], [Q.x, y, Q.z], [q.x, y, q.z]], [a, a, a, a], [kp, kp, kq, kq]);
      quad([[p.x, y, p.z], [p.x, 0.02, p.z], [q.x, 0.02, q.z], [q.x, y, q.z]], [wall[0], wall[1], wall[1], wall[0]], [0, 0, 0, 0]);
    }
    for (const side of [1, -1]) {
      const c = inner.reduce((m, p) => (side * p.x + p.z > side * m.x + m.z ? p : m));
      const h = pole.width / 2;
      quad([[c.x - h, y, c.z], [c.x + h, y, c.z], [c.x + h, top, c.z], [c.x - h, top, c.z]], [1, 1, 1, 1], [1, 1, 1, 1]);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('look', new THREE.Float32BufferAttribute(look, 2));
    const u = this.quad.material.uniforms;
    const material = new THREE.ShaderMaterial({
      uniforms: { eye: { value: new THREE.Vector3() }, right: u.right, left: u.left, color: { value: new THREE.Color(EDGE.color).convertLinearToSRGB() } },
      vertexShader: `
        attribute vec2 look;
        varying vec2 vLook;
        varying vec3 vPos;
        void main() {
          vPos = position;
          vLook = look;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: `
        uniform vec3 eye, color;
        uniform vec2 right, left;
        varying vec2 vLook;
        varying vec3 vPos;
        void main() {
          vec3 d = vPos - eye;
          float yaw = atan(-d.x, d.z);
          vec2 edge = yaw > 0.0 ? right : left;
          gl_FragColor = vec4(color, vLook.x * max(vLook.y, smoothstep(edge.x, edge.y, abs(yaw))));
        }`,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      side: THREE.DoubleSide,
    });
    const line = new THREE.Mesh(geo, material);
    line.frustumCulled = false;
    line.matrixAutoUpdate = false;
    line.renderOrder = 3; // over the blended picture and the cleared mirror
    this.scene.add(line);
    return line;
  }

  /**
   * The right mirror housing sits right over the car beside you, so only its outline is kept:
   * the housing's shape a little enlarged in the edge colour, then the outside picture over it.
   */
  private mirrorOutline(car: THREE.Object3D) {
    const group = new THREE.Group();
    group.matrixAutoUpdate = false;
    const anchor = car.getObjectByName('cam_mirror_R');
    if (!anchor) return group;
    const at = mirrorHousing(car.worldToLocal(anchor.getWorldPosition(new THREE.Vector3())));
    // Sizes as in carBuilder.ts.
    const housing = new RoundedBoxGeometry(0.15, 0.11, 0.19, 3, 0.045).rotateY(-0.12).translate(at.x, at.y, at.z);
    const stalk = new RoundedBoxGeometry(0.1, 0.045, 0.08, 2, 0.01).translate(at.x + 0.07, at.y - 0.03, at.z + 0.02);
    const vertexShader = `
      uniform float grow;
      void main() {
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position + normal * grow, 1.0);
      }`;
    const flags = { vertexShader, transparent: true, depthTest: false, depthWrite: false, toneMapped: false };
    const rim = new THREE.ShaderMaterial({
      ...flags,
      uniforms: { grow: { value: 0.01 }, color: { value: new THREE.Color(EDGE.color).convertLinearToSRGB() } },
      fragmentShader: 'uniform vec3 color; void main() { gl_FragColor = vec4(color, 1.0); }',
    });
    const clear = new THREE.ShaderMaterial({
      ...flags,
      uniforms: { grow: { value: 0.004 }, outside: this.quad.material.uniforms.outside },
      fragmentShader: `
        uniform sampler2D outside;
        void main() {
          gl_FragColor = vec4(texelFetch(outside, ivec2(gl_FragCoord.xy), 0).rgb, 1.0);
        }`,
    });
    [rim, clear].forEach((material, i) => {
      for (const geo of [housing, stalk]) {
        const m = new THREE.Mesh(geo, material);
        m.frustumCulled = false;
        m.renderOrder = 1 + i; // both rims first, so the two shapes share one outline
        group.add(m);
      }
    });
    this.scene.add(group);
    return group;
  }

  /** The parked car's mirror, filled in, and a bar straight out from yours: level when the bar meets it. */
  private makeAim() {
    const color = { value: new THREE.Color() };
    const make = (geo: THREE.BufferGeometry, opacity: number) => {
      const m = new THREE.Mesh(
        geo,
        new THREE.ShaderMaterial({
          uniforms: { color, opacity: { value: opacity } },
          vertexShader: 'void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
          fragmentShader: 'uniform vec3 color; uniform float opacity; void main() { gl_FragColor = vec4(color, opacity); }',
          transparent: true,
          depthTest: false,
          depthWrite: false,
          toneMapped: false,
        }),
      );
      m.frustumCulled = false;
      m.renderOrder = 4;
      return m;
    };
    const mark = make(new RoundedBoxGeometry(0.17, 0.13, 0.21, 3, 0.05), 0.6);
    const bar = make(new THREE.BoxGeometry(1, 0.016, 0.016), 0.95);
    const group = new THREE.Group();
    group.matrixAutoUpdate = false;
    group.add(mark, bar);
    return { group, mark, bar, color: color.value };
  }

  private placeAim(car: THREE.Object3D, aim: MirrorAim | null) {
    const { group, mark, bar, color } = this.aim;
    group.visible = !!aim;
    if (!aim) return;
    group.matrix.copy(car.matrixWorld);
    group.matrixWorldNeedsUpdate = true;
    color.set(aim.level ? MIRROR_AIM.on : MIRROR_AIM.off).convertLinearToSRGB();
    mark.position.copy(aim.pos);
    mark.rotation.y = aim.heading;
    const from = aim.own.clone().setX(aim.own.x - 0.085);
    const to = aim.pos.clone().setZ(aim.own.z);
    bar.position.lerpVectors(from, to, 0.5);
    bar.rotation.z = Math.atan2(from.y - to.y, from.x - to.x);
    bar.scale.x = Math.max(0.01, from.distanceTo(to));
  }

  private disposeParts() {
    if (!this.parts) return;
    for (const m of this.parts.front) {
      m.removeFromParent();
      (m.material as THREE.Material).dispose();
    }
    this.scene.remove(this.parts.edge, this.parts.mirror);
    for (const m of this.parts.mirror.children as THREE.Mesh[]) {
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    }
    this.parts.edge.geometry.dispose();
    this.parts.edge.material.dispose();
    this.parts = this.car = null;
  }

  /** Before the main render: draw and keep the picture with only the front of the player's car. */
  capture(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, car: THREE.Object3D, spec: VehicleSpec) {
    const { front, cut, cutWorld } = this.partsOf(car, spec);
    car.updateMatrixWorld();
    cutWorld.copy(cut).applyMatrix4(car.matrixWorld);
    renderer.localClippingEnabled = true;
    renderer.getDrawingBufferSize(this.size);
    const { x: w, y: h } = this.size;
    if (!this.outside || this.outside.image.width !== w || this.outside.image.height !== h) {
      this.outside?.dispose();
      this.outside = new THREE.FramebufferTexture(w, h);
      this.quad.material.uniforms.outside.value = this.outside;
    }
    // Meshes only: hiding the headlight with them would make three.js recompile every material.
    car.traverseVisible((o) => {
      if ((o as THREE.Mesh).isMesh) this.hidden.push(o);
    });
    for (const o of this.hidden) o.visible = false;
    for (const o of front) o.visible = true;
    // Leave the shadows to the main render: made now, they would lack the player's car.
    const { needsUpdate } = renderer.shadowMap;
    renderer.shadowMap.needsUpdate = false;
    renderer.render(scene, camera);
    renderer.shadowMap.needsUpdate = needsUpdate;
    for (const o of front) o.visible = false;
    for (const o of this.hidden) o.visible = true;
    this.hidden.length = 0;
    renderer.copyFramebufferToTexture(this.outside);
  }

  /** After the main render: blend the outside picture over the sides of the car, then draw its edge and mirror outline. */
  blend(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera, car: THREE.Object3D, aim: MirrorAim | null) {
    this.placeAim(car, aim);
    const u = this.quad.material.uniforms;
    const m = new THREE.Matrix4().copy(car.matrixWorld).invert().multiply(camera.matrixWorld);
    (u.carFromView.value as THREE.Matrix3).setFromMatrix4(m);
    if (this.parts) {
      const { edge, mirror } = this.parts;
      for (const o of [edge, mirror]) {
        o.matrix.copy(car.matrixWorld);
        o.matrixWorldNeedsUpdate = true;
      }
      (edge.material.uniforms.eye.value as THREE.Vector3).setFromMatrixPosition(m);
    }
    const t = Math.tan((camera.fov * Math.PI) / 360);
    (u.tanHalf.value as THREE.Vector2).set(t * camera.aspect, t);
    const auto = renderer.autoClear;
    renderer.autoClear = false;
    renderer.render(this.scene, camera);
    renderer.autoClear = auto;
  }

  dispose() {
    this.disposeParts();
    for (const m of [this.aim.mark, this.aim.bar]) {
      m.geometry.dispose();
      m.material.dispose();
    }
    this.outside?.dispose();
    this.quad.geometry.dispose();
    this.quad.material.dispose();
  }
}
