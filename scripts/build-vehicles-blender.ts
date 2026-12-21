// Blender vehicle asset build: hands the metric specs from
// src/levels/vehicles.ts to scripts/blender/build_vehicles.py, runs Blender
// headless (it models, applies modifiers and exports Draco .glb files plus a
// decimated `<id>.lod.glb` for parked / passing cars), then checks every file
// against the loader contract in docs/BLENDER_ASSET_GUIDE.md.
//
//   npm run build:vehicles              # all models
//   npm run build:vehicles -- sedan     # one model
//
// Blender is found via $BLENDER, then `blender` on PATH.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NodeIO, type Node } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import draco3d from 'draco3dgltf';
import { MODEL_SPECS, VEHICLES, type ModelId } from '../src/levels/vehicles';
import { pdcSensors } from '../src/physics/sensors';

const LIMIT = 500 * 1024;
const here = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(here, '../public/models/vehicles');
const script = resolve(here, 'blender/build_vehicles.py');
const blender = process.env.BLENDER || 'blender';

const only = process.argv.slice(2).filter((a) => !a.startsWith('-'));
const ids = (Object.keys(MODEL_SPECS) as ModelId[]).filter((id) => !only.length || only.includes(id));
if (!ids.length) {
  console.error(`No such model: ${only.join(', ')}`);
  process.exit(1);
}

const tmp = mkdtempSync(join(tmpdir(), 'parksim-vehicles-'));
const specsFile = join(tmp, 'specs.json');
// Drivable cars also get their park-distance sensor positions, so models that show the
// sensors (es200) put them exactly where the game measures from.
const withPdc = Object.fromEntries(
  Object.entries(MODEL_SPECS).map(([id, spec]) => [id, id in VEHICLES ? { ...spec, pdc: pdcSensors(VEHICLES[id as keyof typeof VEHICLES]) } : spec]),
);
writeFileSync(specsFile, JSON.stringify(withPdc));
const run = spawnSync(blender, ['-b', '--factory-startup', '--python-exit-code', '1', '-P', script, '--', '--specs', specsFile, '--out', outDir, ...ids], {
  stdio: ['ignore', 'pipe', 'inherit'],
  encoding: 'utf8',
});
rmSync(tmp, { recursive: true, force: true });
if (run.error) {
  console.error(`Could not run Blender (${blender}): ${run.error.message}\nSet BLENDER=/path/to/blender (4.2 or newer).`);
  process.exit(1);
}
for (const line of run.stdout.split('\n')) if (line.startsWith('[build_vehicles]') || /Error|Traceback/.test(line)) console.log(line);
if (run.status !== 0) {
  console.error(run.stdout.split('\n').slice(-40).join('\n'));
  process.exit(run.status ?? 1);
}

// ---- Contract check (the same rules rigFromObject enforces at load time).
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'draco3d.decoder': await draco3d.createDecoderModule() });
const REQUIRED = ['body', 'wheel_FL', 'wheel_FR', 'wheel_RL', 'wheel_RR', 'steer_FL', 'steer_FR', 'interior', 'steering_wheel',
  'light_head', 'light_brake', 'light_reverse', 'turn_L', 'turn_R', 'cam_driver', 'cam_mirror_L', 'cam_mirror_R', 'cam_mirror_rear', 'cam_backup'];
let failed = false;
for (const [id, name] of ids.flatMap((id) => [[id, id], [id, `${id}.lod`]] as const)) {
  const file = resolve(outDir, `${name}.glb`);
  const bytes = statSync(file).size;
  const doc = await io.readBinary(new Uint8Array(readFileSync(file)));
  const root = doc.getRoot();
  const spec = MODEL_SPECS[id];
  const problems: string[] = [];
  const byName = new Map<string, Node>(root.listNodes().map((n) => [n.getName(), n]));
  for (const n of REQUIRED) if (!byName.has(n)) problems.push(`missing node ${n}`);
  const world = (n: Node | undefined) => (n ? n.getWorldTranslation() : [NaN, NaN, NaN]);
  const fl = world(byName.get('wheel_FL'));
  if (Math.abs(fl[2] - spec.wheelbase) > 0.08) problems.push(`wheel_FL z ${fl[2].toFixed(3)} ≠ wheelbase ${spec.wheelbase}`);
  if (Math.abs(fl[0] - spec.track / 2) > 0.02) problems.push(`wheel_FL x ${fl[0].toFixed(3)} ≠ track/2`);
  if (Math.abs(fl[1] - spec.wheelRadius) > 0.02) problems.push(`wheel_FL y ${fl[1].toFixed(3)} ≠ wheel radius`);
  for (const n of ['body', 'wheel_FL', 'wheel_FR', 'wheel_RL', 'wheel_RR', 'steer_FL', 'steer_FR']) {
    const q = byName.get(n)?.getRotation();
    if (q && Math.abs(q[3]) < 0.9999) problems.push(`${n} has a rotation (spin/steer axes must be the car's)`);
  }
  const mats = new Set(root.listMaterials().map((m) => m.getName()));
  for (const m of ['paint', 'glass', 'rubber', 'rim', 'lamp_head', 'lamp_tail']) if (!mats.has(m)) problems.push(`missing material ${m}`);
  // glTF-Transform replaces asset.generator on read, so take it from the GLB's JSON chunk.
  const raw = readFileSync(file);
  const gen: string = JSON.parse(raw.subarray(20, 20 + raw.readUInt32LE(12)).toString('utf8')).asset?.generator ?? '?';
  if (!/blender/i.test(gen)) problems.push(`generator is "${gen}"`);
  if (bytes > LIMIT) problems.push(`${(bytes / 1024).toFixed(0)} KB is over the 500 KB budget`);
  if (problems.length) failed = true;
  console.log(`${name.padEnd(14)} ${(bytes / 1024).toFixed(0).padStart(4)} KB  ${gen}  ${problems.length ? 'FAIL: ' + problems.join('; ') : 'contract OK'}`);
}
if (failed) process.exit(1);
