// On-screen driving controls for touch screens.
//   Steering wheel (bottom-left): grab it anywhere and turn it round with your
//   thumb, up to the car's full lock. The rim always stays under the thumb:
//   with Real steering it is the real wheel (about 1.5 turns each way, re-grip
//   to go further), with Easy each degree of thumb is two degrees of wheel.
//   Outer arc = share of full lock, readout in the middle = real wheel angle. Let go and it stays put, like a real wheel (it
//   self-centres slowly while rolling forward); double-tap to straighten it.
//   Drive stick (bottom-right): one vertical axis. Up = forward, the centre
//   band (or letting go) = smooth stop and hold, down = reverse.
// Each control follows its own pointerId, so both thumbs work at once. Values
// go straight into engine.input (the 60 Hz loop reads them); the visuals are
// written to the DOM directly from a rAF loop, so they never re-render React.

import { useEffect, useRef } from 'react';
import type { Engine } from '../game/engine';
import type { Gear } from '../physics/ackermann';
import { STEERING, STICK, driveZone } from '../game/input';
import { maxWheelAngle } from '../levels/vehicles';

const PUCK = 62; // px, .stick-puck in styles.css
const PUCK_MARGIN = 2; // px left at the end of the slot at full throttle

type Axis = 'x' | 'y';

function useStick(engine: Engine, axis: Axis, onValue: (v: number, held: boolean) => void) {
  const root = useRef<HTMLDivElement>(null);
  const puck = useRef<HTMLDivElement>(null);
  const active = useRef<number | null>(null);
  // px from centre to full deflection: the slot is shorter on phones in landscape.
  const travelNow = () => {
    const slot = puck.current?.parentElement;
    return ((axis === 'x' ? slot?.offsetWidth : slot?.offsetHeight) ?? 206) / 2 - PUCK / 2 - PUCK_MARGIN;
  };

  const place = (v: number, spring: boolean) => {
    const el = puck.current;
    if (!el) return;
    const travel = travelNow();
    el.style.transition = spring ? 'transform 0.2s cubic-bezier(0.3, 1.5, 0.5, 1)' : 'none';
    el.style.transform = axis === 'x' ? `translate(${v * travel}px, 0)` : `translate(0, ${-v * travel}px)`;
  };
  const read = (e: React.PointerEvent) => {
    const r = root.current!.getBoundingClientRect();
    const d = axis === 'x' ? e.clientX - (r.left + r.width / 2) : r.top + r.height / 2 - e.clientY;
    return Math.max(-1, Math.min(1, d / travelNow()));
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
  const sweep = Math.max(-1, Math.min(1, frac)) * 150;
  const a0 = -90;
  const a1 = -90 - sweep;
  const pt = (a: number) => `${(Math.cos((a * Math.PI) / 180) * r).toFixed(2)} ${(Math.sin((a * Math.PI) / 180) * r).toFixed(2)}`;
  return { d: `M${pt(a0)} A${r} ${r} 0 0 ${sweep > 0 ? 0 : 1} ${pt(a1)}`, end: pt(a1).split(' ').map(Number) };
}

const DOUBLE_TAP_MS = 320;

/** Touch steering wheel driving engine.input.wheel. */
function SteeringWheel({ engine }: { engine: Engine }) {
  const root = useRef<HTMLDivElement>(null);
  const rim = useRef<SVGGElement>(null);
  const arcOn = useRef<SVGPathElement>(null);
  const arcTip = useRef<SVGCircleElement>(null);
  const readout = useRef<HTMLSpanElement>(null);
  const g = useRef({ id: null as number | null, last: 0, target: 0, turned: 0, lastTap: -Infinity, centering: false });

  // Draw the real wheel angle every frame.
  useEffect(() => {
    let raf = 0;
    let shown = NaN;
    let shownGear = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const a = engine.steerWheelNow;
      const gear = STEERING[engine.input.steering].gear;
      if (a === shown && gear === shownGear) return;
      shown = a;
      shownGear = gear;
      const deg = (a * 180) / Math.PI;
      const lock = (maxWheelAngle(engine.vehicleSpec) * 180) / Math.PI;
      rim.current?.setAttribute('transform', `rotate(${(-deg / gear).toFixed(2)})`);
      const arc = wheelArc(deg / lock, 70);
      const on = Math.abs(deg) > 1;
      if (arcOn.current) {
        arcOn.current.setAttribute('d', on ? arc.d : '');
        arcOn.current.classList.toggle('full', Math.abs(deg) > lock - 2);
      }
      arcTip.current?.setAttribute('cx', String(arc.end[0]));
      arcTip.current?.setAttribute('cy', String(arc.end[1]));
      if (readout.current) readout.current.textContent = Math.abs(deg) < 2 ? '0°' : `${deg > 0 ? 'L' : 'R'} ${Math.round(Math.abs(deg))}°`;
      root.current?.classList.toggle('straight', Math.abs(deg) < 2);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [engine]);

  useEffect(
    () => () => {
      engine.input.wheel.held = false;
    },
    [engine],
  );

  const angleOf = (e: React.PointerEvent) => {
    const r = root.current!.getBoundingClientRect();
    const dx = e.clientX - (r.left + r.width / 2);
    const dy = e.clientY - (r.top + r.height / 2);
    return { a: Math.atan2(dy, dx), r: Math.hypot(dx, dy) };
  };
  const release = (e: React.PointerEvent) => {
    const s = g.current;
    if (s.id !== e.pointerId) return;
    s.id = null;
    root.current?.classList.remove('active');
    engine.input.wheel.held = false;
    // A tap (no real turn) may be the first half of a double tap.
    s.lastTap = s.turned < 0.12 && !s.centering ? performance.now() : -Infinity;
  };

  return (
    <div
      className="wheel-ctl"
      ref={root}
      aria-label="Steering wheel: turn it round with your thumb; double-tap to straighten"
      onPointerDown={(e) => {
        const s = g.current;
        if (s.id !== null) return;
        e.preventDefault();
        s.id = e.pointerId;
        root.current!.setPointerCapture(e.pointerId);
        root.current!.classList.add('active');
        engine.sfx.unlock();
        engine.onAction({ type: 'drive' }); // takes the wheel back from the Auto-Demo
        const p = angleOf(e);
        s.last = p.a;
        s.turned = 0;
        s.target = engine.steerWheelNow; // grabbing never jerks the wheel
        s.centering = performance.now() - s.lastTap < DOUBLE_TAP_MS;
        if (s.centering) {
          engine.input.wheel.center = true;
          engine.input.wheel.held = false;
        } else {
          engine.input.wheel.target = s.target;
          engine.input.wheel.held = true;
        }
      }}
      onPointerMove={(e) => {
        const s = g.current;
        if (s.id !== e.pointerId) return;
        const p = angleOf(e);
        if (p.r < 14) return; // too close to the hub to read a direction
        let d = p.a - s.last;
        if (d > Math.PI) d -= 2 * Math.PI;
        if (d < -Math.PI) d += 2 * Math.PI;
        s.last = p.a;
        s.turned += Math.abs(d);
        if (s.centering) {
          if (s.turned < 0.12) return;
          // Turned after all: hand control back to the finger.
          s.centering = false;
          engine.input.wheel.center = false;
          s.target = engine.steerWheelNow;
        }
        const lim = maxWheelAngle(engine.vehicleSpec);
        // Screen angles grow clockwise; clockwise = turn right = negative.
        s.target = Math.max(-lim, Math.min(lim, s.target - d * STEERING[engine.input.steering].gear));
        engine.input.wheel.target = s.target;
        engine.input.wheel.held = true;
      }}
      onPointerUp={release}
      onPointerCancel={release}
      onLostPointerCapture={release}
      onContextMenu={(e) => e.preventDefault()}
    >
      <svg viewBox="-80 -80 160 160" aria-hidden>
        <circle r="70" className="arc-track" />
        <path ref={arcOn} className="arc-on" />
        <circle ref={arcTip} cx="0" cy="-70" r="5" className="arc-tip" />
        <g ref={rim}>
          <circle r="54" className="wheel-rim" />
          <circle r="54" className="wheel-rim-hi" />
          <path d="M-50 4 L-16 8 L-16 -4 L-50 -8 Z" className="wheel-spoke" />
          <path d="M50 4 L16 8 L16 -4 L50 -8 Z" className="wheel-spoke" />
          <path d="M-7 16 L7 16 L6 50 L-6 50 Z" className="wheel-spoke" />
          <circle r="19" className="wheel-hub" />
          <path d="M-9 -60.5 A61 61 0 0 1 9 -60.5 L8.2 -47.4 A48 48 0 0 0 -8.2 -47.4 Z" className="wheel-mark" />
        </g>
      </svg>
      <span className="wheel-readout" ref={readout}>
        0°
      </span>
    </div>
  );
}

export function DualSticks({ engine, gear, holding }: { engine: Engine; gear: Gear; holding: boolean }) {
  const drive = useStick(engine, 'y', (v, held) => {
    engine.input.sticks.y = v;
    engine.input.sticks.yHeld = held;
    if (drive.root.current) drive.root.current.dataset.zone = held ? driveZone(v) : 'brake';
  });

  return (
    <>
      <SteeringWheel engine={engine} />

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
          <div className="zone-band" style={{ height: `calc((100% - ${PUCK + PUCK_MARGIN * 2}px) * ${STICK.driveBand})` }} />
          <span className={`zone-label brake ${holding ? 'lit' : ''}`}>● STOP</span>
          <span className="zone-label rev">▼ REV</span>
          <div className="stick-puck" ref={drive.puck} />
        </div>
      </div>
    </>
  );
}
