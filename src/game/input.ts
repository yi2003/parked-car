// Keyboard + touch input → DriverInput and discrete actions.
//
// Keyboard driving is GTA-style: W/↑ drives forward and S/↓ brakes; keep
// holding S once the car has stopped and the gearbox drops into R, after which
// S is the throttle and W the brake (holding W at a standstill returns to D).
// Space is the handbrake. Auto-shifts only happen at a standstill, so they go
// through the normal interlock and count as gear changes like manual ones.
//
// Dual-stick driving (on-screen thumbsticks on touch screens, or a Gamepad API
// controller) shares one mapping: the left stick's X is a steering-wheel
// target (deadzone + precision curve, springs back to centre on release), and
// the right stick's Y is a single drive axis: up = forward, the centre band
// (or letting go) = brake and hold, down = reverse. Asking for the other
// direction while rolling brakes to a stop first, then flips D/R.
import type { DriverInput, Gear } from '../physics/ackermann';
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
  | { type: 'demo' }
  | { type: 'drive' }; // any driving key (takes over from the Auto-Demo)

/** Below this speed (m/s) the car counts as stopped for an auto-shift. */
const AUTO_SHIFT_SPEED = 0.05;
/** How long to keep holding S (or W in reverse) after stopping before the gear flips. */
const AUTO_SHIFT_DELAY = 0.2;

/** Stick tuning shared by the on-screen sticks and gamepads. */
export const STICK = {
  /** Left stick: centre deadzone (fraction of full travel) and response exponent. */
  steerDeadzone: 0.08,
  steerExponent: 1.35,
  /** Right stick: |y| at or below this is the brake-and-hold band. */
  driveBand: 0.18,
  driveExponent: 1.25,
  /** Brake while rolling after letting go (smooth stop), and at a standstill (firm hold). */
  releaseBrake: 0.55,
  holdBrake: 1,
  /** Minimum brake when asking for the other direction while still rolling. */
  reverseBrake: 0.6,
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

export class InputManager {
  private keys = new Set<string>();
  private kbThrottle = 0;
  private kbBrake = 0;
  /** Time the "other direction" key has been held at a standstill. */
  private autoShiftHold = 0;
  /**
   * On-screen thumbsticks (written by the React dual-stick UI). x: left stick,
   * −1 … +1 with + = right; y: right stick, +1 = full forward, −1 = full reverse.
   */
  sticks = { enabled: false, x: 0, y: 0, xHeld: false, yHeld: false };
  /** Last gamepad reading (null when none is connected). */
  pad: { x: number; y: number } | null = null;
  private padButtons: boolean[] = [];
  /** Which device currently owns steering and the pedals. */
  private steerSrc: Source = 'kb';
  private driveSrc: Source = 'kb';
  private stickBrake = 0;
  private stickThrottle = 0;
  glance = 0;

  constructor(
    private onAction: (a: Action) => void,
    private spec: () => CarSpec = () => VEHICLES.sedan,
  ) {}

  /** Show/hide the on-screen sticks. While shown they own steering and pedals until a key is pressed. */
  setSticks(enabled: boolean) {
    this.sticks = { enabled, x: 0, y: 0, xHeld: false, yHeld: false };
    if (enabled) this.steerSrc = this.driveSrc = 'stick';
    else {
      if (this.steerSrc === 'stick') this.steerSrc = 'kb';
      if (this.driveSrc === 'stick') this.driveSrc = 'kb';
    }
  }

  /** Read the first connected gamepad (standard mapping: LX = axes[0], RY = axes[3], up = −1). */
  private pollGamepad() {
    const pads = typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : [];
    const gp = Array.from(pads ?? []).find((p) => p && p.connected && p.axes.length >= 4);
    if (!gp) {
      if (this.pad) {
        this.pad = null;
        if (this.steerSrc === 'pad') this.steerSrc = this.sticks.enabled ? 'stick' : 'kb';
        if (this.driveSrc === 'pad') this.driveSrc = this.sticks.enabled ? 'stick' : 'kb';
      }
      return;
    }
    this.pad = { x: gp.axes[0], y: -gp.axes[3] };
    if (Math.abs(this.pad.x) > STICK.steerDeadzone) this.steerSrc = 'pad';
    if (Math.abs(this.pad.y) > STICK.driveBand) {
      if (this.driveSrc !== 'pad') this.onAction({ type: 'drive' });
      this.driveSrc = 'pad';
    }
    // Y / △ cycles the camera (edge-triggered).
    const pressed = gp.buttons.map((b) => b.pressed);
    if (pressed[3] && !this.padButtons[3]) this.onAction({ type: 'camera' });
    this.padButtons = pressed;
  }

  private down = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA')) return;
    if (DRIVE_KEYS.has(e.code) || e.code.startsWith('Arrow')) e.preventDefault();
    if (e.repeat) {
      this.keys.add(e.code);
      return;
    }
    this.keys.add(e.code);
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
      case 'KeyT':
        return this.onAction({ type: 'traffic' });
      case 'KeyP':
        return this.onAction({ type: 'demo' });
    }
  };

  private up = (e: KeyboardEvent) => this.keys.delete(e.code);
  private blur = () => this.keys.clear();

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
    return codes.some((c) => this.keys.has(c));
  }

  /**
   * Sample the combined input for this frame. `currentWheel` is the car's
   * hand-wheel angle; `gear` and `v` (m/s) drive the GTA-style pedal mapping.
   */
  sample(dt: number, currentWheel: number, gear: Gear, v: number): DriverInput {
    const fwd = this.has('KeyW', 'ArrowUp');
    const back = this.has('KeyS', 'ArrowDown');
    const handbrake = this.has('Space');
    // Holding the key for the other direction at a standstill selects that gear
    // (P/N: immediately; D↔R: after a short pause so a stop doesn't overshoot into reverse).
    const left = this.has('KeyA', 'ArrowLeft');
    const right = this.has('KeyD', 'ArrowRight');
    this.glance = this.has('KeyZ') ? -1 : this.has('KeyX') ? 1 : 0;
    this.pollGamepad();
    if (left || right) this.steerSrc = 'kb';
    else if (this.sticks.enabled && this.sticks.xHeld) this.steerSrc = 'stick';
    if (fwd || back || handbrake) this.driveSrc = 'kb';
    else if (this.sticks.enabled && this.sticks.yHeld) this.driveSrc = 'stick';
    const steer = this.steerCommand(left, right, currentWheel);

    if (this.driveSrc !== 'kb') {
      const y = this.driveSrc === 'pad' ? (this.pad?.y ?? 0) : this.sticks.yHeld ? this.sticks.y : 0;
      const { throttle, brake } = this.stickDrive(y, dt, gear, v);
      this.kbThrottle = this.kbBrake = 0;
      return { throttle, brake, steer };
    }
    this.stickBrake = this.stickThrottle = 0;

    const want: Gear | null = handbrake ? null : fwd && !back ? 'D' : back && !fwd ? 'R' : null;
    if (want && want !== gear && Math.abs(v) < AUTO_SHIFT_SPEED) {
      this.autoShiftHold += dt;
      if (this.autoShiftHold >= (gear === 'P' || gear === 'N' ? 0 : AUTO_SHIFT_DELAY)) {
        this.autoShiftHold = 0;
        this.onAction({ type: 'shift', gear: want });
        gear = want;
      }
    } else this.autoShiftHold = 0;
    const gas = gear === 'R' ? back : gear === 'D' ? fwd : false;
    const brk = gear === 'R' ? fwd : back;
    // Progressive pedal ramps (keyboard is binary, real pedals are not).
    this.kbThrottle = gas ? Math.min(1, this.kbThrottle + dt * 1.3) : Math.max(0, this.kbThrottle - dt * 5);
    this.kbBrake = handbrake ? 1 : brk ? Math.min(1, this.kbBrake + dt * 2.5) : Math.max(0, this.kbBrake - dt * 6);
    return { throttle: this.kbThrottle, brake: this.kbBrake, steer };
  }

  private steerCommand(left: boolean, right: boolean, currentWheel: number): DriverInput['steer'] {
    if (left || right) return { mode: 'rate', value: (left ? 1 : 0) - (right ? 1 : 0) };
    if (this.steerSrc === 'kb') return { mode: 'target', value: currentWheel, active: false };
    // Sticks: the wheel follows the stick and springs back to centre when it is released.
    const x = this.steerSrc === 'pad' ? (this.pad?.x ?? 0) : this.sticks.xHeld ? this.sticks.x : 0;
    return { mode: 'target', value: -steerCurve(x) * maxWheelAngle(this.spec()), active: true };
  }

  /** Right-stick Y → pedals, with automatic D/R selection at a standstill. */
  private stickDrive(y: number, dt: number, gear: Gear, v: number) {
    const zone = driveZone(y);
    const pedal = drivePedal(y);
    let throttle = 0;
    let brake: number = Math.abs(v) < AUTO_SHIFT_SPEED ? STICK.holdBrake : STICK.releaseBrake;
    if (zone !== 'brake') {
      const want: Gear = zone === 'fwd' ? 'D' : 'R';
      if (gear !== want && Math.abs(v) < AUTO_SHIFT_SPEED) {
        this.onAction({ type: 'shift', gear: want });
        gear = want;
      }
      if (gear === want) {
        throttle = pedal;
        brake = 0;
      } else brake = Math.max(STICK.reverseBrake, pedal); // still rolling the other way: stop first
    }
    // Smooth the pedals like a foot would: brake builds over ~0.3 s, releases quickly.
    this.stickBrake = brake > this.stickBrake ? Math.min(brake, this.stickBrake + dt * 3) : Math.max(brake, this.stickBrake - dt * 8);
    this.stickThrottle = throttle > this.stickThrottle ? Math.min(throttle, this.stickThrottle + dt * 2.5) : Math.max(throttle, this.stickThrottle - dt * 6);
    return { throttle: this.stickThrottle, brake: this.stickBrake };
  }

  get braking() {
    return this.kbBrake > 0.05 || this.stickBrake > 0.05;
  }

  /** The car is being held by the brake (shown as BRAKE on the mobile gear badge). */
  get holding() {
    return this.driveSrc !== 'kb' ? this.stickBrake > 0.05 : this.kbBrake > 0.05;
  }
}
