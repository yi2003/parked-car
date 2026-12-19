// Mobile controls: rotatable multi-turn steering wheel (bottom-left), brake/gas
// pedals with pressure from touch position, vertical P/R/N/D selector.

import { useEffect, useRef, useState } from 'react';
import type { Gear } from '../physics/ackermann';
import type { Engine } from '../game/engine';
import { maxWheelAngle } from '../levels/vehicles';
import { SteeringGlyph } from './widgets';

export function TouchControls({ engine, steerDeg, gear }: { engine: Engine; steerDeg: number; gear: Gear }) {
  const wheelRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; lastAngle: number; wheel: number } | null>(null);
  const [held, setHeld] = useState<number | null>(null);

  const onWheelDown = (e: React.PointerEvent) => {
    engine.sfx.unlock();
    engine.onAction({ type: 'drive' });
    const el = wheelRef.current!;
    el.setPointerCapture(e.pointerId);
    const r = el.getBoundingClientRect();
    const a = Math.atan2(e.clientY - (r.top + r.height / 2), e.clientX - (r.left + r.width / 2));
    const start = (steerDeg * Math.PI) / 180;
    drag.current = { id: e.pointerId, lastAngle: a, wheel: start };
    engine.input.touch = { ...engine.input.touch, steerHeld: true, steerTarget: start, used: true };
    setHeld(steerDeg);
  };
  const onWheelMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const r = wheelRef.current!.getBoundingClientRect();
    const a = Math.atan2(e.clientY - (r.top + r.height / 2), e.clientX - (r.left + r.width / 2));
    let da = a - d.lastAngle;
    if (da > Math.PI) da -= 2 * Math.PI;
    if (da < -Math.PI) da += 2 * Math.PI;
    d.lastAngle = a;
    const lim = maxWheelAngle(engine.vehicleSpec);
    // Screen clockwise (+da, y down) = turning right = negative steer.
    d.wheel = Math.max(-lim, Math.min(lim, d.wheel - da));
    engine.input.touch.steerTarget = d.wheel;
    setHeld((d.wheel * 180) / Math.PI);
  };
  const onWheelUp = () => {
    drag.current = null;
    engine.input.touch.steerHeld = false;
    setHeld(null);
  };

  const pedal = (kind: 'throttle' | 'brake') => {
    const set = (e: React.PointerEvent) => {
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      const v = Math.max(0.25, Math.min(1, 1.1 - (e.clientY - r.top) / r.height));
      engine.input.touch[kind] = v;
    };
    return {
      onPointerDown: (e: React.PointerEvent) => {
        engine.sfx.unlock();
        engine.onAction({ type: 'drive' });
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        set(e);
      },
      onPointerMove: (e: React.PointerEvent) => {
        if (engine.input.touch[kind] > 0) set(e);
      },
      onPointerUp: () => (engine.input.touch[kind] = 0),
      onPointerCancel: () => (engine.input.touch[kind] = 0),
    };
  };

  useEffect(() => () => {
    engine.input.touch = { steerTarget: 0, steerHeld: false, throttle: 0, brake: 0, used: false };
  }, [engine]);

  return (
    <>
      <div
        className="touch-wheel"
        ref={wheelRef}
        onPointerDown={onWheelDown}
        onPointerMove={onWheelMove}
        onPointerUp={onWheelUp}
        onPointerCancel={onWheelUp}
        aria-label="Steering wheel"
      >
        <SteeringGlyph deg={held ?? steerDeg} size={132} />
        <span className="touch-wheel-deg">{Math.abs(held ?? steerDeg).toFixed(0)}°</span>
      </div>
      <div className="touch-right">
        <div className="touch-gears">
          {(['P', 'R', 'N', 'D'] as Gear[]).map((g) => (
            <button key={g} className={`gear ${gear === g ? 'on' : ''} gear-${g}`} onPointerDown={() => engine.shift(g)}>
              {g}
            </button>
          ))}
        </div>
        <div className="pedal pedal-brake" {...pedal('brake')}>
          BRAKE
        </div>
        <div className="pedal pedal-gas" {...pedal('throttle')}>
          GAS
        </div>
      </div>
    </>
  );
}
