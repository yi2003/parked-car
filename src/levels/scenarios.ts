// Procedural, metric scenario definitions. Each scenario is a function of the
// vehicle spec (parallel gaps are "car length + clearance"), so Learn Mode can
// run any car in any level while Challenge Mode uses the scenario's own car.

import { aabbOf, carOutline, circlePoly, orientedRect, type Curb, type Obstacle, type ObstacleKind, type Polygon, type Vec2 } from '../physics/collision';
import type { Pose } from '../physics/ackermann';
import { bodyCenterOffset, modelForObstacle, VEHICLES, type VehicleId, type VehicleSpec } from './vehicles';
import type { TrafficConfig, TrafficLaneDef, TrafficStyleId } from '../game/traffic';
import { dressLot, dressStreet, type Dressing } from './dressing';

export type Maneuver = 'parallel' | 'bay-reverse' | 'angled-forward' | 'turnaround-reverse';
export type Lighting = 'day' | 'overcast' | 'garage' | 'dusk';

export const REPAIR_COSTS = {
  curb: 180,
  pillar: 650,
  wall: 650,
  car: 1250,
  npc: 1250,
  luxury: 4800,
  bollard: 350,
  bin: 120,
} as const;

export type ObstacleShape =
  | { type: 'box'; cx: number; cz: number; heading: number; w: number; l: number }
  | { type: 'circle'; cx: number; cz: number; r: number };

export interface ObstacleDef {
  id: string;
  kind: ObstacleKind;
  label: string;
  cost: number;
  height: number;
  shape: ObstacleShape;
  color?: number;
  /** Drawn by the street-prop renderer (hydrants, bins…), not as a generic post. */
  decor?: boolean;
}

export interface CurbDef {
  id: string;
  poly: Polygon;
  height: number;
  surface: 'sidewalk' | 'island' | 'grass';
}

export interface Marking {
  a: Vec2;
  b: Vec2;
  width: number;
  color: 'white' | 'yellow' | 'blue';
  dashed?: boolean;
}

export type Decor =
  | { type: 'building'; cx: number; cz: number; w: number; l: number; h: number; color: number }
  | { type: 'tree'; x: number; z: number }
  | { type: 'lamp'; x: number; z: number; heading: number }
  | { type: 'ceilingLight'; x: number; z: number; heading: number }
  | { type: 'arrow'; x: number; z: number; heading: number }
  | { type: 'text'; x: number; z: number; heading: number; text: string }
  /** Visual-only concrete wheel stop; `heading` points from the bay's back line into the bay. */
  | { type: 'wheelStop'; x: number; z: number; heading: number }
  /** Street furniture and people (src/levels/dressing.ts); `heading` is the way it faces. */
  | { type: 'prop'; kind: PropKind; x: number; z: number; heading: number; variant: number }
  /** Striped fabric awning: (x, z) on the storefront under its top edge, `heading` facing the street. */
  | { type: 'awning'; x: number; z: number; heading: number; width: number; depth: number; variant: number }
  /** Shop signboard on a facade, `y` = center height. */
  | { type: 'sign'; x: number; z: number; heading: number; y: number; width: number; height: number; text: SignText }
  /** Store entrance canopy on columns, (x, z) at the facade. */
  | { type: 'storeCanopy'; x: number; z: number; heading: number; width: number; depth: number; text: SignText }
  /** Zebra crossing: stripes `length` long along `heading`, spread over `width` across it. */
  | { type: 'crosswalk'; x: number; z: number; heading: number; width: number; length: number }
  /** Painted curb: (x, z) on the curb face, `heading` = its normal toward the road. */
  | { type: 'curbPaint'; x: number; z: number; heading: number; length: number; color: 'red' | 'yellow' }
  | { type: 'manhole'; x: number; z: number }
  | { type: 'leaves'; x: number; z: number; r: number; seed: number };

export type PropKind =
  | 'table' | 'chair' | 'umbrella' | 'planter' | 'planterRound' | 'bin' | 'hydrant' | 'mailbox' | 'bollard'
  | 'bench' | 'person' | 'personSeated' | 'crate' | 'cartCorral' | 'cart' | 'lightPole';

export const SIGN_TEXTS = ['CAFE', 'BAKERY', 'BOOKS', 'MARKET', 'FLOWERS', 'PIZZA', 'PHARMACY'] as const;
export type SignText = (typeof SIGN_TEXTS)[number];

export interface ParkingTarget {
  kind: 'parallel' | 'bay';
  /** Center of the space; a correctly parked body center sits here. */
  cx: number;
  cz: number;
  /** Heading the car must face when parked. */
  heading: number;
  width: number;
  length: number;
  /** Parallel only: curb face line (point + unit normal pointing toward the road). */
  curb?: { p: Vec2; n: Vec2 };
  /** Accept the opposite heading too (e.g. a parallel space can be entered in either direction). */
  acceptReverse: boolean;
}

export interface ScenarioLayout {
  start: Pose;
  target: ParkingTarget;
  obstacles: ObstacleDef[];
  curbs: CurbDef[];
  markings: Marking[];
  decor: Decor[];
  ground: { minX: number; maxX: number; minZ: number; maxZ: number; surface: 'asphalt' | 'concrete' };
  /** Planner search area (the drivable region). */
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  ceiling?: number;
  lighting: Lighting;
  /** Ambient moving traffic (src/game/traffic.ts). */
  traffic?: TrafficConfig;
  /** Demo-planner hints: poses the Auto-Demo passes through, in driving order. */
  waypoints?: { pose: Pose; posTol: number; headingTol: number }[];
}

export interface ScenarioDef {
  id: string;
  index: number;
  name: string;
  tagline: string;
  vehicle: VehicleId;
  maneuver: Maneuver;
  parTime: number; // seconds
  build: (spec: VehicleSpec) => ScenarioLayout;
}

// ---------------------------------------------------------------------------
// Builders
// ---------------------------------------------------------------------------

const CAR_PALETTE = [0xd9d9d6, 0x1c1f24, 0x6d7480, 0x2b4c7e, 0xa8adb4, 0x5b2a2a, 0xf2f2ef, 0x3d5a40, 0x8c8f93];
let paletteIdx = 0;

function parkedCar(id: string, cx: number, cz: number, heading: number, opts: { luxury?: boolean; l?: number; w?: number; h?: number; color?: number } = {}): ObstacleDef {
  const luxury = !!opts.luxury;
  const l = opts.l ?? (luxury ? 4.52 : 4.65);
  const w = opts.w ?? (luxury ? 1.95 : 1.82);
  const h = opts.h ?? (luxury ? 1.24 : 1.48);
  return {
    id,
    kind: luxury ? 'luxury' : 'car',
    label: luxury ? 'Luxury sports car' : 'Adjacent commuter car',
    cost: luxury ? REPAIR_COSTS.luxury : REPAIR_COSTS.car,
    height: h,
    shape: { type: 'box', cx, cz, heading, w, l },
    color: opts.color ?? (luxury ? 0xd21f1f : CAR_PALETTE[paletteIdx++ % CAR_PALETTE.length]),
  };
}

function pillar(id: string, cx: number, cz: number, size = 0.6, h = 2.4): ObstacleDef {
  return { id, kind: 'pillar', label: 'Concrete pillar', cost: REPAIR_COSTS.pillar, height: h, shape: { type: 'box', cx, cz, heading: 0, w: size, l: size } };
}

function wall(id: string, x0: number, z0: number, x1: number, z1: number, h = 3, label = 'Concrete wall'): ObstacleDef {
  return {
    id, kind: 'wall', label, cost: REPAIR_COSTS.wall, height: h,
    shape: { type: 'box', cx: (x0 + x1) / 2, cz: (z0 + z1) / 2, heading: 0, w: Math.abs(x1 - x0), l: Math.abs(z1 - z0) },
  };
}

function bollard(id: string, x: number, z: number, label = 'Bollard', r = 0.1, h = 1.0): ObstacleDef {
  return { id, kind: 'bollard', label, cost: REPAIR_COSTS.bollard, height: h, shape: { type: 'circle', cx: x, cz: z, r } };
}

const rect = (x0: number, z0: number, x1: number, z1: number): Polygon => [
  { x: x0, z: z0 },
  { x: x1, z: z0 },
  { x: x1, z: z1 },
  { x: x0, z: z1 },
];

const line = (ax: number, az: number, bx: number, bz: number, color: Marking['color'] = 'white', width = 0.12, dashed = false): Marking => ({
  a: { x: ax, z: az }, b: { x: bx, z: bz }, width, color, dashed,
});

/** Wheel stop `dist` meters into a bay from back-line point (bx, bz) along unit (dx, dz). */
function wheelStop(bx: number, bz: number, dx: number, dz: number, dist: number): Decor {
  return { type: 'wheelStop', x: bx + dx * dist, z: bz + dz * dist, heading: Math.atan2(dx, dz) };
}

/** Stop distance from the back line for the player car parked exactly on target (12 cm behind the tires). */
function stopForSpec(spec: VehicleSpec, axleFromBack: number): number {
  const r = spec.wheelRadius;
  const reach = Math.sqrt(r * r - (r - 0.12) ** 2); // tire profile at stop height
  return Math.max(0.2, axleFromBack - reach - 0.12 - 0.08);
}

/** Stop distance for a parked car whose bumper is `e` m from the back line (conservative overhang). */
const stopForParked = (e: number) => e + 0.41;

/** Rear-axle pose that puts the body center at (cx, cz) facing heading. */
export function poseForBodyCenter(spec: VehicleSpec, cx: number, cz: number, heading: number): Pose {
  const c = bodyCenterOffset(spec);
  return { x: cx - Math.sin(heading) * c, z: cz - Math.cos(heading) * c, heading };
}

export function obstacleFromDef(d: ObstacleDef): Obstacle {
  const s = d.shape;
  const car = d.kind === 'car' || d.kind === 'luxury';
  const poly =
    s.type !== 'box'
      ? circlePoly(s.cx, s.cz, s.r)
      : car
        ? carOutline(modelForObstacle(d.id, d.kind, s.l), s.cx, s.cz, s.heading, s.w, s.l) // the shape the renderer draws
        : orientedRect(s.cx, s.cz, s.heading, s.w, s.l, d.kind === 'npc' ? 0.22 : 0);
  return { id: d.id, kind: d.kind, label: d.label, poly, height: d.height, cost: d.cost, aabb: aabbOf(poly) };
}

export function curbFromDef(d: CurbDef): Curb {
  return { id: d.id, poly: d.poly, height: d.height, aabb: aabbOf(d.poly) };
}

// ---------------------------------------------------------------------------
// Street parallel parking (shared by scenarios 1, 2, 6)
// ---------------------------------------------------------------------------

interface StreetOpts {
  clearance: number;
  /** +1: curb on the driver's right (-X side); -1: curb on the left (+X side). */
  side: 1 | -1;
  parkingLane: number;
  travelLanes: number[]; // widths, from the parking lane outward
  farSide: 'curb' | 'parking';
  luxuryBehind: boolean;
  meter: boolean;
  lighting: Lighting;
  buildings: number[];
  /** One entry per travel lane: direction (+1 = +z), seconds between cars, first car, cars already driving. */
  traffic: { dir: 1 | -1; interval: [number, number]; first: number; prefill?: number[] }[];
  cruise: number;
  shops: { near: (SignText | null)[]; far: (SignText | null)[] };
}

const STREET_MIX: TrafficLaneDef['mix'] = { taxi: 3, sedan: 3, suv: 2, hatch: 1.5, van: 1 };
const LOT_MIX: TrafficLaneDef['mix'] = { sedan: 3, suv: 3, hatch: 2, taxi: 0.7, van: 0.5 };
// No delivery vans underground: the box body would not clear the 2.4 m ceiling.
const GARAGE_MIX: TrafficLaneDef['mix'] = { sedan: 3, suv: 2, hatch: 2, taxi: 0.3 };

function lane(id: string, path: [number, number][], cruise: number, interval: [number, number], first: number, mix: Partial<Record<TrafficStyleId, number>>, extra: Partial<TrafficLaneDef> = {}): TrafficLaneDef {
  return { id, path: path.map(([x, z]) => ({ x, z })), halfWidth: 1.15, cruise, interval, firstDelay: first, mix, ...extra };
}

function merge(L: ScenarioLayout, d: Dressing) {
  L.decor.push(...d.decor);
  L.obstacles.push(...d.obstacles);
  L.curbs.push(...d.curbs);
}

function streetParallel(spec: VehicleSpec, o: StreetOpts): ScenarioLayout {
  // Build everything for a right-hand curb (curb at negative x), then mirror.
  const curbX = -o.parkingLane;
  const roadW = o.travelLanes.reduce((a, b) => a + b, 0);
  const farParking = o.farSide === 'parking' ? 2.2 : 0;
  const farCurbX = roadW + farParking;
  const gap = spec.length + o.clearance;
  const zMin = -45;
  const zMax = 45;
  const obstacles: ObstacleDef[] = [];
  const curbs: CurbDef[] = [];
  const markings: Marking[] = [];
  const decor: Decor[] = [];

  const carX = curbX + 0.22 + 1.82 / 2;
  // Parked row: the target gap sits at z = 0.
  const rowGap = 1.5;
  const behind = -gap / 2 - (o.luxuryBehind ? 4.52 : 4.65) / 2;
  obstacles.push(parkedCar('rear', carX, behind, 0, { luxury: o.luxuryBehind }));
  obstacles.push(parkedCar('front', carX, gap / 2 + 4.65 / 2, 0));
  let z = gap / 2 + 4.65 + rowGap + 2.35;
  for (let i = 0; z < zMax - 5; i++, z += 4.7 + rowGap + i * 0.15) obstacles.push(parkedCar(`fr${i}`, carX + (i % 2) * 0.06, z, 0));
  z = behind - 2.3 - rowGap - 2.35;
  let driveway: number | undefined;
  for (let i = 0; z > zMin + 5; i++, z -= 4.7 + rowGap + i * 0.2) {
    if (i === 1) {
      driveway = z; // a driveway-sized hole further back (hydrant, red curb)
      continue;
    }
    obstacles.push(parkedCar(`br${i}`, carX - (i % 2) * 0.05, z, 0));
  }

  // Sidewalk (raised curb) on the parking side.
  curbs.push({ id: 'sidewalk', poly: rect(curbX - 3.4, zMin, curbX, zMax), height: 0.15, surface: 'sidewalk' });
  if (o.meter) obstacles.push(bollard('meter', curbX - 0.62, gap / 2 - 0.9, 'Parking meter', 0.09, 1.25));
  for (const lz of [-20, 16, 34]) obstacles.push(bollard(`lamp${lz}`, curbX - 0.75, lz, 'Street lamp', 0.11, 4.5));
  for (const lz of [-20, 16, 34]) decor.push({ type: 'lamp', x: curbX - 0.75, z: lz, heading: 1 });

  // Far side.
  curbs.push({ id: 'far-sidewalk', poly: rect(farCurbX, zMin, farCurbX + 3.4, zMax), height: 0.15, surface: 'sidewalk' });
  if (o.farSide === 'parking') {
    let fz = zMin + 6;
    for (let i = 0; fz < zMax - 4; i++, fz += 5.9 + (i % 3) * 0.4) obstacles.push(parkedCar(`far${i}`, farCurbX - 0.22 - 0.91, fz, Math.PI));
    markings.push(line(roadW, zMin, roadW, zMax, 'white', 0.1));
  }
  for (let fz = -14; fz < zMax; fz += 22) obstacles.push(bollard(`fb${fz}`, farCurbX + 0.5, fz, 'Bollard', 0.1, 0.9));

  // Lane markings.
  markings.push(line(0, zMin, 0, zMax, 'white', 0.1));
  let acc = 0;
  for (let i = 0; i < o.travelLanes.length - 1; i++) {
    acc += o.travelLanes[i];
    markings.push(line(acc, zMin, acc, zMax, o.farSide === 'curb' && o.travelLanes.length === 2 ? 'yellow' : 'white', 0.12, true));
  }
  // Bay tick marks along the parking lane.
  for (const tz of [-gap / 2, gap / 2]) markings.push(line(curbX + 0.05, tz, curbX + 0.45, tz, 'white', 0.1));

  // Buildings behind sidewalks.
  let bz = zMin;
  const nearShops: [number, number][] = [];
  const farShops: [number, number][] = [];
  const shopSpan = (a: number, b: number, out: [number, number][]) => {
    const s0 = Math.max(a + 0.15, zMin + 0.5);
    const s1 = Math.min(b - 0.15, zMax - 0.5);
    if (s1 - s0 > 4) out.push([s0, s1]);
  };
  o.buildings.forEach((h, i) => {
    const l = 9 + (i % 3) * 2;
    decor.push({ type: 'building', cx: curbX - 3.4 - 5, cz: bz + l / 2, w: 10, l, h, color: [0xc9b8a3, 0x9e8c7a, 0xb7c0c7, 0xd6cdbf, 0x8f9aa3][i % 5] });
    decor.push({ type: 'building', cx: farCurbX + 3.4 + 5, cz: bz + l / 2 + 3, w: 10, l, h: h * 0.8 + 3, color: [0xb9a58f, 0xa3aeb6, 0xcfc3b0][i % 3] });
    shopSpan(bz, bz + l, nearShops);
    shopSpan(bz + 3, bz + 3 + l, farShops);
    bz += l + 0.4;
  });
  const trees: number[] = [];
  if (o.lighting !== 'dusk') for (let tz = -38; tz < 40; tz += 13) trees.push(tz + 4);
  for (const tz of trees) decor.push({ type: 'tree', x: curbX - 2.4, z: tz });

  const parkedX = curbX + 0.2 + spec.width / 2;
  const laneCenter = o.travelLanes[0] / 2;
  const start = { x: laneCenter + 0.1, z: -17, heading: 0 };
  const centers: number[] = [];
  let lx = 0;
  for (const w of o.travelLanes) {
    centers.push(lx + w / 2);
    lx += w;
  }
  const lanes = o.traffic.map((t, i) =>
    lane(`lane${i}`, t.dir === 1 ? [[centers[i], -70], [centers[i], 70]] : [[centers[i], 70], [centers[i], -70]], o.cruise, t.interval, t.first, STREET_MIX, { prefill: t.prefill }),
  );
  const keepClear: [number, number] = [-gap / 2 - 6, gap / 2 + 6];

  const layout: ScenarioLayout = {
    start,
    target: {
      kind: 'parallel', cx: parkedX, cz: 0, heading: 0, width: o.parkingLane, length: gap,
      curb: { p: { x: curbX, z: 0 }, n: { x: 1, z: 0 } }, acceptReverse: false,
    },
    obstacles, curbs, markings, decor,
    ground: { minX: curbX - 30, maxX: farCurbX + 30, minZ: zMin - 30, maxZ: zMax + 30, surface: 'asphalt' },
    bounds: { minX: curbX - 1.2, maxX: farCurbX, minZ: -30, maxZ: 26 },
    lighting: o.lighting,
    traffic: { seed: 1, maxCars: 6, lanes },
  };
  merge(
    layout,
    dressStreet({
      near: { curbX, out: -1, width: 3.4, z0: zMin, z1: zMax, shops: nearShops, trees, lamps: [-20, 16, 34], posts: o.meter ? [gap / 2 - 0.9] : [], keepClear, driveway, names: o.shops.near },
      far: { curbX: farCurbX, out: 1, width: 3.4, z0: zMin, z1: zMax, shops: farShops, trees: [], lamps: [], posts: [-14, 8, 30], keepClear, names: o.shops.far },
      roadX0: curbX, roadX1: farCurbX,
      lanes: o.traffic.map((t, i) => ({ x: centers[i], dir: t.dir })),
      crossZ: [zMin - 2.5, zMax + 2.5],
      keepClear,
      seed: o.buildings.length * 31 + Math.round(o.clearance * 100),
    }),
  );
  return o.side === 1 ? layout : mirrorLayout(layout);
}

/** Mirror a layout across the z axis (x → −x) to put the curb on the driver's left. */
function mirrorLayout(L: ScenarioLayout): ScenarioLayout {
  const mv = (p: Vec2): Vec2 => ({ x: -p.x, z: p.z });
  const mpoly = (p: Polygon) => p.map(mv).reverse();
  const mh = (h: number) => -h;
  return {
    ...L,
    start: { x: -L.start.x, z: L.start.z, heading: mh(L.start.heading) },
    target: {
      ...L.target, cx: -L.target.cx, heading: mh(L.target.heading),
      curb: L.target.curb && { p: mv(L.target.curb.p), n: mv(L.target.curb.n) },
    },
    obstacles: L.obstacles.map((o) => ({
      ...o,
      shape: o.shape.type === 'box' ? { ...o.shape, cx: -o.shape.cx, heading: mh(o.shape.heading) } : { ...o.shape, cx: -o.shape.cx },
    })),
    curbs: L.curbs.map((c) => ({ ...c, poly: mpoly(c.poly) })),
    markings: L.markings.map((m) => ({ ...m, a: mv(m.a), b: mv(m.b) })),
    decor: L.decor.map((d) => {
      if (d.type === 'building') return { ...d, cx: -d.cx };
      if ('heading' in d) return { ...d, x: -d.x, heading: mh(d.heading) } as Decor;
      return { ...d, x: -d.x } as Decor;
    }),
    ground: { ...L.ground, minX: -L.ground.maxX, maxX: -L.ground.minX },
    bounds: { ...L.bounds, minX: -L.bounds.maxX, maxX: -L.bounds.minX },
    traffic: L.traffic && { ...L.traffic, lanes: L.traffic.lanes.map((l) => ({ ...l, path: l.path.map(mv) })) },
  };
}

// ---------------------------------------------------------------------------
// Perpendicular bays (mall lot + underground garages)
// ---------------------------------------------------------------------------

interface BayOpts {
  aisle: number;
  bayWidth: number;
  bayDepth: number;
  garage: boolean;
  pillars: boolean;
  pillarSetback: number; // distance from the aisle edge to the pillar face
  luxuryNeighbor: boolean;
  lighting: Lighting;
  emptyBays: number[]; // indices (relative to target, besides 0) left empty on the target side
  ceiling: number;
  trafficInterval: [number, number];
  trafficFirst: number;
}

function perpendicularLot(spec: VehicleSpec, o: BayOpts): ScenarioLayout {
  const half = o.aisle / 2;
  const obstacles: ObstacleDef[] = [];
  const curbs: CurbDef[] = [];
  const markings: Marking[] = [];
  const decor: Decor[] = [];
  const zMin = -30;
  const zMax = 30;
  const pillarStrip = o.pillars ? 0.62 : 0;
  const depth = o.bayDepth;

  // Bay centers along z on the right-hand (target) side. Bays come in groups of
  // three between pillar strips; the target bay is flanked by pillars.
  const bayCenters: number[] = [];
  if (o.pillars) {
    // group pattern: [pillar][T][pillar][b][b][b][pillar]...
    const step = o.bayWidth;
    bayCenters.push(0);
    let zp = o.bayWidth / 2 + pillarStrip;
    let zn = -o.bayWidth / 2 - pillarStrip;
    for (let g = 0; g < 3; g++) {
      for (let k = 0; k < 3; k++) {
        bayCenters.push(zp + step / 2);
        bayCenters.push(zn - step / 2);
        zp += step;
        zn -= step;
      }
      zp += pillarStrip;
      zn -= pillarStrip;
    }
  } else {
    for (let k = -6; k <= 6; k++) bayCenters.push(k * o.bayWidth);
  }
  bayCenters.sort((a, b) => a - b);

  const rightX0 = -half;
  const rightX1 = -half - depth;
  const leftX0 = half;
  const leftX1 = half + depth;

  // Bay lines.
  const bayLine = (x0: number, x1: number, zc: number) => {
    markings.push(line(x0, zc - o.bayWidth / 2, x1, zc - o.bayWidth / 2, 'white', 0.1));
    markings.push(line(x0, zc + o.bayWidth / 2, x1, zc + o.bayWidth / 2, 'white', 0.1));
  };
  let carIdx = 0;
  for (const zc of bayCenters) {
    if (zc < zMin + 3 || zc > zMax - 3) continue;
    bayLine(rightX0, rightX1, zc);
    bayLine(leftX0, leftX1, zc);
    const rel = Math.round(zc / o.bayWidth);
    const isTarget = Math.abs(zc) < 1e-6;
    const nearestIdx = bayCenters.filter((b) => Math.abs(b) > 1e-6).sort((a, b) => Math.abs(a) - Math.abs(b));
    const neighborRank = nearestIdx.indexOf(zc);
    if (!isTarget && !o.emptyBays.includes(rel)) {
      const lux = o.luxuryNeighbor && neighborRank === 0;
      // Parked cars alternate nose-in / nose-out and sit slightly off-center.
      const reversed = carIdx % 3 === 1;
      const jitter = ((carIdx * 37) % 7) / 7 - 0.5;
      const l = lux ? 4.52 : 4.55 + ((carIdx * 13) % 5) * 0.08;
      const cx = rightX0 - 0.25 - l / 2 - Math.abs(jitter) * 0.15;
      obstacles.push(parkedCar(`r${carIdx}`, cx, zc + jitter * 0.18, reversed ? Math.PI / 2 : -Math.PI / 2, { luxury: lux, l }));
      const e = cx - l / 2 - rightX1;
      if (stopForParked(e) > 0.2) decor.push(wheelStop(rightX1, zc + jitter * 0.18, 1, 0, stopForParked(e)));
    } else {
      // Empty / target bay: stop sized for the player's car (reverse-parked, rear axle toward the back line).
      decor.push(wheelStop(rightX1, zc, 1, 0, stopForSpec(spec, depth / 2 - bodyCenterOffset(spec))));
    }
    // Opposite row: mostly full.
    if (carIdx % 5 !== 3) {
      const l = 4.5 + ((carIdx * 7) % 5) * 0.1;
      const jitter = ((carIdx * 53) % 9) / 9 - 0.5;
      obstacles.push(parkedCar(`l${carIdx}`, leftX0 + 0.3 + l / 2, zc + jitter * 0.2, carIdx % 4 === 0 ? -Math.PI / 2 : Math.PI / 2, { l }));
      const e = leftX1 - (leftX0 + 0.3 + l);
      if (stopForParked(e) > 0.2) decor.push(wheelStop(leftX1, zc + jitter * 0.2, -1, 0, stopForParked(e)));
    } else {
      decor.push(wheelStop(leftX1, zc, -1, 0, stopForSpec(spec, depth / 2 - bodyCenterOffset(spec))));
    }
    carIdx++;
  }
  // Back lines.
  markings.push(line(rightX1, zMin + 2, rightX1, zMax - 2, 'white', 0.1));
  markings.push(line(leftX1, zMin + 2, leftX1, zMax - 2, 'white', 0.1));

  if (o.pillars) {
    // Pillars sit in the strips between bay groups, set back from the aisle.
    const strips: number[] = [];
    for (let i = 0; i < bayCenters.length - 1; i++) {
      const a = bayCenters[i];
      const b = bayCenters[i + 1];
      if (b - a > o.bayWidth + 0.3) strips.push((a + b) / 2);
    }
    for (const zs of strips) {
      if (zs < zMin + 2 || zs > zMax - 2) continue;
      obstacles.push(pillar(`pr${zs.toFixed(1)}`, rightX0 - o.pillarSetback - 0.3, zs, 0.6, o.ceiling));
      obstacles.push(pillar(`pl${zs.toFixed(1)}`, leftX0 + o.pillarSetback + 0.3, zs, 0.6, o.ceiling));
    }
  }

  if (o.garage) {
    // Back walls and end walls.
    obstacles.push(wall('wall-r', rightX1 - 0.3, zMin, rightX1 - 0.05, zMax, 2.4));
    obstacles.push(wall('wall-l', leftX1 + 0.05, zMin, leftX1 + 0.3, zMax, 2.4));
    obstacles.push(wall('wall-end', rightX1 - 0.3, zMax, leftX1 + 0.3, zMax + 0.3, 2.4));
    for (let z = zMin + 4; z < zMax; z += 6) {
      decor.push({ type: 'ceilingLight', x: 0, z, heading: 0 });
      decor.push({ type: 'ceilingLight', x: rightX0 - depth / 2, z: z + 3, heading: Math.PI / 2 });
      decor.push({ type: 'ceilingLight', x: leftX0 + depth / 2, z: z + 3, heading: Math.PI / 2 });
    }
    decor.push({ type: 'text', x: rightX0 - 0.9, z: 0, heading: Math.PI / 2, text: 'B2-07' });
  } else {
    // Mall lot: landscaped islands behind both rows.
    curbs.push({ id: 'island-r', poly: rect(rightX1 - 0.35 - 2.2, zMin, rightX1 - 0.35, zMax), height: 0.15, surface: 'grass' });
    curbs.push({ id: 'island-l', poly: rect(leftX1 + 0.35, zMin, leftX1 + 0.35 + 2.2, zMax), height: 0.15, surface: 'grass' });
    for (let z = zMin + 5; z < zMax; z += 10) {
      decor.push({ type: 'tree', x: rightX1 - 1.45, z });
      decor.push({ type: 'tree', x: leftX1 + 1.45, z: z + 5 });
    }
    decor.push({ type: 'building', cx: 0, cz: zMax + 22, w: 60, l: 20, h: 9, color: 0xd8d2c4 });
    for (let z = zMin + 8; z < zMax; z += 14) decor.push({ type: 'lamp', x: rightX1 - 1.45, z: z + 2, heading: -1 });
  }
  for (let z = -18; z < zMax - 4; z += 12) decor.push({ type: 'arrow', x: 0, z, heading: 0 });

  const start = { x: 0.2, z: -16, heading: 0 };
  const targetCx = rightX0 - depth / 2;
  // Mall: two-way aisle (keep right), cars leave/arrive along a cross aisle in front of the store.
  // Garage: one-way, cars drive up the ramp tunnel in the end wall.
  const off = half - 1.6;
  const traffic: TrafficConfig = o.garage
    ? { seed: 1, maxCars: 5, lanes: [lane('aisle', [[0.3, zMin - 28], [0.3, zMax + 8]], 3.6, o.trafficInterval, o.trafficFirst, GARAGE_MIX)] }
    : {
        seed: 1, maxCars: 6,
        lanes: [
          lane('north', [[-off, zMin - 28], [-off, zMax + 5.5], [-46, zMax + 5.5]], 4.2, o.trafficInterval, o.trafficFirst, LOT_MIX, { radius: 4 }),
          lane('south', [[46, zMax + 5.5], [off, zMax + 5.5], [off, zMin - 28]], 4.2, [12, 18], 3, LOT_MIX, { radius: 4, prefill: [0.2] }),
        ],
      };
  const layout: ScenarioLayout = {
    start,
    target: { kind: 'bay', cx: targetCx, cz: 0, heading: Math.PI / 2, width: o.bayWidth, length: depth, acceptReverse: false },
    obstacles, curbs, markings, decor,
    ground: { minX: rightX1 - 40, maxX: leftX1 + 40, minZ: zMin - 30, maxZ: zMax + 40, surface: o.garage ? 'concrete' : 'asphalt' },
    bounds: { minX: rightX1 - 0.4, maxX: leftX1 + 0.4, minZ: -24, maxZ: 22 },
    ceiling: o.garage ? o.ceiling : undefined,
    lighting: o.lighting,
    traffic,
  };
  if (!o.garage) {
    const islandTrees = (from: number) => {
      const out: number[] = [];
      for (let z = zMin + 5; z < zMax; z += 10) out.push(z + from);
      return out;
    };
    const lamps: number[] = [];
    for (let z = zMin + 8; z < zMax; z += 14) lamps.push(z + 2);
    merge(
      layout,
      dressLot({
        islands: [
          { x0: rightX1 - 0.35 - 2.2, x1: rightX1 - 0.35, z0: zMin, z1: zMax, trees: islandTrees(0), lamps, poles: false },
          { x0: leftX1 + 0.35, x1: leftX1 + 0.35 + 2.2, z0: zMin, z1: zMax, trees: islandTrees(5), lamps: [], poles: true },
        ],
        store: { faceZ: zMax + 12, x0: -30, x1: 30, name: 'MARKET' },
        seed: 303,
      }),
    );
  }
  return layout;
}

// ---------------------------------------------------------------------------
// 45° angled one-way lot
// ---------------------------------------------------------------------------

function angledLot(spec: VehicleSpec): ScenarioLayout {
  const aisleHalf = 2.1;
  const stallW = 2.6;
  const depth = 5.0;
  const s45 = Math.SQRT1_2;
  const pitch = stallW / s45; // stall spacing along the aisle
  const obstacles: ObstacleDef[] = [];
  const markings: Marking[] = [];
  const curbs: CurbDef[] = [];
  const decor: Decor[] = [];
  const zMin = -32;
  const zMax = 32;
  // Right row: into-stall direction (-s45, s45), heading -45°.
  const dR = { x: -s45, z: s45 };
  const dL = { x: s45, z: s45 };
  const stall = (side: 1 | -1, k: number) => {
    const d = side === 1 ? dR : dL;
    const ex = side === 1 ? -aisleHalf : aisleHalf;
    const ez = k * pitch;
    return { cx: ex + d.x * (depth / 2 + 0.55), cz: ez + d.z * (depth / 2 + 0.55), d, ex, ez };
  };
  let idx = 0;
  for (let k = -8; k <= 8; k++) {
    for (const side of [1, -1] as const) {
      const s = stall(side, k);
      const heading = side === 1 ? -Math.PI / 4 : Math.PI / 4;
      // Separator lines (parallel to the stall axis) at both sides.
      const px = -s.d.z * side; // perpendicular
      const pz = s.d.x * side;
      for (const sgn of [-1, 1]) {
        const ox = s.cx + px * sgn * (stallW / 2) * side;
        const oz = s.cz + pz * sgn * (stallW / 2) * side;
        markings.push(line(ox - s.d.x * depth / 2, oz - s.d.z * depth / 2, ox + s.d.x * depth / 2, oz + s.d.z * depth / 2, 'white', 0.1));
      }
      const far = { x: s.cx + (s.d.x * depth) / 2, z: s.cz + (s.d.z * depth) / 2 };
      if (side === 1 && (k === 0 || k === 2)) {
        // Target and an empty decoy: nose-in, stop just ahead of the player's front tires.
        decor.push(wheelStop(far.x, far.z, -s.d.x, -s.d.z, stopForSpec(spec, depth / 2 - (spec.wheelbase - bodyCenterOffset(spec)))));
        continue;
      }
      if (side === -1 && k % 4 === 1) continue;
      const lux = side === 1 && k === -1;
      const l = lux ? 4.52 : 4.5 + ((idx * 13) % 5) * 0.08;
      const back = (depth - l) / 2 - 0.12;
      obstacles.push(parkedCar(`a${idx++}`, s.cx + s.d.x * back, s.cz + s.d.z * back, heading, { luxury: lux, l }));
      decor.push(wheelStop(far.x, far.z, -s.d.x, -s.d.z, stopForParked(depth / 2 - back - l / 2)));
    }
  }
  // Islands behind the angled rows.
  const backR = -aisleHalf - (depth + 0.55) * s45 - 1.3;
  const backL = aisleHalf + (depth + 0.55) * s45 + 1.3;
  curbs.push({ id: 'island-r', poly: rect(backR - 2, zMin, backR, zMax), height: 0.15, surface: 'grass' });
  curbs.push({ id: 'island-l', poly: rect(backL, zMin, backL + 2, zMax), height: 0.15, surface: 'grass' });
  for (let z = zMin + 4; z < zMax; z += 9) {
    decor.push({ type: 'tree', x: backR - 1, z });
    decor.push({ type: 'tree', x: backL + 1, z: z + 4 });
  }
  for (let z = -24; z < zMax - 4; z += 10) decor.push({ type: 'arrow', x: 0, z, heading: 0 });
  decor.push({ type: 'text', x: 0, z: -27, heading: 0, text: 'ONE WAY' });
  decor.push({ type: 'building', cx: 0, cz: zMax + 20, w: 50, l: 16, h: 7, color: 0xc4cbd2 });

  const t = stall(1, 0);
  const layout: ScenarioLayout = {
    start: { x: 0.3, z: -18, heading: 0 },
    target: { kind: 'bay', cx: t.cx, cz: t.cz, heading: -Math.PI / 4, width: stallW, length: depth, acceptReverse: false },
    obstacles, curbs, markings, decor,
    ground: { minX: backR - 40, maxX: backL + 40, minZ: zMin - 30, maxZ: zMax + 40, surface: 'asphalt' },
    bounds: { minX: -aisleHalf - 6.2, maxX: aisleHalf + 0.2, minZ: -26, maxZ: 20 },
    lighting: 'overcast',
    traffic: {
      seed: 1, maxCars: 5,
      lanes: [lane('aisle', [[0.2, zMin - 28], [0.2, zMax + 5.5], [-46, zMax + 5.5]], 4.2, [12, 18], 9, LOT_MIX, { radius: 3.5, halfWidth: 1.05, prefill: [0.85] })],
    },
  };
  const trees = (z0: number) => {
    const out: number[] = [];
    for (let z = zMin + 4; z < zMax; z += 9) out.push(z + z0);
    return out;
  };
  merge(
    layout,
    dressLot({
      islands: [
        { x0: backR - 2, x1: backR, z0: zMin, z1: zMax, trees: trees(0), lamps: [], poles: true },
        { x0: backL, x1: backL + 2, z0: zMin, z1: zMax, trees: trees(4).filter((z) => z < zMax), lamps: [], poles: true },
      ],
      store: { faceZ: zMax + 12, x0: -25, x1: 25, name: 'PHARMACY' },
      seed: 505,
    }),
  );
  return layout;
}

// ---------------------------------------------------------------------------
// Dead-end alley: 3-point turnaround, then reverse into an end garage
// ---------------------------------------------------------------------------

function deadEndAlley(spec: VehicleSpec): ScenarioLayout {
  const halfW = 3.1;
  const endZ = 22;
  const recessW = 2.9;
  const recessD = 5.8;
  // Loading-dock notch in the left wall: the turnaround pocket for the 3-point turn.
  const dockZ0 = 8.6;
  const dockZ1 = 12.0;
  const dockD = 4.6;
  const bw = 6; // building wall thickness (keeps the planner out of the buildings)
  const obstacles: ObstacleDef[] = [];
  const decor: Decor[] = [];
  const markings: Marking[] = [];
  obstacles.push(wall('bldg-l1', halfW, -40, halfW + bw, dockZ0, 8, 'Brick building'));
  obstacles.push(wall('dock-back', halfW + dockD, dockZ0, halfW + bw, dockZ1, 8, 'Loading dock wall'));
  obstacles.push(wall('bldg-l2', halfW, dockZ1, halfW + bw, endZ + recessD + 0.4, 8, 'Brick building'));
  obstacles.push(wall('bldg-r', -halfW - bw, -40, -halfW, endZ + recessD + 0.4, 8, 'Brick building'));
  obstacles.push(wall('end-l', recessW / 2, endZ, halfW, endZ + recessD + 0.4, 8, 'Brick building'));
  obstacles.push(wall('end-r', -halfW, endZ, -recessW / 2, endZ + recessD + 0.4, 8, 'Brick building'));
  obstacles.push(wall('garage-back', -recessW / 2, endZ + recessD, recessW / 2, endZ + recessD + 0.4, 3, 'Garage back wall'));
  obstacles.push({ id: 'dumpster', kind: 'bin', label: 'Dumpster', cost: REPAIR_COSTS.bin * 3, height: 1.35, shape: { type: 'box', cx: halfW - 0.55, cz: 1.5, heading: 0, w: 1.05, l: 1.9 }, color: 0x2e6b3a });
  obstacles.push({ id: 'bin1', kind: 'bin', label: 'Trash bin', cost: REPAIR_COSTS.bin, height: 1.05, shape: { type: 'box', cx: -halfW + 0.4, cz: 5.5, heading: 0.1, w: 0.6, l: 0.7 }, color: 0x3a3f46 });
  obstacles.push({ id: 'bin2', kind: 'bin', label: 'Trash bin', cost: REPAIR_COSTS.bin, height: 1.05, shape: { type: 'box', cx: -halfW + 0.4, cz: 6.4, heading: -0.05, w: 0.6, l: 0.7 }, color: 0x3a5a8a });
  markings.push(line(-recessW / 2, endZ, recessW / 2, endZ, 'yellow', 0.15));
  markings.push(line(halfW, dockZ0, halfW + dockD, dockZ0, 'yellow', 0.12));
  markings.push(line(halfW, dockZ1, halfW + dockD, dockZ1, 'yellow', 0.12));
  decor.push({ type: 'lamp', x: -halfW + 0.1, z: 12, heading: 1 });
  decor.push({ type: 'lamp', x: -halfW + 0.1, z: -6, heading: 1 });
  decor.push({ type: 'text', x: 0, z: endZ + 3.2, heading: Math.PI, text: 'PRIVATE' });
  decor.push({ type: 'text', x: halfW + 2.3, z: (dockZ0 + dockZ1) / 2, heading: -Math.PI / 2, text: 'DOCK' });
  const target = { cx: 0, cz: endZ + recessD / 2 - 0.05, heading: Math.PI };
  return {
    start: { x: -0.3, z: -8, heading: 0 },
    target: { kind: 'bay', ...target, width: recessW, length: recessD, acceptReverse: false },
    obstacles, curbs: [], markings, decor,
    ground: { minX: -40, maxX: 40, minZ: -60, maxZ: endZ + 30, surface: 'asphalt' },
    bounds: { minX: -halfW, maxX: halfW + dockD, minZ: -16, maxZ: endZ + recessD },
    lighting: 'dusk',
    // Turnaround: nose into the dock, then back out toward the garage.
    waypoints: [{ pose: poseForBodyCenter(spec, halfW + dockD - 0.35 - spec.length / 2, (dockZ0 + dockZ1) / 2, Math.PI / 2), posTol: 0.7, headingTol: 0.2 }],
  };
}

// ---------------------------------------------------------------------------
// Scenario table
// ---------------------------------------------------------------------------

const GARAGE_CEILING = 2.4;

export const SCENARIOS: ScenarioDef[] = [
  {
    id: 'suburban-parallel', index: 1, name: 'Suburban Parallel Park', tagline: 'Gap = car length + 1.8 m. Curb on your right.',
    vehicle: 'sedan', maneuver: 'parallel', parTime: 45,
    build: (spec) => streetParallel(spec, {
      clearance: 1.8, side: 1, parkingLane: 2.2, travelLanes: [3.5, 3.5], farSide: 'curb', luxuryBehind: false, meter: false,
      lighting: 'day', buildings: [6, 7, 5, 8, 6, 7, 6, 5, 7],
      // Calm: a car every 10–14 s in the opposite lane, rarely one behind you.
      traffic: [{ dir: 1, interval: [30, 42], first: 18 }, { dir: -1, interval: [10, 14], first: 2, prefill: [0.2, 0.85] }], cruise: 8,
      shops: { near: ['BAKERY', 'CAFE', 'BOOKS', 'FLOWERS', 'MARKET', 'CAFE', 'PHARMACY', 'BOOKS', 'BAKERY'], far: ['MARKET', 'PIZZA', 'BOOKS', 'BAKERY', 'FLOWERS', 'CAFE', 'MARKET', 'PHARMACY', 'PIZZA'] },
    }),
  },
  {
    id: 'downtown-tight', index: 2, name: 'Downtown Tight Parallel', tagline: 'Car length + 0.95 m, 15 cm curb, narrow one-way street.',
    vehicle: 'hatchback', maneuver: 'parallel', parTime: 60,
    build: (spec) => streetParallel(spec, {
      clearance: 0.95, side: 1, parkingLane: 2.1, travelLanes: [3.1], farSide: 'curb', luxuryBehind: true, meter: true,
      lighting: 'overcast', buildings: [18, 24, 15, 30, 21, 26, 17, 22, 19],
      traffic: [{ dir: 1, interval: [18, 26], first: 13, prefill: [0.8] }], cruise: 7,
      shops: { near: ['PHARMACY', 'CAFE', 'BOOKS', 'MARKET', 'PIZZA', 'BAKERY', 'FLOWERS', 'CAFE', 'BOOKS'], far: ['BAKERY', 'MARKET', 'CAFE', 'BOOKS', 'PHARMACY', 'FLOWERS', 'PIZZA', 'MARKET', 'CAFE'] },
    }),
  },
  {
    id: 'mall-bay', index: 3, name: 'Mall 90° Reverse Bay', tagline: 'Back into a 2.5 × 5.0 m bay between parked cars.',
    vehicle: 'suv', maneuver: 'bay-reverse', parTime: 45,
    build: (spec) => perpendicularLot(spec, {
      aisle: 6.0, bayWidth: 2.5, bayDepth: 5.0, garage: false, pillars: false, pillarSetback: 0, luxuryNeighbor: false,
      lighting: 'day', emptyBays: [-4, 3], ceiling: 0, trafficInterval: [16, 24], trafficFirst: 10,
    }),
  },
  {
    id: 'pillar-trap', index: 4, name: 'Underground Pillar Trap', tagline: '2.4 m bay flanked by concrete pillars, 5.5 m aisle, dim lights.',
    vehicle: 'sedan', maneuver: 'bay-reverse', parTime: 60,
    build: (spec) => perpendicularLot(spec, garageOpts({ aisle: 5.5, bayWidth: 2.4, bayDepth: 5.0, pillarSetback: 0.95, luxuryNeighbor: false, emptyBays: [5], trafficInterval: [20, 30], trafficFirst: 12 })),
  },
  {
    id: 'angled-lot', index: 5, name: '45° Angled One-Way Lot', tagline: 'Herringbone stalls — nose in, one-way aisle.',
    vehicle: 'hatchback', maneuver: 'angled-forward', parTime: 30,
    build: angledLot,
  },
  {
    id: 'left-oneway', index: 6, name: 'Left-Side One-Way Parallel', tagline: 'One-way street: park against the LEFT curb (+1.4 m).',
    vehicle: 'suv', maneuver: 'parallel', parTime: 50,
    build: (spec) => streetParallel(spec, {
      clearance: 1.4, side: -1, parkingLane: 2.2, travelLanes: [3.4], farSide: 'parking', luxuryBehind: false, meter: false,
      lighting: 'day', buildings: [12, 9, 14, 10, 12, 11, 13, 9, 10],
      // Livelier: a car every 11–16 s, right behind you in the only lane.
      traffic: [{ dir: 1, interval: [11, 16], first: 9, prefill: [0.72, 0.93] }], cruise: 7.5,
      shops: { near: ['CAFE', 'MARKET', 'BOOKS', 'BAKERY', 'CAFE', 'FLOWERS', 'PIZZA', 'PHARMACY', 'BOOKS'], far: ['BOOKS', 'BAKERY', 'PIZZA', 'MARKET', 'CAFE', 'FLOWERS', 'PHARMACY', 'BAKERY', 'MARKET'] },
    }),
  },
  {
    id: 'dead-end-alley', index: 7, name: 'Dead-End Alley Turnaround', tagline: '3-point turn using the loading dock, then reverse into the end garage.',
    vehicle: 'sedan', maneuver: 'turnaround-reverse', parTime: 75,
    build: deadEndAlley,
  },
  {
    id: 'boss-pickup', index: 8, name: 'BOSS — Pickup Pillar Garage', tagline: 'Full-size pickup, 2.7 m bay between pillars. Good luck.',
    vehicle: 'pickup', maneuver: 'bay-reverse', parTime: 90,
    build: (spec) => perpendicularLot(spec, garageOpts({ aisle: 6.6, bayWidth: 2.7, bayDepth: 6.2, pillarSetback: 1.0, luxuryNeighbor: true, emptyBays: [], trafficInterval: [14, 20], trafficFirst: 9 })),
  },
];

function garageOpts(o: Pick<BayOpts, 'aisle' | 'bayWidth' | 'bayDepth' | 'pillarSetback' | 'luxuryNeighbor' | 'emptyBays' | 'trafficInterval' | 'trafficFirst'>): BayOpts {
  return { ...o, garage: true, pillars: true, lighting: 'garage', ceiling: GARAGE_CEILING };
}

export function getScenario(id: string): ScenarioDef {
  return SCENARIOS.find((s) => s.id === id) ?? SCENARIOS[0];
}

export interface BuiltScenario {
  def: ScenarioDef;
  spec: VehicleSpec;
  layout: ScenarioLayout;
  obstacles: Obstacle[];
  curbs: Curb[];
}

export function buildScenario(def: ScenarioDef, vehicleId?: VehicleId): BuiltScenario {
  paletteIdx = def.index * 3;
  const spec = VEHICLES[vehicleId ?? def.vehicle];
  const layout = def.build(spec);
  if (layout.traffic) layout.traffic = { ...layout.traffic, seed: def.index * 7919 + 13 };
  return { def, spec, layout, obstacles: layout.obstacles.map(obstacleFromDef), curbs: layout.curbs.map(curbFromDef) };
}

const fitCache = new Map<string, boolean>();

/** Whether the car is small enough for this level's space (a pickup is longer than a garage bay). */
export function carFits(def: ScenarioDef, vehicleId: VehicleId): boolean {
  const key = `${def.id}:${vehicleId}`;
  let fits = fitCache.get(key);
  if (fits === undefined) {
    const spec = VEHICLES[vehicleId];
    const t = def.build(spec).target;
    fits = spec.width <= t.width && spec.length <= t.length;
    fitCache.set(key, fits);
  }
  return fits;
}
