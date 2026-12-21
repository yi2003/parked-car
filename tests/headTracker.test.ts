import { describe, expect, it } from 'vitest';
import { HEAD_VIEW, headPitchDeg, headYawDeg, viewYawForHead } from '../src/game/headTracker';

/**
 * Face landmarks as the (un-mirrored) webcam sees them when the player turns
 * their head `yaw` degrees to THEIR right and `pitch` degrees up.
 * Camera image: x grows to the image right = the player's left.
 */
function face(yaw: number, pitch = 0) {
  const a = (yaw * Math.PI) / 180;
  const p = (pitch * Math.PI) / 180;
  const w = 0.1; // cheek half-width (image units)
  const h = 0.12; // brow / chin half-height
  const d = 0.07; // nose tip in front of the cheeks
  // Player's right turn: forward (0, 0, -1) toward the camera rotates to image-left (−x).
  const rot = (x: number, y: number, z: number) => {
    const y1 = y * Math.cos(p) - z * Math.sin(p);
    const z1 = y * Math.sin(p) + z * Math.cos(p);
    return { x: 0.5 + x * Math.cos(a) + z1 * Math.sin(a), y: 0.5 - y1, z: -x * Math.sin(a) + z1 * Math.cos(a) };
  };
  const lm = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
  lm[1] = rot(0, 0, -d); // nose tip
  lm[234] = rot(-w, 0, 0); // player's right cheek (image left)
  lm[454] = rot(w, 0, 0);
  lm[10] = rot(0, h, 0); // brow
  lm[152] = rot(0, -h, 0); // chin
  return lm;
}

describe('webcam head tracking', () => {
  it('reads which way and how far the player turned their head', () => {
    expect(headYawDeg(face(0))).toBeCloseTo(0, 6);
    for (const deg of [5, 15, 30]) {
      expect(headYawDeg(face(deg))).toBeCloseTo(deg, 0); // right = positive
      expect(headYawDeg(face(-deg))).toBeCloseTo(-deg, 0);
    }
    expect(headPitchDeg(face(0, 10))).toBeGreaterThan(5);
    expect(headPitchDeg(face(0, -10))).toBeLessThan(-5);
  });

  it('turning the head right turns the driver view right, amplified, with a small dead zone', () => {
    expect(viewYawForHead(0)).toBe(0);
    expect(viewYawForHead(HEAD_VIEW.dead - 0.5)).toBe(0); // tiny head jitter does nothing
    expect(viewYawForHead(10)).toBeGreaterThan(0);
    expect(viewYawForHead(-10)).toBeCloseTo(-viewYawForHead(10), 9);
    // ~28° of head turn looks ~86° to the side; more never overshoots.
    expect(viewYawForHead(HEAD_VIEW.full)).toBeCloseTo(HEAD_VIEW.maxYaw, 6);
    expect(viewYawForHead(60)).toBeCloseTo(HEAD_VIEW.maxYaw, 6);
    // Monotonic.
    let prev = 0;
    for (let d = 0; d <= 40; d += 1) {
      const v = viewYawForHead(d);
      expect(v).toBeGreaterThanOrEqual(prev);
      prev = v;
    }
  });
});
