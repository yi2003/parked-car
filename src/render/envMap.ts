// Lightweight procedural image-based lighting. A tiny scene per lighting mood
// (gradient sky + sun + skyline silhouettes outdoors; a dim concrete box with
// rows of strip lights underground) is pre-filtered once with PMREMGenerator
// and used as scene.environment, so paint, rims and glass pick up believable
// reflections. Outdoors the photo sky replaces the gradient once it is loaded.

import * as THREE from 'three';
import type { Lighting } from '../levels/scenarios';

interface SkyDef {
  zenith: [number, number, number];
  horizon: [number, number, number];
  ground: [number, number, number];
  sun: [number, number, number];
  sunDir: [number, number, number];
  gain: number; // brightness of the photo sky
  skyline: number; // brightness of building silhouettes
}

const SKIES: Record<Exclude<Lighting, 'garage'>, SkyDef> = {
  day: { zenith: [0.16, 0.34, 0.75], horizon: [0.78, 0.85, 0.93], ground: [0.2, 0.19, 0.18], sun: [1, 0.93, 0.82], sunDir: [-0.45, 0.62, 0.3], gain: 1.15, skyline: 0.32 },
  overcast: { zenith: [0.52, 0.55, 0.6], horizon: [0.74, 0.76, 0.79], ground: [0.22, 0.21, 0.2], sun: [0.35, 0.35, 0.36], sunDir: [0.3, 1, 0.2], gain: 1.1, skyline: 0.3 },
  dusk: { zenith: [0.03, 0.04, 0.1], horizon: [0.85, 0.42, 0.22], ground: [0.05, 0.04, 0.04], sun: [1, 0.48, 0.2], sunDir: [-1, 0.35, -0.6], gain: 0.35, skyline: 0.05 },
};

const SKY_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize((modelMatrix * vec4(position, 1.0)).xyz);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const SKY_FRAG = /* glsl */ `
uniform vec3 zenith; uniform vec3 horizon; uniform vec3 ground; uniform vec3 sun; uniform vec3 sunDir;
uniform sampler2D photo; uniform float hasPhoto; uniform float gain;
varying vec3 vDir;
void main() {
  vec3 d = normalize(vDir);
  float h = d.y;
  vec3 c = h > 0.0 ? mix(horizon, zenith, pow(h, 0.55)) : mix(horizon * 0.55 + ground * 0.45, ground, pow(-h, 0.35));
  if (hasPhoto > 0.5 && h > 0.0) {
    vec2 uv = vec2(atan(d.z, d.x) * 0.15915494 + 0.5, asin(clamp(d.y, -1.0, 1.0)) * 0.31830989 + 0.5);
    c = textureLod(photo, uv, 0.0).rgb;
    c *= gain * (1.0 + 2.0 * pow(max(c.r, max(c.g, c.b)), 4.0)); // give the clipped clouds back some of their brightness
  }
  float s = max(dot(d, normalize(sunDir)), 0.0);
  c += sun * (pow(s, 900.0) * 80.0 + pow(s, 14.0) * 0.5);
  gl_FragColor = vec4(c, 1.0);
}`;

function rng(seed: number) {
  let s = seed;
  return () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646;
}

function outdoorScene(def: SkyDef, photo?: THREE.Texture): THREE.Scene {
  const scene = new THREE.Scene();
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(100, 48, 24),
    new THREE.ShaderMaterial({
      vertexShader: SKY_VERT,
      fragmentShader: SKY_FRAG,
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        zenith: { value: new THREE.Vector3(...def.zenith) },
        horizon: { value: new THREE.Vector3(...def.horizon) },
        ground: { value: new THREE.Vector3(...def.ground) },
        sun: { value: new THREE.Vector3(...def.sun) },
        sunDir: { value: new THREE.Vector3(...def.sunDir) },
        photo: { value: photo ?? null },
        hasPhoto: { value: photo ? 1 : 0 },
        gain: { value: def.gain },
      },
    }),
  );
  scene.add(sky);
  // Skyline: dark blocks around the horizon give reflections structure.
  const r = rng(7);
  const box = new THREE.BoxGeometry(1, 1, 1);
  for (let i = 0; i < 26; i++) {
    const a = (i / 26) * Math.PI * 2 + r() * 0.15;
    const dist = 45 + r() * 30;
    const h = 8 + r() * 26;
    const w = 10 + r() * 14;
    const g = def.skyline * (0.6 + r() * 0.7);
    const m = new THREE.Mesh(box, new THREE.MeshBasicMaterial({ color: new THREE.Color(g, g * 1.02, g * 1.06) }));
    m.scale.set(w, h, w * 0.6);
    m.position.set(Math.cos(a) * dist, h / 2 - 1.2, Math.sin(a) * dist);
    m.lookAt(0, h / 2 - 1.2, 0);
    scene.add(m);
  }
  // Ground disc slightly below the camera so lower hemispheres see asphalt, not sky.
  const ground = new THREE.Mesh(new THREE.CircleGeometry(95, 32), new THREE.MeshBasicMaterial({ color: new THREE.Color(...def.ground) }));
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -1.2;
  scene.add(ground);
  return scene;
}

function garageScene(): THREE.Scene {
  const scene = new THREE.Scene();
  const room = new THREE.Mesh(new THREE.BoxGeometry(60, 3.2, 60), [
    new THREE.MeshBasicMaterial({ color: new THREE.Color(0.06, 0.06, 0.06), side: THREE.BackSide }),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(0.06, 0.06, 0.06), side: THREE.BackSide }),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(0.05, 0.05, 0.05), side: THREE.BackSide }), // ceiling
    new THREE.MeshBasicMaterial({ color: new THREE.Color(0.035, 0.035, 0.036), side: THREE.BackSide }), // floor
    new THREE.MeshBasicMaterial({ color: new THREE.Color(0.06, 0.06, 0.06), side: THREE.BackSide }),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(0.06, 0.06, 0.06), side: THREE.BackSide }),
  ]);
  room.position.y = 0.4; // floor at -1.2, ceiling at 2.0 relative to the probe
  scene.add(room);
  const strip = new THREE.MeshBasicMaterial({ color: new THREE.Color(7, 7.3, 8) });
  const geo = new THREE.PlaneGeometry(0.25, 1.4);
  for (let x = -24; x <= 24; x += 6)
    for (let z = -24; z <= 24; z += 4) {
      const m = new THREE.Mesh(geo, strip);
      m.rotation.x = Math.PI / 2;
      m.position.set(x + ((z / 4) % 2) * 3, 1.98, z);
      scene.add(m);
    }
  // Pillars catch a little light.
  const pillar = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.14, 0.14, 0.13) });
  for (let x = -18; x <= 18; x += 9)
    for (let z = -18; z <= 18; z += 9) {
      if (Math.abs(x) < 2 && Math.abs(z) < 2) continue;
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.6, 3.2, 0.6), pillar);
      m.position.set(x, 0.4, z);
      scene.add(m);
    }
  return scene;
}

function disposeScene(scene: THREE.Scene) {
  scene.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.geometry) m.geometry.dispose();
    const mats = m.material ? (Array.isArray(m.material) ? m.material : [m.material]) : [];
    mats.forEach((x) => x.dispose());
  });
}

const cache = new Map<string, THREE.WebGLRenderTarget>();

/** Pre-filtered environment texture for a lighting mood (built once per renderer, then cached). */
export function environmentMap(renderer: THREE.WebGLRenderer, kind: Lighting, photo?: THREE.Texture): THREE.Texture {
  const key = photo ? `${kind}-photo` : kind;
  const hit = cache.get(key);
  if (hit) return hit.texture;
  const scene = kind === 'garage' ? garageScene() : outdoorScene(SKIES[kind], photo);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const rt = pmrem.fromScene(scene, kind === 'garage' ? 0.015 : 0.02, 0.1, 200);
  pmrem.dispose();
  disposeScene(scene);
  cache.set(key, rt);
  return rt.texture;
}

export function disposeEnvironmentMaps() {
  for (const rt of cache.values()) rt.dispose();
  cache.clear();
}
