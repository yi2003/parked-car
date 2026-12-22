// Panels shared by the desktop HUD and the mobile slide-over menu: Learn
// guidance + Auto-Demo, Challenge stats, and the controls help.
import { useState } from 'react';
import type { Engine, HudState } from '../game/engine';
import { getScenario } from '../levels/scenarios';

export function fmtTime(t: number) {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
}

/** Shown while a passing car is slowing or waiting for the player, with that driver's patience. */
export function TrafficStatus({ hud }: { hud: HudState }) {
  const t = hud.traffic;
  if (!t) return null;
  return (
    <div className={`traffic ${t.waiting ? 'waiting' : ''}`}>
      <span>{t.waiting ? 'Traffic is waiting for you' : 'Traffic slowing for you'}</span>
      <div className="bar">
        <div style={{ width: `${t.patience * 100}%`, background: t.patience > 0.6 ? '#34c759' : t.patience > 0.3 ? '#ffd60a' : '#ff3b30' }} />
      </div>
    </div>
  );
}

/** `onLeave`: the demo starts or the player takes the wheel (the phone menu, which pauses the game, closes). */
export function LearnPanel({ engine, hud, compact, onLeave }: { engine: Engine; hud: HudState; compact: boolean; onLeave?: () => void }) {
  const [open, setOpen] = useState(!compact);
  const d = hud.demo;
  const demoActive = d.status === 'playing' || d.status === 'paused';
  const g = hud.guide;
  return (
    <aside className={`side-panel glass ${compact ? 'compact' : ''}`}>
      <button className="panel-head" onClick={() => setOpen(!open)}>
        <span className="eyebrow">Learn · {getScenario(hud.scenarioId).tagline}</span>
        <span className="chev">{open ? '▾' : '▸'}</span>
      </button>
      {demoActive ? (
        <div className="guide">
          <div className="eyebrow">Auto-Demo</div>
          <div className="guide-title">{d.label || 'Playing optimal maneuver'}</div>
        </div>
      ) : (
        g && (
          <div className="guide">
            <div className="step-dots">
              {Array.from({ length: g.total }, (_, i) => (
                <span key={i} className={i < g.index ? 'done' : i === g.index ? 'cur' : ''} />
              ))}
            </div>
            <div className="guide-title">{g.title}</div>
            {open && <div className="guide-detail">{g.detail}</div>}
            {g.live && <div className="guide-live">{g.live}</div>}
          </div>
        )
      )}
      <TrafficStatus hud={hud} />
      {open && hud.diagnostic && (
        <div className="diagnostic">
          <b>What happened:</b> {hud.diagnostic}
        </div>
      )}
      <div className="demo">
        <div className="demo-row">
          <button className="btn primary small" onClick={() => (engine.toggleDemo(), d.status !== 'playing' && onLeave?.())} disabled={d.status === 'solving'}>
            {d.status === 'solving' ? 'Solving…' : d.status === 'playing' ? '❚❚ Pause' : demoActive ? '▶ Resume' : '▶ Auto-Demo'}
          </button>
          {[0.5, 1, 2].map((s) => (
            <button key={s} className={`btn small ${d.speed === s ? 'on' : ''}`} onClick={() => engine.setDemoSpeed(s)}>
              {s}×
            </button>
          ))}
          {demoActive && (
            <button className="btn small ghost" onClick={() => (engine.stopDemo(true), onLeave?.())} title="Take the wheel">
              Take over
            </button>
          )}
        </div>
        {(d.status === 'ready' || demoActive) && (
          <div className="demo-row">
            <input
              type="range"
              min={0}
              max={d.duration}
              step={0.05}
              value={demoActive ? d.t : 0}
              onChange={(e) => engine.seekDemo(parseFloat(e.target.value))}
              onPointerUp={(e) => e.currentTarget.blur()}
              aria-label="Demo timeline"
            />
            <span className="muted mono">
              {d.t.toFixed(1)}/{d.duration.toFixed(1)}s · {d.shifts} shifts
            </span>
          </div>
        )}
        {d.status === 'failed' && <div className="muted small">No collision-free demo found for this car here ({d.reason}).</div>}
      </div>
      {open && (
        <div className="legend muted">
          <span className="sw blue" /> front wheels <span className="sw orange" /> rear wheels <span className="sw red" /> overhang swing <span className="sw yellow" /> rear cut-in
        </div>
      )}
    </aside>
  );
}

export function ChallengePanel({ hud, compact }: { hud: HudState; compact: boolean }) {
  const def = getScenario(hud.scenarioId);
  const best = hud.best[def.id];
  return (
    <aside className={`side-panel glass ${compact ? 'compact' : ''}`}>
      <div className="eyebrow">
        Challenge {def.index}/8 · {def.tagline}
      </div>
      <div className="stats">
        <div>
          <span className="muted">Time</span>
          <b className="mono">{fmtTime(hud.time)}</b>
          <span className="muted small">par {def.parTime}s</span>
        </div>
        <div>
          <span className="muted">Shifts</span>
          <b className="mono">{hud.shifts}</b>
        </div>
        <div>
          <span className="muted">Repairs</span>
          <b className={`mono ${hud.bill ? 'bad' : ''}`}>${hud.bill.toLocaleString('en-US')}</b>
        </div>
        {best && (
          <div>
            <span className="muted">Best</span>
            <b>{best.grade}</b>
          </div>
        )}
      </div>
      {!compact && hud.repairs.length > 0 && (
        <div className="bill-list">
          {hud.repairs.slice(-4).map((r, i) => (
            <div key={i}>
              <span>{r.label}</span>
              <span>${r.cost.toLocaleString('en-US')}</span>
            </div>
          ))}
        </div>
      )}
      <TrafficStatus hud={hud} />
      <div className="muted small">Shift to P inside the green space to finish.</div>
    </aside>
  );
}

export function Help({ onClose, touch }: { onClose: () => void; touch: boolean }) {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="help glass" onClick={(e) => e.stopPropagation()}>
        <h2>Controls</h2>
        {touch ? (
          <ul>
            <li><b>Steering wheel</b> (bottom-left): put your thumb on it and turn it round, like a real wheel. With Easy steering (the default) about ¾ of a turn reaches full lock; with Real (switch it in the menu) it takes about 1.5 turns, so re-grip to keep going. The top stripe turns green when straight, the outer arc fills toward full lock, and the middle reads the angle (e.g. L 270°). Let go and it stays put; double-tap it to straighten.</li>
            <li><b>Right stick</b>: push up to drive forward, pull down to reverse — the further you push, the faster (a slight push crawls). Let go (or rest in the centre band) and the car stops smoothly and holds. Asking for the other direction while rolling stops first, then switches D / R by itself.</li>
            <li><b>P</b> (next to the right stick): park. Shift to P inside the green space to finish.</li>
            <li>Top bar: menu (levels, cars, Auto-Demo, traffic on/off, driver view width, head tracking with the front camera), camera, guide lines, restart. Drag the 3D view to look around; in the driver view the camera also looks into the turn as you steer.</li>
            <li>A Bluetooth / USB gamepad works the same way: left stick steers, right stick drives, A parks (P), B closes the result, Y switches the camera, Start restarts.</li>
          </ul>
        ) : (
          <table className="keys">
            <tbody>
              <tr><td>A / D · ← / →</td><td>Steer (hold to turn the wheel)</td></tr>
              <tr><td>L</td><td>Steering Easy (quicker wheel) / Real (real-life wheel speed)</td></tr>
              <tr><td>W · ↑</td><td>Hold to drive forward (tap to nudge; stops first if reversing)</td></tr>
              <tr><td>S · ↓</td><td>Hold to reverse (tap to nudge; stops first if rolling forward)</td></tr>
              <tr><td>Space</td><td>Handbrake (instant stop)</td></tr>
              <tr><td>Mouse drag</td><td>Look around (chase / driver view)</td></tr>
              <tr><td>1 2 3 4 · Q / E</td><td>P R N D manually (interlock: &lt; 1.5 km/h)</td></tr>
              <tr><td>C</td><td>Cycle camera: top / chase / driver / orbit</td></tr>
              <tr><td>Z / X · V</td><td>Glance left / right · driver view width (Normal / Wide / Ultra-wide)</td></tr>
              <tr><td>G</td><td>See-through car: doors, pillars and dash fade so you can see the cars and curb beside you (driver view)</td></tr>
              <tr><td>F</td><td>Head tracking with your webcam: turn your head a little and the driver's view turns with you (runs on your device; nothing is uploaded)</td></tr>
              <tr><td>B</td><td>Backup camera (auto in R)</td></tr>
              <tr><td>H · P</td><td>Learn overlays · Auto-Demo</td></tr>
              <tr><td>R · M · T</td><td>Reset · Mute · Traffic on/off</td></tr>
              <tr><td>Mouse wheel</td><td>Zoom top-down view</td></tr>
              <tr><td>Gamepad</td><td>Left stick steers · right stick: up forward, centre stop, down reverse · A park (P) · B close the result · Y camera · Start reset</td></tr>
              <tr><td>REC · Replay</td><td>Record a video · watch the last attempt (top bar)</td></tr>
            </tbody>
          </table>
        )}
        <p className="muted">
          Hold to move, release to stop: let go of the pedal and the car brakes smoothly to 0 km/h and holds. The gearbox picks
          D or R for you. The wheel never snaps — plan your turns. Finish by shifting to P inside the green space.
        </p>
        <button className="btn primary" onClick={onClose}>
          Let's drive
        </button>
      </div>
    </div>
  );
}
