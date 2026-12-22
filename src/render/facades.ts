// Building fronts and foliage, painted once per look as a full material set:
// color, relief (normal map), gloss (roughness + metalness, so window panes
// mirror the sky while walls stay matte) and the lit windows (emissive).

import * as THREE from 'three';

type G = CanvasRenderingContext2D;
/** What a pass paints: visible color, height (gray), gloss (G = roughness, B = metalness), or light. */
type Pass = 'color' | 'height' | 'gloss' | 'glow';

const S = 1024;
const cache = new Map<string, THREE.Texture>();

function seeded(seed: number) {
  let s = seed;
  return () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646;
}

function canvas(w: number, h: number): [HTMLCanvasElement, G] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d', { willReadFrequently: true })!];
}

function cached(key: string, color: boolean, make: () => THREE.Texture): THREE.Texture {
  let t = cache.get(key);
  if (!t) {
    t = make();
    t.colorSpace = color ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
    cache.set(key, t);
  }
  return t;
}

/** Height canvas (black = recessed) → tangent-space normals. */
function normalsFromHeight(g: G, w: number, h: number, strength: number) {
  const src = g.getImageData(0, 0, w, h).data;
  const out = g.createImageData(w, h);
  const at = (x: number, y: number) => src[(((y + h) % h) * w + ((x + w) % w)) * 4] / 255;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const dx = (at(x - 1, y) - at(x + 1, y)) * strength;
      const dy = (at(x, y + 1) - at(x, y - 1)) * strength;
      const k = 127.5 / Math.hypot(dx, dy, 1);
      const i = (y * w + x) * 4;
      out.data[i] = 127.5 + dx * k;
      out.data[i + 1] = 127.5 + dy * k;
      out.data[i + 2] = 127.5 + k;
      out.data[i + 3] = 255;
    }
  g.putImageData(out, 0, 0);
}

const rgb = (c: readonly number[], k = 1) => `rgb(${c.map((v) => Math.max(0, Math.min(255, Math.round(v * k)))).join(',')})`;
const gray = (v: number) => rgb([v, v, v]);
const gloss = (roughness: number, metalness: number) => rgb([0, roughness * 255, metalness * 255]);

interface Pane {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Glass is never perfectly flat: each pane leans a little, so neighbours mirror different bits of sky. */
function tiltPanes(g: G, panes: Pane[], amount: number) {
  const r = seeded(77);
  for (const p of panes) {
    g.fillStyle = rgb([128 + (r() - 0.5) * amount, 128 + (r() - 0.5) * amount, 254]);
    g.fillRect(p.x, p.y, p.w, p.h);
  }
}

// ---------------------------------------------------------------------------
// Upper floors: 4 bays × 3 floors (8 m × 9.6 m per tile)
// ---------------------------------------------------------------------------

function paintWall(g: G, pass: Pass, brick: boolean, base: readonly number[]) {
  const r = seeded(5);
  if (pass === 'gloss') {
    g.fillStyle = gloss(0.9, 0);
    g.fillRect(0, 0, S, S);
    return;
  }
  if (pass === 'glow') {
    g.fillStyle = '#000';
    g.fillRect(0, 0, S, S);
    return;
  }
  const color = pass === 'color';
  if (brick) {
    g.fillStyle = color ? rgb([150, 142, 132]) : gray(120); // mortar
    g.fillRect(0, 0, S, S);
    const bw = 32;
    const rows = 96;
    const bh = S / rows;
    for (let j = 0; j < rows; j++)
      for (let i = -1; i < S / bw; i++) {
        g.fillStyle = color ? rgb(base, 0.8 + r() * 0.36) : gray(165 + r() * 25);
        g.fillRect(i * bw + (j % 2 ? bw / 2 : 0) + 1.2, j * bh + 1.2, bw - 2.4, bh - 2.4);
      }
  } else {
    g.fillStyle = color ? rgb(base) : gray(170);
    g.fillRect(0, 0, S, S);
    for (let i = 0; i < 9000; i++) {
      g.fillStyle = color ? rgb(base, 0.93 + r() * 0.14) : gray(160 + r() * 20);
      const d = 1 + r() * 4;
      g.fillRect(r() * S, r() * S, d, d);
    }
  }
}

function facadePanes(): Pane[] {
  const panes: Pane[] = [];
  for (let f = 0; f < 3; f++) for (let b = 0; b < 4; b++) for (let k = 0; k < 2; k++) panes.push({ x: b * 256 + 56 + k * 74, y: Math.round((f * S) / 3) + 66, w: 70, h: 200 });
  return panes;
}

function paintFacade(g: G, pass: Pass, brick: boolean, base: readonly number[]) {
  paintWall(g, pass, brick, base);
  const color = pass === 'color';
  const r = seeded(31);
  const floorH = S / 3;
  const trim = brick ? [206, 198, 184] : base.map((v) => v * 1.12);
  const box = (x: number, y: number, w: number, h: number, c: readonly number[], height: number, rough = 0.75) => {
    if (pass === 'glow') return;
    g.fillStyle = color ? rgb(c) : pass === 'height' ? gray(height) : gloss(rough, 0);
    g.fillRect(x, y, w, h);
  };
  for (let f = 0; f < 3; f++) {
    const y0 = Math.round(f * floorH);
    box(0, y0 + floorH - 16, S, 12, trim, 235); // string course
    if (color) {
      g.fillStyle = 'rgba(0,0,0,0.22)';
      g.fillRect(0, y0 + floorH - 4, S, 5);
    }
    for (let b = 0; b < 4; b++) {
      const x = b * 256 + 50;
      const y = y0 + 60;
      box(x - 14, y - 26, 184, 24, trim, 225); // lintel
      box(x - 16, y + 212, 188, 14, trim, 250); // sill
      if (color) {
        // Rain streaks under the sill.
        const streak = g.createLinearGradient(0, y + 226, 0, y + 262);
        streak.addColorStop(0, 'rgba(40,34,28,0.35)');
        streak.addColorStop(1, 'rgba(40,34,28,0)');
        g.fillStyle = streak;
        g.fillRect(x - 12, y + 226, 180, 36);
      }
      box(x, y, 156, 212, [58, 60, 62], 60, 0.5); // sash
      const lit = r() < 0.3;
      const blind = r() < 0.55 ? 30 + r() * 110 : 0;
      for (let k = 0; k < 2; k++) {
        const px = x + 6 + k * 74;
        const py = y + 6;
        if (pass === 'height') {
          g.fillStyle = gray(30);
          g.fillRect(px, py, 70, 200);
        } else if (pass === 'gloss') {
          g.fillStyle = gloss(0.07, 0.8);
          g.fillRect(px, py, 70, 200);
          g.fillStyle = gloss(0.12, 0.3);
          g.fillRect(px, py, 70, blind);
        } else if (color) {
          const grd = g.createLinearGradient(0, py, 0, py + 200);
          grd.addColorStop(0, 'rgb(96,108,118)');
          grd.addColorStop(1, 'rgb(142,154,164)');
          g.fillStyle = grd;
          g.fillRect(px, py, 70, 200);
          g.fillStyle = 'rgb(176,170,156)'; // blind
          g.fillRect(px, py, 70, blind);
        } else if (lit) {
          const grd = g.createLinearGradient(0, py, 0, py + 200);
          grd.addColorStop(0, 'rgb(255,206,140)');
          grd.addColorStop(1, 'rgb(150,98,52)');
          g.fillStyle = grd;
          g.fillRect(px, py, 70, 200);
        }
        if (color) {
          g.fillStyle = 'rgba(0,0,0,0.4)'; // shadow of the reveal
          g.fillRect(px, py, 70, 9);
          g.fillRect(px, py, 5, 200);
        }
      }
      box(x, y + 74, 156, 6, [58, 60, 62], 60, 0.5); // transom
    }
  }
}

// ---------------------------------------------------------------------------
// Ground floor: 8 m × 4.2 m shop front per tile
// ---------------------------------------------------------------------------

const SH = 512;
const BAYS: Pane[] = [
  { x: 34, y: 122, w: 194, h: 318 },
  { x: 242, y: 122, w: 184, h: 318 },
  { x: 598, y: 122, w: 184, h: 318 },
  { x: 796, y: 122, w: 194, h: 318 },
];
const DOOR: Pane = { x: 452, y: 150, w: 120, h: 336 };
const FASCIA = [
  [46, 62, 56],
  [94, 38, 34],
  [38, 48, 66],
  [58, 56, 52],
  [112, 92, 66],
];

type Shop = 'shelves' | 'boutique' | 'cafe';
const SHOPS: Shop[] = ['cafe', 'boutique', 'shelves'];

/** The shop behind the glass: lit back wall, its goods or tables, ceiling spots and a dark floor. */
function paintInterior(g: G, p: Pane, r: () => number, shop: Shop) {
  g.save();
  g.beginPath();
  g.rect(p.x, p.y, p.w, p.h);
  g.clip();
  const wall = g.createLinearGradient(0, p.y, 0, p.y + p.h);
  wall.addColorStop(0, 'rgb(74,58,42)');
  wall.addColorStop(0.25, 'rgb(150,116,80)');
  wall.addColorStop(0.75, 'rgb(98,74,52)');
  wall.addColorStop(1, 'rgb(34,28,24)');
  g.fillStyle = wall;
  g.fillRect(p.x, p.y, p.w, p.h);
  if (shop === 'cafe') paintCafe(g, p, r);
  if (shop === 'boutique') paintBoutique(g, p, r);
  for (let s = 0; s < (shop === 'shelves' ? 4 : 0); s++) {
    const y = p.y + 92 + s * 48;
    for (let x = p.x + 8; x < p.x + p.w - 10; ) {
      const w = 6 + r() * 16;
      const h = 10 + r() * 24;
      const tone = 50 + r() * 120;
      g.fillStyle = rgb([tone * (0.8 + r() * 0.5), tone * (0.6 + r() * 0.4), tone * (0.45 + r() * 0.5)]);
      g.fillRect(x, y - h, w, h);
      x += w + 2 + (r() < 0.15 ? 14 : 0);
    }
    g.fillStyle = 'rgb(48,36,26)';
    g.fillRect(p.x, y, p.w, 4);
  }
  // A counter or display table in front.
  const tw = p.w * (0.4 + r() * 0.3);
  const tx = p.x + r() * (p.w - tw);
  g.fillStyle = 'rgb(38,30,25)';
  if (shop === 'shelves') g.fillRect(tx, p.y + p.h - 74, tw, 74);
  for (let i = 0; i < (shop === 'shelves' ? 5 : 0); i++) {
    const c = 70 + r() * 110;
    g.fillStyle = rgb([c, c * 0.8, c * 0.6]);
    g.fillRect(tx + 6 + (i * tw) / 5, p.y + p.h - 74 - 12 - r() * 16, tw / 7, 28);
  }
  // Ceiling spots and their pools of light.
  for (let i = 0; i < 3; i++) {
    const x = p.x + ((i + 0.5) * p.w) / 3;
    const spot = g.createRadialGradient(x, p.y + 22, 1, x, p.y + 40, 60);
    spot.addColorStop(0, 'rgba(255,236,200,1)');
    spot.addColorStop(0.12, 'rgba(255,214,150,0.55)');
    spot.addColorStop(1, 'rgba(255,200,130,0)');
    g.fillStyle = spot;
    g.fillRect(p.x, p.y, p.w, 110);
  }
  g.restore();
}

/** Framed pictures, a bar at the back, tables with chairs. */
function paintCafe(g: G, p: Pane, r: () => number) {
  for (let x = p.x + 14; x < p.x + p.w - 40; x += 52 + r() * 20) {
    const h = 30 + r() * 26;
    g.fillStyle = 'rgb(44,34,26)';
    g.fillRect(x, p.y + 78, 38, h);
    g.fillStyle = rgb([120 + r() * 60, 110 + r() * 40, 80 + r() * 50]);
    g.fillRect(x + 4, p.y + 82, 30, h - 8);
  }
  g.fillStyle = 'rgb(66,48,34)';
  g.fillRect(p.x, p.y + 190, p.w, 52);
  g.fillStyle = 'rgb(150,132,108)';
  g.fillRect(p.x, p.y + 186, p.w, 5);
  for (let i = 0; i < 2; i++) {
    const x = p.x + p.w * (0.27 + i * 0.46) + r() * 8;
    const y = p.y + p.h - 74;
    g.fillStyle = 'rgb(24,20,18)';
    g.fillRect(x - 2, y, 4, 70);
    for (const s of [-1, 1]) {
      g.fillRect(x + s * 36 - 3, y - 26, 5, 92);
      g.fillRect(x + s * 28 - 11, y + 24, 22, 5);
    }
    g.fillStyle = 'rgb(126,98,70)';
    g.fillRect(x - 28, y - 4, 56, 6);
  }
}

/** Clothes on a rail and two dressed forms in the window. */
function paintBoutique(g: G, p: Pane, r: () => number) {
  g.fillStyle = 'rgb(40,36,32)';
  g.fillRect(p.x + 8, p.y + 110, p.w - 16, 3);
  for (let x = p.x + 14; x < p.x + p.w - 18; x += 8 + r() * 4) {
    const c = 50 + r() * 120;
    g.fillStyle = rgb([c, c * (0.75 + r() * 0.3), c * (0.7 + r() * 0.4)]);
    g.fillRect(x, p.y + 113, 8, 66 + r() * 26);
  }
  for (let i = 0; i < 2; i++) {
    const x = p.x + p.w * (0.28 + i * 0.44);
    const y = p.y + 118;
    const c = [r() * 120 + 40, r() * 90 + 40, r() * 100 + 40];
    g.fillStyle = 'rgb(196,180,160)';
    g.beginPath();
    g.ellipse(x, y, 8, 11, 0, 0, Math.PI * 2);
    g.fill();
    g.fillRect(x - 3, y + 8, 6, 10);
    g.fillStyle = rgb(c);
    g.beginPath();
    g.moveTo(x - 20, y + 22);
    g.quadraticCurveTo(x, y + 12, x + 20, y + 22);
    g.lineTo(x + 13, y + 72);
    g.lineTo(x + 22, y + 128);
    g.lineTo(x - 22, y + 128);
    g.lineTo(x - 13, y + 72);
    g.fill();
    g.fillStyle = 'rgb(30,26,24)';
    g.fillRect(x - 11, y + 128, 7, 52);
    g.fillRect(x + 4, y + 128, 7, 52);
  }
  g.fillStyle = 'rgb(112,96,80)'; // window plinth
  g.fillRect(p.x, p.y + 298, p.w, 20);
}

function paintStore(g: G, pass: Pass, variant: number, base: readonly number[]) {
  const color = pass === 'color';
  const box = (p: Pane, c: readonly number[], height: number, rough = 0.7) => {
    g.fillStyle = color ? rgb(c) : pass === 'height' ? gray(height) : pass === 'gloss' ? gloss(rough, 0) : '#000';
    g.fillRect(p.x, p.y, p.w, p.h);
  };
  const wood = FASCIA[variant % FASCIA.length];
  box({ x: 0, y: 0, w: S, h: SH }, base.map((v) => v * 0.82), 170, 0.85);
  box({ x: 16, y: 22, w: 992, h: 82 }, wood, 215, 0.5); // fascia board
  box({ x: 28, y: 34, w: 968, h: 58 }, wood.map((v) => v * 1.18), 195, 0.5);
  box({ x: 10, y: 104, w: 1004, h: 10 }, wood.map((v) => v * 0.6), 250, 0.6);
  box({ x: 20, y: 114, w: 984, h: 398 }, wood, 150, 0.5); // frame
  box({ x: 20, y: 452, w: 984, h: 60 }, wood.map((v) => v * 0.8), 190, 0.5); // stall riser
  const r = seeded(19 + (pass === 'color' || pass === 'glow' ? 0 : 1));
  for (const p of [...BAYS, DOOR]) {
    if (pass === 'height' || pass === 'gloss') {
      g.fillStyle = pass === 'height' ? gray(70) : gloss(0.05, 0.3);
      g.fillRect(p.x, p.y, p.w, p.h);
      continue;
    }
    paintInterior(g, p, r, SHOPS[variant % SHOPS.length]);
    if (color) {
      g.fillStyle = 'rgba(12,16,20,0.45)'; // by day the inside is much darker than the street
      g.fillRect(p.x, p.y, p.w, p.h);
      g.fillStyle = 'rgba(0,0,0,0.45)';
      g.fillRect(p.x, p.y, p.w, 10);
      g.fillRect(p.x, p.y, 6, p.h);
    }
  }
  box({ x: DOOR.x, y: DOOR.y + DOOR.h - 60, w: DOOR.w, h: 60 }, wood.map((v) => v * 0.7), 130, 0.5); // kick plate
  box({ x: DOOR.x + DOOR.w - 16, y: DOOR.y + 130, w: 5, h: 70 }, [190, 186, 176], 230, 0.3); // handle
}

// ---------------------------------------------------------------------------

export type FrontMaps = Pick<THREE.MeshStandardMaterialParameters, 'map' | 'normalMap' | 'roughnessMap' | 'metalnessMap' | 'emissiveMap'>;

function maps(key: string, h: number, paint: (g: G, pass: Pass) => void, panes: Pane[], shared: string, glowKey = shared): FrontMaps {
  const pass = (k: string, p: Pass, color: boolean) =>
    cached(k, color, () => {
      const [c, g] = canvas(S, h);
      paint(g, p);
      if (p === 'height') {
        normalsFromHeight(g, S, h, 2.4);
        tiltPanes(g, panes, 9);
      }
      return new THREE.CanvasTexture(c);
    });
  const glossMap = pass(`${shared}-gloss`, 'gloss', false);
  return {
    map: pass(key, 'color', true),
    normalMap: pass(`${shared}-normal`, 'height', false),
    roughnessMap: glossMap,
    metalnessMap: glossMap,
    emissiveMap: pass(`${glowKey}-glow`, 'glow', true),
  };
}

const channels = (tint: number) => [(tint >> 16) & 255, (tint >> 8) & 255, tint & 255];

/** Upper floors. Warm tints become brickwork, the others painted render. */
export function facadeMaps(tint: number): FrontMaps {
  const c = channels(tint);
  const brick = c[0] - c[2] > 0x20;
  const base = brick ? [c[0] * 0.86, c[1] * 0.6, c[2] * 0.52] : c;
  return maps(`facade-${tint}`, S, (g, p) => paintFacade(g, p, brick, base), facadePanes(), brick ? 'facade-brick' : 'facade-render');
}

export function storefrontMaps(tint: number): FrontMaps {
  const c = channels(tint);
  return maps(`store-${tint}`, SH, (g, p) => paintStore(g, p, tint, c), [...BAYS, DOOR], 'store', `store-${tint}`);
}

/**
 * Leaf cards, lit by the normals they carry (round crown) on both sides:
 * the usual flip for back faces would leave half of the leaves black.
 */
export function foliageMaterial(): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ map: foliageTexture(), vertexColors: true, roughness: 0.85, alphaTest: 0.4, side: THREE.DoubleSide });
  mat.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_begin>', 'float faceDirection = 1.0;\nvec3 normal = normalize(vNormal);\nvec3 nonPerturbedNormal = normal;');
  };
  return mat;
}

/** A spray of leaves on twigs, with the empty area in leaf green so distant mipmaps don't get dark edges. */
function foliageTexture(): THREE.Texture {
  return cached('foliage', true, () => {
    const n = 256;
    const [, g] = canvas(n, n);
    const r = seeded(3);
    g.translate(n / 2, n / 2);
    for (let i = 0; i < 230; i++) {
      const a = r() * Math.PI * 2;
      const d = Math.sqrt(r()) * 104;
      const k = 0.55 + (i / 230) * 0.55; // later leaves lie on top, in more light
      g.save();
      g.translate(Math.cos(a) * d, Math.sin(a) * d);
      g.rotate(a + (r() - 0.5) * 2.2);
      const l = 9 + r() * 8;
      g.fillStyle = rgb([(96 + r() * 34) * k, (128 + r() * 30) * k, (52 + r() * 20) * k]);
      g.beginPath();
      g.moveTo(-l, 0);
      g.quadraticCurveTo(0, -l * 0.62, l, 0);
      g.quadraticCurveTo(0, l * 0.62, -l, 0);
      g.fill();
      g.strokeStyle = 'rgba(210,225,150,0.25)';
      g.beginPath();
      g.moveTo(-l, 0);
      g.lineTo(l, 0);
      g.stroke();
      g.restore();
    }
    const img = g.getImageData(0, 0, n, n);
    const px = img.data;
    for (let i = 0; i < px.length; i += 4) if (px[i + 3] < 8) px.set([84, 112, 46, 0], i);
    const t = new THREE.DataTexture(new Uint8Array(px.buffer.slice(0)), n, n, THREE.RGBAFormat);
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.needsUpdate = true;
    return t;
  });
}
