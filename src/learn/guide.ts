// Step-by-step guided prompts for Learn Mode: a small state machine per
// maneuver whose steps complete from the live car pose relative to the target.

import { localToWorld, worldToLocal, wrapAngle, type VehicleState } from '../physics/ackermann';
import type { Maneuver, ScenarioLayout } from '../levels/scenarios';
import { bodyCenterOffset, type VehicleSpec } from '../levels/vehicles';

export interface GuideCtx {
  spec: VehicleSpec;
  s: VehicleState;
  layout: ScenarioLayout;
  /** Body center in the target frame (x = left of target heading, z = along). */
  rel: { x: number; z: number };
  /** Heading error vs target, degrees (signed, + = turned left). */
  dh: number;
  speed: number;
  pdcMin: number;
}

export interface GuideStep {
  title: string;
  detail: string;
  done: (c: GuideCtx) => boolean;
  live?: (c: GuideCtx) => string;
}

const deg = (r: number) => (r * 180) / Math.PI;
const f1 = (n: number) => n.toFixed(1);

function parallelSteps(layout: ScenarioLayout, spec: VehicleSpec): GuideStep[] {
  const t = layout.target;
  const n = t.curb!.n;
  const left = { x: Math.cos(t.heading), z: -Math.sin(t.heading) };
  const r = Math.sign(n.x * left.x + n.z * left.z) || 1; // +1: road on the left, curb on the right
  const curb = r > 0 ? 'right' : 'left';
  const away = r > 0 ? 'left' : 'right';
  const fromTarget = (c: GuideCtx) => c.rel.x * r; // how far into the road the car center is
  return [
    {
      title: 'Pull up alongside the car in front',
      detail: `Stop parallel to the car ahead of the gap, about 0.8 m from it, with your rear bumper level with its rear bumper.`,
      done: (c) => Math.abs(c.dh) < 8 && c.speed < 0.3 && fromTarget(c) > spec.width + 0.4 && fromTarget(c) < spec.width + 1.9 && Math.abs(c.rel.z - spec.length / 2 - t.length / 2) < 1.2,
      live: (c) => `Side gap ${f1(fromTarget(c) - spec.width - 0.05)} m · bumper offset ${f1(c.rel.z - spec.length / 2 - t.length / 2)} m`,
    },
    { title: 'Shift into R', detail: 'Hold S (or pull the right stick down): the car stops, then drops into R. Check your mirrors and the backup camera.', done: (c) => c.s.gear === 'R' },
    {
      title: `Full lock ${curb}, reverse to about 45°`,
      detail: `Turn the wheel fully toward the curb (${curb}) and creep back. Stop when the car is ~45° to the curb — the rear car's whole front appears in your ${away} mirror.`,
      done: (c) => c.dh * r >= 35,
      live: (c) => `Angle ${Math.max(0, c.dh * r).toFixed(0)}° / 45°`,
    },
    {
      title: 'Straighten the wheel, keep reversing',
      detail: `Wheel to center and reverse straight back until your ${away}-front corner has cleared the car in front.`,
      done: (c) => fromTarget(c) < 0.95,
      live: (c) => `Lateral to final line ${f1(fromTarget(c))} m`,
    },
    {
      title: `Full lock ${away} until parallel`,
      detail: `Turn fully away from the curb (${away}) and keep reversing; the nose swings in. Watch the front overhang near the car ahead.`,
      done: (c) => Math.abs(c.dh) < 4,
      live: (c) => `Angle ${Math.abs(c.dh).toFixed(0)}°`,
    },
    {
      title: 'Center between the cars',
      detail: 'Shift as needed and roll forward/back until front and rear gaps match. Aim for 10–30 cm from the curb.',
      done: (c) => Math.abs(c.rel.z) < 0.35 && Math.abs(c.dh) < 4 && c.speed < 0.2,
      live: (c) => `Centering ${f1(c.rel.z)} m · angle ${Math.abs(c.dh).toFixed(1)}°`,
    },
    { title: 'Shift to P', detail: 'Press 1 (or tap P) to finish.', done: (c) => c.s.gear === 'P' },
  ];
}

function bayReverseSteps(layout: ScenarioLayout, spec: VehicleSpec): GuideStep[] {
  const t = layout.target;
  return [
    {
      title: 'Drive past the bay',
      detail: 'Stay ~1.2 m from the parked noses. Stop when your rear bumper is about 1.5 m past the far line of the target bay.',
      done: (c) => {
        const bc = localToWorld(c.s, 0, bodyCenterOffset(spec));
        const along = (bc.x - t.cx) * Math.sin(c.s.heading) + (bc.z - t.cz) * Math.cos(c.s.heading);
        return Math.abs(Math.abs(c.dh) - 90) < 20 && along > spec.length / 2 + t.width / 2 - 0.4 && c.speed < 0.3;
      },
      live: (c) => {
        const bc = localToWorld(c.s, 0, bodyCenterOffset(spec));
        const along = (bc.x - t.cx) * Math.sin(c.s.heading) + (bc.z - t.cz) * Math.cos(c.s.heading);
        return `Rear bumper past bay center: ${f1(along - spec.length / 2)} m`;
      },
    },
    { title: 'Shift into R', detail: 'Hold S (or pull the right stick down): the car stops, then drops into R. The backup camera opens automatically.', done: (c) => c.s.gear === 'R' },
    {
      title: 'Full lock toward the bay, reverse slowly',
      detail: 'Wheel fully toward the bay. Watch the inside corner (pillar or neighbor) in that mirror — the rear wheels cut in.',
      done: (c) => Math.abs(c.dh) < 30,
      live: (c) => `Angle to bay lines ${Math.abs(c.dh).toFixed(0)}°`,
    },
    {
      title: 'Straighten as you line up',
      detail: 'Unwind the wheel as the car becomes parallel to the bay lines. Equal gaps in both mirrors.',
      done: (c) => Math.abs(c.dh) < 4,
      live: (c) => `Angle ${Math.abs(c.dh).toFixed(1)}° · off-center ${f1(c.rel.x)} m`,
    },
    {
      title: 'Reverse to the back line',
      detail: 'Stop with the rear ~30 cm from the back line — red guideline on the backup camera, PDC solid tone.',
      done: (c) => Math.abs(c.rel.z) < 0.3 && c.speed < 0.2,
      live: (c) => `To position ${f1(c.rel.z)} m · PDC ${isFinite(c.pdcMin) ? f1(c.pdcMin) + ' m' : '—'}`,
    },
    { title: 'Shift to P', detail: 'Press 1 (or tap P) to finish.', done: (c) => c.s.gear === 'P' },
  ];
}

function angledSteps(layout: ScenarioLayout, spec: VehicleSpec): GuideStep[] {
  const t = layout.target;
  const entrance = localToWorld({ x: t.cx, z: t.cz, heading: t.heading }, 0, -t.length / 2);
  return [
    {
      title: 'Approach along the aisle',
      detail: 'Keep about 1 m from the parked noses, at walking pace.',
      done: (c) => {
        const front = localToWorld(c.s, 0, spec.wheelbase + spec.frontOverhang);
        return (front.x - entrance.x) * Math.sin(c.s.heading) + (front.z - entrance.z) * Math.cos(c.s.heading) > -1.6;
      },
    },
    {
      title: 'Turn into the stall',
      detail: 'When your mirror lines up with the near stall line, turn toward the stall. The stall is angled with you — a half to full lock is enough.',
      done: (c) => Math.abs(c.dh) < 12,
      live: (c) => `Angle to stall ${Math.abs(c.dh).toFixed(0)}°`,
    },
    {
      title: 'Straighten and pull in',
      detail: 'Center between the lines and stop ~30 cm from the end of the stall (front PDC red).',
      done: (c) => Math.abs(c.rel.z) < 0.35 && Math.abs(c.dh) < 5 && c.speed < 0.2,
      live: (c) => `To position ${f1(-c.rel.z)} m · off-center ${f1(c.rel.x)} m`,
    },
    { title: 'Shift to P', detail: 'Press 1 (or tap P) to finish.', done: (c) => c.s.gear === 'P' },
  ];
}

function turnaroundSteps(layout: ScenarioLayout): GuideStep[] {
  const wp = layout.waypoints?.[0]?.pose;
  const dist = (c: GuideCtx) => (wp ? Math.hypot(c.s.x - wp.x, c.s.z - wp.z) : 0);
  return [
    {
      title: 'Drive up to the loading dock',
      detail: 'Follow the alley to the dock opening on your left. Mind the dumpster.',
      done: (c) => dist(c) < 6,
      live: (c) => `Dock ${f1(dist(c))} m`,
    },
    {
      title: 'Point 1: nose into the dock',
      detail: 'Full left lock into the dock and stop before the back wall (front PDC red).',
      done: (c) => !!wp && Math.abs(deg(wrapAngle(c.s.heading - wp.heading))) < 15 && dist(c) < 1.4,
      live: (c) => (wp ? `Angle ${Math.abs(deg(wrapAngle(c.s.heading - wp.heading))).toFixed(0)}°` : ''),
    },
    {
      title: 'Point 2: back out with right lock',
      detail: 'Shift into R, full right lock. The car swings round to face the alley exit.',
      done: (c) => c.s.gear === 'R' && Math.abs(c.dh) < 20,
      live: (c) => `Facing exit: ${Math.abs(c.dh).toFixed(0)}° off`,
    },
    {
      title: 'Point 3: reverse into the garage',
      detail: 'Straighten and back up into the garage using the backup camera. Stop at the solid PDC tone.',
      done: (c) => Math.abs(c.rel.z) < 0.35 && Math.abs(c.dh) < 5 && c.speed < 0.2,
      live: (c) => `To position ${f1(c.rel.z)} m · off-center ${f1(c.rel.x)} m`,
    },
    { title: 'Shift to P', detail: 'Press 1 (or tap P) to finish.', done: (c) => c.s.gear === 'P' },
  ];
}

export function guideSteps(maneuver: Maneuver, layout: ScenarioLayout, spec: VehicleSpec): GuideStep[] {
  switch (maneuver) {
    case 'parallel':
      return parallelSteps(layout, spec);
    case 'bay-reverse':
      return bayReverseSteps(layout, spec);
    case 'angled-forward':
      return angledSteps(layout, spec);
    case 'turnaround-reverse':
      return turnaroundSteps(layout);
  }
}

export function guideContext(spec: VehicleSpec, s: VehicleState, layout: ScenarioLayout, pdcMin: number): GuideCtx {
  const t = layout.target;
  const bc = localToWorld(s, 0, bodyCenterOffset(spec));
  const rel = worldToLocal({ x: t.cx, z: t.cz, heading: t.heading }, bc.x, bc.z);
  return { spec, s, layout, rel, dh: deg(wrapAngle(s.heading - t.heading)), speed: Math.abs(s.v), pdcMin };
}

export class Guide {
  index = 0;
  constructor(readonly steps: GuideStep[]) {}
  update(c: GuideCtx) {
    while (this.index < this.steps.length && this.steps[this.index].done(c)) this.index++;
  }
  get current(): GuideStep | null {
    return this.steps[this.index] ?? null;
  }
}
