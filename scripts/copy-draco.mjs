// Copies the Draco WASM decoder shipped with three.js into public/draco/ so
// DRACOLoader works offline and Blender .glb files with Draco compression load.
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'node_modules/three/examples/jsm/libs/draco/gltf');
const dst = join(root, 'public/draco');
if (!existsSync(src)) {
  console.warn('[copy-draco] three.js not installed yet, skipping');
} else {
  mkdirSync(dst, { recursive: true });
  cpSync(src, dst, { recursive: true });
  console.log('[copy-draco] Draco decoder copied to public/draco/');
}
