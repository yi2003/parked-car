// See-through car for the driver's view: the frame is drawn once without the
// player's car, kept as a texture, and blended over the finished picture toward
// both sides of the driver. Doors, pillars and the far half of the dashboard turn
// to tinted glass, so the car parked alongside and the curb stay in sight; the
// gauges, the wheel and the road ahead are untouched. Working from two finished
// pictures avoids the sorting trouble of really transparent bodywork.

import * as THREE from 'three';

/**
 * Where the car fades: angles (rad) away from straight ahead, per side. The passenger
 * side starts earlier, because the dashboard there hides the car alongside.
 */
export const SEE_THROUGH = { right: [0.2, 0.55], left: [0.6, 0.95], strength: 0.68 } as const;

/** Share of the outside picture (0..1) in a direction `yaw` rad to the right (− = left) of the car's nose. */
export function seeThroughAt(yaw: number) {
  const [a, b] = yaw > 0 ? SEE_THROUGH.right : SEE_THROUGH.left;
  return SEE_THROUGH.strength * THREE.MathUtils.smoothstep(Math.abs(yaw), a, b);
}

export class SeeThrough {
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
    this.scene.add(this.quad);
  }

  /** Before the main render: draw and keep the picture without the player's car. */
  capture(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, car: THREE.Object3D) {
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
    renderer.render(scene, camera);
    for (const o of this.hidden) o.visible = true;
    this.hidden.length = 0;
    renderer.copyFramebufferToTexture(this.outside);
  }

  /** After the main render: blend the outside picture over the sides of the car. */
  blend(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera, car: THREE.Object3D) {
    const u = this.quad.material.uniforms;
    const m = new THREE.Matrix4().copy(car.matrixWorld).invert().multiply(camera.matrixWorld);
    (u.carFromView.value as THREE.Matrix3).setFromMatrix4(m);
    const t = Math.tan((camera.fov * Math.PI) / 360);
    (u.tanHalf.value as THREE.Vector2).set(t * camera.aspect, t);
    const auto = renderer.autoClear;
    renderer.autoClear = false;
    renderer.render(this.scene, camera);
    renderer.autoClear = auto;
  }

  dispose() {
    this.outside?.dispose();
    this.quad.geometry.dispose();
    this.quad.material.dispose();
  }
}
