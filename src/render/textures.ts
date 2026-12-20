// Procedural canvas textures (asphalt, concrete, hazard stripes, brick, grass,
// building windows). Cached per key; nothing is downloaded.

import * as THREE from 'three';

const cache = new Map<string, THREE.Texture>();

function canvasTexture(key: string, w: number, h: number, draw: (g: CanvasRenderingContext2D) => void, repeat = true): THREE.Texture {
  const hit = cache.get(key);
  if (hit) return hit;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d')!;
  draw(g);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  cache.set(key, t);
  return t;
}

function noise(g: CanvasRenderingContext2D, w: number, h: number, base: [number, number, number], amp: number, count: number, size = 1.6, seed = 1) {
  g.fillStyle = `rgb(${base.join(',')})`;
  g.fillRect(0, 0, w, h);
  let s = seed * 9301 + 49297;
  const rnd = () => ((s = (s * 9301 + 49297) % 233280) / 233280);
  for (let i = 0; i < count; i++) {
    const d = (rnd() - 0.5) * amp;
    g.fillStyle = `rgba(${base.map((b) => Math.max(0, Math.min(255, b + d))).join(',')},${0.35 + rnd() * 0.5})`;
    const r = rnd() * size + 0.4;
    g.fillRect(rnd() * w, rnd() * h, r, r);
  }
}

export function asphaltTexture() {
  return canvasTexture('asphalt', 512, 512, (g) => {
    noise(g, 512, 512, [58, 60, 63], 50, 26000, 2.2, 3);
    // Tar seams and patches.
    g.strokeStyle = 'rgba(25,25,27,0.55)';
    g.lineWidth = 2;
    for (let i = 0; i < 5; i++) {
      g.beginPath();
      let x = Math.random() * 512;
      let y = Math.random() * 512;
      g.moveTo(x, y);
      for (let k = 0; k < 8; k++) g.lineTo((x += (Math.random() - 0.5) * 60), (y += Math.random() * 50));
      g.stroke();
    }
    g.fillStyle = 'rgba(40,41,44,0.35)';
    g.fillRect(300, 120, 140, 90);
  });
}

export function concreteTexture() {
  return canvasTexture('concrete', 512, 512, (g) => {
    noise(g, 512, 512, [128, 128, 124], 26, 18000, 2.5, 7);
    g.strokeStyle = 'rgba(70,70,68,0.35)';
    g.lineWidth = 1.5;
    g.strokeRect(0.5, 0.5, 511, 511);
    for (let i = 0; i < 9; i++) {
      g.fillStyle = `rgba(90,90,85,${0.06 + Math.random() * 0.08})`;
      g.beginPath();
      g.ellipse(Math.random() * 512, Math.random() * 512, 30 + Math.random() * 60, 20 + Math.random() * 40, Math.random() * 3, 0, Math.PI * 2);
      g.fill();
    }
  });
}

export function garageFloorTexture() {
  return canvasTexture('garage-floor', 512, 512, (g) => {
    noise(g, 512, 512, [96, 98, 100], 22, 16000, 2.0, 11);
    for (let i = 0; i < 6; i++) {
      g.fillStyle = `rgba(30,30,32,${0.06 + Math.random() * 0.1})`;
      g.beginPath();
      g.ellipse(Math.random() * 512, Math.random() * 512, 20 + Math.random() * 50, 12 + Math.random() * 30, Math.random() * 3, 0, Math.PI * 2);
      g.fill();
    }
  });
}

export function sidewalkTexture() {
  return canvasTexture('sidewalk', 256, 256, (g) => {
    noise(g, 256, 256, [168, 166, 160], 22, 6000, 1.8, 5);
    g.strokeStyle = 'rgba(90,90,86,0.6)';
    g.lineWidth = 2;
    g.strokeRect(1, 1, 254, 254);
  });
}

export function grassTexture() {
  return canvasTexture('grass', 256, 256, (g) => {
    noise(g, 256, 256, [66, 104, 52], 40, 9000, 2.4, 13);
  });
}

/** Pillar wrap: concrete with yellow/black hazard stripes on the bottom ~40%. */
export function pillarTexture() {
  return canvasTexture(
    'pillar',
    128,
    512,
    (g) => {
      noise(g, 128, 512, [150, 150, 146], 20, 3000, 2, 17);
      const y0 = 512 * 0.6;
      g.save();
      g.beginPath();
      g.rect(0, y0, 128, 512 - y0);
      g.clip();
      g.fillStyle = '#f2c200';
      g.fillRect(0, y0, 128, 512 - y0);
      g.fillStyle = '#111';
      for (let k = -8; k < 16; k++) {
        g.beginPath();
        const x = k * 40;
        g.moveTo(x, 512);
        g.lineTo(x + 20, 512);
        g.lineTo(x + 20 + 120, y0 - 20);
        g.lineTo(x + 120, y0 - 20);
        g.fill();
      }
      g.restore();
      g.fillStyle = 'rgba(0,0,0,0.25)';
      g.fillRect(0, y0 - 3, 128, 3);
    },
    false,
  );
}

export function brickTexture() {
  return canvasTexture('brick', 512, 512, (g) => {
    g.fillStyle = '#6d6058';
    g.fillRect(0, 0, 512, 512);
    const bw = 64;
    const bh = 24;
    for (let r = 0; r < 512 / bh; r++) {
      for (let c = -1; c < 512 / bw + 1; c++) {
        const x = c * bw + (r % 2 ? bw / 2 : 0);
        const tone = 120 + Math.random() * 40;
        g.fillStyle = `rgb(${tone + 20},${tone * 0.55},${tone * 0.45})`;
        g.fillRect(x + 2, r * bh + 2, bw - 4, bh - 4);
      }
    }
  });
}

export function windowsTexture(tint: number) {
  const key = `windows-${tint}`;
  return canvasTexture(key, 256, 512, (g) => {
    const c = new THREE.Color(tint);
    g.fillStyle = `#${c.getHexString()}`;
    g.fillRect(0, 0, 256, 512);
    for (let y = 20; y < 512; y += 52) {
      for (let x = 14; x < 256; x += 48) {
        const lit = Math.random() < 0.25;
        g.fillStyle = lit ? 'rgba(255,226,160,0.85)' : 'rgba(40,52,64,0.85)';
        g.fillRect(x, y, 30, 34);
      }
    }
  });
}

export function arrowTexture() {
  return canvasTexture(
    'arrow',
    128,
    256,
    (g) => {
      g.clearRect(0, 0, 128, 256);
      g.fillStyle = 'rgba(245,245,240,0.92)';
      g.beginPath();
      g.moveTo(64, 8);
      g.lineTo(118, 96);
      g.lineTo(80, 96);
      g.lineTo(80, 248);
      g.lineTo(48, 248);
      g.lineTo(48, 96);
      g.lineTo(10, 96);
      g.closePath();
      g.fill();
    },
    false,
  );
}

export function textTexture(text: string, color = 'rgba(245,245,240,0.9)', font = 'bold 96px system-ui, sans-serif') {
  return canvasTexture(
    `text-${text}-${color}`,
    512,
    128,
    (g) => {
      g.clearRect(0, 0, 512, 128);
      g.fillStyle = color;
      g.font = font;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(text, 256, 68);
    },
    false,
  );
}

export function labelTexture(text: string, color: string) {
  return canvasTexture(
    `label-${text}-${color}`,
    256,
    64,
    (g) => {
      g.clearRect(0, 0, 256, 64);
      g.fillStyle = 'rgba(8,12,18,0.72)';
      g.beginPath();
      g.roundRect(4, 8, 248, 48, 12);
      g.fill();
      g.fillStyle = color;
      g.font = '600 28px system-ui, sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(text, 128, 33);
    },
    false,
  );
}

export function sparkTexture() {
  return canvasTexture(
    'spark',
    64,
    64,
    (g) => {
      const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
      grd.addColorStop(0, 'rgba(255,255,220,1)');
      grd.addColorStop(0.25, 'rgba(255,120,40,0.95)');
      grd.addColorStop(1, 'rgba(255,0,0,0)');
      g.fillStyle = grd;
      g.fillRect(0, 0, 64, 64);
    },
    false,
  );
}

function seeded(seed: number) {
  let s = seed;
  return () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646;
}

/** Grayscale grain for asphalt roughness variation (used as roughnessMap). */
export function asphaltRoughnessTexture() {
  const t = canvasTexture('asphalt-rough', 256, 256, (g) => {
    noise(g, 256, 256, [200, 200, 200], 90, 14000, 1.6, 23);
    const r = seeded(5);
    g.fillStyle = 'rgba(120,120,120,0.35)'; // polished wheel tracks / oil
    for (let i = 0; i < 6; i++) g.fillRect(r() * 256, 0, 10 + r() * 18, 256);
  });
  t.colorSpace = THREE.NoColorSpace;
  return t;
}

/** Low-frequency blotches (repairs, stains, tire marks) used as a large-scale aoMap. */
export function groundPatchTexture() {
  const t = canvasTexture('ground-patch', 512, 512, (g) => {
    g.fillStyle = '#fff';
    g.fillRect(0, 0, 512, 512);
    const r = seeded(11);
    for (let i = 0; i < 70; i++) {
      const x = r() * 512;
      const y = r() * 512;
      const rad = 20 + r() * 90;
      const grd = g.createRadialGradient(x, y, 0, x, y, rad);
      const a = 0.08 + r() * 0.16;
      grd.addColorStop(0, `rgba(80,80,80,${a})`);
      grd.addColorStop(1, 'rgba(80,80,80,0)');
      g.fillStyle = grd;
      g.fillRect(x - rad, y - rad, rad * 2, rad * 2);
    }
    // Crack-sealed seams.
    g.strokeStyle = 'rgba(60,60,60,0.35)';
    g.lineWidth = 1.5;
    for (let i = 0; i < 9; i++) {
      g.beginPath();
      let x = r() * 512;
      let y = r() * 512;
      g.moveTo(x, y);
      for (let k = 0; k < 10; k++) g.lineTo((x += (r() - 0.5) * 50), (y += (r() - 0.3) * 40));
      g.stroke();
    }
  });
  t.colorSpace = THREE.NoColorSpace;
  return t;
}

/** Soft rectangular contact shadow (alpha in the red channel → use as alphaMap). */
export function contactShadowTexture() {
  const t = canvasTexture(
    'contact-shadow',
    128,
    256,
    (g) => {
      g.fillStyle = '#000';
      g.fillRect(0, 0, 128, 256);
      g.filter = 'blur(14px)';
      g.fillStyle = '#fff';
      g.beginPath();
      g.roundRect(26, 30, 76, 196, 26);
      g.fill();
      g.filter = 'none';
    },
    false,
  );
  t.colorSpace = THREE.NoColorSpace;
  return t;
}

/** Upper-floor facade: 4 bays × 3 floors (8 m × 9.6 m per tile), tinted wall. */
export function facadeTexture(tint: number) {
  return canvasTexture(`facade-${tint}`, 512, 512, (g) => {
    const c = new THREE.Color(tint);
    const base = [c.r, c.g, c.b].map((v) => Math.round(v * 255)) as [number, number, number];
    noise(g, 512, 512, base, 18, 7000, 1.6, tint % 97);
    const r = seeded(tint % 1000 + 3);
    const floorH = 512 / 3;
    for (let f = 0; f < 3; f++) {
      const y0 = f * floorH;
      // Spandrel band.
      g.fillStyle = 'rgba(0,0,0,0.08)';
      g.fillRect(0, y0 + floorH - 18, 512, 18);
      for (let b = 0; b < 4; b++) {
        const x = b * 128 + 26;
        const w = 76;
        const y = y0 + 34;
        const h = 98;
        g.fillStyle = 'rgba(235,235,230,0.85)'; // frame
        g.fillRect(x - 5, y - 5, w + 10, h + 10);
        const lit = r() < 0.22;
        const grd = g.createLinearGradient(0, y, 0, y + h);
        if (lit) {
          grd.addColorStop(0, 'rgb(255,226,170)');
          grd.addColorStop(1, 'rgb(214,170,110)');
        } else {
          grd.addColorStop(0, 'rgb(122,146,170)');
          grd.addColorStop(0.55, 'rgb(46,58,72)');
          grd.addColorStop(1, 'rgb(30,36,44)');
        }
        g.fillStyle = grd;
        g.fillRect(x, y, w, h);
        g.fillStyle = 'rgba(235,235,230,0.9)'; // mullion + transom
        g.fillRect(x + w / 2 - 2, y, 4, h);
        g.fillRect(x, y + 30, w, 4);
        g.fillStyle = 'rgba(200,198,190,0.95)'; // sill
        g.fillRect(x - 9, y + h + 5, w + 18, 7);
        if (!lit && r() < 0.35) {
          g.fillStyle = 'rgba(235,232,220,0.55)'; // blinds
          g.fillRect(x, y, w, 20 + r() * 40);
        }
      }
    }
  });
}

/** Ground-floor storefront (8 m × 4.2 m per tile): glazing, door, sign band, plinth. */
export function storefrontTexture(tint: number) {
  return canvasTexture(`store-${tint}`, 512, 256, (g) => {
    const c = new THREE.Color(tint).multiplyScalar(0.6);
    g.fillStyle = `#${c.getHexString()}`;
    g.fillRect(0, 0, 512, 256);
    const r = seeded(tint % 991 + 7);
    const signs = ['#2f6fd6', '#c0392b', '#1e8449', '#b9770e', '#6c3483', '#2c3e50'];
    g.fillStyle = signs[Math.floor(r() * signs.length)];
    g.fillRect(16, 20, 480, 34);
    g.fillStyle = 'rgba(255,255,255,0.85)';
    for (let i = 0; i < 9; i++) g.fillRect(60 + i * 44, 32, 26, 10);
    const grd = g.createLinearGradient(0, 64, 0, 236);
    grd.addColorStop(0, 'rgb(150,170,188)');
    grd.addColorStop(0.4, 'rgb(52,64,78)');
    grd.addColorStop(1, 'rgb(28,32,38)');
    g.fillStyle = grd;
    g.fillRect(16, 64, 480, 172);
    g.fillStyle = 'rgba(255,214,150,0.25)'; // interior light
    g.fillRect(40, 150, 420, 80);
    g.fillStyle = '#2a2c30';
    for (const x of [16, 136, 256, 376, 492]) g.fillRect(x - 4, 64, 8, 172);
    g.fillStyle = '#1b1d20'; // door
    g.fillRect(220, 100, 72, 136);
    g.fillStyle = 'rgba(160,180,200,0.6)';
    g.fillRect(228, 108, 56, 90);
    g.fillStyle = '#55524c'; // plinth
    g.fillRect(0, 236, 512, 20);
  });
}

/** Gravel/membrane roof. */
export function roofTexture() {
  return canvasTexture('roof', 256, 256, (g) => noise(g, 256, 256, [92, 92, 90], 30, 8000, 1.8, 29));
}

// ---------------------------------------------------------------------------
// Street props
// ---------------------------------------------------------------------------

/** Awning / umbrella fabric: three stripe patterns stacked in bands (v), repeating along u (two stripes per unit). */
export const STRIPE_BANDS = 3;
export const stripeBandV = (variant: number) => 1 - ((variant % STRIPE_BANDS) + 0.5) / STRIPE_BANDS;

export function stripeAtlasTexture() {
  const t = canvasTexture('stripes', 64, 96, (g) => {
    const pairs: [string, string][] = [
      ['#b3261e', '#f4efe6'], // red / white
      ['#2e6b3a', '#f1efe4'], // green / white
      ['#1f2f57', '#efe6cf'], // navy / cream
    ];
    pairs.forEach(([a, b], i) => {
      g.fillStyle = a;
      g.fillRect(0, i * 32, 32, 32);
      g.fillStyle = b;
      g.fillRect(32, i * 32, 32, 32);
    });
  });
  t.wrapT = THREE.ClampToEdgeWrapping;
  t.magFilter = THREE.NearestFilter;
  return t;
}

/** Text rows of the sign atlas: shop names, then the taxi roof sign and the delivery van livery. */
export const SIGN_ROWS = ['CAFE', 'BAKERY', 'BOOKS', 'MARKET', 'FLOWERS', 'PIZZA', 'PHARMACY', 'TAXI', 'PARCELS'] as const;
export const SIGN_ROW_ASPECT = 8;
const SIGN_STYLE: Record<(typeof SIGN_ROWS)[number], [string, string, string]> = {
  // background, text, font
  CAFE: ['#24402f', '#f3e7c9', 'italic 700 92px Georgia, serif'],
  BAKERY: ['#efe1c4', '#6b3b1f', '700 88px Georgia, serif'],
  BOOKS: ['#1d2b4f', '#e9c46a', '700 86px Georgia, serif'],
  MARKET: ['#a82a22', '#ffffff', '800 90px system-ui, sans-serif'],
  FLOWERS: ['#f4dbe3', '#8e2a5a', 'italic 700 86px Georgia, serif'],
  PIZZA: ['#1b1b1b', '#ff9f1c', '800 92px system-ui, sans-serif'],
  PHARMACY: ['#f2f5f3', '#1e8449', '800 84px system-ui, sans-serif'],
  TAXI: ['#f2c200', '#111111', '900 100px system-ui, sans-serif'],
  PARCELS: ['#f2f2ee', '#1f4e9c', '800 92px system-ui, sans-serif'],
};

/** One 1024 × 128 row per sign; text sits in the middle so narrower signs can crop the row. */
export function signAtlasTexture() {
  const t = canvasTexture(
    'sign-atlas',
    1024,
    128 * SIGN_ROWS.length,
    (g) => {
      SIGN_ROWS.forEach((name, i) => {
        const [bg, fg, font] = SIGN_STYLE[name];
        const y = i * 128;
        g.fillStyle = bg;
        g.fillRect(0, y, 1024, 128);
        g.fillStyle = fg;
        g.font = font;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        const max = name === 'TAXI' ? 330 : 560;
        const w = g.measureText(name).width;
        g.save();
        g.translate(512, y + 68);
        if (w > max) g.scale(max / w, 1);
        g.fillText(name, 0, 0);
        g.restore();
        // A thin inner border.
        g.strokeStyle = fg;
        g.globalAlpha = 0.35;
        g.lineWidth = 4;
        g.strokeRect(232, y + 12, 560, 104);
        g.globalAlpha = 1;
      });
    },
    false,
  );
  return t;
}

/** UV rectangle of a sign row cropped to the sign's aspect ratio. */
export function signUv(text: (typeof SIGN_ROWS)[number], aspect: number): [number, number, number, number] {
  const i = SIGN_ROWS.indexOf(text);
  const half = Math.min(0.5, aspect / SIGN_ROW_ASPECT / 2);
  const v0 = 1 - (i + 1) / SIGN_ROWS.length;
  const v1 = 1 - i / SIGN_ROWS.length;
  const pad = 0.5 / (128 * SIGN_ROWS.length);
  return [0.5 - half, v0 + pad, 0.5 + half, v1 - pad];
}

/** Emission for storefronts: warm lit shop windows, everything else black (matches storefrontTexture). */
export function storefrontGlowTexture() {
  return canvasTexture('store-glow', 512, 256, (g) => {
    g.fillStyle = '#000';
    g.fillRect(0, 0, 512, 256);
    const grd = g.createLinearGradient(0, 64, 0, 236);
    grd.addColorStop(0, 'rgba(255,214,160,0.35)');
    grd.addColorStop(0.5, 'rgba(255,200,140,0.75)');
    grd.addColorStop(1, 'rgba(255,190,120,0.9)');
    g.fillStyle = grd;
    g.fillRect(16, 64, 480, 172);
    g.fillStyle = '#000';
    for (const x of [16, 136, 256, 376, 492]) g.fillRect(x - 4, 64, 8, 172);
    g.fillRect(220, 100, 72, 136);
    g.fillStyle = 'rgba(255,220,170,0.5)';
    g.fillRect(228, 108, 56, 90);
  });
}
