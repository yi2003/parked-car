// Lived-in scenery for the street and lot levels, generated from each
// layout's metric geometry: storefront awnings and signs, café seating with
// umbrellas, planters, benches, bins, hydrants, mailboxes and corner bollards
// on the sidewalks; light poles, cart corrals and planters on lot islands; a
// store entrance canopy on an apron; crosswalks, curb paint, manholes, lane
// arrows and fallen leaves on the ground. Everything 3D stands on a sidewalk,
// island or apron (never on a lane or a bay). Props the car body could swing
// over near a curb (hydrants, bins, mailboxes, bollards) are also obstacles,
// kept away from the target space. Deterministic per level.

import type { CurbDef, Decor, ObstacleDef, PropKind, SignText } from './scenarios';

export interface Dressing {
  decor: Decor[];
  obstacles: ObstacleDef[];
  curbs: CurbDef[];
}

type Span = [number, number];

const PROP_COST = { hydrant: 450, bin: 120, mailbox: 300, bollard: 350 } as const;

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Occupied z intervals along one band of a sidewalk or island. */
class Band {
  spans: Span[] = [];
  add(a: number, b: number) {
    this.spans.push([Math.min(a, b), Math.max(a, b)]);
  }
  free(a: number, b: number) {
    return this.spans.every(([s0, s1]) => b <= s0 || a >= s1);
  }
  /** Longest free sub-interval of [a, b]. */
  longestFree(a: number, b: number): Span | null {
    const cuts = this.spans.filter(([s0, s1]) => s1 > a && s0 < b).sort((p, q) => p[0] - q[0]);
    let best: Span | null = null;
    let cur = a;
    for (const [s0, s1] of [...cuts, [b, b] as Span]) {
      if (s0 > cur && (!best || s0 - cur > best[1] - best[0])) best = [cur, Math.min(s0, b)];
      cur = Math.max(cur, s1);
    }
    return best;
  }
}

class Builder {
  decor: Decor[] = [];
  obstacles: ObstacleDef[] = [];
  curbs: CurbDef[] = [];
  private n = 0;

  prop(kind: PropKind, x: number, z: number, heading: number, variant = 0) {
    this.decor.push({ type: 'prop', kind, x, z, heading, variant });
  }

  /** A curbside prop that is also something the car body can hit. */
  solid(kind: 'hydrant' | 'bin' | 'mailbox' | 'bollard', x: number, z: number, heading: number, variant = 0) {
    this.prop(kind, x, z, heading, variant);
    const id = `${kind}${this.n++}`;
    const label = { hydrant: 'Fire hydrant', bin: 'Trash bin', mailbox: 'Mailbox', bollard: 'Safety bollard' }[kind];
    const height = { hydrant: 0.75, bin: 1.0, mailbox: 1.15, bollard: 0.95 }[kind];
    const shape: ObstacleDef['shape'] =
      kind === 'mailbox' ? { type: 'box', cx: x, cz: z, heading, w: 0.5, l: 0.45 } : { type: 'circle', cx: x, cz: z, r: { hydrant: 0.17, bin: 0.28, bollard: 0.12 }[kind] };
    this.obstacles.push({ id, kind: kind === 'bin' ? 'bin' : 'bollard', label, cost: PROP_COST[kind], height, shape, decor: true });
  }
}

// ---------------------------------------------------------------------------
// Streets
// ---------------------------------------------------------------------------

export interface StreetSideSpec {
  /** Curb face x; the sidewalk extends from here away from the road. */
  curbX: number;
  /** Direction (in x) from the road into the sidewalk. */
  out: 1 | -1;
  width: number;
  z0: number;
  z1: number;
  /** Storefront spans (building fronts along this sidewalk). */
  shops: Span[];
  trees: number[];
  lamps: number[];
  /** Other things already standing near the curb (meters, bollards). */
  posts: number[];
  /** No curbside obstacles in this z range (the target space and its approach). */
  keepClear: Span;
  /** A gap in the parked row: hydrant and red curb. */
  driveway?: number;
  /** Shop names for this side, in order. */
  names: (SignText | null)[];
}

const SHOP_STYLE: Partial<Record<SignText, 'cafe' | 'awning'>> = { CAFE: 'cafe', PIZZA: 'cafe' };

/** Dress one sidewalk. `seed` varies colors, seating and people. */
function dressSidewalk(b: Builder, s: StreetSideSpec, seed: number) {
  const r = rng(seed);
  const X = (d: number) => s.curbX + s.out * d; // d meters from the curb face
  const toRoad = s.out === -1 ? Math.PI / 2 : -Math.PI / 2;
  const wall = s.width + 0.1; // storefront glass, just behind the sidewalk edge
  // Bands: curbside (0–1 m), middle (1.2–2.6 m), facade (2.6 m – wall).
  const curb = new Band();
  const mid = new Band();
  const high = new Band(); // canopies above 2 m: awnings, umbrellas, tree crowns
  for (const t of s.trees) {
    mid.add(t - 1.1, t + 1.1);
    high.add(t - 2.3, t + 2.3);
  }
  for (const l of s.lamps) {
    curb.add(l - 1.2, l + 1.2);
    mid.add(l - 0.4, l + 0.4);
  }
  for (const p of s.posts) curb.add(p - 1, p + 1);
  const facade = new Band();

  s.shops.forEach(([a, z1], i) => {
    const name = s.names[i % s.names.length];
    if (!name) return;
    const style = SHOP_STYLE[name] ?? 'awning';
    const center = (a + z1) / 2;
    if (style === 'awning') {
      const span = high.longestFree(a + 0.8, z1 - 0.8);
      if (span && span[1] - span[0] >= 3) {
        const w = Math.min(7, span[1] - span[0]);
        const zc = (span[0] + span[1]) / 2;
        b.decor.push({ type: 'awning', x: X(wall), z: zc, heading: toRoad, width: w, depth: 1.3, variant: i % 3 });
        b.decor.push({ type: 'sign', x: X(wall - 0.02), z: zc, heading: toRoad, y: 3.62, width: Math.min(3.4, w - 0.6), height: 0.5, text: name });
        high.add(zc - w / 2, zc + w / 2);
        // Under the awning: bistro tables (bakery), produce/flower crates (market, florist), a planter pair otherwise.
        if (name === 'BAKERY') {
          for (const dz of [-1.1, 1.1]) {
            const z = zc + dz;
            b.prop('table', X(2.95), z, 0, 1);
            b.prop('chair', X(2.95), z - 0.55, 0);
            b.prop('chair', X(2.95), z + 0.55, Math.PI);
            if (r() < 0.6) b.prop('personSeated', X(2.95), z - 0.55, 0, Math.floor(r() * 8));
            facade.add(z - 0.9, z + 0.9);
          }
        } else if (name === 'MARKET' || name === 'FLOWERS') {
          for (let k = -1; k <= 1; k++) {
            b.prop('crate', X(wall - 0.45), zc + k * 0.95, toRoad, name === 'MARKET' ? k + 1 : 3 + k + 1);
          }
          facade.add(zc - 1.5, zc + 1.5);
          if (r() < 0.7) b.prop('person', X(2.35), zc + 0.4, toRoad + Math.PI, Math.floor(r() * 8));
        } else {
          for (const dz of [-1.4, 1.4]) b.prop('planter', X(wall - 0.45), zc + dz, toRoad, 1);
          facade.add(zc - 1.8, zc + 1.8);
        }
      } else {
        b.decor.push({ type: 'sign', x: X(wall - 0.02), z: center, heading: toRoad, y: 3.62, width: Math.min(3.2, z1 - a - 1), height: 0.5, text: name });
      }
    } else {
      // Café: umbrella tables in the middle band, out in the sun.
      b.decor.push({ type: 'sign', x: X(wall - 0.02), z: center, heading: toRoad, y: 3.62, width: Math.min(3.2, z1 - a - 1), height: 0.5, text: name });
      let placed = 0;
      for (let z = a + 1.4; z <= z1 - 1.4 && placed < 3; z += 0.4) {
        if (!high.free(z - 1.25, z + 1.25) || !mid.free(z - 0.9, z + 0.9)) continue;
        b.prop('table', X(2.15), z, 0, 0);
        b.prop('umbrella', X(2.15), z, 0, (i + placed) % 3);
        b.prop('chair', X(2.15), z - 0.6, 0);
        b.prop('chair', X(2.15), z + 0.6, Math.PI);
        if (r() < 0.75) b.prop('personSeated', X(2.15), z - 0.6, 0, Math.floor(r() * 8));
        if (r() < 0.45) b.prop('personSeated', X(2.15), z + 0.6, Math.PI, Math.floor(r() * 8));
        high.add(z - 1.25, z + 1.25);
        mid.add(z - 1, z + 1);
        placed++;
        z += 2.2;
      }
    }
  });

  // Planters between storefronts, against the facade.
  for (const [a] of s.shops.slice(1)) {
    if (facade.free(a - 0.7, a + 0.7) && mid.free(a - 0.5, a + 0.5)) {
      b.prop('planter', X(wall - 0.45), a, toRoad, 0);
      facade.add(a - 0.7, a + 0.7);
    }
  }
  // People window-shopping near the storefronts.
  for (const [a, z1] of s.shops) {
    if (r() < 0.5) continue;
    const z = a + 1 + r() * (z1 - a - 2);
    if (facade.free(z - 0.4, z + 0.4)) {
      b.prop('person', X(2.75 + r() * 0.3), z, toRoad + Math.PI + (r() - 0.5) * 0.8, Math.floor(r() * 8));
      facade.add(z - 0.4, z + 0.4);
    }
  }
  // Benches facing the street.
  let benches = 0;
  for (let z = s.z0 + 6; z < s.z1 - 6 && benches < 2; z += 1) {
    if (!mid.free(z - 1.2, z + 1.2) || !high.free(z - 0.6, z + 0.6)) continue;
    b.prop('bench', X(1.65), z, toRoad);
    mid.add(z - 1.2, z + 1.2);
    benches++;
    z += 14;
  }

  // Curbside: bins next to lamps, a hydrant with red curb, a mailbox, corner bollards.
  const clear = (z: number, half: number) => (z + half <= s.keepClear[0] || z - half >= s.keepClear[1]) && curb.free(z - half, z + half);
  for (const l of s.lamps) {
    for (const z of [l - 1.7, l + 1.7]) {
      if (!clear(z, 0.4)) continue;
      b.solid('bin', X(0.55), z, toRoad, Math.floor(r() * 2));
      curb.add(z - 0.4, z + 0.4);
      break;
    }
  }
  const hz = s.driveway ?? null;
  if (hz !== null && clear(hz, 0.4)) {
    b.solid('hydrant', X(0.45), hz, toRoad);
    curb.add(hz - 0.5, hz + 0.5);
    b.decor.push({ type: 'curbPaint', x: s.curbX, z: hz, heading: toRoad, length: 4.5, color: 'red' });
  }
  for (let z = s.z0 + 10; z < s.z1 - 10; z += 0.5) {
    if (!clear(z, 0.5) || !mid.free(z - 0.4, z + 0.4)) continue;
    b.solid('mailbox', X(0.62), z, toRoad);
    curb.add(z - 0.5, z + 0.5);
    break;
  }
  for (const end of [s.z0, s.z1]) {
    const dir = end === s.z0 ? 1 : -1;
    for (let k = 0; k < 3; k++) {
      const z = end + dir * (0.45 + k * 1.15);
      if (clear(z, 0.15)) b.solid('bollard', X(0.38), z, toRoad);
    }
    const zc = end + dir * 2.2;
    b.decor.push({ type: 'curbPaint', x: s.curbX, z: zc, heading: toRoad, length: 4.4, color: 'yellow' });
  }
  // Leaves under the trees and blown into the gutter.
  for (const t of s.trees) {
    b.decor.push({ type: 'leaves', x: X(2.2), z: t, r: 1.5, seed: Math.floor(r() * 1e6) });
    b.decor.push({ type: 'leaves', x: X(-0.25), z: t + 1.5, r: 0.5, seed: Math.floor(r() * 1e6) });
  }
}

export interface StreetDressSpec {
  near: StreetSideSpec;
  far: StreetSideSpec;
  /** Road between the curbs (for crosswalks and manholes). */
  roadX0: number;
  roadX1: number;
  /** Travel lanes: center x and direction. */
  lanes: { x: number; dir: 1 | -1 }[];
  /** Crosswalks just beyond the sidewalk ends. */
  crossZ: number[];
  keepClear: Span;
  seed: number;
}

export function dressStreet(o: StreetDressSpec): Dressing {
  const b = new Builder();
  dressSidewalk(b, o.near, o.seed);
  dressSidewalk(b, o.far, o.seed + 101);
  const roadW = o.roadX1 - o.roadX0;
  for (const z of o.crossZ) b.decor.push({ type: 'crosswalk', x: (o.roadX0 + o.roadX1) / 2, z, heading: 0, width: roadW - 0.3, length: 3 });
  // Manholes and lane arrows in the travel lanes, clear of the target.
  o.lanes.forEach((l, i) => {
    for (const z of [-27 + i * 9, 21 - i * 7]) if (z < o.keepClear[0] - 3 || z > o.keepClear[1] + 3) b.decor.push({ type: 'manhole', x: l.x + (i % 2 ? 0.4 : -0.3), z });
    for (const z of [-36, 36]) b.decor.push({ type: 'arrow', x: l.x, z: z * l.dir, heading: l.dir === 1 ? 0 : Math.PI });
  });
  return b;
}

// ---------------------------------------------------------------------------
// Lots
// ---------------------------------------------------------------------------

export interface IslandSpec {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
  trees: number[];
  lamps: number[];
  /** Add light poles (islands without the old lamp posts). */
  poles: boolean;
}

export interface LotDressSpec {
  islands: IslandSpec[];
  /** Store facade (z) and width; the apron and entrance canopy go in front of it, facing -z. */
  store: { faceZ: number; x0: number; x1: number; name: SignText };
  seed: number;
}

export function dressLot(o: LotDressSpec): Dressing {
  const b = new Builder();
  const r = rng(o.seed);
  for (const isl of o.islands) {
    const x = (isl.x0 + isl.x1) / 2;
    const band = new Band();
    for (const t of isl.trees) band.add(t - 1.8, t + 1.8);
    for (const l of isl.lamps) band.add(l - 0.8, l + 0.8);
    // Round concrete planters capping the island ends.
    for (const z of [isl.z0 + 0.75, isl.z1 - 0.75]) if (band.free(z - 0.6, z + 0.6)) {
      b.prop('planterRound', x, z, 0, 0);
      band.add(z - 0.6, z + 0.6);
    }
    if (isl.poles) {
      for (const target of [isl.z0 + (isl.z1 - isl.z0) * 0.3, isl.z0 + (isl.z1 - isl.z0) * 0.7]) {
        let best: number | null = null;
        for (let z = target - 6; z <= target + 6; z += 0.5) if (band.free(z - 0.5, z + 0.5) && (best === null || Math.abs(z - target) < Math.abs(best - target))) best = z;
        if (best === null) continue;
        b.prop('lightPole', x, best, 0);
        band.add(best - 0.5, best + 0.5);
      }
    }
    // One cart corral per island (long axis along the island).
    const span = band.longestFree(isl.z0 + 2, isl.z1 - 2);
    if (span && span[1] - span[0] >= 3.8) {
      const z = span[0] + (span[1] - span[0]) * (0.3 + r() * 0.4);
      b.prop('cartCorral', x, z, 0);
      for (let k = 0; k < 3; k++) b.prop('cart', x, z - 0.9 + k * 0.5, Math.PI, 0);
      band.add(z - 2, z + 2);
    }
  }

  // Store apron with the entrance canopy, bollards, carts, planters, benches and shoppers.
  const { faceZ, x0, x1, name } = o.store;
  const zA = faceZ - 3.5;
  b.curbs.push({ id: 'apron', poly: [{ x: x0, z: zA }, { x: x1, z: zA }, { x: x1, z: faceZ }, { x: x0, z: faceZ }], height: 0.15, surface: 'sidewalk' });
  b.decor.push({ type: 'storeCanopy', x: 0, z: faceZ, heading: Math.PI, width: 12, depth: 3, text: name });
  for (let x = -8; x <= 8; x += 2) if (Math.abs(x) > 1.5) b.solid('bollard', x, zA + 0.35, Math.PI);
  b.prop('cartCorral', 10, zA + 1.4, Math.PI / 2);
  for (let k = 0; k < 4; k++) b.prop('cart', 9.2 + k * 0.45, zA + 1.4, -Math.PI / 2, 0);
  for (const x of [-11, 13.5]) b.prop('planterRound', x, zA + 1.6, 0, 1);
  for (const x of [-14.5, 16.5]) b.prop('bench', x, faceZ - 0.7, Math.PI);
  b.prop('person', -2.6, faceZ - 1.8, Math.PI + 0.3, Math.floor(r() * 8));
  b.prop('person', 3.1, faceZ - 2.3, 0.4, Math.floor(r() * 8));
  b.prop('cart', 3.1, faceZ - 2.6, Math.PI + 0.4, 0);
  b.prop('personSeated', -14.5, faceZ - 0.75, Math.PI, Math.floor(r() * 8));
  return b;
}
