// Live cockpit displays: a pure state model (needles, simulated RPM, gear,
// parking-sensor zones, indicators, redraw throttling; unit-tested) and the
// canvas painters for the instrument cluster, the infotainment screen and the
// illuminated P R N D strip. Everything reads the simulation state, so the
// displays follow live driving, the Auto-Demo and replays alike.

import type { Gear } from '../../physics/ackermann';
import { PDC_RANGE, pdcZone, type PdcZone } from '../../physics/sensors';

export interface CockpitReading {
  /** Signed speed, m/s. */
  v: number;
  gear: Gear;
  /** Steering-wheel angle, rad (+ = left). */
  steerWheel: number;
  throttle: number;
  brake: number;
  /** 8 parking-sensor distances (front L-outer…R-outer, then rear), m. */
  pdc: number[];
  /** Repair bill so far. */
  bill: number;
  /** Simulation time, s. */
  time: number;
}

export const SPEEDO_MAX = 120;
export const TACH_MAX = 7000;
export const REDLINE = 5500;
/** Dial sweep in canvas angles (clockwise from +x): 7:30 → 4:30, 270°. */
export const DIAL_START = Math.PI * 0.75;
export const DIAL_SWEEP = Math.PI * 1.5;
export const REDRAW_HZ = 20;
/** Auto turn-signal threshold: wheel turned past ~170° at parking speed. */
export const SIGNAL_WHEEL = 3.0;
export const SIGNAL_MAX_KMH = 15;
export const HAZARD_SECONDS = 4;

export const GEAR_COLORS: Record<Gear, string> = { P: '#5b6470', R: '#d64a2f', N: '#8a929c', D: '#2f6fd6' };
export const ZONE_COLORS: Record<PdcZone, string> = { red: '#ff3b30', yellow: '#ffd60a', green: '#34c759', none: 'rgba(255,255,255,0.12)' };

/** Engine speed, matching the engine sound's model (idle 800 rpm). */
export function rpmFor(gear: Gear, v: number, throttle: number): number {
  const load = Math.min(1, throttle * 0.7 + (gear === 'D' || gear === 'R' ? Math.abs(v) / 6 : 0));
  return 800 + load * 3200;
}

/** Canvas angle of a needle at `value` on a dial reading 0…`max`. */
export function needleAngle(value: number, max: number): number {
  return DIAL_START + DIAL_SWEEP * Math.max(0, Math.min(1, value / max));
}

export class CockpitDisplayState {
  speed = 0;
  rpm = 800;
  gear: Gear = 'P';
  pdc: PdcZone[] = new Array(8).fill('none');
  /** Nearest front / rear reading (Infinity when clear). */
  front = Infinity;
  rear = Infinity;
  /** -1 right, 0 off, 1 left. */
  signal: -1 | 0 | 1 = 0;
  hazardUntil = -Infinity;
  bill = 0;
  steer = 0;
  time = 0;
  private lastBill = 0;
  private lastDraw = { cluster: -Infinity, screen: -Infinity, strip: -Infinity };
  private lastKey = { cluster: '', screen: '', strip: '' };

  /** Advance with the latest reading; `dt` drives needle damping (real seconds). */
  step(r: CockpitReading, dt: number) {
    const kmh = Math.abs(r.v) * 3.6;
    const k = 1 - Math.exp(-Math.max(0, dt) * 10);
    this.speed += (kmh - this.speed) * k;
    if (Math.abs(this.speed - kmh) < 0.02) this.speed = kmh;
    const rt = rpmFor(r.gear, r.v, r.throttle);
    this.rpm += (rt - this.rpm) * (1 - Math.exp(-Math.max(0, dt) * 6));
    this.gear = r.gear;
    this.steer = r.steerWheel;
    this.time = r.time;
    this.pdc = r.pdc.map(pdcZone);
    this.front = Math.min(...r.pdc.slice(0, 4));
    this.rear = Math.min(...r.pdc.slice(4, 8));
    // Hazards for a few seconds after a new repair item.
    if (r.bill > this.lastBill) this.hazardUntil = r.time + HAZARD_SECONDS;
    if (r.bill < this.lastBill) this.hazardUntil = -Infinity; // restarted
    this.lastBill = this.bill = r.bill;
    const slow = kmh < SIGNAL_MAX_KMH && r.gear !== 'P';
    this.signal = slow && Math.abs(r.steerWheel) > SIGNAL_WHEEL ? (r.steerWheel > 0 ? 1 : -1) : 0;
  }

  get hazard() {
    return this.time < this.hazardUntil;
  }

  get parkingBrake() {
    return this.gear === 'P';
  }

  /** Indicator lamps lit right now (1.5 Hz blink). */
  get blinkOn() {
    return ((this.time * 1.5) % 1) < 0.5;
  }

  clusterKey() {
    const blink = this.signal !== 0 || this.hazard ? (this.blinkOn ? 1 : 0) : 0;
    return [Math.round(this.speed * 4), Math.round(this.rpm / 20), this.gear, this.pdc.join(','), this.signal, this.hazard ? 1 : 0, blink].join('|');
  }

  screenKey(clock: string, name: string) {
    return [this.gear, Math.round(this.speed * 2), this.pdc.join(','), Math.round(this.steer * 20), this.bill, clock, name, Math.round(this.front * 20), Math.round(this.rear * 20)].join('|');
  }

  /** Should a display be redrawn now? At most REDRAW_HZ and only when its content changed. */
  due(which: 'cluster' | 'screen' | 'strip', key: string, now: number): boolean {
    if (key === this.lastKey[which]) return false;
    if (now - this.lastDraw[which] < 1 / REDRAW_HZ - 1e-6 && this.lastKey[which] !== '') return false;
    this.lastKey[which] = key;
    this.lastDraw[which] = now;
    return true;
  }

  /** Forget what was drawn (after a rebuild). */
  invalidate() {
    this.lastKey = { cluster: '', screen: '', strip: '' };
  }
}

// ---------------------------------------------------------------------------
// Painters

type Ctx = CanvasRenderingContext2D;
const FONT = "Inter, 'Segoe UI', Roboto, system-ui, -apple-system, sans-serif";
const ACCENT = '#3ea6ff';

function roundRect(c: Ctx, x: number, y: number, w: number, h: number, r: number) {
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

function dial(c: Ctx, cx: number, cy: number, r: number, value: number, max: number, major: number, minor: number, label: (v: number) => string, unit: string, red?: number) {
  // Face.
  const face = c.createRadialGradient(cx, cy - r * 0.3, r * 0.1, cx, cy, r);
  face.addColorStop(0, '#16202c');
  face.addColorStop(1, '#070a0f');
  c.fillStyle = face;
  c.beginPath();
  c.arc(cx, cy, r, 0, Math.PI * 2);
  c.fill();
  // Satin bezel ring.
  const ring = c.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
  ring.addColorStop(0, '#9aa3ae');
  ring.addColorStop(0.5, '#3b434d');
  ring.addColorStop(1, '#c7ced6');
  c.strokeStyle = ring;
  c.lineWidth = 5;
  c.beginPath();
  c.arc(cx, cy, r - 2, 0, Math.PI * 2);
  c.stroke();
  // Glowing accent arc up to the current value.
  const a1 = needleAngle(value, max);
  c.save();
  c.shadowColor = ACCENT;
  c.shadowBlur = 14;
  c.strokeStyle = 'rgba(62,166,255,0.85)';
  c.lineWidth = 5;
  c.beginPath();
  c.arc(cx, cy, r - 12, DIAL_START, Math.max(DIAL_START + 0.001, a1));
  c.stroke();
  c.restore();
  c.strokeStyle = 'rgba(62,166,255,0.18)';
  c.lineWidth = 5;
  c.beginPath();
  c.arc(cx, cy, r - 12, a1, DIAL_START + DIAL_SWEEP);
  c.stroke();
  if (red !== undefined) {
    c.strokeStyle = '#e5322d';
    c.lineWidth = 7;
    c.beginPath();
    c.arc(cx, cy, r - 20, needleAngle(red, max), DIAL_START + DIAL_SWEEP);
    c.stroke();
  }
  // Ticks and numbers.
  for (let v = 0; v <= max + 1e-6; v += minor) {
    const a = needleAngle(v, max);
    const isMajor = Math.abs(v / major - Math.round(v / major)) < 1e-6;
    const r0 = r - (isMajor ? 34 : 27);
    const r1 = r - 18;
    c.strokeStyle = red !== undefined && v >= red ? '#ff5a4d' : isMajor ? '#e8eef5' : 'rgba(232,238,245,0.55)';
    c.lineWidth = isMajor ? 4 : 2;
    c.beginPath();
    c.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
    c.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
    c.stroke();
    if (isMajor) {
      c.fillStyle = '#e8eef5';
      c.font = `600 22px ${FONT}`;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillText(label(v), cx + Math.cos(a) * (r - 52), cy + Math.sin(a) * (r - 52));
    }
  }
  c.fillStyle = 'rgba(232,238,245,0.6)';
  c.font = `500 16px ${FONT}`;
  c.fillText(unit, cx, cy + r * 0.52);
  // Needle.
  c.save();
  c.translate(cx, cy);
  c.rotate(a1);
  c.shadowColor = '#ff5a36';
  c.shadowBlur = 10;
  c.fillStyle = '#ff5a36';
  c.beginPath();
  c.moveTo(-14, -4);
  c.lineTo(r - 22, -1.5);
  c.lineTo(r - 22, 1.5);
  c.lineTo(-14, 4);
  c.closePath();
  c.fill();
  c.restore();
  const cap = c.createRadialGradient(cx - 4, cy - 4, 1, cx, cy, 14);
  cap.addColorStop(0, '#5a6470');
  cap.addColorStop(1, '#111519');
  c.fillStyle = cap;
  c.beginPath();
  c.arc(cx, cy, 13, 0, Math.PI * 2);
  c.fill();
}

function arrow(c: Ctx, x: number, y: number, dir: 1 | -1, on: boolean) {
  c.fillStyle = on ? '#3be36b' : 'rgba(59,227,107,0.12)';
  if (on) {
    c.shadowColor = '#3be36b';
    c.shadowBlur = 12;
  }
  c.beginPath();
  c.moveTo(x - dir * 16, y);
  c.lineTo(x, y - 13);
  c.lineTo(x, y - 6);
  c.lineTo(x + dir * 14, y - 6);
  c.lineTo(x + dir * 14, y + 6);
  c.lineTo(x, y + 6);
  c.lineTo(x, y + 13);
  c.closePath();
  c.fill();
  c.shadowBlur = 0;
}

/** Top-down car with front / rear sensor arcs coloured by zone. */
function sensorCar(c: Ctx, cx: number, cy: number, s: number, zones: PdcZone[]) {
  c.fillStyle = '#d9dee5';
  roundRect(c, cx - 13 * s, cy - 26 * s, 26 * s, 52 * s, 8 * s);
  c.fill();
  c.fillStyle = '#2a3442';
  roundRect(c, cx - 10 * s, cy - 12 * s, 20 * s, 10 * s, 3 * s);
  c.fill();
  roundRect(c, cx - 10 * s, cy + 9 * s, 20 * s, 8 * s, 3 * s);
  c.fill();
  for (let end = 0; end < 2; end++) {
    const dir = end === 0 ? -1 : 1; // front up, rear down
    for (let i = 0; i < 4; i++) {
      const z = zones[end * 4 + i];
      for (let band = 0; band < 3; band++) {
        const lit = (z === 'green' && band === 2) || (z === 'yellow' && band >= 1) || z === 'red';
        c.strokeStyle = lit ? ZONE_COLORS[z] : ZONE_COLORS.none;
        c.lineWidth = 4 * s;
        const r = (34 + band * 8) * s;
        // Sensors are ordered outer-left → outer-right; screen x grows to the right.
        const a0 = dir < 0 ? Math.PI * 1.5 - 0.62 + i * 0.31 : Math.PI * 0.5 + 0.62 - (i + 1) * 0.31;
        c.beginPath();
        c.arc(cx, cy + dir * 4 * s, r, a0 + 0.03, a0 + 0.28);
        c.stroke();
      }
    }
  }
}

export interface ClusterInfo {
  state: CockpitDisplayState;
}

/** Instrument cluster, drawn on a 1024 × 320 canvas: tach | MID | speedometer. */
export function drawCluster(c: Ctx, st: CockpitDisplayState) {
  const W = c.canvas.width;
  const H = c.canvas.height;
  c.clearRect(0, 0, W, H);
  const bg = c.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#0b1017');
  bg.addColorStop(1, '#03050a');
  c.fillStyle = bg;
  c.fillRect(0, 0, W, H);
  dial(c, 172, 166, 146, st.rpm, TACH_MAX, 1000, 500, (v) => String(v / 1000), '×1000 r/min', REDLINE);
  dial(c, W - 172, 166, 146, st.speed, SPEEDO_MAX, 20, 10, (v) => String(v), 'km/h');

  // Multi-info display.
  const mx = 344;
  const mw = W - 2 * mx;
  c.fillStyle = '#0a1220';
  roundRect(c, mx, 22, mw, H - 44, 18);
  c.fill();
  c.strokeStyle = 'rgba(62,166,255,0.35)';
  c.lineWidth = 2;
  c.stroke();
  // Indicator row.
  const blink = st.blinkOn;
  arrow(c, mx + 34, 52, -1, (st.signal === -1 || st.hazard) && blink);
  arrow(c, mx + mw - 34, 52, 1, (st.signal === 1 || st.hazard) && blink);
  // Parking brake: (P) in a red circle.
  const pbx = mx + mw / 2 - 34;
  c.strokeStyle = st.parkingBrake ? '#ff453a' : 'rgba(255,69,58,0.15)';
  c.fillStyle = c.strokeStyle;
  c.lineWidth = 3;
  c.beginPath();
  c.arc(pbx, 52, 14, 0, Math.PI * 2);
  c.stroke();
  c.font = `700 17px ${FONT}`;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillText('P', pbx, 53);
  // Hazard triangle.
  const hx = mx + mw / 2 + 34;
  c.strokeStyle = st.hazard && blink ? '#ff453a' : 'rgba(255,69,58,0.15)';
  c.lineWidth = 3.5;
  c.beginPath();
  c.moveTo(hx, 38);
  c.lineTo(hx + 15, 64);
  c.lineTo(hx - 15, 64);
  c.closePath();
  c.stroke();

  // Gear and digital speed.
  const gx = mx + mw * 0.3;
  c.fillStyle = GEAR_COLORS[st.gear];
  roundRect(c, gx - 46, 86, 92, 104, 16);
  c.fill();
  c.fillStyle = '#fff';
  c.font = `800 82px ${FONT}`;
  c.fillText(st.gear, gx, 141);
  c.font = `700 56px ${FONT}`;
  c.fillText(String(Math.round(st.speed)), gx, 232);
  c.fillStyle = 'rgba(232,238,245,0.65)';
  c.font = `500 18px ${FONT}`;
  c.fillText('km/h', gx, 272);
  // Parking sensors.
  sensorCar(c, mx + mw * 0.72, 166, 1.55, st.pdc);
}

export interface ScreenInfo {
  clock: string;
  level: string;
}

/** Infotainment screen on a 640 × 384 canvas. */
export function drawScreen(c: Ctx, st: CockpitDisplayState, info: ScreenInfo) {
  const W = c.canvas.width;
  const H = c.canvas.height;
  c.clearRect(0, 0, W, H);
  const reverse = st.gear === 'R';
  const bg = c.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, reverse ? '#10141b' : '#0f1a2a');
  bg.addColorStop(1, reverse ? '#05070a' : '#060b13');
  c.fillStyle = bg;
  c.fillRect(0, 0, W, H);
  c.textBaseline = 'middle';
  // Status bar.
  c.fillStyle = 'rgba(255,255,255,0.05)';
  c.fillRect(0, 0, W, 44);
  c.fillStyle = '#e8eef5';
  c.font = `600 22px ${FONT}`;
  c.textAlign = 'left';
  c.fillText(info.clock, 18, 23);
  c.textAlign = 'center';
  c.font = `500 18px ${FONT}`;
  c.fillStyle = 'rgba(232,238,245,0.8)';
  c.fillText(info.level.length > 34 ? info.level.slice(0, 33) + '…' : info.level, W / 2, 23);
  c.textAlign = 'right';
  c.fillStyle = ACCENT;
  c.font = `800 18px ${FONT}`;
  c.fillText('PARK 3D', W - 18, 23);

  if (reverse) {
    // Guide graphic complementing the backup camera picture.
    c.fillStyle = '#d64a2f';
    roundRect(c, W / 2 - 128, 60, 256, 40, 20);
    c.fill();
    c.fillStyle = '#fff';
    c.textAlign = 'center';
    c.font = `800 20px ${FONT}`;
    c.fillText('REAR CAM ACTIVE', W / 2, 81);
    const bend = Math.max(-1, Math.min(1, -st.steer / 7.5));
    const path = (side: 1 | -1, color: string, t0: number, t1: number) => {
      c.strokeStyle = color;
      c.lineWidth = 6;
      c.lineCap = 'round';
      c.beginPath();
      for (let i = 0; i <= 16; i++) {
        const t = t0 + ((t1 - t0) * i) / 16;
        const y = H - 30 - t * 210;
        const half = 150 * (1 - t * 0.62);
        const x = W / 2 + side * half + bend * 190 * t * t;
        if (i === 0) c.moveTo(x, y);
        else c.lineTo(x, y);
      }
      c.stroke();
    };
    for (const s of [1, -1] as const) {
      path(s, '#ff3b30', 0, 0.22);
      path(s, '#ffd60a', 0.22, 0.55);
      path(s, '#34c759', 0.55, 1);
    }
    c.fillStyle = 'rgba(232,238,245,0.75)';
    c.font = `500 17px ${FONT}`;
    c.fillText(isFinite(st.rear) && st.rear < PDC_RANGE ? `Rear ${Math.round(st.rear * 100)} cm` : 'Check surroundings', W / 2, H - 16);
    return;
  }

  // Drive / park overview: gear + speed card, sensor card.
  c.fillStyle = 'rgba(255,255,255,0.05)';
  roundRect(c, 18, 60, 290, 250, 18);
  c.fill();
  roundRect(c, 324, 60, 298, 250, 18);
  c.fill();
  c.fillStyle = GEAR_COLORS[st.gear];
  roundRect(c, 38, 84, 84, 84, 16);
  c.fill();
  c.fillStyle = '#fff';
  c.textAlign = 'center';
  c.font = `800 60px ${FONT}`;
  c.fillText(st.gear, 80, 128);
  c.textAlign = 'left';
  c.font = `700 64px ${FONT}`;
  c.fillText(String(Math.round(st.speed)), 142, 122);
  c.fillStyle = 'rgba(232,238,245,0.65)';
  c.font = `500 20px ${FONT}`;
  c.fillText('km/h', 146, 160);
  c.fillStyle = 'rgba(232,238,245,0.6)';
  c.font = `500 18px ${FONT}`;
  c.fillText('Repairs', 38, 214);
  c.fillStyle = st.bill > 0 ? '#ff6b5e' : '#e8eef5';
  c.font = `700 34px ${FONT}`;
  c.fillText(`$${st.bill.toLocaleString('en-US')}`, 38, 252);
  c.fillStyle = 'rgba(232,238,245,0.6)';
  c.font = `500 16px ${FONT}`;
  c.fillText(st.parkingBrake ? 'Parking brake on' : st.gear === 'N' ? 'Neutral' : 'Drive', 38, 288);
  sensorCar(c, 473, 182, 1.45, st.pdc);
  c.textAlign = 'center';
  c.fillStyle = 'rgba(232,238,245,0.75)';
  c.font = `500 16px ${FONT}`;
  c.fillText(isFinite(st.front) && st.front < PDC_RANGE ? `Front ${Math.round(st.front * 100)} cm` : 'Front clear', 473, 82);
  c.fillText(isFinite(st.rear) && st.rear < PDC_RANGE ? `Rear ${Math.round(st.rear * 100)} cm` : 'Rear clear', 473, 292);
  // Dock.
  c.fillStyle = 'rgba(255,255,255,0.06)';
  c.fillRect(0, H - 58, W, 58);
  const icons = ['⌂', '◎', '♪', '☏', '❄'];
  c.font = `500 24px ${FONT}`;
  icons.forEach((ic, i) => {
    c.fillStyle = i === 0 ? ACCENT : 'rgba(232,238,245,0.7)';
    c.fillText(ic, ((i + 0.5) * W) / icons.length, H - 29);
  });
}

/** Vertical P R N D strip beside the shifter (128 × 512 canvas, P at the top/front). */
export function drawGearStrip(c: Ctx, gear: Gear) {
  const W = c.canvas.width;
  const H = c.canvas.height;
  c.clearRect(0, 0, W, H);
  c.fillStyle = '#05070a';
  c.fillRect(0, 0, W, H);
  const gears: Gear[] = ['P', 'R', 'N', 'D'];
  gears.forEach((g, i) => {
    const y = ((i + 0.5) * H) / gears.length;
    const on = g === gear;
    if (on) {
      c.fillStyle = GEAR_COLORS[g];
      c.shadowColor = GEAR_COLORS[g];
      c.shadowBlur = 24;
      roundRect(c, 14, y - 52, W - 28, 104, 22);
      c.fill();
      c.shadowBlur = 0;
    }
    c.fillStyle = on ? '#ffffff' : 'rgba(232,238,245,0.32)';
    c.font = `800 76px ${FONT}`;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(g, W / 2, y + 3);
  });
}

/** Steering-wheel badge. */
export function drawEmblem(c: Ctx) {
  const W = c.canvas.width;
  const H = c.canvas.height;
  c.clearRect(0, 0, W, H);
  const g = c.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#f2f5f8');
  g.addColorStop(1, '#8e98a3');
  c.fillStyle = g;
  c.font = `800 ${Math.round(H * 0.62)}px ${FONT}`;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillText('PARK 3D', W / 2, H / 2 + 2);
}
