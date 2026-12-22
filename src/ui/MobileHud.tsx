// Mobile / coarse-pointer HUD: one compact top strip (menu, level + timer,
// gear/speed badge, repair bill, camera, guides, restart), a one-line guide
// chip, a small PDC, and a slide-over menu holding everything else (mode,
// level, car, Auto-Demo, backup camera, sound, traffic, replay, video, help). All
// tappable controls are at least 44 × 44 px and stay out of the thumbstick corners.

import { useEffect, useState } from 'react';
import type { Engine, HudState } from '../game/engine';
import { SCENARIOS, carFits, getScenario } from '../levels/scenarios';
import { VEHICLE_LIST, type VehicleId } from '../levels/vehicles';
import { CAMERA_LABELS, VIEW_LABELS } from '../render/cameraRig';
import { Icon } from './icons';
import { PdcDisplay } from './widgets';
import { ChallengePanel, LearnPanel, fmtTime } from './panels';

const ROTATE_KEY = 'parking-sim:rotate-hint';

/** Not on iPhones: Safari there only allows fullscreen for videos. */
const canFullscreen = typeof document !== 'undefined' && !!document.fullscreenEnabled;

/** Fullscreen hides the browser's address bar, about a third of the height of a phone held sideways. */
async function toggleFullscreen() {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
  } catch {
    /* refused by the browser: stay as we are */
  }
}

export function MobileTopBar({ engine, hud, onMenu }: { engine: Engine; hud: HudState; onMenu: () => void }) {
  const def = getScenario(hud.scenarioId);
  const learn = hud.mode === 'learn';
  const moving = hud.speedKmh >= 0.5;
  const badge = hud.gear === 'P' || hud.gear === 'N' ? hud.gear : hud.holding && !moving ? 'BRAKE' : hud.gear;
  return (
    <header className={`m-top glass ${hud.replay ? 'replaying' : ''}`}>
      <button className="m-icon" onClick={onMenu} aria-label="Menu and levels">
        <Icon name="menu" size={20} />
      </button>
      <div className="m-title">
        <b>
          {def.index}. {def.name}
        </b>
        <span className="mono muted">{fmtTime(hud.time)}</span>
      </div>
      <div className={`m-gear g-${badge}`} aria-label={`Gear ${badge}, ${hud.speedKmh.toFixed(1)} km/h`}>
        <b>{badge}</b>
        {badge === 'BRAKE' && <i>{hud.gear}</i>}
        <span className="mono">
          {hud.speedKmh.toFixed(hud.speedKmh < 10 ? 1 : 0)}
          <small> km/h</small>
        </span>
      </div>
      <div className={`m-bill mono ${hud.bill ? 'bad' : 'zero'}`} aria-label="Repair bill">
        ${hud.bill.toLocaleString('en-US')}
      </div>
      <div className="m-tools">
        {canFullscreen && (
          <button className="m-icon m-fs" onClick={toggleFullscreen} aria-label="Fullscreen">
            <Icon name="fullscreen" size={20} />
          </button>
        )}
        <button className="m-icon" onClick={() => engine.onAction({ type: 'camera' })} aria-label={`Camera: ${CAMERA_LABELS[hud.camera]}`}>
          <Icon name="camera" size={20} />
        </button>
        {learn ? (
          <button className={`m-icon ${hud.overlays ? 'on' : ''}`} onClick={() => engine.setOverlays(!hud.overlays)} aria-label="Guide lines" aria-pressed={hud.overlays}>
            <Icon name="guides" size={20} />
          </button>
        ) : (
          <button className={`m-icon ${hud.backup ? 'on' : ''}`} onClick={() => engine.toggleBackup()} aria-label="Backup camera" aria-pressed={hud.backup}>
            <Icon name="backup" size={20} />
          </button>
        )}
        <button className="m-icon" onClick={() => engine.reset()} aria-label="Restart">
          <Icon name="reset" size={20} />
        </button>
      </div>
    </header>
  );
}

/**
 * Status line (guide step, demo, diagnostic or waiting driver) and the PDC. Landscape: both
 * sit bottom-centre between the sticks. Portrait: the status goes under the top strip (with
 * the rotate hint) and the PDC above the steering stick, so neither covers the car.
 */
export function MobileStatus({ hud, portrait }: { hud: HudState; portrait: boolean }) {
  const demo = hud.demo.status === 'playing' || hud.demo.status === 'paused';
  let text: string | null = null;
  let tone = '';
  if (hud.diagnostic) {
    text = hud.diagnostic;
    tone = 'bad';
  } else if (demo) text = `Auto-Demo · ${hud.demo.label || 'playing'}`;
  else if (hud.mode === 'learn' && hud.guide) text = `${Math.min(hud.guide.index + 1, hud.guide.total)}/${hud.guide.total} · ${hud.guide.title}`;
  else if (hud.traffic) {
    text = hud.traffic.waiting ? 'Traffic is waiting for you' : 'Traffic slowing for you';
    tone = hud.traffic.patience < 0.3 ? 'bad' : 'warn';
  }
  return (
    <>
      <div className="m-status-col">
        {portrait && <RotateHint />}
        {text && (
          <div className={`m-status ${tone}`}>
            <span>{text}</span>
          </div>
        )}
        {hud.traffic && (
          <div className="bar m-patience">
            <div style={{ width: `${hud.traffic.patience * 100}%`, background: hud.traffic.patience > 0.6 ? '#34c759' : hud.traffic.patience > 0.3 ? '#ffd60a' : '#ff3b30' }} />
          </div>
        )}
      </div>
      <div className="m-pdc">
        <PdcDisplay pdc={hud.pdc} compact />
      </div>
    </>
  );
}

export function MobileMenu({ engine, hud, onClose, onHelp }: { engine: Engine; hud: HudState; onClose: () => void; onHelp: () => void }) {
  const learn = hud.mode === 'learn';
  const run = (f: () => void) => () => {
    f();
    onClose();
  };
  return (
    <div className="m-sheet-backdrop" onClick={onClose}>
      <nav className="m-sheet glass" onClick={(e) => e.stopPropagation()} aria-label="Menu">
        <div className="m-sheet-head">
          <span className="brand">
            <span className="logo">P</span> ParkSim 3D
          </span>
          <button className="m-icon" onClick={onClose} aria-label="Close menu">
            <Icon name="close" size={20} />
          </button>
        </div>
        <div className="seg m-seg" role="tablist" aria-label="Mode">
          <button className={learn ? 'on' : ''} onClick={run(() => engine.load('learn', hud.scenarioId, hud.vehicleId))}>
            Learn
          </button>
          <button className={!learn ? 'on' : ''} onClick={run(() => engine.load('challenge', hud.scenarioId))}>
            Challenge
          </button>
        </div>
        <label className="m-field">
          <span className="eyebrow">Level</span>
          <select value={hud.scenarioId} onChange={(e) => (engine.load(hud.mode, e.target.value, hud.vehicleId), onClose())}>
            {SCENARIOS.map((s) => (
              <option key={s.id} value={s.id}>
                {s.index}. {s.name}
                {!learn && hud.best[s.id] ? `  [${hud.best[s.id].grade}]` : ''}
              </option>
            ))}
          </select>
        </label>
        {learn && (
          <label className="m-field">
            <span className="eyebrow">Car</span>
            <select value={hud.vehicleId} onChange={(e) => (engine.load('learn', hud.scenarioId, e.target.value as VehicleId), onClose())}>
              {VEHICLE_LIST.map((v) => (
                <option key={v.id} value={v.id} disabled={!carFits(getScenario(hud.scenarioId), v.id)}>
                  {v.name} · {v.length.toFixed(2)} m{carFits(getScenario(hud.scenarioId), v.id) ? '' : " · doesn't fit here"}
                </option>
              ))}
            </select>
          </label>
        )}
        {learn ? <LearnPanel engine={engine} hud={hud} compact={false} onLeave={onClose} /> : <ChallengePanel hud={hud} compact={false} />}
        <div className="m-grid">
          <button className={`btn ${hud.backup ? 'on' : ''}`} onClick={() => engine.toggleBackup()}>
            <Icon name="backup" /> Backup cam
          </button>
          <button className="btn" onClick={() => engine.setMuted(!hud.muted)}>
            <Icon name={hud.muted ? 'mute' : 'sound'} /> {hud.muted ? 'Sound off' : 'Sound on'}
          </button>
          <button className={`btn ${hud.trafficOn ? 'on' : ''}`} onClick={() => engine.setTraffic(!hud.trafficOn)} aria-pressed={hud.trafficOn}>
            {hud.trafficOn ? 'Traffic on' : 'Traffic off'}
          </button>
          <button className="btn" onClick={() => engine.onAction({ type: 'view' })} title="Driver view width">
            Driver view: {VIEW_LABELS[hud.viewWidth]}
          </button>
          <button className={`btn ${hud.seeThrough ? 'on' : ''}`} onClick={() => engine.onAction({ type: 'seeThrough' })} aria-pressed={hud.seeThrough}>
            See-through car {hud.seeThrough ? 'on' : 'off'}
          </button>
          <button className="btn" onClick={() => engine.onAction({ type: 'steering' })} title="Easy: the wheel turns twice as far as your thumb. Real: 1:1">
            Steering: {hud.steering === 'easy' ? 'Easy' : 'Real'}
          </button>
          <button
            className={`btn ${hud.head === 'off' || hud.head === 'denied' || hud.head === 'error' ? '' : 'on'}`}
            onClick={run(() => engine.onAction({ type: 'head' }))}
            title="Use the front camera: turn your head to look around in the driver's view"
          >
            Head tracking (front cam)
          </button>
          {hud.lastReplay && (
            <button className="btn" onClick={run(() => engine.watchReplay())}>
              Replay ({hud.lastReplay.duration.toFixed(0)} s)
            </button>
          )}
          <button className={`btn ${hud.rec?.kind === 'live' ? 'danger' : ''}`} onClick={run(() => engine.toggleRec())} disabled={hud.rec?.kind === 'export' || !!hud.video.unsupported}>
            <span className="rec-dot" /> {hud.rec?.kind === 'live' ? 'Stop REC' : 'Record video'}
          </button>
          <button className="btn" onClick={() => engine.setVideoAspect(hud.video.aspect === 'landscape' ? 'portrait' : 'landscape')} disabled={!!hud.rec}>
            Video {hud.video.aspect === 'landscape' ? '16:9' : '9:16'}
          </button>
          {canFullscreen && (
            <button className="btn" onClick={run(toggleFullscreen)}>
              <Icon name="fullscreen" /> Fullscreen
            </button>
          )}
          <button className="btn" onClick={run(onHelp)}>
            Controls help
          </button>
        </div>
      </nav>
    </div>
  );
}

export function RotateHint() {
  const [hidden, setHidden] = useState(() => {
    try {
      return sessionStorage.getItem(ROTATE_KEY) === '1';
    } catch {
      return false;
    }
  });
  // It also bows out on its own so it never keeps the status line pushed down.
  const [timedOut, setTimedOut] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setTimedOut(true), 8000);
    return () => clearTimeout(t);
  }, []);
  if (hidden || timedOut) return null;
  return (
    <button
      className="m-rotate"
      onClick={() => {
        setHidden(true);
        try {
          sessionStorage.setItem(ROTATE_KEY, '1');
        } catch {
          /* ignore */
        }
      }}
    >
      Rotate for a wider view <Icon name="close" size={14} />
    </button>
  );
}
