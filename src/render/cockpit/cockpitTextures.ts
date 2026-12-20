// Small procedural DataTextures for the cockpit materials (no image files, no
// DOM needed): soft-touch / leather grain, fabric weave, brushed-metal streaks,
// a stitched seam, speaker perforation and the windshield's ceramic frit.

import * as THREE from 'three';

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Tileable value noise in [0, 1] (`cells` lattice cells across the tile). */
function valueNoise(n: number, cells: number, seed: number): Float32Array {
  const r = rng(seed);
  const lat = Array.from({ length: cells * cells }, r);
  const out = new Float32Array(n * n);
  const s = (t: number) => t * t * (3 - 2 * t);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const fx = (x / n) * cells;
      const fy = (y / n) * cells;
      const x0 = Math.floor(fx);
      const y0 = Math.floor(fy);
      const tx = s(fx - x0);
      const ty = s(fy - y0);
      const L = (i: number, j: number) => lat[(((j % cells) + cells) % cells) * cells + (((i % cells) + cells) % cells)];
      const a = L(x0, y0) + (L(x0 + 1, y0) - L(x0, y0)) * tx;
      const b = L(x0, y0 + 1) + (L(x0 + 1, y0 + 1) - L(x0, y0 + 1)) * tx;
      out[y * n + x] = a + (b - a) * ty;
    }
  return out;
}

function gray(n: number, m: number, f: (x: number, y: number) => number, repeat: boolean, srgb = false): THREE.DataTexture {
  const data = new Uint8Array(n * m * 4);
  for (let y = 0; y < m; y++)
    for (let x = 0; x < n; x++) {
      const v = Math.max(0, Math.min(255, Math.round(f(x, y) * 255)));
      const i = (y * n + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = v;
      data[i + 3] = 255;
    }
  return finish(new THREE.DataTexture(data, n, m), repeat, srgb);
}

function finish(t: THREE.DataTexture, repeat: boolean, srgb: boolean) {
  t.wrapS = t.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.needsUpdate = true;
  return t;
}

/** Fine pebbled grain (soft-touch plastic / leather), used as bump and roughness variation. */
export function grainTexture(seed = 7): THREE.DataTexture {
  const n = 128;
  const a = valueNoise(n, 32, seed);
  const b = valueNoise(n, 64, seed + 1);
  return gray(n, n, (x, y) => 0.5 + (a[y * n + x] - 0.5) * 0.7 + (b[y * n + x] - 0.5) * 0.5, true);
}

/** Leather: cellular-looking grain with darker creases. */
export function leatherTexture(seed = 11): THREE.DataTexture {
  const n = 128;
  const a = valueNoise(n, 24, seed);
  const b = valueNoise(n, 48, seed + 3);
  return gray(n, n, (x, y) => {
    const v = a[y * n + x] * 0.6 + b[y * n + x] * 0.4;
    return 0.35 + 0.65 * Math.pow(1 - Math.abs(v - 0.5) * 2, 0.6);
  }, true);
}

/** Fabric weave (pillars, headliner, visors, seats). */
export function weaveTexture(seed = 5): THREE.DataTexture {
  const n = 64;
  const noise = valueNoise(n, 16, seed);
  return gray(n, n, (x, y) => {
    const warp = (Math.floor(x / 2) + Math.floor(y / 4)) % 2 === 0 ? 0.62 : 0.42;
    const weft = (Math.floor(y / 2) + Math.floor(x / 4)) % 2 === 0 ? 0.6 : 0.44;
    return (warp + weft) / 2 + (noise[y * n + x] - 0.5) * 0.25;
  }, true);
}

/** Brushed metal: long horizontal streaks (roughness map). */
export function brushedTexture(seed = 3): THREE.DataTexture {
  const w = 256;
  const h = 32;
  const r = rng(seed);
  const rows = Array.from({ length: h }, () => r());
  const fine = valueNoise(w, 64, seed + 9);
  return gray(w, h, (x, y) => 0.55 + (rows[y] - 0.5) * 0.5 + (fine[(y % w) * w + x] - 0.5) * 0.15, true);
}

/** Stitched seam: short light dashes on transparent (u along the seam). */
export function stitchTexture(): THREE.DataTexture {
  const w = 32;
  const h = 8;
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const on = x % 16 >= 3 && x % 16 < 12 && y >= 2 && y < 6;
      const v = on ? 200 - Math.abs(y - 3.5) * 25 : 0;
      data[i] = data[i + 1] = data[i + 2] = v;
      data[i + 3] = on ? 255 : 0;
    }
  return finish(new THREE.DataTexture(data, w, h), true, true);
}

/** Perforated grille: dark dots on mid gray (speaker covers). */
export function perforatedTexture(): THREE.DataTexture {
  const n = 32;
  return gray(n, n, (x, y) => {
    const dx = (x % 8) - 3.5;
    const dy = (y % 8) - 3.5;
    return dx * dx + dy * dy < 5 ? 0.08 : 0.55;
  }, true, true);
}

/** Windshield frit: solid black at the edge (v = 0) fading out in shrinking dots. */
export function fritTexture(): THREE.DataTexture {
  const w = 64;
  const h = 32;
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const t = y / (h - 1);
      let a = 0;
      if (t < 0.45) a = 255;
      else {
        const r = (1 - (t - 0.45) / 0.55) * 3.2;
        const dx = (x % 8) - 3.5;
        const dy = (y % 8) - 3.5;
        a = dx * dx + dy * dy < r * r ? 255 : 0;
      }
      data[i] = data[i + 1] = data[i + 2] = 8;
      data[i + 3] = a;
    }
  return finish(new THREE.DataTexture(data, w, h), true, true);
}
