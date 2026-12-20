import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Engine, type HudState } from '../game/engine';
import { SCENARIOS, getScenario } from '../levels/scenarios';
import { VEHICLE_LIST, turningCircle, type VehicleId } from '../levels/vehicles';
import { CAMERA_LABELS } from '../render/cameraRig';
import { Cluster, InsetFrames, PdcDisplay, Toast } from './widgets';
import { TouchControls } from './TouchControls';
import { ResultCard } from './ResultCard';
import { Icon } from './icons';
import { RecIndicator, ReplayControls } from './ReplayControls';

const HELP_KEY = 'parking-sim:help-seen';

function useIsTouch() {
  const [touch, setTouch] = useState(() => matchMedia('(pointer: coarse)').matches || window.innerWidth < 720);
  useEffect(() => {
    const on = () => setTouch(matchMedia('(pointer: coarse)').matches || window.innerWidth < 720);
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  return touch;
}

export function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [engine, setEngine] = useState<Engine | null>(null);
  useEffect(() => {
    const e = new Engine(canvasRef.current!);
    e.load('learn', 'suburban-parallel', 'sedan');
    e.start();
    setEngine(e);
    (window as unknown as { parksim: Engine }).parksim = e; // handy for debugging / automation
    return () => e.dispose();
  }, []);
  return (
    <div className="app">
      <canvas
        ref={canvasRef}
        className="view"
        onWheel={(ev) => engine?.zoom(ev.deltaY > 0 ? 1.1 : 0.9)}
        onPointerDown={() => engine?.sfx.unlock()}
      />
      {engine && <Hud engine={engine} />}
    </div>
  );
}

function Hud({ engine }: { engine: Engine }) {
  const hud = useSyncExternalStore(engine.store.subscribe, engine.store.get);
  const touch = useIsTouch();
  const [help, setHelp] = useState(() => {
    try {
      return !localStorage.getItem(HELP_KEY);
    } catch {
      return true;
    }
  });
  const closeHelp = () => {
    setHelp(false);
    try {
      localStorage.setItem(HELP_KEY, '1');
    } catch {
      /* ignore */
    }
  };
  const def = getScenario(hud.scenarioId);
  const nextDef = SCENARIOS.find((s) => s.index === def.index + 1);

  return (
    <>
      <TopBar engine={engine} hud={hud} onHelp={() => setHelp(true)} />
      <InsetFrames insets={hud.insets} />
      <Toast toast={hud.toast} />
      {hud.rec && <RecIndicator rec={hud.rec} />}
      {hud.replay ? (
        <ReplayControls engine={engine} hud={hud} />
      ) : (
        <>
          {hud.mode === 'learn' ? <LearnPanel engine={engine} hud={hud} compact={touch} /> : <ChallengePanel hud={hud} compact={touch} />}
          <div className={`bottom-hud ${touch ? 'touch' : ''}`}>
            <Cluster hud={hud} onShift={(g) => engine.shift(g)} />
            <PdcDisplay pdc={hud.pdc} compact={touch} />
          </div>
          {touch && <TouchControls engine={engine} steerDeg={hud.steerDeg} gear={hud.gear} />}
        </>
      )}
      {hud.result && (
        <ResultCard
          hud={hud}
          onReplay={hud.lastReplay ? () => engine.watchReplay() : null}
          onRetry={() => engine.reset()}
          onNext={hud.mode === 'challenge' && nextDef ? () => engine.load('challenge', nextDef.id) : null}
          onClose={() => engine.dismissResult()}
        />
      )}
      {help && <Help onClose={closeHelp} touch={touch} />}
      <div className="fps muted">{hud.fps} fps · {hud.vehicleSource === 'glb' ? '.glb model' : 'procedural model'}</div>
    </>
  );
}

function TopBar({ engine, hud, onHelp }: { engine: Engine; hud: HudState; onHelp: () => void }) {
  const learn = hud.mode === 'learn';
  return (
    <header className="topbar glass">
      <div className="brand">
        <span className="logo">P</span>
        <span className="brand-name">ParkSim 3D</span>
      </div>
      <div className="seg" role="tablist" aria-label="Mode">
        <button className={learn ? 'on' : ''} onClick={() => engine.load('learn', hud.scenarioId, hud.vehicleId)}>
          Learn
        </button>
        <button className={!learn ? 'on' : ''} onClick={() => engine.load('challenge', hud.scenarioId)}>
          Challenge
        </button>
      </div>
      <div className="selects">
        <select value={hud.scenarioId} onChange={(e) => engine.load(hud.mode, e.target.value, hud.vehicleId)} aria-label="Scenario">
          {SCENARIOS.map((s) => (
            <option key={s.id} value={s.id}>
              {s.index}. {s.name}
              {!learn && hud.best[s.id] ? `  [${hud.best[s.id].grade}]` : ''}
            </option>
          ))}
        </select>
        {learn && (
          <select value={hud.vehicleId} onChange={(e) => engine.load('learn', hud.scenarioId, e.target.value as VehicleId)} aria-label="Vehicle">
            {VEHICLE_LIST.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name} · {v.length.toFixed(2)} m · ⌀{turningCircle(v).toFixed(1)} m
              </option>
            ))}
          </select>
        )}
      </div>
      <div className="tools">
        <button className="pill" onClick={() => engine.onAction({ type: 'camera' })} title="Cycle camera (C)">
          <Icon name="camera" /> {CAMERA_LABELS[hud.camera]}
        </button>
        {learn && (
          <button className={`pill ${hud.overlays ? 'on' : ''}`} onClick={() => engine.setOverlays(!hud.overlays)} title="Learn overlays (H)">
            Guides
          </button>
        )}
        <button className={`pill ${hud.backup ? 'on' : ''}`} onClick={() => engine.toggleBackup()} title="Backup camera (B)">
          Cam
        </button>
        {hud.lastReplay && !hud.replay && (
          <button className="pill" onClick={() => engine.watchReplay()} title={`Replay the last attempt (${hud.lastReplay.duration.toFixed(1)} s)`}>
            Replay
          </button>
        )}
        <button
          className={`pill rec-btn ${hud.rec?.kind === 'live' ? 'recording' : ''}`}
          onClick={() => engine.toggleRec()}
          disabled={hud.rec?.kind === 'export'}
          title={hud.video.unsupported ?? (hud.rec?.kind === 'live' ? 'Stop and save the video' : 'Record the live view to a video file')}
          aria-pressed={hud.rec?.kind === 'live'}
        >
          <span className="rec-dot" /> {hud.rec?.kind === 'live' ? 'Stop' : 'REC'}
        </button>
        <button
          className="pill"
          onClick={() => engine.setVideoAspect(hud.video.aspect === 'landscape' ? 'portrait' : 'landscape')}
          disabled={!!hud.rec}
          title="Video format: 16:9 (full view) or 9:16 (vertical crop that follows the car)"
        >
          {hud.video.aspect === 'landscape' ? '16:9' : '9:16'}
        </button>
        <button className="pill icon" onClick={() => engine.setMuted(!hud.muted)} title="Mute (M)" aria-label="Mute">
          <Icon name={hud.muted ? 'mute' : 'sound'} />
        </button>
        <button className="pill icon" onClick={() => engine.reset()} title="Reset (R)" aria-label="Reset">
          <Icon name="reset" />
        </button>
        <button className="pill icon" onClick={onHelp} title="Controls" aria-label="Help">
          ?
        </button>
      </div>
    </header>
  );
}

function fmtTime(t: number) {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
}

function LearnPanel({ engine, hud, compact }: { engine: Engine; hud: HudState; compact: boolean }) {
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
      {open && hud.diagnostic && (
        <div className="diagnostic">
          <b>What happened:</b> {hud.diagnostic}
        </div>
      )}
      <div className="demo">
        <div className="demo-row">
          <button className="btn primary small" onClick={() => engine.toggleDemo()} disabled={d.status === 'solving'}>
            {d.status === 'solving' ? 'Solving…' : d.status === 'playing' ? '❚❚ Pause' : demoActive ? '▶ Resume' : '▶ Auto-Demo'}
          </button>
          {[0.5, 1, 2].map((s) => (
            <button key={s} className={`btn small ${d.speed === s ? 'on' : ''}`} onClick={() => engine.setDemoSpeed(s)}>
              {s}×
            </button>
          ))}
          {demoActive && (
            <button className="btn small ghost" onClick={() => engine.stopDemo(true)} title="Take the wheel">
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

function ChallengePanel({ hud, compact }: { hud: HudState; compact: boolean }) {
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
      {hud.traffic && (
        <div className={`traffic ${hud.traffic.waiting ? 'waiting' : ''}`}>
          <span>{hud.traffic.waiting ? 'Driver waiting behind you' : 'Traffic approaching'}</span>
          <div className="bar">
            <div style={{ width: `${hud.traffic.patience * 100}%`, background: hud.traffic.patience > 0.6 ? '#34c759' : hud.traffic.patience > 0.3 ? '#ffd60a' : '#ff3b30' }} />
          </div>
        </div>
      )}
      <div className="muted small">Shift to P inside the green space to finish.</div>
    </aside>
  );
}

function Help({ onClose, touch }: { onClose: () => void; touch: boolean }) {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="help glass" onClick={(e) => e.stopPropagation()}>
        <h2>Controls</h2>
        {touch ? (
          <ul>
            <li>Drag the wheel (bottom-left) — it turns ~3 times lock-to-lock.</li>
            <li>Hold BRAKE / GAS; press higher on the pedal for more.</li>
            <li>P / R / N / D selector on the right. Releasing the brake in D or R creeps at ~5 km/h.</li>
            <li>Top bar: camera, guides, backup camera, mute, reset.</li>
          </ul>
        ) : (
          <table className="keys">
            <tbody>
              <tr><td>A / D · ← / →</td><td>Steer (hold to turn the wheel)</td></tr>
              <tr><td>W · ↑</td><td>Drive forward (brakes while reversing)</td></tr>
              <tr><td>S · ↓</td><td>Brake — keep holding once stopped to reverse</td></tr>
              <tr><td>Space</td><td>Handbrake</td></tr>
              <tr><td>Mouse drag</td><td>Look around (chase / driver view)</td></tr>
              <tr><td>1 2 3 4 · Q / E</td><td>P R N D manually (interlock: &lt; 1.5 km/h)</td></tr>
              <tr><td>C</td><td>Cycle camera: top / chase / driver / orbit</td></tr>
              <tr><td>Z / X</td><td>Glance left / right (driver view)</td></tr>
              <tr><td>B</td><td>Backup camera (auto in R)</td></tr>
              <tr><td>H · P</td><td>Learn overlays · Auto-Demo</td></tr>
              <tr><td>R · M</td><td>Reset · Mute</td></tr>
              <tr><td>Mouse wheel</td><td>Zoom top-down view</td></tr>
              <tr><td>REC · Replay</td><td>Record a video · watch the last attempt (top bar)</td></tr>
            </tbody>
          </table>
        )}
        <p className="muted">
          Release the brake in D or R and the car creeps like a real automatic. The wheel never snaps — plan your turns. Finish by
          shifting to P inside the green space.
        </p>
        <button className="btn primary" onClick={onClose}>
          Let's drive
        </button>
      </div>
    </div>
  );
}
