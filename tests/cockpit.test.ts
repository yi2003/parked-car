import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { applyVehicleState, buildProceduralRig, LAYER_INTERIOR } from '../src/assets/vehicleLoader';
import { MODEL_SPECS, type CarSpec } from '../src/levels/vehicles';
import { createVehicleState } from '../src/physics/ackermann';
import { Cockpit } from '../src/render/cockpit/cockpit';
import { wsAt } from '../src/render/cockpit/cabinMetrics';
import {
  CockpitDisplayState,
  DIAL_START,
  DIAL_SWEEP,
  GEAR_COLORS,
  HAZARD_SECONDS,
  needleAngle,
  REDRAW_HZ,
  rpmFor,
  type CockpitReading,
} from '../src/render/cockpit/cockpitDisplays';

const ids = Object.keys(MODEL_SPECS) as (keyof typeof MODEL_SPECS)[];
const built = new Map<string, { cockpit: Cockpit; rig: ReturnType<typeof buildProceduralRig>; spec: CarSpec }>();
function get(id: (typeof ids)[number]) {
  let b = built.get(id);
  if (!b) {
    const spec = MODEL_SPECS[id];
    const rig = buildProceduralRig(spec);
    const cockpit = new Cockpit(rig, spec, { level: 'Test Lot', lighting: 'day' });
    b = { cockpit, rig, spec };
    built.set(id, b);
  }
  return b;
}

const reading = (o: Partial<CockpitReading> = {}): CockpitReading => ({
  v: 0, gear: 'D', steerWheel: 0, throttle: 0, brake: 0, pdc: new Array(8).fill(Infinity), bill: 0, time: 0, ...o,
});

describe('cockpit geometry', () => {
  it.each(ids)('%s: under 15k triangles, few draw calls, all on the interior layer', (id) => {
    const { cockpit } = get(id);
    expect(cockpit.triangles()).toBeLessThan(15000);
    expect(cockpit.triangles()).toBeGreaterThan(3000);
    let meshes = 0;
    cockpit.group.traverse((o) => {
      expect(o.layers.mask, o.name).toBe(1 << LAYER_INTERIOR);
      if ((o as THREE.Mesh).isMesh) meshes++;
    });
    expect(meshes).toBeLessThanOrEqual(24);
  });

  it.each(ids)('%s: replaces the simple cabin and stays inside the body', (id) => {
    const { cockpit, rig, spec } = get(id);
    expect(rig.steeringWheel).toBe(cockpit.wheel);
    rig.root.getObjectByName('interior')?.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) expect(o.visible).toBe(false);
    });
    rig.root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(cockpit.group);
    expect(box.max.x).toBeLessThan(spec.width / 2);
    expect(box.min.x).toBeGreaterThan(-spec.width / 2);
    // Nothing pokes through the roof / header (the roof is highest at the windshield's top centre).
    const top = Math.max(cockpit.metrics.roof, ...cockpit.metrics.wsTop.map((p) => p.y));
    expect(box.max.y).toBeLessThan(top + 0.002);
  });

  it.each(ids)('%s: the wheel turns with the steering (multi-turn)', (id) => {
    const { rig, spec } = get(id);
    const s = createVehicleState({ x: 0, z: 0, heading: 0 });
    s.steerWheel = 2.5 * Math.PI;
    applyVehicleState(rig, spec, s, { pitch: 0, roll: 0, heave: 0 } as never, { brake: false, reverse: false, headIntensity: 1 });
    expect(rig.steeringWheel!.rotation.z).toBeCloseTo(-2.5 * Math.PI);
  });

  it.each(ids)('%s: forward sightlines over the dash and through the windshield are clear', (id) => {
    const { cockpit, rig } = get(id);
    const m = cockpit.metrics;
    // Measure at rest, model frame = world frame.
    rig.root.position.set(0, 0, 0);
    rig.root.rotation.set(0, 0, 0);
    rig.root.updateMatrixWorld(true);
    const body = new THREE.Matrix4().copy(cockpit.group.parent!.matrixWorld).multiply(cockpit.group.matrix);
    const toWorld = (p: THREE.Vector3) => p.clone().applyMatrix4(body);
    const eye = toWorld(m.eye);
    const ray = new THREE.Raycaster();
    ray.layers.enableAll();
    // Static parts other than the wipers/frit along the glass base, plus the wheel.
    const targets: THREE.Object3D[] = [];
    cockpit.group.traverse((o) => {
      if ((o as THREE.Mesh).isMesh && !/rubber|frit/.test(o.name)) targets.push(o);
    });
    const blocked: string[] = [];
    let probed = 0;
    const probe = (p: THREE.Vector3, label: string) => {
      const target = toWorld(p);
      const dir = target.clone().sub(eye);
      const far = dir.length();
      ray.set(eye, dir.normalize());
      ray.far = far;
      const hit = ray.intersectObjects(targets, false)[0];
      if (hit) blocked.push(`${label}: ${hit.object.name} at ${hit.distance.toFixed(2)}`);
    };
    // Line of sight to the hood across the driver's half of the car.
    for (const dx of [-0.35, -0.2, -0.1, 0, 0.1]) probe(new THREE.Vector3(m.hood.x + dx, m.hood.y + 0.02, m.hood.z), `hood ${dx}`);
    // The lower two thirds of the windshield above the frit band (the mirror lives at the top centre).
    for (const x of m.wsX) {
      const b = wsAt(m, m.wsBase, x);
      const t = wsAt(m, m.wsTop, x);
      for (const f of [0.15, 0.35, 0.55, 0.7]) {
        const p = b.clone().lerp(t, f);
        // Glass below the eye → hood line only ever shows the bonnet.
        if (p.y < cockpit.layout.sight(p.z) + 0.01) continue;
        probe(p, `glass x=${x.toFixed(2)} f=${f}`);
        probed++;
      }
    }
    expect(probed).toBeGreaterThanOrEqual(m.wsX.length * 2);
    expect(blocked).toEqual([]);
  });
});

describe('cockpit display model', () => {
  it('maps speed and RPM onto the dials', () => {
    expect(needleAngle(0, 120)).toBeCloseTo(DIAL_START);
    expect(needleAngle(120, 120)).toBeCloseTo(DIAL_START + DIAL_SWEEP);
    expect(needleAngle(500, 120)).toBeCloseTo(DIAL_START + DIAL_SWEEP);
    expect(rpmFor('P', 0, 0)).toBe(800);
    expect(rpmFor('N', 5, 0)).toBe(800);
    expect(rpmFor('D', 3, 0)).toBeCloseTo(800 + 0.5 * 3200);
    expect(rpmFor('R', -3, 1)).toBe(4000);
  });

  it('needles settle on the live speed and gear colours follow the HUD', () => {
    const st = new CockpitDisplayState();
    for (let i = 0; i < 120; i++) st.step(reading({ v: -2, gear: 'R', throttle: 0.3, time: i / 60 }), 1 / 60);
    expect(st.speed).toBeCloseTo(7.2, 1);
    expect(st.gear).toBe('R');
    expect(st.rpm).toBeGreaterThan(2000);
    expect(GEAR_COLORS.D).toBe('#2f6fd6');
    expect(GEAR_COLORS.R).toBe('#d64a2f');
    expect(GEAR_COLORS.P).toBe('#5b6470');
  });

  it('zones the parking sensors and tracks the nearest front / rear reading', () => {
    const st = new CockpitDisplayState();
    st.step(reading({ pdc: [2, 1.2, 0.6, 0.2, Infinity, Infinity, 0.7, 3] }), 0.016);
    expect(st.pdc).toEqual(['none', 'green', 'yellow', 'red', 'none', 'none', 'yellow', 'none']);
    expect(st.front).toBeCloseTo(0.2);
    expect(st.rear).toBeCloseTo(0.7);
  });

  it('derives the indicator lamps', () => {
    const st = new CockpitDisplayState();
    st.step(reading({ gear: 'P' }), 0.016);
    expect(st.parkingBrake).toBe(true);
    st.step(reading({ gear: 'D', v: 1, steerWheel: 5 }), 0.016);
    expect(st.parkingBrake).toBe(false);
    expect(st.signal).toBe(1);
    st.step(reading({ gear: 'D', v: 1, steerWheel: -5 }), 0.016);
    expect(st.signal).toBe(-1);
    st.step(reading({ gear: 'D', v: 8, steerWheel: -5 }), 0.016); // 29 km/h: no auto-signal
    expect(st.signal).toBe(0);
    // Hazards after a new repair item, for a few seconds.
    st.step(reading({ bill: 450, time: 10 }), 0.016);
    expect(st.hazard).toBe(true);
    st.step(reading({ bill: 450, time: 10 + HAZARD_SECONDS + 0.1 }), 0.016);
    expect(st.hazard).toBe(false);
    // A restart (bill back to 0, e.g. replay rewound) clears them.
    st.step(reading({ bill: 900, time: 20 }), 0.016);
    st.step(reading({ bill: 0, time: 0 }), 0.016);
    expect(st.hazard).toBe(false);
  });

  it('redraws at most 20 Hz and only when the content changed', () => {
    const st = new CockpitDisplayState();
    let draws = 0;
    for (let i = 0; i < 60; i++) {
      st.step(reading({ v: i * 0.1, throttle: 0.5, time: i / 60 }), 1 / 60);
      if (st.due('cluster', st.clusterKey(), i / 60)) draws++;
    }
    expect(draws).toBeLessThanOrEqual(REDRAW_HZ + 1);
    expect(draws).toBeGreaterThan(10);
    // Parked and static: no redraws after the first.
    const idle = new CockpitDisplayState();
    let idleDraws = 0;
    for (let i = 0; i < 60; i++) {
      idle.step(reading({ gear: 'P' }), 1 / 60);
      if (idle.due('cluster', idle.clusterKey(), i / 60)) idleDraws++;
    }
    expect(idleDraws).toBeLessThanOrEqual(3);
  });

  it('follows a replay puppet: the cockpit reads the same state the replay applies', () => {
    const { cockpit } = get('sedan');
    cockpit.update(reading({ v: 1.5, gear: 'D', steerWheel: 1, bill: 0, time: 1 }), 1, 1, false);
    cockpit.update(reading({ v: -1, gear: 'R', steerWheel: -3, bill: 300, time: 2 }), 1, 2, false);
    expect(cockpit.state.gear).toBe('R');
    expect(cockpit.state.steer).toBe(-3);
    expect(cockpit.state.bill).toBe(300);
    expect(cockpit.state.hazard).toBe(true);
  });
});

describe('driver view width', () => {
  const hfov = (v: number, aspect: number) => (Math.atan(Math.tan((v * Math.PI) / 360) * aspect) * 360) / Math.PI;
  it('Normal keeps the old desktop view; Wide / Ultra-wide show more to the sides on every screen', async () => {
    const { cockpitFov } = await import('../src/render/cameraRig');
    // 16:9 desktop: Normal ≈ the previous 72° vertical (104° across).
    expect(cockpitFov(16 / 9, 'normal')).toBeCloseTo(72, 0);
    for (const aspect of [16 / 9, 932 / 430, 844 / 390, 390 / 844]) {
      const n = hfov(cockpitFov(aspect, 'normal'), aspect);
      const w = hfov(cockpitFov(aspect, 'wide'), aspect);
      const u = hfov(cockpitFov(aspect, 'ultra'), aspect);
      expect(w).toBeGreaterThan(n + 8);
      expect(u).toBeGreaterThan(w + 8);
      expect(u).toBeLessThanOrEqual(130.5);
    }
    // Portrait used to see only ~48° across at 88° vertical; Wide now shows ~67°.
    expect(hfov(cockpitFov(390 / 844, 'wide'), 390 / 844)).toBeGreaterThan(64);
  });
});

describe('phone landscape insets', () => {
  it('keeps the mirrors in the top strip, between the buttons and off the road', async () => {
    const { insetLayout } = await import('../src/render/cameraRig');
    for (const [w, h, notch] of [[723, 265, 0], [640, 360, 0], [844, 390, 47], [932, 430, 59]])
      for (const backup of [false, true]) {
        const safe = { left: notch, right: notch };
        const rects = insetLayout(w, h, 'cockpit', backup, true, safe).sort((a, b) => a.x - b.x);
        expect(rects.map((r) => r.id)).toEqual(['mirrorL', backup ? 'backup' : 'mirrorRear', 'mirrorR']);
        expect(rects[0].x).toBeGreaterThanOrEqual(notch + 50);
        expect(rects[2].x + rects[2].w).toBeLessThanOrEqual(w - notch - 200);
        for (const r of rects) expect(r.y + r.h).toBeLessThan(h * 0.4);
        for (let i = 1; i < 3; i++) expect(rects[i].x).toBeGreaterThanOrEqual(rects[i - 1].x + rects[i - 1].w + 7);
      }
  });
});

describe('see-through car', () => {
  it('keeps the road ahead solid and shows the car beside you, sooner on the passenger side', async () => {
    const { SEE_THROUGH, seeThroughAt } = await import('../src/render/seeThrough');
    expect(seeThroughAt(0)).toBe(0);
    expect(seeThroughAt(0.15)).toBe(0);
    expect(seeThroughAt(-0.5)).toBe(0);
    expect(seeThroughAt(0.5)).toBeGreaterThan(0.4);
    // Tinted, not gone: the car around you still has to show.
    expect(SEE_THROUGH.strength).toBeLessThan(0.6);
    expect(seeThroughAt(Math.PI / 2)).toBe(SEE_THROUGH.strength);
    expect(seeThroughAt(-Math.PI / 2)).toBe(SEE_THROUGH.strength);
  });

  it('lines your right mirror up with the nearest parallel car on the right', async () => {
    const { pickMirror } = await import('../src/render/seeThrough');
    const own = new THREE.Vector3(-1, 1, 2);
    const at = (x: number, z: number, heading = 0) => ({ pos: new THREE.Vector3(x, 1, z), heading });
    const near = at(-1.8, 2.05);
    expect(pickMirror(own, [at(-3.8, 2.05), near, at(-1.8, 5)])).toMatchObject({ pos: near.pos, level: true });
    expect(pickMirror(own, [at(-1.8, 2.5)])).toMatchObject({ level: false });
    expect(pickMirror(own, [at(-1.8, 2.5)])!.ahead).toBeCloseTo(0.5);
    expect(pickMirror(own, [at(-1.8, 2, Math.PI)])).not.toBeNull(); // facing the other way
    expect(pickMirror(own, [at(1.8, 2), at(-1.8, 9), at(-1.8, 2, 1.2)])).toBeNull(); // left, too far, across
  });

  it('keeps the desktop right mirror up in the sky, off the car parked on the right', async () => {
    const { insetLayout } = await import('../src/render/cameraRig');
    for (const [w, h] of [[1280, 720], [1440, 800], [1920, 1080]]) {
      const r = insetLayout(w, h, 'cockpit', false, false).find((x) => x.id === 'mirrorR')!;
      expect(r.y + r.h).toBeLessThan(h * 0.37);
    }
  });
});
