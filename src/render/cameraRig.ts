// Camera system: orthographic top-down, damped 3D chase, driver cockpit with
// live mirrors, free orbit inspect, and a backup-camera PiP. Mirrors and the
// backup feed render into low-res WebGLRenderTargets (throttled to 30 Hz) and
// are composited as horizontally flipped HUD quads in one overlay pass.

import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { LAYER_INTERIOR, type VehicleRig } from '../assets/vehicleLoader';
import type { VehicleSpec } from '../levels/vehicles';
import { LAYER_BACKUP, LAYER_CEILING, LAYER_OVERLAY, type MirrorSpot } from './environment';
import { mirrorHousing } from '../assets/carBatches';
import { MIRROR_AIM, pickMirror, SeeThrough, type MirrorAim } from './seeThrough';

export type CameraMode = 'top' | 'chase' | 'cockpit' | 'orbit';
export const CAMERA_MODES: CameraMode[] = ['top', 'chase', 'cockpit', 'orbit'];
export const CAMERA_LABELS: Record<CameraMode, string> = { top: 'Top-down', chase: 'Chase', cockpit: 'Driver', orbit: 'Orbit' };

/** Driver-view field of view: horizontal angle, with a per-level cap on the vertical one (portrait screens). */
export type ViewWidth = 'normal' | 'wide' | 'ultra';
export const VIEW_WIDTHS: ViewWidth[] = ['normal', 'wide', 'ultra'];
export const VIEW_LABELS: Record<ViewWidth, string> = { normal: 'Normal', wide: 'Wide', ultra: 'Ultra-wide' };
const VIEW_HFOV: Record<ViewWidth, number> = { normal: 104, wide: 118, ultra: 130 };
const VIEW_VMAX: Record<ViewWidth, number> = { normal: 95, wide: 110, ultra: 122 };

/** Vertical FOV (degrees) for the driver camera at this aspect ratio. */
export function cockpitFov(aspect: number, width: ViewWidth): number {
  const h = (VIEW_HFOV[width] * Math.PI) / 360;
  const v = (Math.atan(Math.tan(h) / aspect) * 360) / Math.PI;
  return Math.max(60, Math.min(VIEW_VMAX[width], v));
}

/** Turned this far (rad) toward a side window, the mirror inset on that side gets out of the way. */
const SIDE_LOOK = 0.45;

/** Automatic look into the turn at full lock (rad), like a driver turning their head. */
export const AUTO_LOOK_MAX = 0.26;

export interface InsetRect {
  id: 'mirrorL' | 'mirrorR' | 'mirrorRear' | 'backup';
  x: number; // CSS px from the left
  y: number; // CSS px from the top
  w: number;
  h: number;
  label: string;
}

const MIRROR_W = 256;
const MIRROR_H = 160;
const MIRROR_HZ = 30;

/** Phone held sideways: so little height that the HUD has to leave the windshield alone (same limits as styles.css). */
export function isShortLandscape(width: number, height: number, compact: boolean) {
  return compact && width > height && height <= 500;
}

/** Driver-view pitch (rad): slightly down at the dashboard, or level-ish on phones so the road fills the screen. */
const COCKPIT_PITCH = -0.15;
const COCKPIT_PITCH_SHORT = 0.05;

/** Widths the phone landscape HUD keeps for the menu button (left) and the tool buttons (right). */
const SHORT_LEFT = 56;
const SHORT_RIGHT = 206;

/**
 * Screen layout of mirror / backup insets (shared by WebGL compositing and the React frames).
 * `compact` is the mobile HUD: everything stays in a band under the top strip so the lower
 * corners are free for the thumbsticks. Phones in landscape get the mirrors in the top strip itself,
 * between the buttons; `safe` is the notch / rounded-corner margin on either side.
 */
export function insetLayout(width: number, height: number, mode: CameraMode, backup: boolean, compact = width < 720, safe = { left: 0, right: 0 }): InsetRect[] {
  const out: InsetRect[] = [];
  if (isShortLandscape(width, height, compact)) {
    const y = 6;
    const x0 = safe.left + SHORT_LEFT;
    const x1 = width - safe.right - SHORT_RIGHT;
    const gap = 8;
    const mw = Math.min(150, (x1 - x0 - gap * 2) / 3, (height * 0.26 * MIRROR_W) / MIRROR_H);
    const mh = (mw * MIRROR_H) / MIRROR_W;
    const cockpit = mode === 'cockpit';
    if (cockpit) {
      out.push({ id: 'mirrorL', x: x0, y, w: mw, h: mh, label: 'L' });
      out.push({ id: 'mirrorR', x: x1 - mw, y, w: mw, h: mh, label: 'R' });
    }
    // One picture in the middle: the backup camera takes the rear mirror's place.
    if (cockpit || backup) {
      const room = cockpit ? x1 - x0 - (mw + gap) * 2 : x1 - x0;
      const w = backup ? Math.min(220, room, height * 0.36 * 1.6) : mw;
      const lo = cockpit ? x0 + mw + gap : x0;
      // Outside views keep the middle clear for the car itself.
      const x = cockpit ? Math.max(lo, Math.min(lo + room - w, (width - w) / 2)) : lo;
      out.push(backup ? { id: 'backup', x, y, w, h: (w * 200) / 320, label: 'BACKUP' } : { id: 'mirrorRear', x, y, w, h: mh, label: 'REAR' });
    }
    return out;
  }
  const mobile = compact;
  const portrait = height > width;
  // portrait: under the strip and the status line; narrow desktop: under the two-row top bar (styles.css).
  const top = compact ? (portrait ? 164 : 64) : width <= 1800 ? 102 : 64;
  if (mode === 'cockpit') {
    const mw = mobile ? Math.min(portrait ? 118 : 150, (width - 40) / 3, (height * 0.26 * MIRROR_W) / MIRROR_H) : Math.min(256, Math.max(170, width * 0.17));
    const mh = (mw * MIRROR_H) / MIRROR_W;
    const rw = mobile ? mw : mw * 1.2;
    const rh = (rw * MIRROR_H) / MIRROR_W;
    if (mobile) {
      const x0 = portrait ? 0 : 84; // landscape keeps the top-left corner for the PDC
      const gap = (width - x0 - mw * 2 - rw) / 4;
      out.push({ id: 'mirrorL', x: x0 + gap, y: top, w: mw, h: mh, label: 'L' });
      out.push({ id: 'mirrorRear', x: x0 + gap * 2 + mw, y: top, w: rw, h: rh, label: 'REAR' });
      out.push({ id: 'mirrorR', x: x0 + gap * 3 + mw + rw, y: top, w: mw, h: mh, label: 'R' });
    } else {
      out.push({ id: 'mirrorRear', x: (width - rw) / 2, y: top, w: rw, h: rh, label: 'REAR' });
      // Left mirror low in the corner, under the HUD panel; the right one up against the sky, so the
      // car parked on the right shows below it.
      const my = Math.max(height * 0.44, Math.min(height * 0.6, height - mh - 175));
      out.push({ id: 'mirrorL', x: 16, y: my, w: mw, h: mh, label: 'L' });
      out.push({ id: 'mirrorR', x: width - mw - 16, y: top, w: mw, h: mh, label: 'R' });
    }
  }
  if (backup) {
    const bw = mobile ? Math.min(220, width * (portrait ? 0.56 : 0.28), height * 0.36 * 1.6) : Math.min(380, Math.max(240, width * 0.24));
    const bh = (bw * 200) / 320;
    if (mode === 'cockpit') {
      const rearH = out.find((r) => r.id === 'mirrorRear')?.h ?? 0;
      const y = mobile ? top + rearH + 10 : height * 0.44 + 10;
      out.push({ id: 'backup', x: (width - bw) / 2, y: mobile ? y : Math.min(y, height - bh - 150), w: bw, h: bh, label: 'BACKUP' });
    } else {
      // Mobile landscape: centred, clear of the drive stick in the bottom-right corner.
      const x = mobile && !portrait ? (width - bw) / 2 : width - bw - (mobile ? 10 : 16);
      out.push({ id: 'backup', x, y: top + (mobile ? 0 : 4), w: bw, h: bh, label: 'BACKUP' });
    }
  }
  return out;
}

export class CameraRig {
  mode: CameraMode = 'chase';
  readonly top: THREE.OrthographicCamera;
  readonly chase: THREE.PerspectiveCamera;
  readonly cockpit: THREE.PerspectiveCamera;
  readonly orbitCam: THREE.PerspectiveCamera;
  readonly orbit: OrbitControls;
  private mirrors: { id: InsetRect['id']; cam: THREE.PerspectiveCamera; rt: THREE.WebGLRenderTarget; anchor: string }[];
  private hudScene = new THREE.Scene();
  private hudCam = new THREE.OrthographicCamera(0, 1, 1, 0, -1, 1);
  private quads = new Map<InsetRect['id'], THREE.Mesh>();
  private lastMirror = -1;
  private lastBackup = -1;
  topZoom = 20;
  glance = 0; // -1 left, +1 right
  private glanceSmooth = 0;
  /** Driver-view width setting, and the automatic look into turns (smoothed, rad, + = left). */
  viewWidth: ViewWidth = 'wide';
  autoLook = true;
  /** Turn the sides of the car to glass in the driver view. */
  seeThrough = true;
  private glass = new SeeThrough();
  /** Webcam head tracking (rad, + = right / up); while active it replaces the automatic look. */
  head = { active: false, yaw: 0, pitch: 0 };
  /** How far the driver's view is turned to the right (rad, − = left), from all sources. */
  private lookRight = 0;
  /** Mirrors of the parked cars; the one beside you, and the small turn (rad) that keeps it in view. */
  parkedMirrors: MirrorSpot[] = [];
  private aim: MirrorAim | null = null;
  private aimYaw = 0;
  private autoYaw = 0;
  private aspect = 16 / 9;
  private safe = { left: 0, right: 0 };
  private chasePos = new THREE.Vector3();
  private chaseLook = new THREE.Vector3();
  private chaseInit = false;
  private topCenter = new THREE.Vector3();
  ceiling: number | undefined;
  backupEnabled = false;
  insets: InsetRect[] = [];
  /** Set by the UI when the mobile HUD is showing (null: decide by width). */
  compact: boolean | null = null;
  /** Mouse / finger drag look-around for the chase and driver views (radians; +yaw = right, +pitch = up). */
  private look = { yaw: 0, pitch: 0, idle: 0, drag: null as null | { id: number; x: number; y: number } };

  /** Volumes the chase camera rises above instead of entering (awnings, umbrellas, tree crowns…). */
  keepOut: THREE.Box3[] = [];
  /** Side (+1 = the car's left) the orbit view opens on. */
  orbitSide = 1;
  private chaseLift = 0;

  constructor(private canvas: HTMLCanvasElement) {
    this.top = new THREE.OrthographicCamera(-10, 10, 10, -10, 0.1, 200);
    this.top.up.set(0, 0, 1); // +Z (forward) is screen-up, car's right is screen-right
    this.chase = new THREE.PerspectiveCamera(55, 1, 0.1, 400);
    this.cockpit = new THREE.PerspectiveCamera(72, 1, 0.03, 400);
    this.orbitCam = new THREE.PerspectiveCamera(50, 1, 0.05, 400);
    this.orbit = new OrbitControls(this.orbitCam, canvas);
    this.orbit.enableDamping = true;
    this.orbit.maxPolarAngle = Math.PI * 0.49;
    this.orbit.minDistance = 1.2;
    this.orbit.maxDistance = 40;
    this.orbit.enabled = false;
    canvas.addEventListener('pointerdown', this.lookDown);
    canvas.addEventListener('pointermove', this.lookMove);
    canvas.addEventListener('pointerup', this.lookUp);
    canvas.addEventListener('pointercancel', this.lookUp);

    this.top.layers.enable(LAYER_OVERLAY);
    this.orbitCam.layers.enable(LAYER_OVERLAY);
    for (const c of [this.top, this.chase, this.cockpit, this.orbitCam]) c.layers.enable(LAYER_INTERIOR);
    for (const c of [this.chase, this.cockpit]) {
      c.layers.enable(LAYER_CEILING);
      c.layers.enable(LAYER_OVERLAY);
    }

    // Touch devices get smaller, non-multisampled mirror targets (they are drawn at ~120 px wide).
    const touch = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;
    const mk = (id: InsetRect['id'], anchor: string, fov: number, w0: number, h0: number) => {
      const w = Math.round(w0 * (touch ? 0.75 : 1));
      const h = Math.round(h0 * (touch ? 0.75 : 1));
      const cam = new THREE.PerspectiveCamera(fov, w / h, 0.05, 120);
      cam.layers.enable(LAYER_CEILING);
      if (id === 'backup') cam.layers.enable(LAYER_BACKUP);
      const rt = new THREE.WebGLRenderTarget(w, h, { samples: touch ? 0 : 2 });
      rt.texture.colorSpace = THREE.SRGBColorSpace;
      return { id, cam, rt, anchor };
    };
    this.mirrors = [
      mk('mirrorL', 'cam_mirror_L', 30, MIRROR_W, MIRROR_H),
      mk('mirrorR', 'cam_mirror_R', 30, MIRROR_W, MIRROR_H),
      mk('mirrorRear', 'cam_mirror_rear', 34, MIRROR_W, MIRROR_H),
      mk('backup', 'cam_backup', 118, 320, 200),
    ];
    for (const m of this.mirrors) {
      const geo = new THREE.PlaneGeometry(1, 1);
      // Horizontally flipped like a real mirror (backup cameras are mirrored too).
      const uv = geo.attributes.uv as THREE.BufferAttribute;
      for (let i = 0; i < uv.count; i++) uv.setX(i, 1 - uv.getX(i));
      const quad = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map: m.rt.texture, toneMapped: false }));
      quad.visible = false;
      this.hudScene.add(quad);
      this.quads.set(m.id, quad);
    }
  }

  private lookDown = (e: PointerEvent) => {
    if (!e.isPrimary || (this.mode !== 'chase' && this.mode !== 'cockpit')) return;
    this.look.drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
    this.canvas.setPointerCapture(e.pointerId);
    this.canvas.style.cursor = 'grabbing';
  };

  private lookMove = (e: PointerEvent) => {
    const d = this.look.drag;
    if (!d || e.pointerId !== d.id) return;
    const cockpit = this.mode === 'cockpit';
    const maxYaw = cockpit ? 2.4 : Math.PI;
    this.look.yaw = THREE.MathUtils.clamp(this.look.yaw + (e.clientX - d.x) * 0.006, -maxYaw, maxYaw);
    this.look.pitch = THREE.MathUtils.clamp(this.look.pitch - (e.clientY - d.y) * 0.004, cockpit ? -0.6 : -0.5, cockpit ? 0.5 : 0.35);
    d.x = e.clientX;
    d.y = e.clientY;
  };

  private lookUp = (e: PointerEvent) => {
    if (this.look.drag?.id !== e.pointerId) return;
    this.look.drag = null;
    this.look.idle = 0;
    this.canvas.style.cursor = '';
  };

  get active(): THREE.Camera {
    return this.mode === 'top' ? this.top : this.mode === 'chase' ? this.chase : this.mode === 'cockpit' ? this.cockpit : this.orbitCam;
  }

  setMode(mode: CameraMode, rig: VehicleRig | null) {
    this.mode = mode;
    this.orbit.enabled = mode === 'orbit';
    if (mode === 'orbit' && rig) {
      const t = new THREE.Vector3();
      rig.pivot.getWorldPosition(t);
      this.orbit.target.copy(t);
      this.orbitCam.position.copy(t).add(new THREE.Vector3(5 * this.orbitSide, 4, -6).applyAxisAngle(new THREE.Vector3(0, 1, 0), rig.root.rotation.y));
      if (this.ceiling) this.orbitCam.position.y = Math.min(this.orbitCam.position.y, this.ceiling + 8);
      this.orbit.update();
    }
    this.chaseInit = false;
    this.look.yaw = this.look.pitch = 0;
    this.look.drag = null;
  }

  resize(w: number, h: number) {
    const css = getComputedStyle(document.documentElement);
    const px = (name: string) => parseFloat(css.getPropertyValue(name)) || 0;
    this.safe = { left: px('--safe-left'), right: px('--safe-right') };
    const a = w / h;
    for (const c of [this.chase, this.cockpit, this.orbitCam]) {
      c.aspect = a;
      c.updateProjectionMatrix();
    }
    this.aspect = a;
    this.applyViewWidth();
    this.updateTopFrustum(w, h);
    this.hudCam.left = 0;
    this.hudCam.right = w;
    this.hudCam.top = h;
    this.hudCam.bottom = 0;
    this.hudCam.updateProjectionMatrix();
  }

  setViewWidth(w: ViewWidth) {
    this.viewWidth = w;
    this.applyViewWidth();
  }

  private applyViewWidth() {
    this.cockpit.fov = cockpitFov(this.aspect, this.viewWidth);
    this.cockpit.updateProjectionMatrix();
  }

  private updateTopFrustum(w = this.canvas.clientWidth, h = this.canvas.clientHeight) {
    const a = w / Math.max(1, h);
    const half = this.topZoom / 2;
    // Keep at least `topZoom` meters visible along the shorter screen axis.
    const hh = a >= 1 ? half : half / a;
    this.top.left = -hh * a;
    this.top.right = hh * a;
    this.top.top = hh;
    this.top.bottom = -hh;
    this.top.updateProjectionMatrix();
  }

  zoomTop(factor: number) {
    this.topZoom = Math.min(60, Math.max(8, this.topZoom * factor));
    this.updateTopFrustum();
  }

  /** Per-frame camera placement. `steer` is the road-wheel angle, `dir` the travel direction. */
  update(rig: VehicleRig, center: THREE.Vector3, heading: number, steer: number, dir: number, dt: number, focus?: THREE.Vector3) {
    const k = 1 - Math.exp(-dt * 4);
    // After a drag the view eases back behind / ahead of the car, GTA style.
    if (!this.look.drag && (this.look.idle += dt) > 1.2) {
      const d = Math.exp(-dt * 3);
      this.look.yaw *= d;
      this.look.pitch *= d;
    }
    if (this.mode === 'top') {
      const goal = center.clone();
      if (focus) goal.lerp(focus, 0.3);
      if (!this.chaseInit) this.topCenter.copy(goal);
      this.topCenter.lerp(goal, 1 - Math.exp(-dt * 3));
      this.top.position.set(this.topCenter.x, 60, this.topCenter.z);
      this.top.lookAt(this.topCenter.x, 0, this.topCenter.z);
      this.chaseInit = true;
    } else if (this.mode === 'chase') {
      const fwd = new THREE.Vector3(Math.sin(heading), 0, Math.cos(heading));
      const left = new THREE.Vector3(Math.cos(heading), 0, -Math.sin(heading));
      // Reversing: pull back and up so the space behind the car is in view.
      const portrait = this.chase.aspect < 0.8 ? 1.45 : 1;
      const back = (dir < 0 ? 7.4 : 6.4) * portrait;
      let height = (dir < 0 ? 4.6 : 2.9) * portrait;
      if (this.ceiling) height = Math.min(height, this.ceiling - 0.35);
      // Shift slightly toward the steering direction; when reversing, swing to look behind.
      const pos = center.clone().addScaledVector(fwd, -back).addScaledVector(left, steer * 3.2).setY(height);
      const look = center.clone().addScaledVector(fwd, dir < 0 ? -1.4 : 2.2).addScaledVector(left, steer * 4.5).setY(0.6);
      if (!this.chaseInit) {
        this.chasePos.copy(pos);
        this.chaseLook.copy(look);
        this.chaseInit = true;
      }
      this.chasePos.lerp(pos, k);
      this.chaseLook.lerp(look, k * 1.4);
      // Mouse look orbits the camera around the car (right drag → view turns right; up → look up).
      const up = new THREE.Vector3(0, 1, 0);
      const p = this.chasePos.clone().sub(center).applyAxisAngle(up, -this.look.yaw).add(center);
      p.y = THREE.MathUtils.clamp(p.y - this.look.pitch * 5, 0.7, this.ceiling ? this.ceiling - 0.35 : 14);
      // Never inside an awning, umbrella or tree crown: ease up over it.
      let lift = 0;
      for (const b of this.keepOut) {
        if (p.x < b.min.x - 0.3 || p.x > b.max.x + 0.3 || p.z < b.min.z - 0.3 || p.z > b.max.z + 0.3) continue;
        if (p.y > b.min.y - 0.3 && p.y < b.max.y + 0.3) lift = Math.max(lift, b.max.y + 0.35 - p.y);
      }
      this.chaseLift += (lift - this.chaseLift) * (1 - Math.exp(-dt * 6));
      p.y += Math.max(this.chaseLift, lift * 0.85);
      this.chase.position.copy(p);
      this.chase.lookAt(this.chaseLook.clone().sub(center).applyAxisAngle(up, -this.look.yaw).add(center));
    } else if (this.mode === 'cockpit') {
      this.glanceSmooth += (this.glance - this.glanceSmooth) * (1 - Math.exp(-dt * 8));
      // Look into the turn when driving forward (a slow, head-like follow of the front wheels).
      const want = this.autoLook && !this.head.active && dir > 0 ? THREE.MathUtils.clamp(steer * 0.5, -AUTO_LOOK_MAX, AUTO_LOOK_MAX) : 0;
      this.autoYaw += (want - this.autoYaw) * (1 - Math.exp(-dt * 1.5));
      const a = rig.anchors.cam_driver;
      a.updateWorldMatrix(true, false);
      a.getWorldPosition(this.cockpit.position);
      const toCar = rig.root.matrixWorld.clone().invert();
      const own = mirrorHousing(rig.anchors.cam_mirror_R.getWorldPosition(new THREE.Vector3()).applyMatrix4(toCar));
      this.aim = this.seeThrough ? pickMirror(own, this.parkedMirrors.map((m) => ({ pos: m.pos.clone().applyMatrix4(toCar), heading: m.heading - heading }))) : null;
      this.aimYaw += (this.aimLook(this.cockpit.position.clone().applyMatrix4(toCar), dir) - this.aimYaw) * (1 - Math.exp(-dt * 2.5));
      const q = new THREE.Quaternion();
      a.getWorldQuaternion(q);
      // Anchors look along +Z; three.js cameras look along -Z.
      this.lookRight = this.glanceSmooth * 1.15 + this.look.yaw - this.autoYaw + this.head.yaw + this.aimYaw;
      const yaw = Math.PI - this.lookRight;
      const { clientWidth: w, clientHeight: h } = this.canvas;
      const pitch = isShortLandscape(w, h, this.compact ?? w < 720) ? COCKPIT_PITCH_SHORT : COCKPIT_PITCH;
      q.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch + this.look.pitch + this.head.pitch, yaw, 0, 'YXZ')));
      this.cockpit.quaternion.copy(q);
      // Lean the head when glancing so the B-pillar does not fill the view.
      this.cockpit.position.add(new THREE.Vector3(Math.cos(heading), 0, -Math.sin(heading)).multiplyScalar(-this.glanceSmooth * 0.12 + this.autoYaw * 0.1 - this.head.yaw * 0.08));
    } else {
      const t = new THREE.Vector3();
      rig.pivot.getWorldPosition(t);
      this.orbitCam.position.add(t.clone().sub(this.orbit.target));
      this.orbit.target.copy(t);
      this.orbit.update();
    }
  }

  /** How far to look right so the parked car's mirror stays on screen while you draw level with it. */
  private aimLook(eye: THREE.Vector3, dir: number) {
    if (!this.aim || !this.autoLook || this.head.active || dir < 0 || Math.abs(this.aim.ahead) > MIRROR_AIM.look) return 0;
    const { pos } = this.aim;
    const half = Math.atan(Math.tan((this.cockpit.fov * Math.PI) / 360) * this.cockpit.aspect);
    // Judge it as if level, so the view holds still while you creep up to it.
    const yaw = Math.atan2(eye.x - pos.x, pos.z - this.aim.ahead - eye.z);
    return THREE.MathUtils.clamp(yaw + MIRROR_AIM.margin - half, 0, MIRROR_AIM.maxLook);
  }

  private placeAnchored(cam: THREE.PerspectiveCamera, rig: VehicleRig, anchor: string) {
    const a = rig.anchors[anchor as keyof VehicleRig['anchors']];
    a.updateWorldMatrix(true, false);
    a.getWorldPosition(cam.position);
    a.getWorldQuaternion(cam.quaternion);
    cam.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI));
  }

  /** Render the frame: main view, throttled mirror/backup targets, and HUD insets. */
  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, rig: VehicleRig, spec: VehicleSpec, time: number) {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    this.insets = insetLayout(w, h, this.mode, this.backupEnabled, this.compact ?? undefined, this.safe);
    // Desktop: looking out of a side window, that side's mirror picture would cover it.
    if (this.mode === 'cockpit' && !(this.compact ?? w < 720)) {
      const hide = this.lookRight > SIDE_LOOK ? 'mirrorR' : this.lookRight < -SIDE_LOOK ? 'mirrorL' : null;
      if (hide) this.insets = this.insets.filter((r) => r.id !== hide);
    }
    const want = new Set(this.insets.map((r) => r.id));
    const mirrorsDue = time - this.lastMirror >= 1 / MIRROR_HZ - 1e-4;
    const backupDue = time - this.lastBackup >= 1 / MIRROR_HZ - 1e-4;
    const prevTarget = renderer.getRenderTarget();
    for (const m of this.mirrors) {
      if (!want.has(m.id)) continue;
      if (m.id === 'backup' ? !backupDue : !mirrorsDue) continue;
      this.placeAnchored(m.cam, rig, m.anchor);
      renderer.setRenderTarget(m.rt);
      renderer.clear();
      renderer.render(scene, m.cam);
    }
    if (mirrorsDue && this.mode === 'cockpit') this.lastMirror = time;
    if (backupDue && this.backupEnabled) this.lastBackup = time;
    renderer.setRenderTarget(prevTarget);
    // The top-down camera hovers 60 m up: fog would black out garage/dusk scenes.
    const fog = scene.fog;
    if (this.mode === 'top' || this.mode === 'orbit') scene.fog = null;
    const glass = this.mode === 'cockpit' && this.seeThrough;
    if (glass) this.glass.capture(renderer, scene, this.cockpit, rig.root, spec);
    renderer.render(scene, this.active);
    if (glass) this.glass.blend(renderer, this.cockpit, rig.root, this.aim);
    scene.fog = fog;

    if (!this.insets.length) return;
    for (const [id, q] of this.quads) {
      const r = this.insets.find((x) => x.id === id);
      q.visible = !!r;
      if (!r) continue;
      q.scale.set(r.w, r.h, 1);
      q.position.set(r.x + r.w / 2, h - (r.y + r.h / 2), 0);
    }
    const auto = renderer.autoClear;
    renderer.autoClear = false;
    renderer.clearDepth();
    renderer.render(this.hudScene, this.hudCam);
    renderer.autoClear = auto;
  }

  dispose() {
    this.glass.dispose();
    for (const m of this.mirrors) m.rt.dispose();
    for (const q of this.quads.values()) {
      q.geometry.dispose();
      (q.material as THREE.Material).dispose();
    }
    this.orbit.dispose();
    this.canvas.removeEventListener('pointerdown', this.lookDown);
    this.canvas.removeEventListener('pointermove', this.lookMove);
    this.canvas.removeEventListener('pointerup', this.lookUp);
    this.canvas.removeEventListener('pointercancel', this.lookUp);
  }
}
