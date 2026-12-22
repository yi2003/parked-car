// Downloads the CC0 photo skies and surfaces used by the 3D scene from Poly
// Haven (https://polyhaven.com/license) and shrinks them into
// public/textures. Only needed to change or rebuild them: the results are
// checked in. Needs sharp: `npm i --no-save sharp`, then
// `node scripts/build-scene-textures.mjs`.

import { mkdirSync, statSync } from 'node:fs';
import sharp from 'sharp';

const OUT = 'public/textures';
mkdirSync(OUT, { recursive: true });

const get = async (url) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return Buffer.from(await r.arrayBuffer());
};
const report = (f) => console.log(f, `${Math.round(statSync(f).size / 1024)} KB`);

// Mean sRGB color each surface is balanced to, so photos keep the game's readable contrast
// (dark road, light sidewalk) whatever light they were taken in.
const SURFACES = [
  { out: 'asphalt', id: 'asphalt_pit_lane', size: 1024, mean: [84, 85, 87] },
  { out: 'sidewalk', id: 'concrete_pavement_02', size: 1024, mean: [138, 135, 128] },
  { out: 'floor', id: 'concrete_floor_worn_001', size: 1024, mean: [112, 113, 114], rough: true },
  { out: 'concrete', id: 'concrete_wall_008', size: 512, mean: [150, 148, 142] },
  { out: 'brick', id: 'factory_brick', size: 1024, mean: [128, 84, 68] },
  { out: 'grass', id: 'leafy_grass', size: 1024, mean: [84, 98, 52] },
  { out: 'bark', id: 'bark_brown_02', size: 512, mean: [92, 80, 66] },
];

for (const s of SURFACES) {
  const base = `https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/${s.id}/${s.id}`;
  const api = await (await fetch(`https://api.polyhaven.com/files/${s.id}`)).json();
  const diff = await get(api.Diffuse['1k'].jpg.url);
  const { channels } = await sharp(diff).stats();
  const gain = s.mean.map((m, i) => m / channels[i].mean);
  const save = async (img, name, quality) => {
    const f = `${OUT}/${s.out}${name}.webp`;
    await img.webp({ quality, effort: 6 }).toFile(f);
    report(f);
  };
  await save(sharp(diff).removeAlpha().toColorspace('srgb').linear(gain, [0, 0, 0]).resize(s.size, s.size), '', 78);
  await save(sharp(await get(`${base}_nor_gl_1k.jpg`)).resize(s.size, s.size), '-normal', 80);
  if (s.rough) await save(sharp(await get(`${base}_rough_1k.jpg`)).resize(512, 512), '-rough', 75);
}

// Skies: a 2:1 panorama turned so the photo's sun sits where the game's sun is, with a hazy
// distant treeline / skyline, and everything below the horizon in the fog color.
const SKIES = [
  { out: 'day', id: 'kloofendal_48d_partly_cloudy_puresky', sunDir: [-0.45, 0.3], far: 0.2, gain: 1.22 },
  { out: 'overcast', id: 'mud_road_puresky', sunDir: [0.3, 0.2], far: 0.2, gain: 1.05 },
  { out: 'dusk', id: 'belfast_sunset_puresky', sunDir: [-1, -0.6], far: 0.62, gain: 1 },
];
const W = 2048;
const H = 1024;

for (const s of SKIES) {
  const jpg = await get(`https://dl.polyhaven.org/file/ph-assets/HDRIs/extra/Tonemapped%20JPG/${s.id}.jpg`);
  const px = await sharp(jpg).resize(W, H).removeAlpha().raw().toBuffer();
  const lum = (x, y) => px[(y * W + x) * 3] + px[(y * W + x) * 3 + 1] + px[(y * W + x) * 3 + 2];
  // Sun: centre of the brightest 40-pixel block above the horizon.
  let best = [0, 0, -1];
  for (let y = 0; y < H / 2 - 20; y += 10)
    for (let x = 0; x < W; x += 10) {
      let sum = 0;
      for (let j = 0; j < 40; j += 8) for (let i = 0; i < 40; i += 8) sum += lum((x + i) % W, Math.min(H / 2 - 1, y + j));
      if (sum > best[2]) best = [x + 20, y + 20, sum];
    }
  // three.js: u = atan2(z, x) / 2π + 0.5
  const u = Math.atan2(s.sunDir[1], s.sunDir[0]) / (2 * Math.PI) + 0.5;
  const shift = Math.round(best[0] - u * W);
  // Haze: average color just above the horizon.
  const haze = [0, 1, 2].map((c) => {
    let t = 0;
    for (let y = H / 2 - 36; y < H / 2 - 8; y++) for (let x = 0; x < W; x++) t += px[(y * W + x) * 3 + c];
    return Math.min(255, (t / (28 * W)) * s.gain);
  });
  // Skyline height (px) per column: low hills of trees with a few blocks.
  let seed = 11;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const sky = new Float32Array(W);
  for (let x = 0; x < W; x++) {
    const a = (x / W) * 2 * Math.PI;
    sky[x] = 9 + 2.5 * Math.sin(a * 7 + 1) + 1.8 * Math.sin(a * 23) + 1.1 * Math.sin(a * 71 + 2) + 0.8 * Math.sin(a * 163);
  }
  for (let i = 0; i < 46; i++) {
    const w = 8 + Math.floor(rnd() * 22);
    const x0 = Math.floor(rnd() * (W - w));
    const h = 9 + rnd() * 17;
    for (let x = x0; x < x0 + w; x++) sky[x] = Math.max(sky[x], h);
  }
  const out = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const src = (y * W + ((((x + shift) % W) + W) % W)) * 3;
      const up = H / 2 - y; // px above the horizon
      const toHaze = up <= 0 ? 1 : Math.exp(-up / 26) * 0.9;
      const cover = up <= 0 ? 0 : Math.max(0, Math.min(1, sky[x] - up + 0.5)) * s.far * Math.min(1, up / 6);
      for (let c = 0; c < 3; c++) {
        const v = Math.min(255, px[src + c] * s.gain) * (1 - toHaze) + haze[c] * toHaze;
        out[(y * W + x) * 3 + c] = Math.round(v * (1 - cover * [0.75, 0.62, 0.5][c]));
      }
    }
  const f = `${OUT}/sky-${s.out}.webp`;
  await sharp(out, { raw: { width: W, height: H, channels: 3 } }).webp({ quality: 82, effort: 6 }).toFile(f);
  report(f);
  console.log(`  sun elevation ${(90 - (best[1] / H) * 180).toFixed(0)}°, haze #${haze.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`);
}
