// Reproducible vehicle asset build: generates every model with the sculpted
// car generator (src/assets/carBuilder.ts, detail 'high'), exports glTF
// binary with three's GLTFExporter, then welds, dedups and Draco-compresses
// with glTF-Transform. Output: public/models/vehicles/<id>.glb
//
//   npm run build:vehicles            # all models
//   npm run build:vehicles -- sedan   # one model
//
// The resulting files follow docs/BLENDER_ASSET_GUIDE.md exactly (metric,
// origin under the rear axle, +Z forward, named nodes), so a Blender export
// can replace any of them without code changes.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, draco, prune, weld } from '@gltf-transform/functions';
import draco3d from 'draco3dgltf';
import { buildCar } from '../src/assets/carBuilder';
import { MODEL_SPECS, type ModelId } from '../src/levels/vehicles';

// GLTFExporter's binary path uses the browser FileReader API.
class NodeFileReader {
  result: ArrayBuffer | string | null = null;
  onloadend: (() => void) | null = null;
  readAsArrayBuffer(blob: Blob) {
    blob.arrayBuffer().then((b) => {
      this.result = b;
      this.onloadend?.();
    });
  }
  readAsDataURL(blob: Blob) {
    blob.arrayBuffer().then((b) => {
      this.result = `data:${blob.type};base64,${Buffer.from(b).toString('base64')}`;
      this.onloadend?.();
    });
  }
}
(globalThis as unknown as { FileReader: unknown }).FileReader = NodeFileReader;

const LIMIT = 500 * 1024;
const outDir = resolve(dirname(fileURLToPath(import.meta.url)), '../public/models/vehicles');
mkdirSync(outDir, { recursive: true });

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({
  'draco3d.encoder': await draco3d.createEncoderModule(),
  'draco3d.decoder': await draco3d.createDecoderModule(),
});

const only = process.argv.slice(2).filter((a) => !a.startsWith('-'));
const ids = (Object.keys(MODEL_SPECS) as ModelId[]).filter((id) => !only.length || only.includes(id));
let failed = false;
for (const id of ids) {
  const car = buildCar(MODEL_SPECS[id], { detail: 'high' });
  const scene = new THREE.Scene();
  scene.add(car);
  let tris = 0;
  car.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) tris += m.geometry.getAttribute('position').count / 3;
  });
  const raw = (await new GLTFExporter().parseAsync(car, { binary: true })) as ArrayBuffer;
  const doc = await io.readBinary(new Uint8Array(raw));
  doc.getRoot().getAsset().generator = 'ParkSim carBuilder + glTF-Transform';
  await doc.transform(
    weld(),
    dedup(),
    prune({ keepLeaves: true }), // keep empty camera anchors and light groups
    draco({ method: 'edgebreaker', quantizePosition: 14, quantizeNormal: 10, quantizeTexcoord: 12, encodeSpeed: 3, decodeSpeed: 5 }),
  );
  const glb = await io.writeBinary(doc);
  const file = resolve(outDir, `${id}.glb`);
  writeFileSync(file, glb);
  const kb = glb.byteLength / 1024;
  if (glb.byteLength > LIMIT) failed = true;
  console.log(`${id.padEnd(10)} ${String(Math.round(tris)).padStart(6)} tris  raw ${(raw.byteLength / 1024).toFixed(0).padStart(5)} KB → ${kb.toFixed(0).padStart(4)} KB${glb.byteLength > LIMIT ? '  OVER 500 KB!' : ''}`);
}
if (failed) process.exit(1);
