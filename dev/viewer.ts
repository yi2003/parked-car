// Dev-only asset viewer (npm run dev → /dev/vehicle-viewer.html): inspect a
// vehicle .glb or its procedural fallback under each lighting mood, check the
// node contract, and exercise steering, wheel spin and lamps.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { MODEL_SPECS, type ModelId } from '../src/levels/vehicles';
import { buildCar } from '../src/assets/carBuilder';
import { fetchVehicleGlb, LAYER_INTERIOR, rigFromObject, type VehicleRig } from '../src/assets/vehicleLoader';
import { environmentMap } from '../src/render/envMap';
import type { Lighting } from '../src/levels/scenarios';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const params = new URLSearchParams(location.search);
const canvas = $('c') as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(35, 1, 0.05, 200);
camera.layers.enable(LAYER_INTERIOR);
const controls = new OrbitControls(camera, canvas);
controls.target.set(0, 0.7, 1.4);
camera.position.set(5.5, 2.2, 6.5);
const sun = new THREE.DirectionalLight(0xfff4e0, 2.2);
sun.position.set(-4, 9, 3);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -5, right: 5, top: 5, bottom: -5 });
sun.shadow.normalBias = 0.02;
const hemi = new THREE.HemisphereLight(0xe4f1ff, 0x5b5648, 0.35);
const ground = new THREE.Mesh(new THREE.CircleGeometry(30, 64), new THREE.MeshStandardMaterial({ color: 0x55585c, roughness: 0.92 }));
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(sun, hemi, ground);

let rig: VehicleRig | null = null;
const state = { steer: 0, spin: 0, brake: false, reverse: false, steerOn: false };

async function load() {
  const id = ($('model') as HTMLSelectElement).value as ModelId;
  const src = ($('src') as HTMLSelectElement).value;
  const spec = MODEL_SPECS[id];
  if (rig) scene.remove(rig.root);
  let obj: THREE.Group | null = null;
  if (src === 'glb') obj = await fetchVehicleGlb(id).then((g) => (g ? (g.clone(true) as THREE.Group) : null));
  const source = obj ? 'glb' : 'procedural';
  if (!obj) obj = buildCar(spec, { detail: 'low' });
  rig = rigFromObject(spec as never, obj, source);
  scene.add(rig.root);
  let tris = 0;
  let meshes = 0;
  rig.root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) {
      meshes++;
      const g = m.geometry;
      tris += (g.index ? g.index.count : g.getAttribute('position').count) / 3;
    }
  });
  $('info').textContent = `${id} · ${source} · ${meshes} meshes · ${Math.round(tris / 1000)}k tris${rig.warnings.length ? ' · ' + rig.warnings.join('; ') : ''}`;
  (window as unknown as { viewerReady: boolean }).viewerReady = true;
}

function setEnv() {
  const kind = ($('env') as HTMLSelectElement).value as Lighting;
  scene.environment = environmentMap(renderer, kind);
  scene.background = new THREE.Color(kind === 'garage' ? 0x15171a : kind === 'dusk' ? 0x2b2a45 : 0xa9cdf0);
  sun.intensity = kind === 'garage' ? 0.4 : kind === 'dusk' ? 0.5 : kind === 'overcast' ? 0.9 : 2.4;
}

for (const [id, key] of [['steer', 'steerOn'], ['brake', 'brake'], ['rev', 'reverse']] as const)
  $(id).onclick = () => (state[key] = !state[key]);
for (const id of ['model', 'src']) $(id).onchange = load;
$('env').onchange = setEnv;
for (const k of ['model', 'src', 'env']) if (params.get(k)) ($(k) as HTMLSelectElement).value = params.get(k)!;
if (params.get('fov')) camera.fov = Number(params.get('fov'));
if (params.get('cam')) {
  const [x, y, z, tx, ty, tz] = params.get('cam')!.split(',').map(Number);
  camera.position.set(x, y, z);
  controls.target.set(tx, ty, tz);
}
setEnv();
load();

const clock = new THREE.Clock();
renderer.setAnimationLoop(() => {
  const dt = clock.getDelta();
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (canvas.width !== Math.floor(w * renderer.getPixelRatio())) {
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  if (rig) {
    state.steer = state.steerOn ? Math.sin(performance.now() / 900) * 0.6 : 0;
    state.spin += dt * 3;
    rig.steerFL.rotation.y = state.steer;
    rig.steerFR.rotation.y = state.steer * 0.85;
    for (const wh of rig.wheels) wh.rotation.x = state.spin;
    if (rig.steeringWheel) rig.steeringWheel.rotation.z = -state.steer * 15;
    for (const m of rig.lights.brake) m.emissiveIntensity = state.brake ? 3.2 : 0.35;
    for (const m of rig.lights.reverse) m.emissiveIntensity = state.reverse ? 2.6 : 0;
  }
  controls.update();
  renderer.render(scene, camera);
});
(window as unknown as { viewer: unknown }).viewer = { camera, controls, state, scene };
