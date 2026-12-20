// Gamepad-style on-screen thumbsticks for touch screens.
//   Left stick (bottom-left): horizontal steering. The ring around it shows the
//   front-wheel angle, so you always know where the wheels point.
//   Right stick (bottom-right): one vertical drive axis. Up = forward, the
//   centre band (or letting go) = smooth stop and hold, down = reverse.
// Each stick follows its own pointerId, so both thumbs work at once. Values go
// straight into engine.input.sticks (the 60 Hz loop reads them); the puck is
// moved by writing its style directly, so dragging never re-renders React.

import { useEffect, useRef } from 'react';
import type { Engine } from '../game/engine';
import type { Gear } from '../physics/ackermann';
import { STICK, driveZone } from '../game/input';
import { maxWheelAngle } from '../levels/vehicles';

const STEER_TRAVEL = 58; // px from centre to full lock
const DRIVE_TRAVEL = 70; // px from centre to full throttle

type Axis = 'x' | 'y';

function useStick(engine: Engine, axis: Axis, travel: number, onValue: (v: number, held: boolean) => void) {
  const root = useRef<HTMLDivElement>(null);
  const puck = useRef<HTMLDivElement>(null);
  const active = useRef<number | null>(null);

  const place = (v: number, spring: boolean) => {
    const el = puck.current;
    if (!el) return;
    el.style.transition = spring ? 'transform 0.2s cubic-bezier(0.3, 1.5, 0.5, 1)' : 'none';
    el.style.transform = axis === 'x' ? `translate(${v * travel}px, 0)` : `translate(0, ${-v * travel}px)`;
  };
  const read = (e: React.PointerEvent) => {
    const r = root.current!.getBoundingClientRect();
    const d = axis === 'x' ? e.clientX - (r.left + r.width / 2) : r.top + r.height / 2 - e.clientY;
    return Math.max(-1, Math.min(1, d / travel));
  };
  const release = (e: React.PointerEvent) => {
    if (active.current !== e.pointerId) return;
    active.current = null;
    root.current?.classList.remove('active');
    place(0, true);
    onValue(0, false);
  };
  useEffect(() => () => onValue(0, false), []); // eslint-disable-line react-hooks/exhaustive-deps

  return {
    root,
    puck,
    handlers: {
      onPointerDown: (e: React.PointerEvent) => {
        if (active.current !== null) return; // this stick already has a thumb on it
        e.preventDefault();
        active.current = e.pointerId;
        root.current!.setPointerCapture(e.pointerId);
        root.current!.classList.add('active');
        engine.sfx.unlock();
        engine.onAction({ type: 'drive' }); // takes the wheel back from the Auto-Demo
        const v = read(e);
        place(v, false);
        onValue(v, true);
      },
      onPointerMove: (e: React.PointerEvent) => {
        if (active.current !== e.pointerId) return;
        const v = read(e);
        place(v, false);
        onValue(v, true);
      },
      onPointerUp: release,
      onPointerCancel: release,
      onLostPointerCapture: release,
      onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
    },
  };
}

/** Arc from 12 o'clock, swept left (counter-clockwise) for left lock and right for right lock. */
function wheelArc(frac: number, r: number) {
  const sweep = Math.max(-1, Math.min(1, frac)) * 140;
  const a0 = -90;
  const a1 = -90 - sweep;
  const pt = (a: number) => `${(Math.cos((a * Math.PI) / 180) * r).toFixed(2)} ${(Math.sin((a * Math.PI) / 180) * r).toFixed(2)}`;
  return { d: `M${pt(a0)} A${r} ${r} 0 0 ${sweep > 0 ? 0 : 1} ${pt(a1)}`, end: pt(a1).split(' ').map(Number) };
}

export function DualSticks({ engine, steerDeg, gear, holding }: { engine: Engine; steerDeg: number; gear: Gear; holding: boolean }) {
  const steer = useStick(engine, 'x', STEER_TRAVEL, (v, held) => {
    engine.input.sticks.x = v;
    engine.input.sticks.xHeld = held;
  });
  const drive = useStick(engine, 'y', DRIVE_TRAVEL, (v, held) => {
    engine.input.sticks.y = v;
    engine.input.sticks.yHeld = held;
    if (drive.root.current) drive.root.current.dataset.zone = held ? driveZone(v) : 'brake';
  });

  const lock = (maxWheelAngle(engine.vehicleSpec) * 180) / Math.PI;
  const arc = wheelArc(steerDeg / lock, 66);
  const band = STICK.driveBand * DRIVE_TRAVEL;

  return (
    <>
      <div className="stick stick-steer" ref={steer.root} {...steer.handlers} aria-label="Steering stick: slide left or right">
        <div className="stick-base">
          <svg className="stick-arc" viewBox="-75 -75 150 150" aria-hidden>
            <circle r="66" className="arc-track" />
            {Math.abs(steerDeg) > 1 && <path d={arc.d} className="arc-on" />}
            <circle cx={arc.end[0]} cy={arc.end[1]} r="5" className="arc-tip" />
          </svg>
          <span className="stick-hint l">◀</span>
          <span className="stick-hint r">▶</span>
          <div className="stick-groove x" />
          <div className="stick-puck" ref={steer.puck} />
        </div>
      </div>

      <button
        className={`park-btn ${gear === 'P' ? 'on' : ''}`}
        // click, not pointerdown: the result card opens on P, and a pointerdown handler would let
        // the same tap's click land on whatever button of the card ends up under the finger.
        onClick={() => engine.shift('P')}
        aria-label="Shift to Park"
      >
        P
      </button>

      <div className="stick stick-drive" ref={drive.root} data-zone="brake" {...drive.handlers} aria-label="Drive stick: up forward, centre stop, down reverse">
        <div className="stick-slot">
          <span className="zone-label fwd">▲ FWD</span>
          <div className="zone-band" style={{ height: band * 2 }} />
          <span className={`zone-label brake ${holding ? 'lit' : ''}`}>● STOP</span>
          <span className="zone-label rev">▼ REV</span>
          <div className="stick-puck" ref={drive.puck} />
        </div>
      </div>
    </>
  );
}
