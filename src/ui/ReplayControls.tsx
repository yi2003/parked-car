// Replay playback bar (timeline with contact ticks, speed, loop, trail,
// video export) and the DOM-only REC indicator, which stays out of the
// captured video because it is not part of the canvas.

import type { Engine, HudState } from '../game/engine';

export function fmtClock(t: number) {
  const m = Math.floor(t / 60);
  const s = Math.floor(t - m * 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

const fmtPrecise = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;

const OUTCOME_LABEL = { pass: 'Parked', fail: 'Failed', incomplete: 'Not finished' } as const;

export function ReplayControls({ engine, hud }: { engine: Engine; hud: HudState }) {
  const r = hud.replay!;
  const exporting = hud.rec?.kind === 'export';
  const liveRec = hud.rec?.kind === 'live';
  const pct = (t: number) => `${(t / Math.max(r.duration, 1e-6)) * 100}%`;
  const unsupported = hud.video.unsupported;
  return (
    <div className="replay-bar glass" role="region" aria-label="Replay controls">
      <div className="replay-row">
        <span className="replay-badge">Replay</span>
        <button className="btn small primary play" onClick={() => engine.toggleReplay()} disabled={exporting} aria-label={r.playing ? 'Pause' : 'Play'}>
          {r.playing ? '❚❚' : '▶'}
        </button>
        <div className="timeline">
          <input
            type="range"
            min={0}
            max={r.duration}
            step={0.01}
            value={r.t}
            disabled={exporting}
            onChange={(e) => engine.seekReplay(parseFloat(e.target.value))}
            onPointerUp={(e) => e.currentTarget.blur()}
            aria-label="Replay timeline"
          />
          <div className="ticks" aria-hidden>
            {r.events.map((e, i) => (
              <span key={i} className={`tick ${e.kind === 'curb-soft' ? 'soft' : ''}`} style={{ left: pct(e.t) }} title={`${fmtPrecise(e.t)} ${e.label}`} />
            ))}
            <span className={`tick end end-${r.outcome}`} style={{ left: '100%' }} title={OUTCOME_LABEL[r.outcome]} />
          </div>
        </div>
        <span className="mono muted replay-time">
          {fmtPrecise(r.t)} / {fmtPrecise(r.duration)}
        </span>
      </div>
      <div className="replay-row wrap">
        <div className="seg small" role="group" aria-label="Playback speed">
          {[0.5, 1, 2].map((s) => (
            <button key={s} className={r.speed === s ? 'on' : ''} onClick={() => engine.setReplaySpeed(s)} disabled={exporting}>
              {s}×
            </button>
          ))}
        </div>
        <button className={`btn small ${r.loop ? 'on' : ''}`} onClick={() => engine.toggleReplayLoop()} disabled={exporting} aria-pressed={r.loop}>
          Loop
        </button>
        <button className={`btn small ${r.trail ? 'on' : ''}`} onClick={() => engine.toggleTrail()} aria-pressed={r.trail} title="Rear-axle path: cyan forward, orange reverse, red dots = contacts">
          Trail
        </button>
        <button className="btn small" onClick={() => engine.onAction({ type: 'camera' })} title="Switch camera (C)">
          Camera
        </button>
        <span className="spacer" />
        <div className="seg small" role="group" aria-label="Video format">
          <button className={hud.video.aspect === 'landscape' ? 'on' : ''} onClick={() => engine.setVideoAspect('landscape')} disabled={!!hud.rec}>
            16:9
          </button>
          <button className={hud.video.aspect === 'portrait' ? 'on' : ''} onClick={() => engine.setVideoAspect('portrait')} disabled={!!hud.rec}>
            9:16
          </button>
        </div>
        <button className={`btn small ${hud.video.overlay ? 'on' : ''}`} onClick={() => engine.setVideoOverlay(!hud.video.overlay)} aria-pressed={hud.video.overlay} title="Level title and result card in the video">
          Overlay
        </button>
        {exporting ? (
          <button className="btn small danger" onClick={() => engine.cancelExport()}>
            Cancel Export
          </button>
        ) : (
          <button className="btn small primary" onClick={() => engine.exportReplay()} disabled={!!unsupported || liveRec} title={unsupported ?? (liveRec ? 'Stop REC first' : 'Record the whole replay at 1× to a video file')}>
            Export Video
          </button>
        )}
        <button className="btn small ghost" onClick={() => engine.exitReplay()}>
          Exit Replay
        </button>
      </div>
    </div>
  );
}

export function RecIndicator({ rec }: { rec: NonNullable<HudState['rec']> }) {
  return (
    <div className="rec-indicator" role="status">
      <span className="rec-dot" />
      {rec.kind === 'live' ? `REC ${fmtClock(rec.t)}` : `EXPORTING ${fmtClock(rec.t)} / ${fmtClock(rec.total)}`}
    </div>
  );
}
