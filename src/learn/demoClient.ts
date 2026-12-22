// Main-thread client for the solver worker, with a per (scenario, vehicle) cache.
import type { VehicleId } from '../levels/vehicles';
import type { DemoPlan } from './demoSolver';

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, (p: DemoPlan) => void>();
const cache = new Map<string, Promise<DemoPlan>>();
/** No answer for this long: the worker is taken for dead (its own searches give up well before). */
const WATCHDOG_MS = 90000;
let watchdog: ReturnType<typeof setTimeout> | undefined;

const failure = (reason: string): DemoPlan => ({ found: false, frames: [], legs: [], duration: 0, shifts: 0, expansions: 0, ms: 0, reason });

function armWatchdog() {
  clearTimeout(watchdog);
  if (pending.size) watchdog = setTimeout(() => workerDied('the solver stopped responding'), WATCHDOG_MS);
}

/** Fail everything in flight and drop the worker; the next request starts a new one. */
function workerDied(reason: string) {
  worker?.terminate();
  worker = null;
  const waiting = [...pending.values()];
  pending.clear();
  clearTimeout(watchdog);
  for (const cb of waiting) cb(failure(reason));
}

function getWorker() {
  if (!worker) {
    worker = new Worker(new URL('./solverWorker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<{ reqId: number; plan?: DemoPlan; error?: string }>) => {
      const cb = pending.get(e.data.reqId);
      pending.delete(e.data.reqId);
      armWatchdog();
      cb?.(e.data.plan ?? failure(e.data.error ?? 'solver error'));
    };
    worker.onerror = () => workerDied('the solver could not run');
    worker.onmessageerror = () => workerDied('the solver sent an unreadable answer');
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
      armWatchdog();
    });
    p.then((plan) => {
      if (!plan.found) cache.delete(key);
    });
    cache.set(key, p);
  }
  return p;
}
