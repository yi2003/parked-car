// Game engine: owns the simulation, scene, audio, input and Auto-Demo; runs
// the fixed 60 Hz physics loop and publishes HUD snapshots to the React store.
// Every attempt is recorded for replay (src/replay/*), and the view can be
// captured to an .mp4/.webm file live (REC) or from a replay (src/video/*).

import { FIXED_DT, GEARS, localToWorld, type Gear } from '../physics/ackermann';
import { vehicleFootprint, type Vec2 } from '../physics/collision';
import { beepPeriod, PDC_RANGE } from '../physics/sensors';
import { buildScenario, carFits, getScenario, type BuiltScenario, type ScenarioDef } from '../levels/scenarios';
import { bodyCenterOffset, steeringRatio, VEHICLES, type VehicleId } from '../levels/vehicles';
import { SceneManager } from '../render/sceneManager';
import { HeadTracker, type HeadStatus } from './headTracker';
import { CAMERA_MODES, VIEW_LABELS, VIEW_WIDTHS, type CameraMode, type InsetRect, type ViewWidth } from '../render/cameraRig';
import { Sfx } from '../audio/sfx';
import { Simulation, type RepairItem } from './simulation';
import { StepSmoother } from './smoothing';
import { InputManager, type Action, type SteeringMode } from './input';
import { gradePark, measurePark, type GradeResult } from './grading';
import { Store } from './store';
import { sampleDemo, type DemoPlan } from '../learn/demoSolver';
import { requestDemo } from '../learn/demoClient';
import { Guide, guideContext, guideSteps } from '../learn/guide';
import { ReplayRecorder, type Replay, type ReplayEventKind, type ReplayOutcome } from '../replay/recorder';
import { ReplayPlayer } from '../replay/player';
import { buildTrail, disposeTrail } from '../replay/trail';
import {
  downloadBlob,
  formatBytes,
  VideoExporter,
  videoFileName,
  videoUnsupportedReason,
  type VideoAspect,
  type VideoOverlay,
} from '../video/videoExporter';

export type Mode = 'learn' | 'challenge';
export type DemoStatus = 'idle' | 'solving' | 'ready' | 'failed' | 'playing' | 'paused';

export interface BestRecord {
  grade: string;
  score: number;
  time: number;
  bill: number;
}

export interface ReplayHud {
  playing: boolean;
  t: number;
  duration: number;
  speed: number;
  loop: boolean;
  trail: boolean;
  outcome: ReplayOutcome;
  events: { t: number; kind: ReplayEventKind; label: string }[];
}

export interface HudState {
  mode: Mode;
  scenarioId: string;
  vehicleId: VehicleId;
  vehicleSource: 'glb' | 'procedural';
  speedKmh: number;
  gear: Gear;
  steerDeg: number;
  roadDeg: number;
  /** Brake applied by the driver (the mobile gear badge reads BRAKE). */
  holding: boolean;
  pdc: number[];
  bill: number;
  repairs: RepairItem[];
  time: number;
  shifts: number;
  camera: CameraMode;
  /** Webcam head tracking for the driver's view. */
  head: HeadStatus;
  /** Driver-view field of view. */
  viewWidth: ViewWidth;
  /** Doors, pillars and dash fade in the driver view (persisted). */
  seeThrough: boolean;
  steering: SteeringMode;
  overlays: boolean;
  muted: boolean;
  backup: boolean;
  toast: { text: string; kind: 'info' | 'warn' | 'bad' | 'good'; id: number } | null;
  guide: { index: number; total: number; title: string; detail: string; live: string } | null;
  demo: { status: DemoStatus; t: number; duration: number; speed: number; label: string; reason?: string; shifts: number };
  /** A car is slowing or waiting because of the player (null otherwise). */
  traffic: { waiting: boolean; patience: number } | null;
  /** Ambient traffic switched on (persisted). */
  trafficOn: boolean;
  result: (GradeResult & { practice: boolean; snapshot?: string }) | null;
  diagnostic: string | null;
  insets: InsetRect[];
  best: Record<string, BestRecord>;
  fps: number;
  /** Active replay playback (null while driving). */
  replay: ReplayHud | null;
  /** The last finished attempt available for replay on this level. */
  lastReplay: { duration: number; outcome: ReplayOutcome } | null;
  /** Video capture in progress: live REC or a replay export. */
  rec: { kind: 'live' | 'export'; t: number; total: number } | null;
  video: { aspect: VideoAspect; overlay: boolean; unsupported: string | null };
}

const GRADE_COLORS: Record<string, string> = { S: '#ffcc33', A: '#34c759', B: '#3ea6ff', C: '#ff9f0a', F: '#ff3b30' };
/** Seconds the end card stays on screen after a replay export reaches the end. */
const EXPORT_END_HOLD = 1.8;

const BEST_KEY = 'parking-sim:best:v1';
const TRAFFIC_KEY = 'parking-sim:traffic';
const VIEW_KEY = 'parking-sim:view-width';
const GLASS_KEY = 'parking-sim:see-through';
const STEERING_KEY = 'parking-sim:steering';

function loadViewWidth(): ViewWidth {
  try {
    const v = localStorage.getItem(VIEW_KEY) as ViewWidth | null;
    return v && VIEW_WIDTHS.includes(v) ? v : 'wide';
  } catch {
    return 'wide';
  }
}

function loadSeeThrough() {
  try {
    return localStorage.getItem(GLASS_KEY) !== '0';
  } catch {
    return true;
  }
}

function loadSteering(): SteeringMode {
  try {
    return localStorage.getItem(STEERING_KEY) === 'real' ? 'real' : 'easy';
  } catch {
    return 'easy';
  }
}

function loadTrafficOn() {
  try {
    return localStorage.getItem(TRAFFIC_KEY) !== '0';
  } catch {
    return true;
  }
}

function loadBest(): Record<string, BestRecord> {
  try {
    return JSON.parse(localStorage.getItem(BEST_KEY) ?? '{}');
  } catch {
    return {};
  }
}

function saveBest(b: Record<string, BestRecord>) {
  try {
    localStorage.setItem(BEST_KEY, JSON.stringify(b));
  } catch {
    /* storage unavailable (private mode) — best grades are a convenience */
  }
}

const GRADE_ORDER = ['F', 'C', 'B', 'A', 'S'];

export class Engine {
  readonly store: Store<HudState>;
  readonly scene: SceneManager;
  readonly sfx = new Sfx();
  readonly head = new HeadTracker();
  readonly input: InputManager;
  private sim!: Simulation;
  private built!: BuiltScenario;
  private def!: ScenarioDef;
  private guide: Guide | null = null;
  private raf = 0;
  private last = 0;
  private acc = 0;
  private hudTimer = 0;
  private toastId = 0;
  private toastUntil = 0;
  private backupManual: boolean | null = null;
  private demoPlan: DemoPlan | null = null;
  private demoT = 0;
  private demoReq = 0;
  private finished = false;
  /** Help or the menu is covering the view: the car, traffic, clock and demo stand still. */
  private paused = false;
  private smoother = new StepSmoother();
  private fpsAcc = { n: 0, t: 0, fps: 60 };
  private recorder: ReplayRecorder | null = null;
  private lastReplay: Replay | null = null;
  private player: ReplayPlayer | null = null;
  private trail: ReturnType<typeof buildTrail> = null;
  private trailOn = true;
  private resultBeforeReplay: HudState['result'] = null;
  private exporter: VideoExporter | null = null;
  private exportKind: 'live' | 'replay' | null = null;
  private exportHold = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.scene = new SceneManager(canvas);
    this.scene.onVehicleSource = (src) => this.store?.set({ vehicleSource: src });
    this.input = new InputManager((a) => !this.paused && this.onAction(a), () => this.vehicleSpec);
    this.store = new Store<HudState>({
      mode: 'learn', scenarioId: 'suburban-parallel', vehicleId: 'sedan', vehicleSource: 'procedural',
      speedKmh: 0, gear: 'D', steerDeg: 0, roadDeg: 0, holding: false, pdc: new Array(8).fill(Infinity), bill: 0, repairs: [], time: 0, shifts: 0,
      camera: 'top', head: 'off', viewWidth: loadViewWidth(), seeThrough: loadSeeThrough(), steering: loadSteering(), overlays: true, muted: false, backup: false, toast: null, guide: null,
      demo: { status: 'idle', t: 0, duration: 0, speed: 1, label: '', shifts: 0 },
      traffic: null, trafficOn: loadTrafficOn(), result: null, diagnostic: null, insets: [], best: loadBest(), fps: 60,
      replay: null, lastReplay: null, rec: null,
      video: { aspect: 'landscape', overlay: true, unsupported: typeof window === 'undefined' ? null : videoUnsupportedReason() },
    });
    this.scene.cameras.setViewWidth(this.store.get().viewWidth);
    this.scene.cameras.seeThrough = this.store.get().seeThrough;
    this.input.steering = this.store.get().steering;
    this.head.onChange = () => this.store.set({ head: this.head.status });
  }

  start() {
    this.input.attach();
    window.addEventListener('resize', this.onResize);
    document.addEventListener('visibilitychange', this.onVisibility);
    this.last = performance.now();
    const tick = (now: number) => {
      this.raf = requestAnimationFrame(tick);
      this.frame(now);
    };
    this.raf = requestAnimationFrame(tick);
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    this.input.detach();
    window.removeEventListener('resize', this.onResize);
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.exporter?.cancel();
    this.exporter = null;
    this.exitReplay(false);
    this.head.stop();
    this.scene.dispose();
    this.sfx.dispose();
  }

  private onResize = () => this.scene.resize();

  /** A hidden tab gets no animation frames: pause the capture rather than record a frozen picture. */
  private onVisibility = () => {
    if (!this.exporter) return;
    if (document.hidden) this.exporter.pause();
    else this.exporter.resume();
  };

  // -------------------------------------------------------------------------
  // Level management
  // -------------------------------------------------------------------------

  load(mode: Mode, scenarioId: string, vehicleId?: VehicleId) {
    const def = getScenario(scenarioId);
    const wanted: VehicleId = mode === 'challenge' ? def.vehicle : vehicleId ?? this.store.get().vehicleId;
    const vid = carFits(def, wanted) ? wanted : def.vehicle;
    if (vid !== wanted) this.toast(`The ${VEHICLES[wanted].name} doesn't fit this space — switched to the ${VEHICLES[vid].name}`, 'info', 4);
    // Close the running attempt (it becomes the replay) and any capture tied to it.
    if (this.exportKind === 'live') void this.stopCapture();
    else if (this.exportKind === 'replay') this.cancelExport(false);
    this.exitReplay(false);
    this.endAttempt();
    const r = this.lastReplay;
    if (r && (r.scenarioId !== scenarioId || r.vehicleId !== vid || r.mode !== mode)) this.lastReplay = null;
    this.def = def;
    this.built = buildScenario(def, vid);
    const st = this.store.get();
    this.sim = new Simulation(this.built, st.trafficOn);
    this.scene.setScenario(this.built, true);
    const sameLevel = st.scenarioId === scenarioId && st.mode === mode;
    const camera: CameraMode = sameLevel ? st.camera : mode === 'learn' ? 'top' : 'chase';
    this.scene.setCamera(camera);
    this.scene.overlays?.setLearnVisible(mode === 'learn' && st.overlays);
    this.guide = mode === 'learn' ? new Guide(guideSteps(def.maneuver, this.built.layout, this.built.spec)) : null;
    this.finished = false;
    this.backupManual = null;
    this.acc = 0;
    this.smoother.clear();
    this.recorder = new ReplayRecorder({ scenarioId, vehicleId: vid, mode, trafficOn: st.trafficOn });
    const demoKeep = sameLevel && st.vehicleId === vid && this.demoPlan?.found;
    if (!demoKeep) {
      this.demoPlan = null;
      this.demoReq++; // a plan still being solved for the last level must not land on this one
    }
    this.store.set({
      mode, scenarioId, vehicleId: vid, camera, result: null, diagnostic: null, repairs: [], bill: 0, shifts: 0, time: 0,
      replay: null, lastReplay: this.replaySummary(),
      demo: { status: this.demoPlan ? 'ready' : 'idle', t: 0, duration: this.demoPlan?.duration ?? 0, speed: st.demo.speed, label: '', shifts: this.demoPlan?.shifts ?? 0 },
    });
    if (this.demoPlan) this.showDemoPath(this.demoPlan);
    if (mode === 'learn' && !this.demoPlan) this.solveDemo(false);
  }

  reset() {
    const st = this.store.get();
    this.load(st.mode, st.scenarioId, st.vehicleId);
  }

  // -------------------------------------------------------------------------
  // Actions
  // -------------------------------------------------------------------------

  onAction(a: Action) {
    this.sfx.unlock();
    const st = this.store.get();
    if (st.result && a.type !== 'mute') {
      if (a.type === 'reset') this.reset();
      if (a.type === 'close') this.dismissResult();
      return;
    }
    if (this.player && (a.type === 'drive' || a.type === 'shift' || a.type === 'shiftStep' || a.type === 'demo')) return;
    switch (a.type) {
      case 'drive':
        if (st.demo.status === 'playing' || st.demo.status === 'paused') this.stopDemo(true);
        break;
      case 'shift':
        this.shift(a.gear);
        break;
      case 'shiftStep': {
        const i = GEARS.indexOf(this.sim.state.gear);
        this.shift(GEARS[Math.max(0, Math.min(3, i + a.dir))]);
        break;
      }
      case 'camera':
        this.setCamera(CAMERA_MODES[(CAMERA_MODES.indexOf(st.camera) + 1) % CAMERA_MODES.length]);
        break;
      case 'reset':
        this.reset();
        break;
      case 'overlays':
        this.setOverlays(!st.overlays);
        break;
      case 'backup':
        this.backupManual = !this.backupVisible();
        break;
      case 'mute':
        this.setMuted(!st.muted);
        break;
      case 'traffic':
        this.setTraffic(!st.trafficOn);
        break;
      case 'head':
        this.toggleHeadTracking();
        break;
      case 'view':
        this.setViewWidth(VIEW_WIDTHS[(VIEW_WIDTHS.indexOf(st.viewWidth) + 1) % VIEW_WIDTHS.length]);
        break;
      case 'seeThrough':
        this.setSeeThrough(!st.seeThrough);
        break;
      case 'steering':
        this.setSteering(st.steering === 'easy' ? 'real' : 'easy');
        break;
      case 'demo':
        if (st.mode === 'learn') this.toggleDemo();
        break;
    }
  }

  shift(gear: Gear) {
    this.sfx.unlock();
    if (this.player) return;
    if (this.isDemoActive()) this.stopDemo(true);
    if (this.finished) return;
    const r = this.sim.shift(gear);
    if (r.ok && gear === 'P') this.tryFinish();
    if (r.ok && gear !== 'R' && this.backupManual === true) this.backupManual = null;
  }

  /** Stand still while Help or the menu covers the view. */
  setPaused(on: boolean) {
    this.paused = on;
    if (on) this.input.releaseKeys();
  }

  /** The UI switched between the desktop HUD and the mobile (dual-stick) HUD. */
  setCompactUi(compact: boolean, sticks: boolean) {
    this.scene.cameras.compact = compact;
    if (sticks !== this.input.sticks.enabled) this.input.setSticks(sticks);
  }

  setCamera(c: CameraMode) {
    this.scene.setCamera(c);
    this.store.set({ camera: c });
  }

  /** Webcam head tracking on / off. Switching it on also switches to the driver's view. */
  toggleHeadTracking() {
    if (this.head.status !== 'off' && this.head.status !== 'denied' && this.head.status !== 'error') {
      this.head.stop();
      this.toast('Head tracking off', 'info', 1.2);
      return;
    }
    if (this.store.get().camera !== 'cockpit') this.setCamera('cockpit');
    this.toast('Head tracking: look straight at the screen…', 'info', 2);
    void this.head.start().then(() => {
      const st = this.head.status;
      if (st === 'denied') this.toast('Camera access was blocked — allow it in the browser to use head tracking', 'warn', 4);
      else if (st === 'error') this.toast('Head tracking could not start on this device', 'warn', 3);
    });
  }

  /** Driver-view width (Normal / Wide / Ultra-wide), remembered on this device. */
  setViewWidth(w: ViewWidth) {
    try {
      localStorage.setItem(VIEW_KEY, w);
    } catch {
      /* ignore */
    }
    this.scene.cameras.setViewWidth(w);
    this.store.set({ viewWidth: w });
    this.toast(`Driver view: ${VIEW_LABELS[w]}`, 'info', 1.2);
  }

  /** See-through doors, pillars and dash in the driver view, remembered on this device. */
  setSeeThrough(on: boolean) {
    try {
      localStorage.setItem(GLASS_KEY, on ? '1' : '0');
    } catch {
      /* ignore */
    }
    this.scene.cameras.seeThrough = on;
    this.store.set({ seeThrough: on });
    this.toast(on ? 'See-through car on' : 'See-through car off', 'info', 1.2);
  }

  /** Easy (quicker hands) or Real steering, remembered on this device. */
  setSteering(mode: SteeringMode) {
    try {
      localStorage.setItem(STEERING_KEY, mode);
    } catch {
      /* ignore */
    }
    this.input.steering = mode;
    this.store.set({ steering: mode });
    this.toast(mode === 'easy' ? 'Easy steering: quicker wheel' : 'Real steering: real-life wheel speed', 'info', 1.6);
  }

  setOverlays(on: boolean) {
    this.scene.overlays?.setLearnVisible(on && this.store.get().mode === 'learn');
    this.store.set({ overlays: on });
  }

  /** Traffic on/off, live: off clears the road at once, on resumes the spawn schedule. */
  setTraffic(on: boolean) {
    try {
      localStorage.setItem(TRAFFIC_KEY, on ? '1' : '0');
    } catch {
      /* ignore */
    }
    this.store.set({ trafficOn: on, traffic: on ? this.store.get().traffic : null });
    if (!this.player) this.sim.traffic?.setEnabled(on);
    this.toast(on ? 'Traffic on' : 'Traffic off — empty streets for practice', 'info', 1.6);
  }

  setMuted(m: boolean) {
    this.sfx.setMuted(m);
    this.store.set({ muted: m });
  }

  toggleBackup() {
    this.backupManual = !this.backupVisible();
  }

  zoom(f: number) {
    this.scene.cameras.zoomTop(f);
  }

  private backupVisible() {
    return this.backupManual ?? this.sim.state.gear === 'R';
  }

  private toast(text: string, kind: NonNullable<HudState['toast']>['kind'] = 'info', secs = 2.6) {
    this.toastUntil = performance.now() + secs * 1000;
    this.store.set({ toast: { text, kind, id: ++this.toastId } });
  }

  private tryFinish() {
    const spec = this.built.spec;
    const m = measurePark(spec, this.sim.state, this.sim.delta, this.built.layout.target);
    const st = this.store.get();
    if (!m.inside) {
      this.toast('Not inside the target space yet — keep going', 'warn');
      return;
    }
    const g = gradePark(m, {
      maneuver: this.def.maneuver, shifts: this.sim.shifts, time: this.sim.time, parTime: this.def.parTime,
      bill: this.sim.bill, trafficAngry: !!this.sim.traffic?.angry,
    });
    this.finished = true;
    if (g.grade !== 'F') this.sfx.success();
    const rep = this.recorder?.finish(g.grade === 'F' ? 'fail' : 'pass', { grade: g.grade, score: g.score, bill: g.bill, time: g.time });
    this.recorder = null;
    if (rep) this.lastReplay = rep;
    let snapshot: string | undefined;
    try {
      snapshot = this.scene.snapshot(this.sim.time);
    } catch {
      snapshot = undefined;
    }
    const practice = st.mode === 'learn';
    if (!practice) {
      const best = { ...st.best };
      const prev = best[this.def.id];
      if (!prev || GRADE_ORDER.indexOf(g.grade) > GRADE_ORDER.indexOf(prev.grade) || (prev.grade === g.grade && g.score > prev.score)) {
        best[this.def.id] = { grade: g.grade, score: g.score, time: Math.round(g.time * 10) / 10, bill: g.bill };
        saveBest(best);
        this.store.set({ best });
      }
    }
    this.store.set({ result: { ...g, practice, snapshot }, lastReplay: this.replaySummary() });
  }

  /** Put the result card away and let the player drive on (P shows a fresh result). */
  dismissResult() {
    this.finished = false;
    this.store.set({ result: null });
  }

  // -------------------------------------------------------------------------
  // Auto-Demo
  // -------------------------------------------------------------------------

  private isDemoActive() {
    const s = this.store.get().demo.status;
    return s === 'playing' || s === 'paused';
  }

  solveDemo(autoplay: boolean) {
    const st = this.store.get();
    const req = ++this.demoReq;
    this.store.set({ demo: { ...st.demo, status: 'solving', reason: undefined } });
    requestDemo(st.scenarioId, st.vehicleId).then((plan) => {
      if (req !== this.demoReq) return;
      const cur = this.store.get();
      if (!plan.found) {
        this.store.set({ demo: { ...cur.demo, status: 'failed', reason: plan.reason } });
        return;
      }
      this.demoPlan = plan;
      this.showDemoPath(plan);
      this.store.set({ demo: { ...cur.demo, status: 'ready', duration: plan.duration, t: 0, shifts: plan.shifts } });
      if (autoplay) this.playDemo();
    });
  }

  private showDemoPath(plan: DemoPlan) {
    const off = bodyCenterOffset(this.built.spec);
    const pts = plan.frames.filter((_, i) => i % 6 === 0).map((f) => localToWorld(f, 0, off));
    this.scene.overlays?.setDemoPath(pts);
  }

  toggleDemo() {
    const st = this.store.get();
    if (st.demo.status === 'playing') return this.pauseDemo();
    if (st.demo.status === 'paused') return this.resumeDemo();
    if (st.demo.status === 'ready') return this.playDemo();
    if (st.demo.status === 'idle' || st.demo.status === 'failed') this.solveDemo(true);
  }

  playDemo() {
    if (!this.demoPlan) return;
    // Fresh car at the plan's first frame; same physics state object as manual driving.
    const st = this.store.get();
    this.endAttempt();
    this.sim = new Simulation(this.built, st.trafficOn);
    // The scripted demo car can't yield, so traffic queues before the stretch its path crosses (other lanes flow).
    const plan = this.demoPlan;
    const polys = plan.frames.filter((_, i) => i % 6 === 0).map((f) => vehicleFootprint(this.built.spec, f, 0.8));
    this.sim.traffic?.holdForDemo(polys);
    this.recorder = new ReplayRecorder({ scenarioId: st.scenarioId, vehicleId: st.vehicleId, mode: st.mode, trafficOn: st.trafficOn });
    this.finished = false;
    this.demoT = 0;
    const f0 = this.demoPlan.frames[0];
    Object.assign(this.sim.state, { x: f0.x, z: f0.z, heading: f0.heading, steerWheel: f0.steerWheel, gear: f0.gear, v: 0 });
    this.store.set({ result: null, diagnostic: null, lastReplay: this.replaySummary(), demo: { ...st.demo, status: 'playing', t: 0, duration: this.demoPlan.duration } });
    if (st.camera === 'cockpit') this.setCamera('top');
  }

  pauseDemo() {
    const st = this.store.get();
    if (st.demo.status === 'playing') this.store.set({ demo: { ...st.demo, status: 'paused' } });
  }

  resumeDemo() {
    const st = this.store.get();
    if (st.demo.status === 'paused') {
      if (this.demoT >= (this.demoPlan?.duration ?? 0) - 1e-3) this.demoT = 0;
      this.store.set({ demo: { ...st.demo, status: 'playing' } });
    }
  }

  setDemoSpeed(speed: number) {
    const st = this.store.get();
    this.store.set({ demo: { ...st.demo, speed } });
  }

  seekDemo(t: number) {
    if (!this.demoPlan) return;
    const st = this.store.get();
    if (st.demo.status !== 'playing' && st.demo.status !== 'paused') this.playDemo();
    this.demoT = Math.max(0, Math.min(this.demoPlan.duration, t));
    const f = sampleDemo(this.demoPlan, this.demoT);
    if (f) this.sim.applyDemoFrame(f, 0);
    this.store.set({ demo: { ...this.store.get().demo, status: 'paused', t: this.demoT } });
  }

  /** Hand control back to the driver at the current demo pose. */
  stopDemo(takeOver: boolean) {
    const st = this.store.get();
    if (takeOver) this.sim.state.v = 0;
    this.sim.traffic?.resumeLanes();
    this.store.set({ demo: { ...st.demo, status: this.demoPlan ? 'ready' : 'idle', t: 0 } });
    if (takeOver) this.toast('You have control', 'info', 1.5);
  }

  // -------------------------------------------------------------------------
  // Replay
  // -------------------------------------------------------------------------

  /** Close the running attempt; it becomes the replay unless it is too short. */
  private endAttempt() {
    const rep = this.recorder?.finish('incomplete');
    this.recorder = null;
    if (rep) this.lastReplay = rep;
  }

  private replaySummary(): HudState['lastReplay'] {
    const r = this.lastReplay;
    return r ? { duration: r.duration, outcome: r.outcome } : null;
  }

  private replayHud(): ReplayHud {
    const p = this.player!;
    return {
      playing: p.playing,
      t: p.t,
      duration: p.duration,
      speed: p.speed,
      loop: p.loop,
      trail: this.trailOn,
      outcome: p.replay.outcome,
      events: p.replay.events.filter((e) => e.kind === 'hard' || e.kind === 'curb' || e.kind === 'curb-soft').map((e) => ({ t: e.t, kind: e.kind, label: e.label })),
    };
  }

  /** Watch the last attempt (from the result card or the HUD). Driving is paused, not reset. */
  watchReplay() {
    const rep = this.lastReplay;
    if (!rep || this.player) return;
    this.sfx.unlock();
    if (this.isDemoActive()) this.stopDemo(false);
    this.resultBeforeReplay = this.store.get().result;
    this.player = new ReplayPlayer(rep, new Simulation(this.built, false));
    this.player.apply();
    this.showTrail();
    this.store.set({ result: null, diagnostic: null, replay: this.replayHud() });
  }

  /** Leave replay: back to the result card it came from, or back to driving. */
  exitReplay(restoreResult = true) {
    if (!this.player) return;
    if (this.exportKind === 'replay') this.cancelExport(false);
    this.player = null;
    this.showTrail();
    const result = restoreResult ? this.resultBeforeReplay : null;
    this.resultBeforeReplay = null;
    this.store.set({ replay: null, ...(result ? { result } : {}) });
  }

  toggleReplay() {
    const p = this.player;
    if (!p || this.exportKind === 'replay') return;
    if (!p.playing && p.atEnd) p.seek(0);
    p.playing = !p.playing;
    this.store.set({ replay: this.replayHud() });
  }

  seekReplay(t: number) {
    const p = this.player;
    if (!p || this.exportKind === 'replay') return;
    p.seek(t);
    p.apply();
    this.store.set({ replay: this.replayHud() });
  }

  setReplaySpeed(speed: number) {
    if (!this.player || this.exportKind === 'replay') return;
    this.player.speed = speed;
    this.store.set({ replay: this.replayHud() });
  }

  toggleReplayLoop() {
    if (!this.player) return;
    this.player.loop = !this.player.loop;
    this.store.set({ replay: this.replayHud() });
  }

  toggleTrail() {
    this.trailOn = !this.trailOn;
    this.showTrail();
    if (this.player) this.store.set({ replay: this.replayHud() });
  }

  private showTrail() {
    const want = !!this.player && this.trailOn;
    if (want && !this.trail && this.player) {
      const hits = this.player.replay.events.filter((e) => (e.kind === 'hard' || e.kind === 'curb') && e.point).map((e) => e.point!);
      this.trail = buildTrail(this.player.path(), hits);
      if (this.trail) this.scene.scene.add(this.trail);
    } else if (!want && this.trail) {
      disposeTrail(this.trail);
      this.trail = null;
    }
  }

  /** Re-fire sounds and sparks as playback passes timeline events. */
  private replayEvent(e: ReturnType<ReplayPlayer['advance']>[number]) {
    switch (e.kind) {
      case 'shift':
        this.sfx.gearClick();
        break;
      case 'hard':
        this.sfx.crash(e.speedKmh ?? 3);
        if (e.point) this.scene.burst(e.point, 0.45, e.normal ?? { x: 0, z: 0 }, e.speedKmh ?? 3);
        this.toast(`Contact: ${e.label}  +$${e.cost.toLocaleString('en-US')}`, 'bad', 2);
        break;
      case 'curb':
      case 'curb-soft':
        this.sfx.curbThud(e.kind === 'curb-soft');
        if (e.kind === 'curb' && e.point) this.scene.burst(e.point, 0.12, { x: 0, z: 0 }, 1);
        break;
      case 'horn':
        this.sfx.horn(!!e.long, this.hornGain(e.at));
        break;
    }
  }

  // -------------------------------------------------------------------------
  // Video capture
  // -------------------------------------------------------------------------

  setVideoAspect(aspect: VideoAspect) {
    if (this.exporter) return;
    this.store.set({ video: { ...this.store.get().video, aspect } });
  }

  setVideoOverlay(overlay: boolean) {
    this.store.set({ video: { ...this.store.get().video, overlay } });
  }

  private startCapture(kind: 'live' | 'replay'): boolean {
    if (this.exporter) return false;
    const reason = videoUnsupportedReason();
    if (reason) {
      this.toast(reason, 'warn', 4);
      return false;
    }
    try {
      this.exporter = new VideoExporter(
        this.scene.renderer.domElement,
        this.store.get().video.aspect,
        this.sfx.captureTrack(),
        () => this.sfx.releaseCapture(),
        () => this.videoOverlay(),
      );
    } catch (err) {
      this.toast(`Video recording failed to start: ${(err as Error).message}`, 'warn', 4);
      return false;
    }
    this.exportKind = kind;
    this.exportHold = 0;
    this.store.set({ rec: { kind: kind === 'live' ? 'live' : 'export', t: 0, total: kind === 'replay' ? (this.player?.duration ?? 0) : 0 } });
    return true;
  }

  /** REC button: start capturing the live view, or stop and download. */
  toggleRec() {
    if (this.exportKind === 'live') return void this.stopCapture();
    if (this.exporter) return;
    if (this.startCapture('live')) this.toast('Recording — press REC again to save the video', 'info', 2);
  }

  /** Export the whole replay once at 1×, from the start, with the current camera. */
  exportReplay() {
    const p = this.player;
    if (!p || this.exporter) return;
    p.seek(0);
    p.speed = 1;
    p.loop = false;
    p.playing = true;
    p.apply();
    if (!this.startCapture('replay')) p.playing = false;
    this.store.set({ replay: this.replayHud() });
  }

  cancelExport(notify = true) {
    if (this.exportKind !== 'replay' || !this.exporter) return;
    this.exporter.cancel();
    this.exporter = null;
    this.exportKind = null;
    if (this.player) this.player.playing = false;
    this.store.set({ rec: null, ...(this.player ? { replay: this.replayHud() } : {}) });
    if (notify) this.toast('Export cancelled', 'info', 1.5);
  }

  /** Stop the current capture, encode and download it. */
  private async stopCapture() {
    const ex = this.exporter;
    if (!ex) return;
    const kind = this.exportKind;
    const outcome = this.player?.replay.outcome;
    const level = this.store.get().scenarioId;
    this.exporter = null;
    this.exportKind = null;
    this.store.set({ rec: null });
    const res = await ex.stop();
    if (!res) {
      this.toast('Nothing was recorded', 'warn');
      return;
    }
    const name = videoFileName(level, kind === 'live' ? 'live' : outcome === 'pass' ? 'pass' : 'fail', res.ext);
    downloadBlob(res.blob, name);
    this.toast(`Saved ${name} (${formatBytes(res.blob.size)})${ex.hasAudio ? '' : ' · no audio'}`, 'good', 4);
  }

  /** What the export overlay shows (null when the overlay is switched off). */
  private videoOverlay(): VideoOverlay | null {
    const st = this.store.get();
    if (!st.video.overlay) return null;
    const p = this.player;
    const sim = p ? p.sim : this.sim;
    const bill = p ? p.bill : sim.bill;
    const chip = `${(Math.abs(sim.state.v) * 3.6).toFixed(1)} km/h · ${sim.state.gear} · repairs $${bill.toLocaleString('en-US')}`;
    let endCard: VideoOverlay['endCard'] = null;
    const result = p ? (p.atEnd && !p.playing ? (p.replay.result ?? null) : undefined) : st.result;
    if (result) endCard = { headline: `Grade ${result.grade} · ${result.score}/100`, detail: `${result.time.toFixed(1)} s · repair bill $${result.bill.toLocaleString('en-US')}`, color: GRADE_COLORS[result.grade] ?? '#3ea6ff' };
    else if (result === null) endCard = { headline: 'Attempt ended', detail: `Repair bill $${bill.toLocaleString('en-US')} · not parked`, color: '#93a4b6' };
    return {
      title: `${this.def.index}. ${this.def.name}`,
      subtitle: `ParkSim 3D · ${p ? 'Replay' : st.mode === 'learn' ? 'Learn' : 'Challenge'}`,
      chip,
      endCard,
    };
  }

  // -------------------------------------------------------------------------
  // Frame
  // -------------------------------------------------------------------------

  private frame(now: number) {
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    if (!this.sim) return;
    this.input.pollGamepad(); // may reset or finish the attempt, so before reading any state
    const st = this.store.get();
    const player = this.player;
    const sim = player ? player.sim : this.sim;

    this.fpsAcc.n++;
    this.fpsAcc.t += dt;
    if (this.fpsAcc.t >= 1) {
      this.fpsAcc.fps = Math.round(this.fpsAcc.n / this.fpsAcc.t);
      this.fpsAcc.n = 0;
      this.fpsAcc.t = 0;
    }

    let label = st.demo.label;
    const driving = !player && st.demo.status !== 'playing' && st.demo.status !== 'paused' && !st.result;
    if (!driving) this.smoother.clear();
    if (player) {
      // Replay: the live attempt is frozen; the replay sim is posed from keyframes.
      const crossed = player.advance(dt);
      player.apply();
      for (const e of crossed) this.replayEvent(e);
      if (this.exportKind === 'replay' && !player.playing && player.atEnd && (this.exportHold += dt) >= EXPORT_END_HOLD) void this.stopCapture();
    } else if (this.paused) {
      // Nothing moves.
    } else if (st.demo.status === 'playing' && this.demoPlan) {
      const step = dt * st.demo.speed;
      this.demoT = Math.min(this.demoPlan.duration, this.demoT + step);
      const f = sampleDemo(this.demoPlan, this.demoT);
      if (f) {
        // Traffic keeps moving (and yielding) around the demo car in fixed steps.
        const n = Math.max(1, Math.ceil(step / FIXED_DT - 1e-6));
        for (let i = 0; i < n; i++) {
          sim.time += step / n;
          sim.stepTraffic(step / n);
        }
        sim.applyDemoFrame(f, step);
      }
      label = this.demoPlan.legs.find((l) => this.demoT >= l.t0 && this.demoT < l.t1)?.label ?? label;
      if (this.demoT >= this.demoPlan.duration) this.store.set({ demo: { ...st.demo, status: 'paused', t: this.demoT, label } });
    } else if (driving) {
      this.acc += dt;
      while (this.acc >= FIXED_DT) {
        const e0 = sim.events.length;
        sim.input = this.input.sample(FIXED_DT, sim.state.steerWheel, sim.state.gear, sim.state.v);
        this.smoother.capture(sim);
        sim.step(FIXED_DT);
        // After a closed result card the next recording starts when the car leaves P.
        if (!this.recorder && sim.state.gear !== 'P') this.recorder = new ReplayRecorder({ scenarioId: st.scenarioId, vehicleId: st.vehicleId, mode: st.mode, trafficOn: st.trafficOn });
        this.recorder?.record(sim, this.input.braking || (sim.state.v === 0 && sim.state.gear !== 'P'), e0);
        this.acc -= FIXED_DT;
      }
    }
    this.scene.cameras.glance = this.input.glance;

    // Events → audio / effects / HUD.
    for (const e of sim.events) {
      switch (e.type) {
        case 'shift':
          this.sfx.gearClick();
          break;
        case 'interlock':
          this.sfx.interlockChime();
          this.toast(`Gear interlock: ${e.reason} (< 1.5 km/h)`, 'warn');
          break;
        case 'curb':
          this.sfx.curbThud(e.soft);
          if (!e.soft) {
            this.scene.burst(e.point, 0.12, { x: 0, z: 0 }, 1);
            this.toast(`Curb rash  +$180`, 'bad');
          } else this.toast('Tire touched the curb', 'info', 1.4);
          break;
        case 'crash':
          this.sfx.crash(e.speedKmh);
          this.scene.burst(e.point, 0.45, e.normal, e.speedKmh);
          this.toast(`Contact: ${e.label}  +$${e.cost.toLocaleString('en-US')}`, 'bad', 3);
          if (st.mode === 'learn') this.store.set({ diagnostic: e.explanation });
          break;
        case 'horn':
          this.sfx.horn(e.long, this.hornGain(e.at));
          break;
      }
    }
    sim.events.length = 0;

    // Learn-mode guided steps.
    const pdcMin = Math.min(...sim.pdc);
    if (this.guide && !player && st.demo.status !== 'playing') this.guide.update(guideContext(sim.spec, sim.state, this.built.layout, pdcMin));

    const backup = this.backupManual ?? sim.state.gear === 'R';
    const focus = st.mode === 'learn' ? { x: this.built.layout.target.cx, z: this.built.layout.target.cz } : undefined;
    const brake = player ? player.brakeLight : this.input.braking || (sim.state.v === 0 && sim.state.gear !== 'P');
    const cams = this.scene.cameras;
    cams.head.active = this.head.active;
    cams.head.yaw = this.head.viewYaw;
    cams.head.pitch = this.head.viewPitch;
    this.smoother.draw(sim, this.acc / FIXED_DT, () => {
      this.scene.update(sim, this.paused ? 0 : dt, { brake, backup, focus, bill: player ? player.bill : sim.bill });
      this.scene.render(now / 1000);
      // Copy the frame into the video while the WebGL drawing buffer is still valid.
      if (this.exporter) this.exporter.drawFrame(this.scene.screenX(sim.bodyCenter()));
    });

    const still = this.paused && !player;
    const dry = !still && Math.abs(sim.state.v) < 0.15 ? Math.abs(sim.steerRate) : 0;
    this.sfx.update({
      running: true, speed: still ? 0 : sim.state.v, throttle: still ? 0 : sim.input.throttle, dryScrub: dry,
      pdcMin, pdcPeriod: still || sim.state.gear === 'P' ? Infinity : beepPeriod(pdcMin),
    });

    // HUD snapshot at ~20 Hz.
    this.hudTimer -= dt;
    if (this.hudTimer <= 0) {
      this.hudTimer = 0.05;
      const g = this.guide?.current;
      const ctx = this.guide && !player ? guideContext(sim.spec, sim.state, this.built.layout, pdcMin) : null;
      this.store.set({
        speedKmh: Math.abs(sim.state.v) * 3.6,
        gear: sim.state.gear,
        steerDeg: (sim.state.steerWheel * 180) / Math.PI,
        holding: player ? player.brakeLight : this.input.holding,
        roadDeg: ((sim.state.steerWheel / steeringRatio(sim.spec)) * 180) / Math.PI,
        pdc: sim.pdc.map((d) => (d < PDC_RANGE ? d : Infinity)),
        bill: player ? player.bill : sim.bill,
        repairs: this.sim.repairs,
        time: player ? player.t : sim.time,
        shifts: player ? player.shifts : sim.shifts,
        backup,
        insets: this.scene.cameras.insets,
        traffic: !player ? (sim.traffic?.hud() ?? null) : null,
        replay: player ? this.replayHud() : null,
        rec: this.exporter
          ? { kind: this.exportKind === 'live' ? 'live' : 'export', t: this.exporter.elapsed, total: this.exportKind === 'replay' && player ? player.duration : 0 }
          : null,
        guide: this.guide
          ? g
            ? { index: this.guide.index, total: this.guide.steps.length, title: g.title, detail: g.detail, live: g.live && ctx ? g.live(ctx) : '' }
            : { index: this.guide.steps.length, total: this.guide.steps.length, title: 'Parked!', detail: 'Shift to P to see your result, or press R to try again.', live: '' }
          : null,
        demo: { ...this.store.get().demo, t: this.demoT, label },
        toast: performance.now() > this.toastUntil ? null : this.store.get().toast,
        fps: this.fpsAcc.fps,
      });
    }
  }

  /** Horn loudness by distance from the player's car (the listener). */
  private hornGain(at?: Vec2) {
    if (!at) return 1;
    const c = (this.player?.sim ?? this.sim).bodyCenter();
    return Math.min(1, 1 / (1 + Math.max(0, Math.hypot(at.x - c.x, at.z - c.z) - 4) / 10));
  }

  /** Hand-wheel angle on screen right now (live drive, Auto-Demo or replay), rad, + = left. */
  get steerWheelNow(): number {
    return (this.player ? this.player.sim : this.sim)?.state.steerWheel ?? 0;
  }

  get vehicleSpec() {
    return this.built?.spec ?? VEHICLES.sedan;
  }
}
