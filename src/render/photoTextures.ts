// Photo surfaces and skies (public/textures, CC0 from Poly Haven; rebuilt by
// scripts/build-scene-textures.mjs). Files load on first use. Until they
// arrive, or if they never do, materials keep the procedural canvas textures
// from textures.ts, so the game is always playable.

import * as THREE from 'three';
import type { Lighting } from '../levels/scenarios';

export type Surface = 'asphalt' | 'sidewalk' | 'floor' | 'concrete' | 'brick' | 'grass' | 'bark';
export type SkyKind = Exclude<Lighting, 'garage'>;

interface SurfaceMaps {
  map: THREE.Texture;
  normalMap: THREE.Texture;
  roughnessMap?: THREE.Texture;
}

const HAS_ROUGHNESS: Partial<Record<Surface, true>> = { floor: true };
const BASE = `${import.meta.env?.BASE_URL ?? '/'}textures/`;

const files = new Map<string, Promise<THREE.Texture>>();

function load(name: string, color: boolean): Promise<THREE.Texture> {
  let p = files.get(name);
  if (!p) {
    p = new THREE.TextureLoader().loadAsync(`${BASE}${name}.webp`).then((t) => {
      t.colorSpace = color ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.anisotropy = 8;
      return t;
    });
    p.catch(() => files.delete(name)); // offline: try again next time
    files.set(name, p);
  }
  return p;
}

function surface(name: Surface): Promise<SurfaceMaps> {
  return Promise.all([load(name, true), load(`${name}-normal`, false), HAS_ROUGHNESS[name] ? load(`${name}-rough`, false) : undefined]).then(([map, normalMap, roughnessMap]) => ({ map, normalMap, roughnessMap }));
}

type Track = <T extends { dispose(): void }>(x: T) => T;

/**
 * Swap a material's procedural maps for a photo surface once it is loaded.
 * `repeat` is tiles per UV unit; `bump` scales the normal map. The clones only
 * share the image, and go away with the material's environment through `track`.
 */
export function applySurface(mat: THREE.MeshStandardMaterial, name: Surface, repeat: [number, number], track: Track, opts: { bump?: number; keepMap?: boolean } = {}) {
  let gone = false;
  track({ dispose: () => void (gone = true) });
  surface(name)
    .then((s) => {
      if (gone) return;
      const own = (t: THREE.Texture) => {
        const c = track(t.clone());
        c.repeat.set(...repeat);
        return c;
      };
      if (!opts.keepMap) mat.map = own(s.map);
      mat.normalMap = own(s.normalMap);
      mat.normalScale.setScalar(opts.bump ?? 1);
      if (s.roughnessMap) mat.roughnessMap = own(s.roughnessMap);
      mat.needsUpdate = true;
    })
    .catch(() => undefined); // keep the procedural look
}

/** Panorama for a lighting mood, turned so its sun matches the scene's sun light. */
export function loadSky(kind: SkyKind): Promise<THREE.Texture> {
  return load(`sky-${kind}`, true).then((t) => {
    t.mapping = THREE.EquirectangularReflectionMapping;
    t.wrapT = THREE.ClampToEdgeWrapping;
    return t;
  });
}
