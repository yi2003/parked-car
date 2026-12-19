// Main-thread client for the solver worker, with a per (scenario, vehicle) cache.
import type { VehicleId } from '../levels/vehicles';
import type { DemoPlan } from './demoSolver';

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, (p: DemoPlan) => void>();
const cache = new Map<string, Promise<DemoPlan>>();

function getWorker() {
  if (!worker) {
    worker = new Worker(new URL('./solverWorker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<{ reqId: number; plan?: DemoPlan; error?: string }>) => {
      const cb = pending.get(e.data.reqId);
      pending.delete(e.data.reqId);
      cb?.(
        e.data.plan ?? { found: false, frames: [], legs: [], duration: 0, shifts: 0, expansions: 0, ms: 0, reason: e.data.error ?? 'solver error' },
      );
    };
  }
  return worker;
}

export function requestDemo(scenarioId: string, vehicleId: VehicleId): Promise<DemoPlan> {
  const key = `${scenarioId}:${vehicleId}`;
  let p = cache.get(key);
  if (!p) {
    p = new Promise<DemoPlan>((resolve) => {
      const reqId = nextId++;
      pending.set(reqId, resolve);
      getWorker().postMessage({ reqId, scenarioId, vehicleId });
    });
    p.then((plan) => {
      if (!plan.found) cache.delete(key);
    });
    cache.set(key, p);
  }
  return p;
}
