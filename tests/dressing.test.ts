import { describe, expect, it } from 'vitest';
import { SCENARIOS, buildScenario, type Decor, type PropKind } from '../src/levels/scenarios';
import { LanePath } from '../src/game/traffic';
import { orientedRect, satCollide, type Polygon, type Vec2 } from '../src/physics/collision';

/** Plan-view footprint (width across, depth along the facing direction) of every 3D prop. */
const SIZE: Record<PropKind, [number, number]> = {
  table: [0.72, 0.72], chair: [0.45, 0.45], umbrella: [2.3, 2.3], planter: [1.1, 0.44], planterRound: [1.16, 1.16],
  bin: [0.58, 0.58], hydrant: [0.34, 0.34], mailbox: [0.5, 0.45], bollard: [0.24, 0.24], bench: [1.6, 0.5],
  person: [0.5, 0.3], personSeated: [0.45, 0.8], crate: [0.82, 0.55], cartCorral: [1.3, 3.5], cart: [0.55, 1.1], lightPole: [0.5, 2.5],
};

function inside(p: Vec2, poly: Polygon) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.z > p.z !== b.z > p.z && p.x < ((b.x - a.x) * (p.z - a.z)) / (b.z - a.z) + a.x) c = !c;
  }
  return c;
}

/** Footprint polygon of a 3D decor item, or null for flat ground markings. */
function footprint(d: Decor): Polygon | null {
  const along = (h: number, dist: number) => ({ x: Math.sin(h) * dist, z: Math.cos(h) * dist });
  switch (d.type) {
    case 'prop': {
      const [w, l] = SIZE[d.kind];
      return orientedRect(d.x, d.z, d.heading, w - 0.04, l - 0.04);
    }
    case 'awning': {
      // From 0.15 m off the storefront out to the valance.
      const o = along(d.heading, 0.15 + (d.depth - 0.15) / 2);
      return orientedRect(d.x + o.x, d.z + o.z, d.heading, d.width, d.depth - 0.15);
    }
    case 'storeCanopy': {
      const o = along(d.heading, d.depth / 2 + 0.1);
      return orientedRect(d.x + o.x, d.z + o.z, d.heading, d.width, d.depth - 0.2);
    }
    default:
      return null;
  }
}

describe('street and lot props', () => {
  for (const def of SCENARIOS) {
    it(`${def.index}. ${def.name}: every prop stands on a sidewalk / island / apron, clear of lanes, bays and obstacles`, () => {
      const b = buildScenario(def);
      const L = b.layout;
      const curbs = L.curbs.map((c) => c.poly);
      const t = L.target;
      const target = orientedRect(t.cx, t.cz, t.heading, t.width + 0.4, t.length + 0.4);
      const lanes = (L.traffic?.lanes ?? []).map((l) => new LanePath(l));
      const solids = b.obstacles.filter((o) => !L.obstacles.find((d) => d.id === o.id)?.decor);
      let count = 0;
      for (const d of L.decor) {
        const fp = footprint(d);
        if (!fp) continue;
        count++;
        const at = fp.reduce((a, p) => ({ x: a.x + p.x / fp.length, z: a.z + p.z / fp.length }), { x: 0, z: 0 });
        const label = `${d.type}${d.type === 'prop' ? ':' + d.kind : ''} at (${at.x.toFixed(1)}, ${at.z.toFixed(1)})`;
        // On a raised curb surface: every corner and the center.
        const c = { x: fp.reduce((a, p) => a + p.x, 0) / fp.length, z: fp.reduce((a, p) => a + p.z, 0) / fp.length };
        for (const p of [...fp, c]) expect(curbs.some((poly) => inside(p, poly)), `${label} off the sidewalk at (${p.x.toFixed(2)}, ${p.z.toFixed(2)})`).toBe(true);
        expect(satCollide(fp, target), `${label} in the target space`).toBeNull();
        for (const lane of lanes)
          for (let s = 0; s < lane.length; s += 2) expect(satCollide(fp, lane.box(s)), `${label} on traffic lane ${lane.def.id}`).toBeNull();
        // Furniture never overlaps parked cars, lamps, meters or the curbside props that are obstacles.
        if (d.type === 'prop' && !['hydrant', 'bin', 'mailbox', 'bollard'].includes(d.kind))
          for (const o of b.obstacles) expect(satCollide(fp, o.poly), `${label} overlaps ${o.label}`).toBeNull();
        else for (const o of solids) expect(satCollide(fp, o.poly), `${label} overlaps ${o.label}`).toBeNull();
      }
      if (def.maneuver === 'parallel') expect(count, 'a lived-in street').toBeGreaterThan(100);
      if ((def.maneuver === 'bay-reverse' || def.maneuver === 'angled-forward') && !L.ceiling) expect(count, 'a lived-in lot').toBeGreaterThan(30);
    });
  }

  it('street levels have the café street set: awnings, signs, café umbrellas, planters, lamps, bins, hydrant, bollards, people', () => {
    for (const id of ['suburban-parallel', 'downtown-tight', 'left-oneway']) {
      const L = buildScenario(SCENARIOS.find((s) => s.id === id)!).layout;
      const kinds = new Set<string>(L.decor.map((d) => (d.type === 'prop' ? d.kind : d.type)));
      for (const k of ['awning', 'sign', 'umbrella', 'table', 'chair', 'planter', 'lamp', 'bin', 'hydrant', 'mailbox', 'bollard', 'bench', 'person', 'personSeated', 'crosswalk', 'curbPaint', 'manhole', 'leaves', 'arrow'])
        expect(kinds.has(k), `${id} has ${k}`).toBe(true);
      const signs = new Set(L.decor.flatMap((d) => (d.type === 'sign' ? [d.text] : [])));
      for (const s of ['CAFE', 'BAKERY', 'BOOKS', 'MARKET']) expect(signs.has(s as never), `${id} sign ${s}`).toBe(true);
    }
  });

  it('lot levels have cart corrals, light poles, planters, wheel stops and a store entrance canopy', () => {
    for (const id of ['mall-bay', 'angled-lot']) {
      const L = buildScenario(SCENARIOS.find((s) => s.id === id)!).layout;
      const kinds = new Set<string>(L.decor.map((d) => (d.type === 'prop' ? d.kind : d.type)));
      for (const k of ['cartCorral', 'cart', 'lightPole', 'planterRound', 'wheelStop', 'storeCanopy', 'arrow', 'person']) expect(kinds.has(k), `${id} has ${k}`).toBe(true);
    }
  });
});
