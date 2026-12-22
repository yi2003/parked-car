// Webcam head tracking for the driver's view: turn your head a little to the
// right and the view turns right (amplified, like TrackIR, so your eyes stay
// on the screen). Runs MediaPipe's face landmarker locally in the browser —
// camera frames never leave the device. The runtime (public/mediapipe/) and
// model (public/models/face/) are self-hosted; both load only when the player
// switches tracking on.

import type { FaceLandmarker } from '@mediapipe/tasks-vision';

export type HeadStatus = 'off' | 'starting' | 'calibrating' | 'on' | 'noface' | 'denied' | 'error';

type Pt = { x: number; y: number; z?: number };

// Face mesh landmark indices: nose tip, the two cheek edges (image left / right), forehead, chin.
const NOSE = 1;
const CHEEK_A = 234;
const CHEEK_B = 454;
const BROW = 10;
const CHIN = 152;

/**
 * Head yaw from face landmarks in an un-mirrored camera image, in degrees,
 * + = the player turned to THEIR right. Turning right moves the nose toward
 * the player's right, which the camera (facing them) sees as image-left.
 */
export function headYawDeg(lm: Pt[]): number {
  const a = lm[CHEEK_A];
  const b = lm[CHEEK_B];
  const n = lm[NOSE];
  const half = Math.abs(b.x - a.x) / 2;
  if (half < 1e-4) return 0;
  const r = ((a.x + b.x) / 2 - n.x) / half;
  // The nose tip sits ~0.7 face half-widths in front of the cheeks.
  return (Math.atan2(r, 0.7) * 180) / Math.PI;
}

/** Head pitch in degrees, + = looking up (nose rises toward the brow). */
export function headPitchDeg(lm: Pt[]): number {
  const t = lm[BROW];
  const c = lm[CHIN];
  const n = lm[NOSE];
  const half = Math.abs(c.y - t.y) / 2;
  if (half < 1e-4) return 0;
  const r = ((t.y + c.y) / 2 - n.y) / half;
  return (Math.atan2(r, 0.9) * 180) / Math.PI;
}

/** Head-angle → view-yaw curve: a small dead zone, fine control near centre, full turn at 28°. */
export const HEAD_VIEW = { dead: 3, full: 28, maxYaw: 1.5, exponent: 1.35 } as const;

/** View yaw (rad, + = right) for a calibrated head yaw (deg, + = right). */
export function viewYawForHead(deg: number): number {
  const t = Math.max(0, Math.min(1, (Math.abs(deg) - HEAD_VIEW.dead) / (HEAD_VIEW.full - HEAD_VIEW.dead)));
  return Math.sign(deg) * HEAD_VIEW.maxYaw * t ** HEAD_VIEW.exponent;
}

/** Look up / down a little with the head (rad), much gentler than yaw. */
export function viewPitchForHead(deg: number): number {
  const t = Math.max(0, Math.min(1, (Math.abs(deg) - 4) / 20));
  return Math.sign(deg) * 0.3 * t;
}

const CALIBRATION_FRAMES = 15;

export class HeadTracker {
  status: HeadStatus = 'off';
  /** Smoothed, calibrated head angles (deg). */
  yawDeg = 0;
  pitchDeg = 0;
  /** What the camera rig should add to the driver's view (rad, + = right / up). */
  viewYaw = 0;
  viewPitch = 0;
  /** Live camera element, for the on-screen preview. */
  video: HTMLVideoElement | null = null;
  onChange: (() => void) | null = null;

  private landmarker: FaceLandmarker | null = null;
  private stream: MediaStream | null = null;
  private raf = 0;
  private lastVideoTime = -1;
  private neutral = { yaw: 0, pitch: 0 };
  private samples: { yaw: number; pitch: number }[] = [];
  private calibrated = false;
  private lostFor = 0;
  private lastT = 0;
  private gen = 0;

  get active() {
    return this.status === 'on' || this.status === 'calibrating' || this.status === 'noface';
  }

  private set(s: HeadStatus) {
    if (this.status === s) return;
    this.status = s;
    this.onChange?.();
  }

  async start() {
    if (this.status !== 'off' && this.status !== 'denied' && this.status !== 'error') return;
    const gen = ++this.gen;
    this.set('starting');
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('no camera API');
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }, audio: false });
      if (gen !== this.gen) return stream.getTracks().forEach((t) => t.stop());
      this.stream = stream;
      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.srcObject = stream;
      await video.play();
      this.video = video;
      if (!this.landmarker) {
        const { FaceLandmarker, FilesetResolver } = await import('@mediapipe/tasks-vision');
        const base = import.meta.env.BASE_URL;
        const files = await FilesetResolver.forVisionTasks(`${base}mediapipe`);
        const make = (delegate: 'GPU' | 'CPU') =>
          FaceLandmarker.createFromOptions(files, {
            baseOptions: { modelAssetPath: `${base}models/face/face_landmarker.task`, delegate },
            runningMode: 'VIDEO',
            numFaces: 1,
          });
        this.landmarker = await make('GPU').catch(() => make('CPU'));
      }
      if (gen !== this.gen) return;
      this.recenter();
      this.lastT = performance.now();
      this.loop();
    } catch (e) {
      if (gen !== this.gen) return;
      this.cleanup();
      const name = (e as { name?: string })?.name;
      this.set(name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : 'error');
    }
  }

  stop() {
    this.gen++;
    this.cleanup();
    this.set('off');
  }

  /** Take the current head position as straight ahead. */
  recenter() {
    this.samples = [];
    this.calibrated = false;
    this.yawDeg = this.pitchDeg = 0;
    this.set('calibrating');
  }

  private cleanup() {
    cancelAnimationFrame(this.raf);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    if (this.video) this.video.srcObject = null;
    this.video = null;
    this.viewYaw = this.viewPitch = 0;
    this.yawDeg = this.pitchDeg = 0;
  }

  private loop = () => {
    this.raf = requestAnimationFrame(this.loop);
    const now = performance.now();
    const dt = Math.min(0.1, (now - this.lastT) / 1000);
    this.lastT = now;
    const video = this.video;
    const lm = this.landmarker;
    if (!video || !lm || video.readyState < 2) return;
    if (video.currentTime !== this.lastVideoTime) {
      this.lastVideoTime = video.currentTime;
      const res = lm.detectForVideo(video, now);
      const face = res.faceLandmarks[0];
      if (face) {
        this.lostFor = 0;
        const raw = { yaw: headYawDeg(face), pitch: headPitchDeg(face) };
        if (!this.calibrated) {
          this.set('calibrating');
          this.samples.push(raw);
          if (this.samples.length >= CALIBRATION_FRAMES) {
            const med = (k: 'yaw' | 'pitch') => this.samples.map((s) => s[k]).sort((p, q) => p - q)[this.samples.length >> 1];
            this.neutral = { yaw: med('yaw'), pitch: med('pitch') };
            this.calibrated = true;
            this.set('on');
          }
        } else {
          const k = 1 - Math.exp(-dt * 14);
          this.yawDeg += (raw.yaw - this.neutral.yaw - this.yawDeg) * k;
          this.pitchDeg += (raw.pitch - this.neutral.pitch - this.pitchDeg) * k;
          this.set('on');
        }
      } else {
        this.lostFor += dt;
        if (this.lostFor > (this.calibrated ? 0.4 : 1.5) && this.status !== 'noface') this.set('noface');
      }
    }
    if (this.status === 'noface') {
      // Lost the face: ease the view back to straight ahead.
      const k = 1 - Math.exp(-dt * 3);
      this.yawDeg -= this.yawDeg * k;
      this.pitchDeg -= this.pitchDeg * k;
    }
    const on = this.calibrated && (this.status === 'on' || this.status === 'noface');
    this.viewYaw = on ? viewYawForHead(this.yawDeg) : 0;
    this.viewPitch = on ? viewPitchForHead(this.pitchDeg) : 0;
  };
}
