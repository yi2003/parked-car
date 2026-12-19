// Reeds–Shepp shortest-path length (forward + reverse, minimum turning radius).
// Length-only port of the classic formulas (CSC, CCC, CCCC, CCSC, CCSCC with
// time-flip / reflect / backwards symmetries, as in OMPL). Used as the
// non-holonomic heuristic for the Hybrid A* demo solver.

const PI = Math.PI;
const TWO_PI = 2 * PI;
const ZERO = 1e-10;

function mod2pi(x: number) {
  let v = x % TWO_PI;
  if (v < -PI) v += TWO_PI;
  else if (v > PI) v -= TWO_PI;
  return v;
}

type TUV = [number, number, number];

function polar(x: number, y: number): [number, number] {
  return [Math.hypot(x, y), Math.atan2(y, x)];
}

function tauOmega(u: number, v: number, xi: number, eta: number, phi: number): [number, number] {
  const delta = mod2pi(u - v);
  const A = Math.sin(u) - Math.sin(delta);
  const B = Math.cos(u) - Math.cos(delta) - 1;
  const t1 = Math.atan2(eta * A - xi * B, xi * A + eta * B);
  const t2 = 2 * (Math.cos(delta) - Math.cos(v) - Math.cos(u)) + 3;
  const tau = t2 < 0 ? mod2pi(t1 + PI) : mod2pi(t1);
  return [tau, mod2pi(tau - u + v - phi)];
}

function LpSpLp(x: number, y: number, phi: number): TUV | null {
  const [u, t] = polar(x - Math.sin(phi), y - 1 + Math.cos(phi));
  if (t >= -ZERO) {
    const v = mod2pi(phi - t);
    if (v >= -ZERO) return [t, u, v];
  }
  return null;
}

function LpSpRp(x: number, y: number, phi: number): TUV | null {
  const [u1r, t1] = polar(x + Math.sin(phi), y - 1 - Math.cos(phi));
  const u1 = u1r * u1r;
  if (u1 >= 4) {
    const u = Math.sqrt(u1 - 4);
    const theta = Math.atan2(2, u);
    const t = mod2pi(t1 + theta);
    const v = mod2pi(t - phi);
    if (t >= -ZERO && v >= -ZERO) return [t, u, v];
  }
  return null;
}

function LpRmL(x: number, y: number, phi: number): TUV | null {
  const xi = x - Math.sin(phi);
  const eta = y - 1 + Math.cos(phi);
  const [u1, theta] = polar(xi, eta);
  if (u1 <= 4) {
    const u = -2 * Math.asin(0.25 * u1);
    const t = mod2pi(theta + 0.5 * u + PI);
    const v = mod2pi(phi - t + u);
    if (t >= -ZERO && u <= ZERO) return [t, u, v];
  }
  return null;
}

function LpRupLumRm(x: number, y: number, phi: number): TUV | null {
  const xi = x + Math.sin(phi);
  const eta = y - 1 - Math.cos(phi);
  const rho = 0.25 * (2 + Math.hypot(xi, eta));
  if (rho <= 1) {
    const u = Math.acos(rho);
    const [t, v] = tauOmega(u, -u, xi, eta, phi);
    if (t >= -ZERO && v <= ZERO) return [t, u, v];
  }
  return null;
}

function LpRumLumRp(x: number, y: number, phi: number): TUV | null {
  const xi = x + Math.sin(phi);
  const eta = y - 1 - Math.cos(phi);
  const rho = (20 - xi * xi - eta * eta) / 16;
  if (rho >= 0 && rho <= 1) {
    const u = -Math.acos(rho);
    if (u >= -0.5 * PI) {
      const [t, v] = tauOmega(u, u, xi, eta, phi);
      if (t >= -ZERO && v >= -ZERO) return [t, u, v];
    }
  }
  return null;
}

function LpRmSmLm(x: number, y: number, phi: number): TUV | null {
  const xi = x - Math.sin(phi);
  const eta = y - 1 + Math.cos(phi);
  const [rho, theta] = polar(xi, eta);
  if (rho >= 2) {
    const r = Math.sqrt(rho * rho - 4);
    const u = 2 - r;
    const t = mod2pi(theta + Math.atan2(r, -2));
    const v = mod2pi(phi - 0.5 * PI - t);
    if (t >= -ZERO && u <= ZERO && v <= ZERO) return [t, u, v];
  }
  return null;
}

function LpRmSmRm(x: number, y: number, phi: number): TUV | null {
  const xi = x + Math.sin(phi);
  const eta = y - 1 - Math.cos(phi);
  const [rho, theta] = polar(-eta, xi);
  if (rho >= 2) {
    const t = theta;
    const u = 2 - rho;
    const v = mod2pi(t + 0.5 * PI - phi);
    if (t >= -ZERO && u <= ZERO && v <= ZERO) return [t, u, v];
  }
  return null;
}

function LpRmSLmRp(x: number, y: number, phi: number): TUV | null {
  const xi = x + Math.sin(phi);
  const eta = y - 1 - Math.cos(phi);
  const [rho] = polar(xi, eta);
  if (rho >= 2) {
    const u = 4 - Math.sqrt(rho * rho - 4);
    if (u <= ZERO) {
      const t = mod2pi(Math.atan2((4 - u) * xi - 2 * eta, -2 * xi + (u - 4) * eta));
      const v = mod2pi(t - phi);
      if (t >= -ZERO && v >= -ZERO) return [t, u, v];
    }
  }
  return null;
}

type Formula = (x: number, y: number, phi: number) => TUV | null;

/** Try a formula with time-flip/reflect symmetries; `extra` and `uMul` shape the length. */
function family(best: number, f: Formula, x: number, y: number, phi: number, uMul: number, extra: number): number {
  const variants: [number, number, number][] = [
    [x, y, phi],
    [-x, y, -phi],
    [x, -y, -phi],
    [-x, -y, phi],
  ];
  for (const [a, b, c] of variants) {
    const r = f(a, b, c);
    if (r) {
      const L = Math.abs(r[0]) + uMul * Math.abs(r[1]) + Math.abs(r[2]) + extra;
      if (L < best) best = L;
    }
  }
  return best;
}

/** Shortest Reeds–Shepp length in units of the turning radius. */
export function reedsSheppNormalized(x: number, y: number, phi: number): number {
  let L = Infinity;
  // CSC
  L = family(L, LpSpLp, x, y, phi, 1, 0);
  L = family(L, LpSpRp, x, y, phi, 1, 0);
  // CCC (forward and backwards)
  L = family(L, LpRmL, x, y, phi, 1, 0);
  const xb = x * Math.cos(phi) + y * Math.sin(phi);
  const yb = x * Math.sin(phi) - y * Math.cos(phi);
  L = family(L, LpRmL, xb, yb, phi, 1, 0);
  // CCCC
  L = family(L, LpRupLumRm, x, y, phi, 2, 0);
  L = family(L, LpRumLumRp, x, y, phi, 2, 0);
  // CCSC (forward and backwards)
  L = family(L, LpRmSmLm, x, y, phi, 1, PI / 2);
  L = family(L, LpRmSmRm, x, y, phi, 1, PI / 2);
  L = family(L, LpRmSmLm, xb, yb, phi, 1, PI / 2);
  L = family(L, LpRmSmRm, xb, yb, phi, 1, PI / 2);
  // CCSCC
  L = family(L, LpRmSLmRp, x, y, phi, 1, PI);
  return L;
}

/**
 * Reeds–Shepp length (meters) from pose a to pose b. Poses use the simulator's
 * planar convention (forward = (sin h, cos h), positive heading = left turn).
 */
export function reedsSheppLength(
  a: { x: number; z: number; heading: number },
  b: { x: number; z: number; heading: number },
  radius: number,
): number {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const s = Math.sin(a.heading);
  const c = Math.cos(a.heading);
  const fwd = dx * s + dz * c; // along a's heading
  const left = dx * c - dz * s; // toward a's left (+x local)
  const phi = mod2pi(b.heading - a.heading);
  return reedsSheppNormalized(fwd / radius, left / radius, phi) * radius;
}
