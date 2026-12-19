// Dev helper: write an SVG top-down plot of a scenario (+ demo path) for debugging.
//   npx vite-node scripts/plot-scenario.ts <scenario-id> <out.svg> [nosolve]
import { writeFileSync } from 'node:fs';
import { buildScenario, getScenario } from '../src/levels/scenarios';
import { solveDemo } from '../src/learn/demoSolver';
import { vehicleFootprint } from '../src/physics/collision';

const [id, out, nosolve] = process.argv.slice(2);
const b = buildScenario(getScenario(id));
const L = b.layout;
const B = L.bounds;
const pad = 4;
const S = 22; // px per meter
const W = (B.maxX - B.minX + 2 * pad) * S;
const H = (B.maxZ - B.minZ + 2 * pad) * S;
// Screen: +z up, +x to the LEFT (top-down view with the car's right on screen right).
const sx = (x: number) => (B.maxX + pad - x) * S;
const sy = (z: number) => (B.maxZ + pad - z) * S;
const pts = (poly: { x: number; z: number }[]) => poly.map((p) => `${sx(p.x).toFixed(1)},${sy(p.z).toFixed(1)}`).join(' ');
let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" style="background:#333">`;
svg += `<rect x="${sx(B.maxX)}" y="${sy(B.maxZ)}" width="${(B.maxX - B.minX) * S}" height="${(B.maxZ - B.minZ) * S}" fill="#555"/>`;
for (const c of b.curbs) svg += `<polygon points="${pts(c.poly)}" fill="#8a8a80"/>`;
for (const m of L.markings) svg += `<line x1="${sx(m.a.x)}" y1="${sy(m.a.z)}" x2="${sx(m.b.x)}" y2="${sy(m.b.z)}" stroke="${m.color === 'yellow' ? '#ec0' : '#fff'}" stroke-width="2"/>`;
const t = L.target;
svg += `<circle cx="${sx(t.cx)}" cy="${sy(t.cz)}" r="5" fill="lime"/>`;
for (const o of b.obstacles) svg += `<polygon points="${pts(o.poly)}" fill="${o.kind === 'luxury' ? '#d22' : o.kind === 'pillar' ? '#ec0' : '#469'}" stroke="#000"/>`;
svg += `<polygon points="${pts(vehicleFootprint(b.spec, L.start))}" fill="none" stroke="cyan" stroke-width="2"/>`;
if (!nosolve) {
  const plan = solveDemo(b);
  console.log('found', plan.found, plan.expansions, plan.ms.toFixed(0), plan.reason ?? '');
  for (let i = 0; i < plan.frames.length; i += 45) {
    const f = plan.frames[i];
    svg += `<polygon points="${pts(vehicleFootprint(b.spec, f))}" fill="none" stroke="${f.gear === 'R' ? '#f80' : '#0f8'}" stroke-opacity="0.5"/>`;
  }
  const f = plan.frames[plan.frames.length - 1];
  if (f) svg += `<polygon points="${pts(vehicleFootprint(b.spec, f))}" fill="rgba(0,255,0,.3)" stroke="lime" stroke-width="2"/>`;
}
svg += '</svg>';
writeFileSync(out, svg);
console.log('wrote', out);
