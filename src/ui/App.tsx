import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Engine, type HudState } from '../game/engine';
import { SCENARIOS, carFits, getScenario } from '../levels/scenarios';
import { VEHICLE_LIST, turningCircle, type VehicleId } from '../levels/vehicles';
import { CAMERA_LABELS, VIEW_LABELS } from '../render/cameraRig';
import { Cluster, InsetFrames, PdcDisplay, Toast } from './widgets';
import { DualSticks } from './DualSticks';
import { HeadCam } from './HeadCam';
import { MobileMenu, MobileStatus, MobileTopBar } from './MobileHud';
import { ChallengePanel, Help, LearnPanel } from './panels';
import { ResultCard } from './ResultCard';
import { Icon } from './icons';
import { RecIndicator, ReplayControls } from './ReplayControls';

const HELP_KEY = 'parking-sim:help-seen';
const STICKS_KEY = 'parking-sim:desktop-sticks';

const MOBILE_QUERY = '(pointer: coarse), (max-width: 899px)';

/** Mobile HUD on coarse pointers (phones, tablets) or narrow windows. */
function useLayout() {
  const read = () => ({ mobile: matchMedia(MOBILE_QUERY).matches, portrait: window.innerHeight > window.innerWidth });
  const [layout, setLayout] = useState(read);
  useEffect(() => {
    const on = () => setLayout(read());
    window.addEventListener('resize', on);
    window.addEventListener('orientationchange', on);
    return () => {
      window.removeEventListener('resize', on);
      window.removeEventListener('orientationchange', on);
    };
  }, []);
  return layout;
}

function stored(key: string) {
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

function store(key: string, on: boolean) {
  try {
    localStorage.setItem(key, on ? '1' : '0');
  } catch {
    /* ignore */
  }
}

/** Block browser gestures that would fight the sticks: iOS pinch, double-tap zoom, long-press menus. */
function useGestureGuards() {
  useEffect(() => {
    const stop = (e: Event) => e.preventDefault();
    const pinch = (e: TouchEvent) => {
      if (e.touches.length > 1 && !(e.target as HTMLElement).closest?.('.m-sheet')) e.preventDefault();
    };
    document.addEventListener('gesturestart', stop);
    document.addEventListener('gesturechange', stop);
    document.addEventListener('dblclick', stop);
    document.addEventListener('contextmenu', stop);
    document.addEventListener('touchmove', pinch, { passive: false });
    return () => {
      document.removeEventListener('gesturestart', stop);
      document.removeEventListener('gesturechange', stop);
      document.removeEventListener('dblclick', stop);
      document.removeEventListener('contextmenu', stop);
      document.removeEventListener('touchmove', pinch);
    };
  }, []);
}

export function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [engine, setEngine] = useState<Engine | null>(null);
  useGestureGuards();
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
  const { mobile, portrait } = useLayout();
  const touch = mobile;
  const [deskSticks, setDeskSticks] = useState(() => stored(STICKS_KEY));
  const [menu, setMenu] = useState(false);
  const driving = !hud.replay && !hud.result;
  const sticks = (mobile || deskSticks) && driving;
  useEffect(() => engine.setCompactUi(mobile, sticks), [engine, mobile, sticks]);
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
  // Reading Help or the menu shouldn't cost time, or leave the car rolling out of sight.
  const covered = help || (menu && mobile);
  useEffect(() => engine.setPaused(covered), [engine, covered]);
  const def = getScenario(hud.scenarioId);
  const nextDef = SCENARIOS.find((s) => s.index === def.index + 1);

  const toggleSticks = () => {
    store(STICKS_KEY, !deskSticks);
    setDeskSticks(!deskSticks);
  };

  return (
    <div className={mobile ? 'ui-mobile' : 'ui-desktop'}>
      {mobile ? (
        <MobileTopBar engine={engine} hud={hud} onMenu={() => setMenu(true)} />
      ) : (
        <TopBar engine={engine} hud={hud} onHelp={() => setHelp(true)} sticks={deskSticks} onSticks={toggleSticks} />
      )}
      <InsetFrames insets={hud.insets} />
      <Toast toast={hud.toast} />
      {hud.rec && <RecIndicator rec={hud.rec} />}
      {hud.replay ? (
        <ReplayControls engine={engine} hud={hud} />
      ) : mobile ? (
        <MobileStatus hud={hud} portrait={portrait} />
      ) : (
        <>
          {hud.mode === 'learn' ? <LearnPanel engine={engine} hud={hud} compact={false} /> : <ChallengePanel hud={hud} compact={false} />}
          <div className="bottom-hud">
            <Cluster hud={hud} onShift={(g) => engine.shift(g)} onSteering={() => engine.onAction({ type: 'steering' })} />
            <PdcDisplay pdc={hud.pdc} />
          </div>
        </>
      )}
      {sticks && <DualSticks engine={engine} gear={hud.gear} holding={hud.holding} />}
      <HeadCam engine={engine} status={hud.head} />
      {menu && mobile && <MobileMenu engine={engine} hud={hud} onClose={() => setMenu(false)} onHelp={() => setHelp(true)} />}
      {hud.result && (
        <ResultCard
          hud={hud}
          onReplay={hud.lastReplay ? () => engine.watchReplay() : null}
          onRetry={() => engine.reset()}
          onNext={hud.mode === 'challenge' && nextDef ? () => engine.load('challenge', nextDef.id) : null}
          onClose={() => engine.dismissResult()}
        />
      )}
      {help && <Help onClose={closeHelp} touch={touch || deskSticks} />}
      <div className="fps muted">{hud.fps} fps · {hud.vehicleSource === 'glb' ? '.glb model' : 'procedural model'}</div>
    </div>
  );
}

function TopBar({ engine, hud, onHelp, sticks, onSticks }: { engine: Engine; hud: HudState; onHelp: () => void; sticks: boolean; onSticks: () => void }) {
  const learn = hud.mode === 'learn';
  const def = getScenario(hud.scenarioId);
  // Dropdowns let go of the keyboard after a choice, so the driving keys work at once.
  const pick = (load: (id: string) => void) => (e: React.ChangeEvent<HTMLSelectElement>) => {
    e.target.blur();
    load(e.target.value);
  };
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
        <select value={hud.scenarioId} onChange={pick((id) => engine.load(hud.mode, id, hud.vehicleId))} aria-label="Scenario">
          {SCENARIOS.map((s) => (
            <option key={s.id} value={s.id}>
              {s.index}. {s.name}
              {!learn && hud.best[s.id] ? `  [${hud.best[s.id].grade}]` : ''}
            </option>
          ))}
        </select>
        {learn && (
          <select value={hud.vehicleId} onChange={pick((id) => engine.load('learn', hud.scenarioId, id as VehicleId))} aria-label="Vehicle">
            {VEHICLE_LIST.map((v) => (
              <option key={v.id} value={v.id} disabled={!carFits(def, v.id)}>
                {v.name} · {v.length.toFixed(2)} m · {carFits(def, v.id) ? `⌀${turningCircle(v).toFixed(1)} m` : "doesn't fit here"}
              </option>
            ))}
          </select>
        )}
      </div>
      <div className="tools">
        <button className="pill" onClick={() => engine.onAction({ type: 'camera' })} title="Cycle camera (C)">
          <Icon name="camera" /> {CAMERA_LABELS[hud.camera]}
        </button>
        {hud.camera === 'cockpit' && (
          <button className="pill" onClick={() => engine.onAction({ type: 'view' })} title="Driver view width: Normal / Wide / Ultra-wide (V)">
            View: {VIEW_LABELS[hud.viewWidth]}
          </button>
        )}
        {hud.camera === 'cockpit' && (
          <button className={`pill ${hud.seeThrough ? 'on' : ''}`} onClick={() => engine.onAction({ type: 'seeThrough' })} title="See the cars and curb beside you through the doors and dash (G)" aria-pressed={hud.seeThrough}>
            See-through
          </button>
        )}
        <button
          className={`pill ${hud.head === 'off' || hud.head === 'denied' || hud.head === 'error' ? '' : 'on'}`}
          onClick={() => engine.onAction({ type: 'head' })}
          title="Head tracking with your webcam: turn your head to look around in the driver's view (F)"
        >
          Head track
        </button>
        {learn && (
          <button className={`pill ${hud.overlays ? 'on' : ''}`} onClick={() => engine.setOverlays(!hud.overlays)} title="Learn overlays (H)">
            Guides
          </button>
        )}
        <button className={`pill ${hud.backup ? 'on' : ''}`} onClick={() => engine.toggleBackup()} title="Backup camera (B)">
          Cam
        </button>
        <button className={`pill ${hud.trafficOn ? 'on' : ''}`} onClick={() => engine.setTraffic(!hud.trafficOn)} title="Moving traffic on / off (T)" aria-pressed={hud.trafficOn}>
          Traffic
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
        <button className={`pill ${sticks ? 'on' : ''}`} onClick={onSticks} title="Show the on-screen thumbsticks (touch / mouse testing)" aria-pressed={sticks}>
          Sticks
        </button>
        <button className="pill icon" onClick={onHelp} title="Controls" aria-label="Help">
          ?
        </button>
      </div>
    </header>
  );
}
