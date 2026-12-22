// Keyboard + touch input → DriverInput and discrete actions.
//
// Driving is hold-to-move / release-to-stop on every device. W/↑ (or the
// right stick pushed up) moves forward, S/↓ (stick down) moves backward, and
// letting go makes the drivetrain brake smoothly to 0 km/h and hold (no idle
// creep). Asking for the other direction while rolling first stops the car;
// after a short pause at zero the gearbox flips D↔R (from P or N it shifts
// straight away). Space is the handbrake. Auto-shifts only happen at a
// standstill, so they go through the normal interlock and count as gear
// changes like manual ones.
//
// The keyboard pedal starts at a crawl and builds slowly while held (a quick
// tap is stretched to a short pulse, so it nudges the car several centimetres);
// A/D turn the wheel gently at first and speed up while held;
// the stick / gamepad pedal follows the deflection (slight push = crawl, full
// push = top parking speed). The left stick's X is a steering-wheel target
// (deadzone + precision curve, springs back to centre on release).
import { MAX_FORWARD_SPEED, MAX_REVERSE_SPEED, type DriverInput, type Gear } from '../physics/ackermann';
import { VEHICLES, maxWheelAngle, type CarSpec } from '../levels/vehicles';

export type Action =
  | { type: 'shift'; gear: Gear }
  | { type: 'shiftStep'; dir: -1 | 1 }
  | { type: 'camera' }
  | { type: 'reset' }
  | { type: 'overlays' }
  | { type: 'backup' }
  | { type: 'mute' }
  | { type: 'traffic' }
  | { type: 'view' }
  | { type: 'seeThrough' }
  | { type: 'steering' }
  | { type: 'head' }
  | { type: 'demo' }
  | { type: 'close' } // put the result card away
  | { type: 'drive' }; // any driving key (takes over from the Auto-Demo)

/** Below this speed (m/s) the car counts as stopped for an auto-shift. */
const AUTO_SHIFT_SPEED = 0.05;
/** Pause at zero before D↔R flips after a stop, so a direction change feels deliberate. */
export const AUTO_SHIFT_DELAY = 0.15;

/** Keyboard pedal: starts at a crawl, builds to full while held; a tap lasts at least NUDGE_TIME. */
export const KB = { start: 0.1, rise: 0.22, nudgeTime: 0.2 } as const;

export type SteeringMode = 'easy' | 'real';

/**
 * How your hands reach the steering wheel; the car itself steers the same in both.
 * Keyboard: a tap turns the wheel gently, holding builds to `max` of the full rate
 * over `ramp` s, and turning back toward straight runs `unwind` times quicker.
 * `quick` lifts the hand-speed limit; `gear` is wheel degrees per degree of thumb
 * on the touch wheel.
 */
export const STEERING = {
  easy: { start: 0.25, max: 1.2, ramp: 0.5, unwind: 1.5, quick: 1.8, gear: 2 },
  real: { start: 0.25, max: 0.8, ramp: 0.9, unwind: 1, quick: 1, gear: 1 },
} as const;

/** Stick tuning shared by the on-screen sticks and gamepads. */
export const STICK = {
  /** Left stick: centre deadzone (fraction of full travel) and response exponent. */
  steerDeadzone: 0.08,
  steerExponent: 1.35,
  /** Right stick: |y| at or below this is the stop-and-hold band. */
  driveBand: 0.18,
  driveExponent: 1.25,
} as const;

/** Left-stick X (−1 … +1, + = right) → steering command in −1 … +1 (+ = right) with deadzone and precision curve. */
export function steerCurve(x: number): number {
  const a = Math.abs(x);
  if (a <= STICK.steerDeadzone) return 0;
  return Math.sign(x) * Math.pow(Math.min(1, (a - STICK.steerDeadzone) / (1 - STICK.steerDeadzone)), STICK.steerExponent);
}

export type DriveZone = 'fwd' | 'brake' | 'rev';
export const driveZone = (y: number): DriveZone => (y > STICK.driveBand ? 'fwd' : y < -STICK.driveBand ? 'rev' : 'brake');

/** Right-stick deflection past the brake band → 0 … 1 pedal. */
export function drivePedal(y: number): number {
  const a = Math.abs(y);
  if (a <= STICK.driveBand) return 0;
  return Math.pow(Math.min(1, (a - STICK.driveBand) / (1 - STICK.driveBand)), STICK.driveExponent);
}

type Source = 'kb' | 'stick' | 'pad';

const DRIVE_KEYS = new Set(['KeyW', 'KeyS', 'KeyA', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space']);

/** Gamepad buttons (standard mapping): A / ✕ park, B / ○ close the result, Y / △ camera, Start restart. */
const PAD_BUTTONS: readonly [number, Action][] = [
  [0, { type: 'shift', gear: 'P' }],
  [1, { type: 'close' }],
  [3, { type: 'camera' }],
  [9, { type: 'reset' }],
];

export class InputManager {
  private keys = new Set<string>();
  /** Drive keys pressed since the last sample (a tap shorter than a frame still nudges). */
  private tapped = new Set<string>();
  private kbThrottle = 0;
  private kbBrake = 0;
  /** How long A/D (←/→) has been held in the current direction. */
  private kbSteerHold = 0;
  private kbSteerDir = 0;
  /** Direction of the current keyboard press and how long it has lasted (for tap nudges). */
  private kbDir: 0 | 1 | -1 = 0;
  private kbPress = 0;
  /** How long the car has been standing still (for the D↔R pause). */
  private stoppedFor = 0;
  /** Last pedal handed to the drivetrain and whether the car is braking itself. */
  private pedal = 0;
  private autoStopping = false;
  /**
   * On-screen thumbsticks (written by the React dual-stick UI). x: left stick,
   * −1 … +1 with + = right; y: right stick, +1 = full forward, −1 = full reverse.
   */
  sticks = { enabled: false, x: 0, y: 0, xHeld: false, yHeld: false };
  /**
   * On-screen steering wheel (replaces the left stick's X): while held, `target`
   * is the hand-wheel angle (rad, + = left) the finger has turned it to; let go
   * and the wheel stays where it is, like a real one. `center` asks for an
   * automatic return to straight ahead (double tap).
   */
  wheel = { held: false, target: 0, center: false };
  private wheelMode = false;
  steering: SteeringMode = 'real';
  /** Last gamepad reading (null when none is connected). */
  pad: { x: number; y: number } | null = null;
  private padButtons: boolean[] = [];
  private padDriving = false;
  /** Which device currently owns steering and the pedals. */
  private steerSrc: Source = 'kb';
  private driveSrc: Source = 'kb';
  private stickThrottle = 0;
  /** Looking out of a side window (−1 left, +1 right); works while a demo or replay runs too. */
  get glance() {
    return this.has('KeyZ') ? -1 : this.has('KeyX') ? 1 : 0;
  }

  constructor(
    private onAction: (a: Action) => void,
    private spec: () => CarSpec = () => VEHICLES.sedan,
  ) {}

  /** Show/hide the on-screen sticks. While shown they own steering and pedals until a key is pressed. */
  setSticks(enabled: boolean) {
    this.sticks = { enabled, x: 0, y: 0, xHeld: false, yHeld: false };
    this.wheel = { held: false, target: 0, center: false };
    if (enabled) this.steerSrc = this.driveSrc = 'stick';
    else {
      if (this.steerSrc === 'stick') this.steerSrc = 'kb';
      if (this.driveSrc === 'stick') this.driveSrc = 'kb';
    }
  }

  /**
   * Read the first connected gamepad (standard mapping: LX = axes[0], RY = axes[3], up = −1).
   * The engine calls this every frame, so the buttons also work on the result card.
   */
  pollGamepad() {
    const pads = typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : [];
    const gp = Array.from(pads ?? []).find((p) => p && p.connected && p.axes.length >= 4);
    if (!gp) {
      if (this.pad) {
        this.pad = null;
        this.padButtons = [];
        this.padDriving = false;
        if (this.steerSrc === 'pad') this.steerSrc = this.sticks.enabled ? 'stick' : 'kb';
        if (this.driveSrc === 'pad') this.driveSrc = this.sticks.enabled ? 'stick' : 'kb';
      }
      return;
    }
    this.pad = { x: gp.axes[0], y: -gp.axes[3] };
    if (Math.abs(this.pad.x) > STICK.steerDeadzone) this.steerSrc = 'pad';
    const driving = Math.abs(this.pad.y) > STICK.driveBand;
    if (driving) this.driveSrc = 'pad';
    if (driving && !this.padDriving) this.onAction({ type: 'drive' });
    this.padDriving = driving;
    // Buttons are edge-triggered.
    const pressed = gp.buttons.map((b) => b.pressed);
    const before = this.padButtons;
    this.padButtons = pressed;
    for (const [i, a] of PAD_BUTTONS) if (pressed[i] && !before[i]) this.onAction(a);
  }

  private down = (e: KeyboardEvent) => {
    // Browser shortcuts (Ctrl+R, Cmd+C …) are not game keys.
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA')) {
      // A dropdown or slider keeps its arrows, digits and Space; a letter means the player is driving again.
      if (t.tagName === 'TEXTAREA' || !e.code.startsWith('Key')) return;
      t.blur();
      e.preventDefault();
    }
    if (DRIVE_KEYS.has(e.code) || e.code.startsWith('Arrow')) e.preventDefault();
    if (e.repeat) {
      this.keys.add(e.code);
      return;
    }
    this.keys.add(e.code);
    this.tapped.add(e.code);
    if (DRIVE_KEYS.has(e.code)) this.onAction({ type: 'drive' });
    switch (e.code) {
      case 'Digit1':
        return this.onAction({ type: 'shift', gear: 'P' });
      case 'Digit2':
        return this.onAction({ type: 'shift', gear: 'R' });
      case 'Digit3':
        return this.onAction({ type: 'shift', gear: 'N' });
      case 'Digit4':
        return this.onAction({ type: 'shift', gear: 'D' });
      case 'KeyQ':
        return this.onAction({ type: 'shiftStep', dir: -1 });
      case 'KeyE':
        return this.onAction({ type: 'shiftStep', dir: 1 });
      case 'KeyC':
        return this.onAction({ type: 'camera' });
      case 'KeyR':
        return this.onAction({ type: 'reset' });
      case 'KeyH':
        return this.onAction({ type: 'overlays' });
      case 'KeyB':
        return this.onAction({ type: 'backup' });
      case 'KeyM':
        return this.onAction({ type: 'mute' });
      case 'KeyF':
        return this.onAction({ type: 'head' });
      case 'KeyV':
        return this.onAction({ type: 'view' });
      case 'KeyG':
        return this.onAction({ type: 'seeThrough' });
      case 'KeyL':
        return this.onAction({ type: 'steering' });
      case 'KeyT':
        return this.onAction({ type: 'traffic' });
      case 'KeyP':
        return this.onAction({ type: 'demo' });
    }
  };

  private up = (e: KeyboardEvent) => this.keys.delete(e.code);
  /** Let go of every key (window lost focus, or the game was paused). */
  private blur = () => this.releaseKeys();

  releaseKeys() {
    this.keys.clear();
    this.tapped.clear();
  }

  attach() {
    window.addEventListener('keydown', this.down);
    window.addEventListener('keyup', this.up);
    window.addEventListener('blur', this.blur);
  }

  detach() {
    window.removeEventListener('keydown', this.down);
    window.removeEventListener('keyup', this.up);
    window.removeEventListener('blur', this.blur);
  }

  private has(...codes: string[]) {
    return codes.some((c) => this.keys.has(c) || this.tapped.has(c));
  }

  /**
   * Sample the combined input for this frame. `currentWheel` is the car's
   * hand-wheel angle; `gear` and `v` (m/s) drive the automatic D/R selection.
   */
  sample(dt: number, currentWheel: number, gear: Gear, v: number): DriverInput {
    const fwd = this.has('KeyW', 'ArrowUp');
    const back = this.has('KeyS', 'ArrowDown');
    const handbrake = this.has('Space');
    this.tapped.clear();
    const left = this.has('KeyA', 'ArrowLeft');
    const right = this.has('KeyD', 'ArrowRight');
    if (left || right) this.steerSrc = 'kb';
    else if (this.sticks.enabled && (this.sticks.xHeld || this.wheel.held || this.wheel.center)) this.steerSrc = 'stick';
    if (this.wheel.held || this.wheel.center) this.wheelMode = true;
    else if (this.sticks.xHeld) this.wheelMode = false;
    if (left || right) this.wheel.center = false;
    if (fwd || back || handbrake) this.driveSrc = 'kb';
    else if (this.sticks.enabled && this.sticks.yHeld) this.driveSrc = 'stick';
    const steerDir = (left ? 1 : 0) - (right ? 1 : 0);
    this.kbSteerHold = steerDir !== 0 && steerDir === this.kbSteerDir ? this.kbSteerHold + dt : 0;
    this.kbSteerDir = steerDir;
    const steer = this.steerCommand(left, right, currentWheel);

    this.stoppedFor = v === 0 ? this.stoppedFor + dt : 0;

    let want: 0 | 1 | -1;
    let pedal: number;
    if (this.driveSrc !== 'kb') {
      const y = this.driveSrc === 'pad' ? (this.pad?.y ?? 0) : this.sticks.yHeld ? this.sticks.y : 0;
      const zone = driveZone(y);
      want = zone === 'fwd' ? 1 : zone === 'rev' ? -1 : 0;
      // Follow the stick smoothly: build over ~0.4 s, let go quickly.
      const p = drivePedal(y);
      this.stickThrottle = p > this.stickThrottle ? Math.min(p, this.stickThrottle + dt * 2.5) : Math.max(p, this.stickThrottle - dt * 10);
      pedal = this.stickThrottle;
      this.kbThrottle = this.kbBrake = 0;
      this.kbDir = 0;
    } else {
      this.stickThrottle = 0;
      const pressed: 0 | 1 | -1 = handbrake ? 0 : fwd && !back ? 1 : back && !fwd ? -1 : 0;
      if (pressed !== 0 && pressed !== this.kbDir) {
        this.kbDir = pressed;
        this.kbPress = 0;
        this.kbThrottle = KB.start;
      }
      if (this.kbDir !== 0) {
        this.kbPress += dt;
        // Released early: keep the short nudge pulse going.
        if (pressed === 0 && (handbrake || this.kbPress >= KB.nudgeTime)) this.kbDir = 0;
      }
      want = this.kbDir;
      if (want !== 0 && pressed === want) this.kbThrottle = Math.min(1, this.kbThrottle + dt * KB.rise);
      if (want === 0) this.kbThrottle = 0;
      pedal = this.kbThrottle;
      this.kbBrake = handbrake ? Math.min(1, this.kbBrake + dt * 8) : 0;
    }

    // Moving the right way → pedal; otherwise stop first, pause, then flip D/R.
    const wantGear: Gear | null = want === 1 ? 'D' : want === -1 ? 'R' : null;
    let brake = this.kbBrake;
    if (wantGear && wantGear !== gear) {
      const stopped = Math.abs(v) < AUTO_SHIFT_SPEED;
      // From N the gear engages straight away unless the car rolls the other way (then brake first).
      const fromN = gear === 'N' && want * v > -AUTO_SHIFT_SPEED;
      if (fromN || (stopped && (gear === 'P' || gear === 'N' || this.stoppedFor >= AUTO_SHIFT_DELAY - 1e-6))) {
        this.onAction({ type: 'shift', gear: wantGear });
        gear = wantGear;
      } else if (gear === 'N') brake = Math.max(brake, 0.6);
    }
    const throttle = wantGear && wantGear === gear ? pedal : 0;
    this.pedal = throttle;
    this.autoStopping = (gear === 'D' || gear === 'R') && Math.abs(v) > AUTO_SHIFT_SPEED && throttle * (gear === 'D' ? MAX_FORWARD_SPEED : MAX_REVERSE_SPEED) < Math.abs(v) - 0.05;
    return { throttle, brake, steer };
  }

  private steerCommand(left: boolean, right: boolean, currentWheel: number): DriverInput['steer'] {
    const { start, max, ramp, unwind, quick } = STEERING[this.steering];
    if (left || right) {
      const dir = (left ? 1 : 0) - (right ? 1 : 0);
      const top = dir * currentWheel < 0 ? max * unwind : max;
      const gain = Math.min(top, start + ((top - start) * this.kbSteerHold) / ramp);
      return { mode: 'rate', value: (dir * gain) / quick, quick };
    }
    if (this.steerSrc === 'kb') return { mode: 'target', value: currentWheel, active: false };
    if (this.steerSrc === 'stick' && this.wheelMode) {
      const lim = maxWheelAngle(this.spec());
      if (this.wheel.held) {
        this.wheel.center = false;
        return { mode: 'target', value: Math.max(-lim, Math.min(lim, this.wheel.target)), active: true, quick };
      }
      if (this.wheel.center) {
        if (Math.abs(currentWheel) < 1e-3) this.wheel.center = false;
        else return { mode: 'target', value: 0, active: true, quick };
      }
      return { mode: 'target', value: currentWheel, active: false };
    }
    // Sticks: the wheel follows the stick and springs back to centre when it is released.
    const x = this.steerSrc === 'pad' ? (this.pad?.x ?? 0) : this.sticks.xHeld ? this.sticks.x : 0;
    return { mode: 'target', value: -steerCurve(x) * maxWheelAngle(this.spec()), active: true, quick };
  }

  /** Brake lights: handbrake, or the drivetrain braking itself after a release / direction change. */
  get braking() {
    return this.kbBrake > 0.05 || this.autoStopping;
  }

  /** No pedal: the car is stopping or being held (shown as BRAKE on the mobile gear badge). */
  get holding() {
    return this.pedal === 0 || this.kbBrake > 0.05;
  }
}
