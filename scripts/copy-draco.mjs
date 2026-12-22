// Copies runtime WASM shipped in node_modules into public/ so the app works
// offline (and without third-party CDNs):
//   - the Draco decoder from three.js → public/draco/ (Blender .glb files);
//   - the MediaPipe vision runtime → public/mediapipe/ (webcam head tracking).
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const copies = [
  ['draco', 'node_modules/three/examples/jsm/libs/draco/gltf', 'public/draco', ['draco_decoder.js', 'draco_decoder.wasm', 'draco_wasm_wrapper.js']],
  ['mediapipe', 'node_modules/@mediapipe/tasks-vision/wasm', 'public/mediapipe', ['vision_wasm_internal.js', 'vision_wasm_internal.wasm']],
];
for (const [name, from, to, files] of copies) {
  const src = join(root, from);
  const dst = join(root, to);
  if (!existsSync(src)) {
    console.warn(`[copy-wasm] ${name} not installed yet, skipping`);
    continue;
  }
  mkdirSync(dst, { recursive: true });
  for (const f of files) cpSync(join(src, f), join(dst, f));
  console.log(`[copy-wasm] ${name} copied to ${to}/`);
}
