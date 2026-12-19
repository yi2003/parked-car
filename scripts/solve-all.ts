// Dev helper: solve every scenario with its default vehicle and verify the
// playback timeline against the exact SAT collision module.
//   npx vite-node scripts/solve-all.ts [scenario-id]
import { SCENARIOS, buildScenario } from '../src/levels/scenarios';
import { solveDemo } from '../src/learn/demoSolver';
import { checkVehicle } from '../src/physics/collision';
import { roadWheelAngle } from '../src/physics/ackermann';

const only = process.argv[2];
for (const def of SCENARIOS) {
  if (only && def.id !== only) continue;
  const b = buildScenario(def);
  const plan = solveDemo(b);
  let contacts = 0;
  let minGap = '';
  for (const f of plan.frames) {
    const c = checkVehicle(b, b.spec, f, roadWheelAngle(b.spec, f.steerWheel));
    if (c.hard.length || c.curb.length) contacts++;
  }
  void minGap;
  console.log(
    `${def.index}. ${def.id.padEnd(20)} found=${plan.found} exp=${plan.expansions} ms=${plan.ms.toFixed(0)} ` +
      `dur=${plan.duration.toFixed(1)}s shifts=${plan.shifts} contacts=${contacts} ${plan.reason ?? ''}`,
  );
  if (plan.found) for (const l of plan.legs) console.log(`     ${l.t0.toFixed(1)}-${l.t1.toFixed(1)} ${l.gear} ${l.label}`);
}
