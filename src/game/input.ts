// Keyboard + touch input → DriverInput and discrete actions.
import type { DriverInput, Gear } from '../physics/ackermann';

export type Action =
  | { type: 'shift'; gear: Gear }
  | { type: 'shiftStep'; dir: -1 | 1 }
  | { type: 'camera' }
  | { type: 'reset' }
  | { type: 'overlays' }
  | { type: 'backup' }
  | { type: 'mute' }
  | { type: 'demo' }
  | { type: 'drive' }; // any driving key (takes over from the Auto-Demo)

const DRIVE_KEYS = new Set(['KeyW', 'KeyS', 'KeyA', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space']);

export class InputManager {
  private keys = new Set<string>();
  private kbThrottle = 0;
  private kbBrake = 0;
  /** Touch controls (written by the React touch UI). */
  touch = { steerTarget: 0, steerHeld: false, throttle: 0, brake: 0, used: false };
  glance = 0;

  constructor(private onAction: (a: Action) => void) {}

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

  /** Sample the combined input for this frame. `currentWheel` is the car's hand-wheel angle. */
  sample(dt: number, currentWheel: number): DriverInput {
    const gas = this.has('KeyW', 'ArrowUp');
    const brk = this.has('KeyS', 'ArrowDown');
    // Progressive pedal ramps (keyboard is binary, real pedals are not).
    this.kbThrottle = gas ? Math.min(1, this.kbThrottle + dt * 1.3) : Math.max(0, this.kbThrottle - dt * 5);
    this.kbBrake = this.has('Space') ? 1 : brk ? Math.min(1, this.kbBrake + dt * 2.5) : Math.max(0, this.kbBrake - dt * 6);
    const left = this.has('KeyA', 'ArrowLeft');
    const right = this.has('KeyD', 'ArrowRight');
    this.glance = this.has('KeyZ') ? -1 : this.has('KeyX') ? 1 : 0;
    const throttle = Math.max(this.kbThrottle, this.touch.throttle);
    const brake = Math.max(this.kbBrake, this.touch.brake);
    if (left || right) return { throttle, brake, steer: { mode: 'rate', value: (left ? 1 : 0) - (right ? 1 : 0) } };
    if (this.touch.steerHeld) return { throttle, brake, steer: { mode: 'target', value: this.touch.steerTarget, active: true } };
    return { throttle, brake, steer: { mode: 'target', value: currentWheel, active: false } };
  }

  get braking() {
    return this.kbBrake > 0.05 || this.touch.brake > 0.05;
  }
}
