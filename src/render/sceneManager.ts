// Three.js scene owner: renderer, lighting + image-based reflections per
// scenario mood, procedural environment, player vehicle rig (.glb, with a
// procedural fallback hot-swapped when the file arrives), ambient traffic,
// Learn overlays and the camera rig. Everything is disposed on level reset.

import * as THREE from 'three';
import type { BuiltScenario, Lighting } from '../levels/scenarios';
import type { VehicleSpec } from '../levels/vehicles';
import { applyVehicleState, disposeObject, loadVehicle, type VehicleRig } from '../assets/vehicleLoader';
import { Cockpit } from './cockpit/cockpit';
import type { Vec2 } from '../physics/collision';
import { TrafficRenderer } from './trafficRenderer';
import type { Simulation } from '../game/simulation';
import { buildEnvironment, contactShadows, type Environment } from './environment';
import { disposeEnvironmentMaps, environmentMap } from './envMap';
import { loadSky } from './photoTextures';
import { Overlays } from './overlays';
import { CameraRig, type CameraMode } from './cameraRig';

interface Mood {
  sky: number;
  fog: [number, number];
  hemi: [number, number, number];
  sun: number;
  sunColor: number;
  sunDir: [number, number, number];
  exposure: number;
  headlights: number;
  /** Strength of the procedural environment map (reflections + soft fill). */
  env: number;
  /** Brightness of the photo sky, and its color at the horizon (scripts/build-scene-textures.mjs prints it). */
  photo?: { intensity: number; haze: number };
}

const MOODS: Record<Lighting, Mood> = {
  day: { sky: 0xa9cdf0, fog: [60, 190], hemi: [0xe4f1ff, 0x5b5648, 0.55], sun: 3.4, sunColor: 0xfff0d8, sunDir: [-0.45, 0.62, 0.3], exposure: 1.0, headlights: 0.45, env: 0.75, photo: { intensity: 1, haze: 0xbfc5d7 } },
  overcast: { sky: 0xb9c1ca, fog: [45, 150], hemi: [0xdde3ea, 0x55524c, 0.85], sun: 0.9, sunColor: 0xeef2f7, sunDir: [0.3, 1, 0.2], exposure: 1.05, headlights: 0.8, env: 0.85, photo: { intensity: 0.95, haze: 0xafafb5 } },
  dusk: { sky: 0x2b2a45, fog: [25, 110], hemi: [0x6a6fa8, 0x2a2018, 0.3], sun: 0.55, sunColor: 0xff9a5a, sunDir: [-1, 0.35, -0.6], exposure: 1.15, headlights: 2.4, env: 0.7, photo: { intensity: 0.3, haze: 0x988d88 } },
  garage: { sky: 0x0d0f12, fog: [14, 48], hemi: [0x9aa6b8, 0x2a2826, 0.22], sun: 0.45, sunColor: 0xdfe8ff, sunDir: [0.2, 1, 0.1], exposure: 1.1, headlights: 2.6, env: 1.0 },
};

/**
 * Scene color that reaches the screen as `target` after ACES tone mapping. The sky
 * picture is shown as it is, so fog needs this to fade into the same color.
 */
function beforeToneMapping(target: THREE.Color, exposure: number): THREE.Color {
  const aces = (c: THREE.Color) => {
    const [r, g, b] = [c.r, c.g, c.b].map((v) => (v * exposure) / 0.6);
    const fit = (v: number) => (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.432951) + 0.238081);
    const x = fit(0.59719 * r + 0.35458 * g + 0.04823 * b);
    const y = fit(0.076 * r + 0.90834 * g + 0.01566 * b);
    const z = fit(0.0284 * r + 0.13383 * g + 0.83777 * b);
    return [1.60475 * x - 0.53108 * y - 0.07367 * z, -0.10208 * x + 1.10813 * y - 0.00605 * z, -0.00327 * x - 0.07276 * y + 1.07602 * z];
  };
  const out = target.clone();
  for (let i = 0; i < 12; i++) {
    const [r, g, b] = aces(out);
    out.setRGB((out.r * target.r) / Math.max(1e-4, r), (out.g * target.g) / Math.max(1e-4, g), (out.b * target.b) / Math.max(1e-4, b));
  }
  return out;
}

const coarsePointer = () => typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;

/**
 * Device-pixel-ratio cap: 2 on desktops and capable phones, 1.5 on small or
 * low-end touch devices (few cores / little memory) so phones hold 45–60 fps.
 */
function pixelRatioCap() {
  const dpr = window.devicePixelRatio || 1;
  if (!coarsePointer() && Math.min(window.innerWidth, window.innerHeight) >= 600) return Math.min(dpr, 2);
  const nav = navigator as Navigator & { deviceMemory?: number };
  const lowEnd = (nav.hardwareConcurrency || 8) <= 4 || (nav.deviceMemory ?? 8) <= 4;
  return Math.min(dpr, lowEnd ? 1.5 : 2);
}

export class SceneManager {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly cameras: CameraRig;
  rig: VehicleRig | null = null;
  overlays: Overlays | null = null;
  private env: Environment | null = null;
  private moodObjs: THREE.Object3D[] = [];
  private sun: THREE.DirectionalLight | null = null;
  private headSpot: THREE.SpotLight | null = null;
  private traffic: TrafficRenderer | null = null;
  /** Detailed driver's-view interior of the player's car. */
  cockpit: Cockpit | null = null;
  private cockpitOpts = { level: '', lighting: 'day' as Lighting };
  private spec: VehicleSpec | null = null;
  private mood: Mood = MOODS.day;
  private playerShadow: THREE.InstancedMesh | null = null;
  private shadowDisposables: { dispose(): void }[] = [];
  private vehicleToken = 0;
  private skyToken = 0;
  onVehicleSource?: (src: 'glb' | 'procedural') => void;

  constructor(private canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: false, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(pixelRatioCap());
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.shadowMap.autoUpdate = false; // updated once per frame, reused by mirrors
    this.cameras = new CameraRig(canvas);
    this.resize();
  }

  get isMobile() {
    return this.canvas.clientWidth < 720 || coarsePointer();
  }

  setScenario(built: BuiltScenario, showTarget: boolean) {
    this.clearScenario();
    const L = built.layout;
    this.mood = MOODS[L.lighting];
    this.cockpitOpts = { level: built.def.name, lighting: L.lighting };
    this.scene.background = new THREE.Color(this.mood.sky);
    this.scene.fog = new THREE.Fog(this.mood.sky, this.mood.fog[0], this.mood.fog[1]);
    this.renderer.toneMappingExposure = this.mood.exposure;
    this.scene.environment = environmentMap(this.renderer, L.lighting);
    this.scene.environmentIntensity = this.mood.env;
    this.usePhotoSky(L.lighting);

    const hemi = new THREE.HemisphereLight(this.mood.hemi[0], this.mood.hemi[1], this.mood.hemi[2]);
    const sun = new THREE.DirectionalLight(this.mood.sunColor, this.mood.sun);
    const d = new THREE.Vector3(...this.mood.sunDir).normalize();
    sun.position.copy(d.multiplyScalar(40));
    sun.castShadow = true;
    const sz = this.isMobile ? 1024 : 2048;
    sun.shadow.mapSize.set(sz, sz);
    const sc = sun.shadow.camera;
    sc.left = sc.bottom = -24;
    sc.right = sc.top = 24;
    sc.near = 1;
    sc.far = 120;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.03;
    this.scene.add(hemi, sun, sun.target);
    this.sun = sun;
    this.moodObjs.push(hemi, sun, sun.target);
    if (L.lighting === 'garage') {
      // A few real point lights along the aisle; fixtures elsewhere are emissive only.
      const t = L.target;
      for (const [x, z] of [
        [t.cx + 3, t.cz],
        [0.5, t.cz - 7],
        [0.5, t.cz + 7],
        [0.5, L.start.z],
      ]) {
        const p = new THREE.PointLight(0xe8f0ff, 9, 13, 1.4);
        p.position.set(x, (L.ceiling ?? 2.4) - 0.15, z);
        this.scene.add(p);
        this.moodObjs.push(p);
      }
    }

    this.env = buildEnvironment(built);
    this.scene.add(this.env.group);
    this.overlays = new Overlays(built.spec, L.target, showTarget);
    this.scene.add(this.overlays.group);
    this.cameras.ceiling = L.ceiling;
    this.cameras.keepOut = this.env.keepOut;
    this.cameras.parkedMirrors = this.env.mirrors;
    // Orbit opens on the road side of a street (not inside the buildings).
    this.cameras.orbitSide = L.target.curb ? Math.sign(L.target.curb.n.x) || 1 : 1;
    this.setVehicle(built.spec);

    // Soft contact shadow that follows the player's car.
    this.playerShadow = contactShadows([new THREE.Matrix4()], (x) => (this.shadowDisposables.push(x), x));
    this.scene.add(this.playerShadow);

    if (L.traffic) this.traffic = new TrafficRenderer(this.scene, () => this.mood.headlights);
  }

  /** Swap the flat sky for the photo one (background, matching fog and reflections) once it is loaded. */
  private usePhotoSky(lighting: Lighting) {
    const mood = this.mood;
    const token = ++this.skyToken;
    if (lighting === 'garage' || !mood.photo) return;
    const { intensity, haze } = mood.photo;
    loadSky(lighting)
      .then((sky) => {
        if (token !== this.skyToken) return;
        this.scene.background = sky;
        this.scene.backgroundIntensity = intensity;
        const horizon = new THREE.Color(haze).multiplyScalar(intensity);
        this.scene.fog = new THREE.Fog(beforeToneMapping(horizon, mood.exposure), mood.fog[0], mood.fog[1]);
        this.scene.environment = environmentMap(this.renderer, lighting, sky);
      })
      .catch(() => undefined); // offline: keep the flat sky
  }

  private setVehicle(spec: VehicleSpec) {
    this.spec = spec;
    const token = ++this.vehicleToken;
    const attach = (rig: VehicleRig) => {
      if (token !== this.vehicleToken) {
        if (rig.source === 'glb') disposeObject(rig.root);
        return;
      }
      if (this.rig) {
        this.scene.remove(this.rig.root);
        disposeObject(this.rig.root);
      }
      if (this.headSpot) this.headSpot.removeFromParent();
      this.rig = rig;
      this.cockpit = null;
      try {
        this.cockpit = new Cockpit(rig, spec, this.cockpitOpts);
      } catch (err) {
        console.warn('Cockpit build failed; keeping the simple cabin', err);
      }
      this.scene.add(rig.root);
      if (this.mood.headlights > 1) {
        const spot = new THREE.SpotLight(0xfff1d8, 30, 26, 0.55, 0.5, 1.2);
        spot.position.set(0, 0.7, spec.wheelbase + spec.frontOverhang);
        spot.target.position.set(0, 0, spec.wheelbase + 12);
        rig.root.add(spot, spot.target);
        this.headSpot = spot;
      }
      this.onVehicleSource?.(rig.source);
    };
    attach(loadVehicle(spec, attach));
  }

  private clearScenario() {
    this.skyToken++;
    this.vehicleToken++;
    for (const o of this.moodObjs) this.scene.remove(o);
    this.moodObjs = [];
    if (this.env) {
      this.scene.remove(this.env.group);
      this.env.dispose();
      this.env = null;
    }
    if (this.overlays) {
      this.scene.remove(this.overlays.group);
      this.overlays.dispose();
      this.overlays = null;
    }
    if (this.rig) {
      this.scene.remove(this.rig.root);
      disposeObject(this.rig.root);
      this.rig = null;
    }
    this.cockpit = null;
    this.traffic?.dispose();
    this.traffic = null;
    this.headSpot = null;
    if (this.playerShadow) {
      this.scene.remove(this.playerShadow);
      this.playerShadow.dispose();
      this.playerShadow = null;
    }
    this.shadowDisposables.forEach((d) => d.dispose());
    this.shadowDisposables = [];
  }

  burst(point: Vec2, height: number, normal: Vec2, strength: number) {
    this.overlays?.burst(point, height, normal, strength);
  }

  setCamera(mode: CameraMode) {
    this.cameras.setMode(mode, this.rig);
  }

  update(sim: Simulation, dt: number, opts: { brake: boolean; backup: boolean; focus?: Vec2; bill?: number }) {
    if (!this.rig || !this.spec) return;
    const s = sim.state;
    applyVehicleState(this.rig, this.spec, s, sim.susp, {
      brake: opts.brake,
      reverse: s.gear === 'R',
      headIntensity: this.mood.headlights,
    });

    this.cockpit?.update(
      { v: s.v, gear: s.gear, steerWheel: s.steerWheel, throttle: sim.input.throttle, brake: sim.input.brake, pdc: sim.pdc, bill: opts.bill ?? sim.bill, time: sim.time },
      dt,
      performance.now() / 1000,
      this.cameras.mode === 'cockpit',
    );
    this.traffic?.update(sim.traffic?.cars ?? [], dt);

    const center = new THREE.Vector3();
    const bc = sim.bodyCenter();
    if (this.playerShadow) {
      const m = new THREE.Matrix4().compose(
        new THREE.Vector3(bc.x, 0.013, bc.z),
        new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), s.heading),
        new THREE.Vector3(this.spec.width * 1.12, 1, this.spec.length * 1.06),
      );
      this.playerShadow.setMatrixAt(0, m);
      this.playerShadow.instanceMatrix.needsUpdate = true;
      this.playerShadow.computeBoundingSphere();
    }
    center.set(bc.x, 0.6, bc.z);
    const dir = s.gear === 'R' ? -1 : s.v < -0.05 ? -1 : 1;
    const focus = opts.focus ? new THREE.Vector3(opts.focus.x, 0, opts.focus.z) : undefined;
    this.cameras.backupEnabled = opts.backup;
    this.cameras.update(this.rig, center, s.heading, sim.delta, dir, dt, focus);
    this.overlays?.update(s, sim.delta, sim.markers, sim.time, dt, opts.backup);

    // Keep the shadow frustum centered on the car.
    if (this.sun) {
      const d = new THREE.Vector3(...this.mood.sunDir).normalize().multiplyScalar(40);
      this.sun.position.set(bc.x + d.x, d.y, bc.z + d.z);
      this.sun.target.position.set(bc.x, 0, bc.z);
      this.sun.target.updateMatrixWorld();
    }
  }

  render(time: number) {
    if (!this.rig || !this.spec) return;
    this.renderer.shadowMap.needsUpdate = true;
    this.cameras.render(this.renderer, this.scene, this.rig, this.spec, time);
  }

  resize() {
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.cameras.resize(w, h);
  }

  /** Horizontal screen position (0..1) of a ground point in the active view, or null when off-screen behind. */
  screenX(p: Vec2): number | null {
    const v = new THREE.Vector3(p.x, 0.6, p.z).project(this.cameras.active);
    return v.z < -1 || v.z > 1 ? null : (v.x + 1) / 2;
  }

  /** Render one frame synchronously and grab it (drawing buffer is valid right after render). */
  snapshot(time: number): string {
    this.render(time);
    return this.renderer.domElement.toDataURL('image/jpeg', 0.85);
  }

  stats() {
    const i = this.renderer.info;
    return { geometries: i.memory.geometries, textures: i.memory.textures, calls: i.render.calls, triangles: i.render.triangles };
  }

  dispose() {
    this.clearScenario();
    disposeEnvironmentMaps();
    this.cameras.dispose();
    this.renderer.dispose();
  }
}
