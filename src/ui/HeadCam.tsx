// Small mirrored webcam preview for head tracking: shows that the face is
// found, which way the head is turned, and offers Re-centre / Off. The camera
// image stays on this device (MediaPipe runs in the browser).

import { useEffect, useRef } from 'react';
import type { Engine } from '../game/engine';
import type { HeadStatus } from '../game/headTracker';

const LABEL: Record<HeadStatus, string> = {
  off: '',
  starting: 'Starting camera…',
  calibrating: 'Look straight ahead…',
  on: '',
  noface: 'Face not found — look at the camera',
  denied: 'Camera blocked',
  error: 'Not available',
};

export function HeadCam({ engine, status }: { engine: Engine; status: HeadStatus }) {
  const box = useRef<HTMLDivElement>(null);
  const read = useRef<HTMLSpanElement>(null);
  const dot = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let raf = 0;
    let attached: HTMLVideoElement | null = null;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const v = engine.head.video;
      if (v !== attached && box.current) {
        attached?.remove();
        if (v) box.current.prepend(v);
        attached = v;
      }
      const h = engine.head;
      if (read.current && h.status === 'on') {
        const d = Math.round(h.yawDeg);
        read.current.textContent = Math.abs(d) < 3 ? 'Head: ahead' : `Head: ${d > 0 ? 'right' : 'left'} ${Math.abs(d)}°`;
      }
      // Marker for how far the view is turned (mirrored preview: right is right).
      if (dot.current) dot.current.style.transform = `translateX(${(h.viewYaw / 1.5) * 50}px)`;
    };
    tick();
    return () => {
      cancelAnimationFrame(raf);
      attached?.remove();
    };
  }, [engine]);

  if (status === 'off') return null;
  const live = status === 'on' || status === 'noface' || status === 'calibrating';
  return (
    <div className={`headcam ${status}`} role="group" aria-label="Head tracking">
      <div className="headcam-video" ref={box}>
        <div className="headcam-scale">
          <div className="headcam-dot" ref={dot} />
        </div>
      </div>
      <div className="headcam-bar">
        <span className="headcam-read" ref={read}>
          {LABEL[status]}
        </span>
        {live && (
          <button className="headcam-btn" onClick={() => engine.head.recenter()} title="Take the current head position as straight ahead">
            Re-centre
          </button>
        )}
        <button className="headcam-btn" onClick={() => engine.onAction({ type: 'head' })} aria-label="Turn head tracking off" title="Turn head tracking off (F)">
          ✕
        </button>
      </div>
    </div>
  );
}
