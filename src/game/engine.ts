// Game engine: owns the simulation, scene, audio, input and Auto-Demo; runs
// the fixed 60 Hz physics loop and publishes HUD snapshots to the React store.

import { FIXED_DT, GEARS, localToWorld, type Gear } from '../physics/ackermann';
import { beepPeriod, PDC_RANGE } from '../physics/sensors';
import { buildScenario, getScenario, type BuiltScenario, type ScenarioDef } from '../levels/scenarios';
import { bodyCenterOffset, steeringRatio, VEHICLES, type VehicleId } from '../levels/vehicles';
import { SceneManager } from '../render/sceneManager';
import { CAMERA_MODES, type CameraMode, type InsetRect } from '../render/cameraRig';
import { Sfx } from '../audio/sfx';
import { Simulation, type RepairItem } from './simulation';
import { InputManager, type Action } from './input';
import { gradePark, measurePark, type GradeResult } from './grading';
import { Store } from './store';
import { sampleDemo, type DemoPlan } from '../learn/demoSolver';
import { requestDemo } from '../learn/demoClient';
import { Guide, guideContext, guideSteps } from '../learn/guide';

export type Mode = 'learn' | 'challenge';
export type DemoStatus = 'idle' | 'solving' | 'ready' | 'failed' | 'playing' | 'paused';

export interface BestRecord {
  grade: string;
  score: number;
  time: number;
  bill: number;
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
  pdc: number[];
  bill: number;
  repairs: RepairItem[];
  time: number;
  shifts: number;
  camera: CameraMode;
  overlays: boolean;
  muted: boolean;
  backup: boolean;
  toast: { text: string; kind: 'info' | 'warn' | 'bad' | 'good'; id: number } | null;
  guide: { index: number; total: number; title: string; detail: string; live: string } | null;
  demo: { status: DemoStatus; t: number; duration: number; speed: number; label: string; reason?: string; shifts: number };
  traffic: { waiting: boolean; patience: number } | null;
  result: (GradeResult & { practice: boolean; snapshot?: string }) | null;
  diagnostic: string | null;
  insets: InsetRect[];
  best: Record<string, BestRecord>;
  fps: number;
}

const BEST_KEY = 'parking-sim:best:v1';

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
  private fpsAcc = { n: 0, t: 0, fps: 60 };

  constructor(canvas: HTMLCanvasElement) {
    this.scene = new SceneManager(canvas);
    this.scene.onVehicleSource = (src) => this.store?.set({ vehicleSource: src });
    this.input = new InputManager((a) => this.onAction(a));
    this.store = new Store<HudState>({
      mode: 'learn', scenarioId: 'suburban-parallel', vehicleId: 'sedan', vehicleSource: 'procedural',
      speedKmh: 0, gear: 'D', steerDeg: 0, roadDeg: 0, pdc: new Array(8).fill(Infinity), bill: 0, repairs: [], time: 0, shifts: 0,
      camera: 'top', overlays: true, muted: false, backup: false, toast: null, guide: null,
      demo: { status: 'idle', t: 0, duration: 0, speed: 1, label: '', shifts: 0 },
      traffic: null, result: null, diagnostic: null, insets: [], best: loadBest(), fps: 60,
    });
  }

  start() {
    this.input.attach();
    window.addEventListener('resize', this.onResize);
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
    this.scene.dispose();
    this.sfx.dispose();
  }

  private onResize = () => this.scene.resize();

  // -------------------------------------------------------------------------
  // Level management
  // -------------------------------------------------------------------------

  load(mode: Mode, scenarioId: string, vehicleId?: VehicleId) {
    const def = getScenario(scenarioId);
    const vid: VehicleId = mode === 'challenge' ? def.vehicle : vehicleId ?? this.store.get().vehicleId;
    this.def = def;
    this.built = buildScenario(def, vid);
    this.sim = new Simulation(this.built, mode === 'challenge');
    this.scene.setScenario(this.built, true);
    const st = this.store.get();
    const sameLevel = st.scenarioId === scenarioId && st.mode === mode;
    const camera: CameraMode = sameLevel ? st.camera : mode === 'learn' ? 'top' : 'chase';
    this.scene.setCamera(camera);
    this.scene.overlays?.setLearnVisible(mode === 'learn' && st.overlays);
    this.guide = mode === 'learn' ? new Guide(guideSteps(def.maneuver, this.built.layout, this.built.spec)) : null;
    this.finished = false;
    this.backupManual = null;
    this.acc = 0;
    const demoKeep = sameLevel && st.vehicleId === vid && this.demoPlan?.found;
    if (!demoKeep) this.demoPlan = null;
    this.store.set({
      mode, scenarioId, vehicleId: vid, camera, result: null, diagnostic: null, repairs: [], bill: 0, shifts: 0, time: 0,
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
      return;
    }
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
      case 'demo':
        if (st.mode === 'learn') this.toggleDemo();
        break;
    }
  }

  shift(gear: Gear) {
    this.sfx.unlock();
    if (this.isDemoActive()) this.stopDemo(true);
    if (this.finished) return;
    const r = this.sim.shift(gear);
    if (r.ok && gear === 'P') this.tryFinish();
    if (r.ok && gear !== 'R' && this.backupManual === true) this.backupManual = null;
  }

  setCamera(c: CameraMode) {
    this.scene.setCamera(c);
    this.store.set({ camera: c });
  }

  setOverlays(on: boolean) {
    this.scene.overlays?.setLearnVisible(on && this.store.get().mode === 'learn');
    this.store.set({ overlays: on });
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
    if (!m.inside && st.mode === 'challenge') {
      this.toast('Not inside the target space yet — keep going', 'warn');
      return;
    }
    const g = gradePark(m, {
      maneuver: this.def.maneuver, shifts: this.sim.shifts, time: this.sim.time, parTime: this.def.parTime,
      bill: this.sim.bill, trafficAngry: !!this.sim.traffic?.angry,
    });
    this.finished = true;
    if (g.grade !== 'F') this.sfx.success();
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
    this.store.set({ result: { ...g, practice, snapshot } });
  }

  dismissResult() {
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
    this.sim = new Simulation(this.built, false);
    this.finished = false;
    this.demoT = 0;
    const f0 = this.demoPlan.frames[0];
    Object.assign(this.sim.state, { x: f0.x, z: f0.z, heading: f0.heading, steerWheel: f0.steerWheel, gear: f0.gear, v: 0 });
    this.store.set({ result: null, diagnostic: null, demo: { ...st.demo, status: 'playing', t: 0, duration: this.demoPlan.duration } });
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
    this.store.set({ demo: { ...st.demo, status: this.demoPlan ? 'ready' : 'idle', t: 0 } });
    if (takeOver) this.toast('You have control', 'info', 1.5);
  }

  // -------------------------------------------------------------------------
  // Frame
  // -------------------------------------------------------------------------

  private frame(now: number) {
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    if (!this.sim) return;
    const st = this.store.get();
    const sim = this.sim;

    this.fpsAcc.n++;
    this.fpsAcc.t += dt;
    if (this.fpsAcc.t >= 1) {
      this.fpsAcc.fps = Math.round(this.fpsAcc.n / this.fpsAcc.t);
      this.fpsAcc.n = 0;
      this.fpsAcc.t = 0;
    }

    let label = st.demo.label;
    if (st.demo.status === 'playing' && this.demoPlan) {
      const step = dt * st.demo.speed;
      this.demoT = Math.min(this.demoPlan.duration, this.demoT + step);
      const f = sampleDemo(this.demoPlan, this.demoT);
      if (f) {
        sim.time += step;
        sim.applyDemoFrame(f, step);
      }
      label = this.demoPlan.legs.find((l) => this.demoT >= l.t0 && this.demoT < l.t1)?.label ?? label;
      if (this.demoT >= this.demoPlan.duration) this.store.set({ demo: { ...st.demo, status: 'paused', t: this.demoT, label } });
    } else if (st.demo.status !== 'paused' && !st.result) {
      this.acc += dt;
      while (this.acc >= FIXED_DT) {
        sim.input = this.input.sample(FIXED_DT, sim.state.steerWheel);
        sim.step(FIXED_DT);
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
          this.sfx.horn(e.long);
          break;
        case 'flash':
          this.scene.flashNpc(sim.time);
          break;
      }
    }
    sim.events.length = 0;

    // Learn-mode guided steps.
    const pdcMin = Math.min(...sim.pdc);
    if (this.guide && st.demo.status !== 'playing') this.guide.update(guideContext(sim.spec, sim.state, this.built.layout, pdcMin));

    const backup = this.backupVisible();
    const focus = st.mode === 'learn' ? { x: this.built.layout.target.cx, z: this.built.layout.target.cz } : undefined;
    this.scene.update(sim, dt, { brake: this.input.braking || (sim.state.v === 0 && sim.state.gear !== 'P'), backup, focus });
    this.scene.render(now / 1000);

    const dry = Math.abs(sim.state.v) < 0.15 ? Math.abs(sim.steerRate) : 0;
    this.sfx.update({
      running: true, speed: sim.state.v, throttle: sim.input.throttle, dryScrub: dry,
      pdcMin, pdcPeriod: sim.state.gear === 'P' ? Infinity : beepPeriod(pdcMin),
    });

    // HUD snapshot at ~20 Hz.
    this.hudTimer -= dt;
    if (this.hudTimer <= 0) {
      this.hudTimer = 0.05;
      const g = this.guide?.current;
      const ctx = this.guide ? guideContext(sim.spec, sim.state, this.built.layout, pdcMin) : null;
      this.store.set({
        speedKmh: Math.abs(sim.state.v) * 3.6,
        gear: sim.state.gear,
        steerDeg: (sim.state.steerWheel * 180) / Math.PI,
        roadDeg: ((sim.state.steerWheel / steeringRatio(sim.spec)) * 180) / Math.PI,
        pdc: sim.pdc.map((d) => (d < PDC_RANGE ? d : Infinity)),
        bill: sim.bill,
        repairs: sim.repairs,
        time: sim.time,
        shifts: sim.shifts,
        backup,
        insets: this.scene.cameras.insets,
        traffic: sim.traffic && sim.traffic.active ? { waiting: sim.traffic.waiting, patience: sim.traffic.patience } : null,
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

  get vehicleSpec() {
    return this.built?.spec ?? VEHICLES.sedan;
  }
}
