// Web Worker: runs the Hybrid A* demo solver off the main thread.
import { buildScenario, getScenario } from '../levels/scenarios';
import type { VehicleId } from '../levels/vehicles';
import { solveDemoAnyFit } from './demoSolver';

export interface SolveRequest {
  reqId: number;
  scenarioId: string;
  vehicleId: VehicleId;
}

self.onmessage = (e: MessageEvent<SolveRequest>) => {
  const { reqId, scenarioId, vehicleId } = e.data;
  try {
    const built = buildScenario(getScenario(scenarioId), vehicleId);
    const plan = solveDemoAnyFit(built);
    (self as unknown as Worker).postMessage({ reqId, plan });
  } catch (err) {
    (self as unknown as Worker).postMessage({ reqId, error: String(err) });
  }
};
