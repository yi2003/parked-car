// HUD widgets: instrument cluster (speed, PRND, steering), PDC bumper arcs,
// mirror/backup frames, toast.

import type { Gear } from '../physics/ackermann';
import { pdcZone } from '../physics/sensors';
import type { InsetRect } from '../render/cameraRig';
import type { HudState } from '../game/engine';

const ZONE_COLOR = { none: 'rgba(255,255,255,0.10)', green: '#34c759', yellow: '#ffd60a', red: '#ff3b30' } as const;

export function SteeringGlyph({ deg, size = 54 }: { deg: number; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="-50 -50 100 100" style={{ transform: `rotate(${-deg}deg)` }} aria-hidden>
      <circle r="42" fill="none" stroke="currentColor" strokeWidth="9" />
      <circle r="10" fill="currentColor" />
      <path d="M-40 4 L-10 6 M40 4 L10 6 M0 10 L0 40" stroke="currentColor" strokeWidth="9" strokeLinecap="round" />
      <rect x="-5" y="-50" width="10" height="13" rx="2" fill="#ffb000" />
    </svg>
  );
}

export function Cluster({ hud, onShift, onSteering }: { hud: HudState; onShift: (g: Gear) => void; onSteering: () => void }) {
  return (
    <div className="cluster glass">
      <div className="speed">
        <span className="speed-num">{hud.speedKmh.toFixed(hud.speedKmh < 10 ? 1 : 0)}</span>
        <span className="speed-unit">km/h</span>
      </div>
      <div className="prnd" role="group" aria-label="Gear">
        {(['P', 'R', 'N', 'D'] as Gear[]).map((g) => (
          <button key={g} className={`gear ${hud.gear === g ? 'on' : ''} gear-${g}`} onClick={() => onShift(g)} title={`Shift to ${g}`}>
            {g}
          </button>
        ))}
      </div>
      <button className="steer" onClick={onSteering} title="Steering: Easy (quicker wheel) / Real (L)">
        <SteeringGlyph deg={hud.steerDeg} size={46} />
        <div className="steer-text">
          <div>
            <b>{hud.steerDeg >= 0 ? 'L' : 'R'} {Math.abs(hud.steerDeg).toFixed(0)}°</b> wheel
          </div>
          <div className="muted">road {Math.abs(hud.roadDeg).toFixed(1)}° · {hud.steering === 'easy' ? 'Easy' : 'Real'}</div>
        </div>
      </button>
    </div>
  );
}

/** Top-view car with 4 front + 4 rear sensor arcs. */
export function PdcDisplay({ pdc, compact }: { pdc: number[]; compact?: boolean }) {
  const front = pdc.slice(0, 4);
  const rear = pdc.slice(4, 8);
  const minF = Math.min(...front);
  const minR = Math.min(...rear);
  // Sensor order: L-outer, L-inner, R-inner, R-outer; the car's left is screen-left.
  const arc = (i: number, isFront: boolean, d: number) => {
    const zone = pdcZone(d);
    const r = zone === 'red' ? 41 : zone === 'yellow' ? 49 : 57;
    const cy = isFront ? -12 : 12;
    const a0 = isFront ? 210 + i * 30 + 2 : 150 - i * 30 - 2;
    const a1 = isFront ? 210 + (i + 1) * 30 - 2 : 150 - (i + 1) * 30 + 2;
    const pt = (a: number) => `${(Math.cos((a * Math.PI) / 180) * r).toFixed(1)} ${(cy + Math.sin((a * Math.PI) / 180) * r).toFixed(1)}`;
    return (
      <path
        key={`${isFront}${i}`}
        d={`M${pt(a0)} A${r} ${r} 0 0 ${isFront ? 1 : 0} ${pt(a1)}`}
        stroke={ZONE_COLOR[zone]}
        strokeWidth={zone === 'none' ? 5 : 8}
        fill="none"
        strokeLinecap="round"
      />
    );
  };
  const fmt = (d: number) => (isFinite(d) ? `${Math.round(d * 100)} cm` : '—');
  return (
    <div className={`pdc glass ${compact ? 'compact' : ''}`}>
      <svg viewBox="-66 -76 132 152" width={compact ? 70 : 96} height={compact ? 96 : 130} aria-label="Park distance control">
        {front.map((d, i) => arc(i, true, d))}
        {rear.map((d, i) => arc(i, false, d))}
        <rect x="-18" y="-36" width="36" height="72" rx="9" fill="#d6dbe2" />
        <rect x="-14" y="-20" width="28" height="14" rx="3" fill="#36404c" />
        <rect x="-14" y="12" width="28" height="10" rx="3" fill="#36404c" />
      </svg>
      {!compact && (
        <div className="pdc-text">
          <div>
            <span className="muted">F</span> {fmt(minF)}
          </div>
          <div>
            <span className="muted">R</span> {fmt(minR)}
          </div>
        </div>
      )}
    </div>
  );
}

export function InsetFrames({ insets }: { insets: InsetRect[] }) {
  return (
    <>
      {insets.map((r) => (
        <div key={r.id} className={`inset-frame inset-${r.id}`} style={{ left: r.x, top: r.y, width: r.w, height: r.h }}>
          <span className="inset-label">{r.label}</span>
        </div>
      ))}
    </>
  );
}

export function Toast({ toast }: { toast: HudState['toast'] }) {
  if (!toast) return null;
  return (
    <div key={toast.id} className={`toast toast-${toast.kind}`} role="status">
      {toast.text}
    </div>
  );
}
