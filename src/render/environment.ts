// Procedural 3D environments built straight from a scenario's metric layout:
// asphalt/concrete ground (grain + stains), painted markings, raised 0.15 m
// curbs, parked cars instanced from the vehicle .glb models with per-car paint
// and contact shadows, wheel stops, pillars, walls, bollards, garage ceiling +
// lights, merged buildings (storefront with backlit windows, ledges, cornices,
// setbacks), instanced trees, the street/lot props (src/render/props.ts) and
// the ramp tunnel traffic leaves garages through.

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { BuiltScenario, Decor, Marking, ObstacleDef } from '../levels/scenarios';
import { bodyCenterOffset } from '../levels/vehicles';
import { batchMaterials, carBatch, modelForObstacle } from '../assets/carBatches';
import type { ModelId } from '../levels/vehicles';
import {
  arrowTexture,
  asphaltRoughnessTexture,
  asphaltTexture,
  brickTexture,
  concreteTexture,
  contactShadowTexture,
  garageFloorTexture,
  grassTexture,
  groundPatchTexture,
  pillarTexture,
  roofTexture,
  sidewalkTexture,
  textTexture,
  wornPaintTexture,
} from './textures';
import { facadeMaps, foliageMaterial, storefrontMaps } from './facades';
import { applySurface } from './photoTextures';
import { buildProps } from './props';

/** Light thrown back up from the garage floor, which no lamp under the ceiling provides. */
const BOUNCE = 0x34363a;

/** Render layers: 0 world, 1 ceiling-only (hidden from top/orbit views), 2 backup guides, 3 learn overlays. */
export const LAYER_CEILING = 1;
export const LAYER_BACKUP = 2;
export const LAYER_OVERLAY = 3;

/** A side mirror housing in the world, with the heading of its car. */
export interface MirrorSpot {
  pos: THREE.Vector3;
  heading: number;
}

export interface Environment {
  group: THREE.Group;
  lights: THREE.Light[];
  sun: THREE.DirectionalLight | null;
  /** Volumes the chase camera must stay out of (awnings, umbrellas, canopies, lamp heads, tree crowns). */
  keepOut: THREE.Box3[];
  /** Side mirrors of the parked cars, to line your own mirror up with. */
  mirrors: MirrorSpot[];
  dispose(): void;
}

const Y_MARK = 0.004;

function markingGeometry(m: Marking): THREE.BufferGeometry[] {
  const dx = m.b.x - m.a.x;
  const dz = m.b.z - m.a.z;
  const len = Math.hypot(dx, dz);
  const heading = Math.atan2(dx, dz);
  const pieces: [number, number][] = [];
  if (m.dashed) for (let s = 0; s < len; s += 6) pieces.push([s, Math.min(len, s + 3)]);
  else pieces.push([0, len]);
  return pieces.map(([s0, s1]) => {
    const g = new THREE.PlaneGeometry(m.width, s1 - s0);
    g.rotateX(-Math.PI / 2);
    g.rotateY(heading);
    const mid = (s0 + s1) / 2;
    g.translate(m.a.x + (dx / len) * mid, Y_MARK, m.a.z + (dz / len) * mid);
    worldUV(g, 'y');
    return g;
  });
}

/** Wheeled bin or dumpster: ribbed body, dark overhanging lid and wheels, all inside its collision box. */
function binGeometry(w: number, h: number, l: number) {
  const parts: THREE.BufferGeometry[] = [];
  const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, shade: number) => {
    g.translate(x, y, z);
    const n = g.getAttribute('position').count;
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3).fill(shade), 3));
    parts.push(g);
  };
  const top = h - 0.08;
  add(new THREE.BoxGeometry(w - 0.1, top - 0.14, l - 0.1), 0, (top + 0.14) / 2, 0, 0.9);
  add(new THREE.BoxGeometry(w - 0.02, 0.06, l - 0.02), 0, top - 0.06, 0, 1); // rim
  add(new THREE.BoxGeometry(w, 0.08, l), 0, h - 0.04, 0, 0.35); // lid
  const ribs = Math.max(2, Math.round(l / 0.35));
  for (let i = 0; i < ribs; i++) add(new THREE.BoxGeometry(w - 0.04, top - 0.3, 0.05), 0, top / 2 + 0.05, (l - 0.2) * (i / (ribs - 1) - 0.5), 1);
  for (const x of [-1, 1]) for (const z of [-1, 1]) add(new THREE.CylinderGeometry(0.08, 0.08, 0.05, 12).rotateZ(Math.PI / 2), x * (w / 2 - 0.12), 0.08, z * (l / 2 - 0.14), 0.1);
  const merged = mergeGeometries(parts)!;
  parts.forEach((g) => g.dispose());
  return merged;
}

/** Texture coordinates in meters, seen along one axis or (null) along each face's own normal. */
function worldUV(g: THREE.BufferGeometry, along: 'y' | null = null) {
  const p = g.getAttribute('position');
  const n = g.getAttribute('normal');
  const uv = g.getAttribute('uv') as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    if (along === 'y' || Math.abs(n.getY(i)) > 0.7) uv.setXY(i, p.getX(i), -p.getZ(i));
    else uv.setXY(i, Math.abs(n.getX(i)) > 0.7 ? p.getZ(i) : p.getX(i), p.getY(i));
  }
  return g;
}

/**
 * Hide the repeat of a small photo tile over a whole street: mix in a second,
 * larger and turned copy, and let the big stain map (aoMap) darken the paint
 * itself rather than only the ambient light.
 */
function breakTiling(mat: THREE.MeshStandardMaterial) {
  mat.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader.replace(
      '#include <map_fragment>',
      /* glsl */ `
      vec4 nearTile = texture2D(map, vMapUv);
      vec4 farTile = texture2D(map, mat2(0.31, 0.21, -0.21, 0.31) * vMapUv);
      diffuseColor *= mix(nearTile, farTile, 0.45);
      diffuseColor.rgb *= mix(0.62, 1.06, texture2D(aoMap, vAoMapUv).r);`,
    );
  };
}

function polyShape(poly: { x: number; z: number }[]) {
  const shape = new THREE.Shape();
  // Shape (x, -z) then rotateX(-90°) maps back to world (x, z) with extrusion up +Y.
  shape.moveTo(poly[0].x, -poly[0].z);
  for (let i = 1; i < poly.length; i++) shape.lineTo(poly[i].x, -poly[i].z);
  shape.closePath();
  return shape;
}

export function buildEnvironment(b: BuiltScenario): Environment {
  const L = b.layout;
  const group = new THREE.Group();
  group.name = 'environment';
  const disposables: { dispose(): void }[] = [];
  const track = <T extends { dispose(): void }>(x: T) => (disposables.push(x), x);
  const garage = L.lighting === 'garage';

  // Ground.
  const gw = L.ground.maxX - L.ground.minX;
  const gl = L.ground.maxZ - L.ground.minZ;
  const groundTex = (L.ground.surface === 'concrete' ? garageFloorTexture() : asphaltTexture()).clone();
  groundTex.needsUpdate = true;
  groundTex.repeat.set(gw / 8, gl / 8);
  track(groundTex);
  // Fine grain in the roughness channel, large stains/repairs as ambient occlusion.
  const roughTex = asphaltRoughnessTexture().clone();
  roughTex.needsUpdate = true;
  roughTex.repeat.set(gw / 5, gl / 5);
  track(roughTex);
  const patchTex = groundPatchTexture().clone();
  patchTex.needsUpdate = true;
  patchTex.repeat.set(gw / 36, gl / 36);
  track(patchTex);
  const groundMat = track(
    new THREE.MeshStandardMaterial({
      map: groundTex,
      roughnessMap: roughTex,
      aoMap: patchTex,
      aoMapIntensity: 1,
      roughness: garage ? 0.82 : 1,
      metalness: 0,
    }),
  );
  breakTiling(groundMat);
  if (L.ground.surface === 'concrete') applySurface(groundMat, 'floor', [gw / 5, gl / 5], track, { bump: 0.6 });
  else applySurface(groundMat, 'asphalt', [gw / 3, gl / 3], track, { bump: 0.8 });
  const ground = new THREE.Mesh(track(new THREE.PlaneGeometry(gw, gl)), groundMat);
  ground.rotation.x = -Math.PI / 2;
  ground.position.set((L.ground.minX + L.ground.maxX) / 2, 0, (L.ground.minZ + L.ground.maxZ) / 2);
  ground.receiveShadow = true;
  group.add(ground);

  // Markings (merged per color).
  const byColor = new Map<string, THREE.BufferGeometry[]>();
  for (const m of L.markings) {
    const arr = byColor.get(m.color) ?? [];
    arr.push(...markingGeometry(m));
    byColor.set(m.color, arr);
  }
  const markColor = { white: 0xf3f3ee, yellow: 0xf2c200, blue: 0x2f6fd6 };
  for (const [color, geos] of byColor) {
    const merged = track(mergeGeometries(geos)!);
    geos.forEach((g) => g.dispose());
    const mesh = new THREE.Mesh(merged, track(new THREE.MeshStandardMaterial({ color: markColor[color as keyof typeof markColor], roughness: 0.7, map: wornPaintTexture(), polygonOffset: true, polygonOffsetFactor: -2 })));
    mesh.receiveShadow = true;
    group.add(mesh);
  }

  // Curbs: raised slabs with a concrete face.
  for (const c of L.curbs) {
    const geo = track(new THREE.ExtrudeGeometry(polyShape(c.poly), { depth: c.height, bevelEnabled: false }));
    geo.rotateX(-Math.PI / 2);
    const topTex = (c.surface === 'grass' ? grassTexture() : sidewalkTexture()).clone();
    topTex.needsUpdate = true;
    topTex.repeat.set(0.5, 0.5);
    track(topTex);
    const top = track(new THREE.MeshStandardMaterial({ map: topTex, roughness: 0.9 }));
    if (c.surface === 'grass') applySurface(top, 'grass', [1 / 2.4, 1 / 2.4], track);
    else applySurface(top, 'sidewalk', [1 / 2.4, 1 / 2.4], track);
    const side = track(new THREE.MeshStandardMaterial({ color: 0xbdbab2, roughness: 0.85 }));
    applySurface(side, 'concrete', [0.5, 0.5], track);
    const mesh = new THREE.Mesh(geo, [top, side]);
    mesh.receiveShadow = true;
    mesh.castShadow = true;
    group.add(mesh);
  }

  // Parked cars (instanced per model and part) with contact shadows.
  const cars = L.obstacles.filter((o) => o.kind === 'car' || o.kind === 'luxury');
  const mirrors: MirrorSpot[] = [];
  if (cars.length) group.add(buildInstancedCars(cars, track, mirrors));

  // Concrete wheel stops (visual only).
  const stops = L.decor.filter((d): d is Extract<Decor, { type: 'wheelStop' }> => d.type === 'wheelStop');
  if (stops.length) {
    const geo = track(new RoundedBoxGeometry(1.75, 0.12, 0.15, 2, 0.03));
    geo.translate(0, 0.06, 0);
    const mat = track(new THREE.MeshStandardMaterial({ map: concreteTexture(), color: garage ? 0xd8c34a : 0xd0cfca, roughness: 0.9 }));
    const inst = new THREE.InstancedMesh(geo, mat, stops.length);
    const m4 = new THREE.Matrix4();
    stops.forEach((st, i) => inst.setMatrixAt(i, m4.makeRotationY(st.heading).setPosition(st.x, 0, st.z)));
    inst.castShadow = inst.receiveShadow = true;
    group.add(inst);
  }

  // Pillars (instanced).
  const pillars = L.obstacles.filter((o) => o.kind === 'pillar');
  if (pillars.length) {
    const h = pillars[0].height;
    const geo = track(new THREE.BoxGeometry(0.6, h, 0.6));
    geo.translate(0, h / 2, 0);
    const mat = track(new THREE.MeshStandardMaterial({ map: pillarTexture(), roughness: 0.85 }));
    applySurface(mat, 'concrete', [0.3, 1], track, { keepMap: true, bump: 1.5 });
    const inst = new THREE.InstancedMesh(geo, mat, pillars.length);
    const m4 = new THREE.Matrix4();
    pillars.forEach((p, i) => {
      if (p.shape.type !== 'box') return;
      m4.makeRotationY(p.shape.heading).setPosition(p.shape.cx, 0, p.shape.cz);
      inst.setMatrixAt(i, m4);
    });
    inst.castShadow = inst.receiveShadow = true;
    group.add(inst);
  }

  // Walls, bins, bollards, meters, lamps.
  const wallMat = track(new THREE.MeshStandardMaterial({ map: garage ? concreteTexture() : brickTexture(), roughness: 0.92 }));
  wallMat.map!.repeat.set(1 / 2.7, 1 / 2.7);
  if (garage) applySurface(wallMat, 'concrete', [1 / 2.7, 1 / 2.7], track, { bump: 1.5 });
  else applySurface(wallMat, 'brick', [1 / 1.5, 1 / 1.5], track);
  for (const o of L.obstacles) {
    if (o.decor) continue; // drawn with the street props
    if (o.id === 'wall-end' && L.traffic && o.shape.type === 'box') {
      group.add(buildRampWall(o, L.traffic.lanes[0].path[0].x, wallMat, track));
    } else if (o.kind === 'wall' && o.shape.type === 'box') {
      const s = o.shape;
      const geo = track(worldUV(new THREE.BoxGeometry(s.w, o.height, s.l)));
      const mesh = new THREE.Mesh(geo, wallMat);
      mesh.position.set(s.cx, o.height / 2, s.cz);
      mesh.rotation.y = s.heading;
      mesh.castShadow = mesh.receiveShadow = true;
      group.add(mesh);
    } else if (o.kind === 'bin' && o.shape.type === 'box') {
      const s = o.shape;
      const mesh = new THREE.Mesh(track(binGeometry(s.w, o.height, s.l)), track(new THREE.MeshStandardMaterial({ color: o.color ?? 0x334455, vertexColors: true, roughness: 0.6, metalness: 0.2 })));
      mesh.position.set(s.cx, 0, s.cz);
      mesh.rotation.y = s.heading;
      mesh.castShadow = true;
      group.add(mesh);
    } else if (o.kind === 'bollard' && o.shape.type === 'circle') {
      group.add(buildPost(o, track));
    }
  }

  // Garage ceiling: one-sided plane facing down, so top-down / orbit views see through it.
  if (L.ceiling) {
    const cw = L.bounds.maxX - L.bounds.minX + 2;
    const cl = L.ground.maxZ - L.ground.minZ;
    const ceilMat = track(new THREE.MeshStandardMaterial({ map: concreteTexture(), color: 0xa8a8a4, emissive: BOUNCE, roughness: 1, side: THREE.FrontSide }));
    applySurface(ceilMat, 'concrete', [cw / 2.7, cl / 2.7], track, { bump: 1.5 });
    const ceil = new THREE.Mesh(track(new THREE.PlaneGeometry(cw, cl)), ceilMat);
    ceil.rotation.x = Math.PI / 2; // normal points down
    ceil.position.set((L.bounds.minX + L.bounds.maxX) / 2, L.ceiling, (L.ground.minZ + L.ground.maxZ) / 2);
    ceil.layers.set(LAYER_CEILING);
    ceil.receiveShadow = true;
    group.add(ceil);
    // Exposed beams over the pillar lines.
    const beamMat = track(new THREE.MeshStandardMaterial({ color: 0x8f8f8c, emissive: BOUNCE, roughness: 1 }));
    for (const o of pillars.filter((p, i) => i % 2 === 0)) {
      if (o.shape.type !== 'box') continue;
      const beam = new THREE.Mesh(track(new THREE.BoxGeometry(cw, 0.3, 0.4)), beamMat);
      beam.position.set((L.bounds.minX + L.bounds.maxX) / 2, L.ceiling - 0.15, o.shape.cz);
      beam.layers.set(LAYER_CEILING);
      group.add(beam);
    }
  }

  // Decor.
  const fixtureMat = track(new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xe8f0ff, emissiveIntensity: 1.6 }));
  const lampHeadMat = track(new THREE.MeshStandardMaterial({ color: 0x222222, emissive: 0xffd9a0, emissiveIntensity: { day: 0.35, overcast: 0.9, dusk: 2.4, garage: 1.6 }[L.lighting] }));
  const trunkMat = track(new THREE.MeshStandardMaterial({ color: 0x8a7a68, roughness: 1 }));
  const leafMat = track(new THREE.MeshStandardMaterial({ color: 0x3f6f35, roughness: 0.95 }));
  const lights: THREE.Light[] = [];
  const buildings = L.decor.filter((d): d is Extract<Decor, { type: 'building' }> => d.type === 'building');
  if (buildings.length) group.add(buildBuildings(buildings, track, { day: 0.22, overcast: 0.5, dusk: 1.1, garage: 0.6 }[L.lighting]));
  const trees = L.decor.filter((d): d is Extract<Decor, { type: 'tree' }> => d.type === 'tree');
  if (trees.length) group.add(buildTrees(trees, trunkMat, track));
  for (const d of L.decor) {
    if (d.type === 'building' || d.type === 'tree' || d.type === 'wheelStop') continue;
    group.add(buildDecor(d, L.ceiling ?? 0, { fixtureMat: d.type === 'lamp' ? lampHeadMat : fixtureMat, trunkMat, leafMat }, track, lights, L.lighting));
  }
  for (const l of lights) group.add(l);
  const props = buildProps(b, track);
  group.add(props.group);

  return {
    group,
    lights,
    keepOut: props.keepOut,
    mirrors,
    sun: null,
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}

function buildPost(o: ObstacleDef, track: <T extends { dispose(): void }>(x: T) => T): THREE.Object3D {
  const s = o.shape as { cx: number; cz: number; r: number };
  const g = new THREE.Group();
  g.position.set(s.cx, 0, s.cz);
  if (o.label === 'Parking meter') {
    const pole = new THREE.Mesh(track(new THREE.CylinderGeometry(0.04, 0.05, 1.05, 10)), track(new THREE.MeshStandardMaterial({ color: 0x4a4f55, metalness: 0.6, roughness: 0.4 })));
    pole.position.y = 0.15 + 0.52;
    const head = new THREE.Mesh(track(new THREE.BoxGeometry(0.2, 0.32, 0.16)), track(new THREE.MeshStandardMaterial({ color: 0x2d6a4f, metalness: 0.3, roughness: 0.5 })));
    head.position.y = 1.32;
    g.add(pole, head);
  } else if (o.label === 'Street lamp') {
    const pole = new THREE.Mesh(track(new THREE.CylinderGeometry(0.07, 0.1, o.height, 10)), track(new THREE.MeshStandardMaterial({ color: 0x3a3e44, metalness: 0.6, roughness: 0.45 })));
    pole.position.y = o.height / 2 + 0.15;
    g.add(pole);
  } else {
    const yellow = new THREE.Mesh(track(new THREE.CylinderGeometry(s.r, s.r, o.height, 14)), track(new THREE.MeshStandardMaterial({ color: 0xf2c200, roughness: 0.55 })));
    yellow.position.y = o.height / 2 + 0.15;
    const band = new THREE.Mesh(track(new THREE.CylinderGeometry(s.r + 0.004, s.r + 0.004, 0.08, 14)), track(new THREE.MeshStandardMaterial({ color: 0x111111 })));
    band.position.y = o.height * 0.75 + 0.15;
    g.add(yellow, band);
  }
  g.traverse((c) => (c.castShadow = true));
  return g;
}

function buildDecor(
  d: Decor,
  ceiling: number,
  m: { fixtureMat: THREE.Material; trunkMat: THREE.Material; leafMat: THREE.Material },
  track: <T extends { dispose(): void }>(x: T) => T,
  lights: THREE.Light[],
  lighting: string,
): THREE.Object3D {
  switch (d.type) {
    case 'lamp': {
      const g = new THREE.Group();
      const arm = new THREE.Mesh(track(new THREE.BoxGeometry(1.2, 0.08, 0.12)), track(new THREE.MeshStandardMaterial({ color: 0x3a3e44, metalness: 0.6 })));
      arm.position.set(d.heading * 0.55, 4.6, 0);
      const head = new THREE.Mesh(track(new THREE.BoxGeometry(0.5, 0.1, 0.25)), m.fixtureMat);
      head.position.set(d.heading * 1.05, 4.52, 0);
      g.add(arm, head);
      g.position.set(d.x, 0.15, d.z);
      if (lighting === 'dusk') {
        const pl = new THREE.PointLight(0xffd9a0, 18, 16, 1.6);
        pl.position.set(d.x + d.heading * 1.05, 4.3, d.z);
        lights.push(pl);
      }
      return g;
    }
    case 'ceilingLight': {
      const fixture = new THREE.Mesh(track(new THREE.BoxGeometry(0.18, 0.06, 1.3)), m.fixtureMat);
      fixture.position.set(d.x, ceiling - 0.04, d.z);
      fixture.rotation.y = d.heading;
      fixture.layers.set(LAYER_CEILING);
      return fixture;
    }
    case 'arrow': {
      const mesh = new THREE.Mesh(track(new THREE.PlaneGeometry(0.9, 1.8)), track(new THREE.MeshStandardMaterial({ map: arrowTexture(), transparent: true, roughness: 0.7, polygonOffset: true, polygonOffsetFactor: -2 })));
      mesh.rotation.set(-Math.PI / 2, d.heading + Math.PI, 0, 'YXZ'); // arrow tip points along heading
      mesh.position.set(d.x, Y_MARK, d.z);
      return mesh;
    }
    case 'building':
    case 'tree':
    case 'wheelStop':
    case 'prop':
    case 'awning':
    case 'sign':
    case 'storeCanopy':
    case 'crosswalk':
    case 'curbPaint':
    case 'manhole':
    case 'leaves':
      return new THREE.Group(); // merged / instanced elsewhere
    case 'text': {
      const mesh = new THREE.Mesh(track(new THREE.PlaneGeometry(2.4, 0.6)), track(new THREE.MeshStandardMaterial({ map: textTexture(d.text), transparent: true, roughness: 0.7, polygonOffset: true, polygonOffsetFactor: -2 })));
      mesh.rotation.set(-Math.PI / 2, d.heading + Math.PI, 0, 'YXZ'); // reads upright for a driver facing heading
      mesh.position.set(d.x, Y_MARK, d.z);
      return mesh;
    }
  }
}

type Track = <T extends { dispose(): void }>(x: T) => T;

function buildInstancedCars(cars: ObstacleDef[], track: Track, mirrors: MirrorSpot[]): THREE.Group {
  const g = new THREE.Group();
  g.name = 'parked-cars';
  const mats = batchMaterials();
  Object.values(mats).forEach((m) => track(m));
  const byModel = new Map<ModelId, ObstacleDef[]>();
  for (const c of cars) {
    if (c.shape.type !== 'box') continue;
    const id = modelForObstacle(c.id, c.kind, c.shape.l);
    byModel.set(id, [...(byModel.get(id) ?? []), c]);
  }
  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const color = new THREE.Color();
  const shadowMats: THREE.Matrix4[] = [];
  for (const [id, list] of byModel) {
    const batch = carBatch(id);
    const spec = batch.spec;
    const parts = (['paint', 'glass', 'matte', 'shiny'] as const).map((k) => {
      const mesh = new THREE.InstancedMesh(batch[k], mats[k], list.length);
      mesh.name = `parked-${id}-${k}`;
      mesh.castShadow = k === 'paint'; // the body shell carries the silhouette; contact shadows do the rest
      mesh.receiveShadow = true;
      return mesh;
    });
    list.forEach((c, i) => {
      const s = c.shape as Extract<ObstacleDef['shape'], { type: 'box' }>;
      // Stretch the model to the obstacle's collision footprint so what you see is what you hit.
      const sx = s.w / spec.width;
      const sz = s.l / spec.length;
      q.setFromAxisAngle(up, s.heading);
      const off = bodyCenterOffset(spec) * sz;
      const pos = new THREE.Vector3(s.cx - Math.sin(s.heading) * off, 0, s.cz - Math.cos(s.heading) * off);
      m4.compose(pos, q, new THREE.Vector3(sx, 1, sz));
      for (const p of parts) p.setMatrixAt(i, m4);
      if (batch.mirror) for (const side of [1, -1]) mirrors.push({ pos: batch.mirror.clone().setX(batch.mirror.x * side).applyMatrix4(m4), heading: s.heading });
      parts[0].setColorAt(i, color.setHex(c.color ?? 0xaaaaaa));
      shadowMats.push(new THREE.Matrix4().compose(new THREE.Vector3(s.cx, 0.012, s.cz), q, new THREE.Vector3(s.w * 1.12, 1, s.l * 1.06)));
    });
    for (const p of parts) {
      p.computeBoundingSphere();
      g.add(p);
    }
  }
  g.add(contactShadows(shadowMats, track));
  return g;
}

/** Soft dark footprints under cars (one instanced, depth-write-free quad each). */
export function contactShadows(mats: THREE.Matrix4[], track: Track): THREE.InstancedMesh {
  const geo = track(new THREE.PlaneGeometry(1, 1));
  geo.rotateX(-Math.PI / 2);
  const mat = track(
    new THREE.MeshBasicMaterial({ color: 0x000000, alphaMap: contactShadowTexture(), transparent: true, opacity: 0.55, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4 }),
  );
  const inst = new THREE.InstancedMesh(geo, mat, Math.max(1, mats.length));
  mats.forEach((m, i) => inst.setMatrixAt(i, m));
  inst.count = mats.length;
  inst.renderOrder = 1;
  inst.name = 'contact-shadows';
  return inst;
}

/**
 * Garage end wall with the ramp portal that traffic drives into: the wall in
 * three pieces around the opening and a dark tunnel behind it. Collision is
 * unchanged (the player still meets a solid wall).
 */
function buildRampWall(o: ObstacleDef, laneX: number, wallMat: THREE.Material, track: Track): THREE.Group {
  const s = o.shape as Extract<ObstacleDef['shape'], { type: 'box' }>;
  const g = new THREE.Group();
  const x0 = s.cx - s.w / 2;
  const x1 = s.cx + s.w / 2;
  const p0 = laneX - 1.75;
  const p1 = laneX + 1.75;
  const H = o.height;
  const portalH = Math.min(H - 0.12, 2.28);
  const piece = (a: number, b: number, y0: number, y1: number) => {
    const m = new THREE.Mesh(track(worldUV(new THREE.BoxGeometry(b - a, y1 - y0, s.l).translate((a + b) / 2, (y0 + y1) / 2, 0))), wallMat);
    m.position.z = s.cz;
    m.castShadow = m.receiveShadow = true;
    g.add(m);
  };
  piece(x0, p0, 0, H);
  piece(p1, x1, 0, H);
  piece(p0, p1, portalH, H);
  // Tunnel: dark inside, sloping up out of sight.
  const depth = 12;
  const tunnel = new THREE.Mesh(track(new THREE.BoxGeometry(p1 - p0 + 0.6, portalH + 0.4, depth)), track(new THREE.MeshStandardMaterial({ color: 0x0c0d0f, roughness: 1, side: THREE.BackSide })));
  tunnel.position.set(laneX, (portalH + 0.4) / 2 - 0.02, s.cz + s.l / 2 + depth / 2);
  g.add(tunnel);
  // Yellow/black hazard frame around the opening.
  const hz = track(new THREE.MeshStandardMaterial({ color: 0xf2c200, roughness: 0.6 }));
  for (const x of [p0 - 0.06, p1 + 0.06]) {
    const m = new THREE.Mesh(track(new THREE.BoxGeometry(0.12, portalH, 0.04)), hz);
    m.position.set(x, portalH / 2, s.cz - s.l / 2 - 0.02);
    g.add(m);
  }
  const top = new THREE.Mesh(track(new THREE.BoxGeometry(p1 - p0 + 0.24, 0.1, 0.04)), hz);
  top.position.set(laneX, portalH + 0.05, s.cz - s.l / 2 - 0.02);
  g.add(top);
  return g;
}

// ---------------------------------------------------------------------------
// Buildings: one merged mesh per material (storefront, facade, trim, roof)
// ---------------------------------------------------------------------------

class QuadSoup {
  pos: number[] = [];
  nrm: number[] = [];
  uv: number[] = [];
  /** Axis-aligned quad: corner + two edge vectors; UVs in meters / tile size. */
  quad(o: THREE.Vector3, u: THREE.Vector3, v: THREE.Vector3, tile: [number, number], uv0: [number, number] = [0, 0]) {
    const n = new THREE.Vector3().crossVectors(u, v).normalize();
    const lu = u.length() / tile[0];
    const lv = v.length() / tile[1];
    const P = [o, o.clone().add(u), o.clone().add(u).add(v), o.clone().add(v)];
    const T = [
      [uv0[0], uv0[1]],
      [uv0[0] + lu, uv0[1]],
      [uv0[0] + lu, uv0[1] + lv],
      [uv0[0], uv0[1] + lv],
    ];
    for (const i of [0, 1, 2, 0, 2, 3]) {
      this.pos.push(P[i].x, P[i].y, P[i].z);
      this.nrm.push(n.x, n.y, n.z);
      this.uv.push(T[i][0], T[i][1]);
    }
  }
  /** Box side faces (no bottom); top optional into `top`. */
  box(cx: number, y0: number, cz: number, w: number, h: number, l: number, tile: [number, number], top?: QuadSoup, topTile: [number, number] = [8, 8], vOffset = 0) {
    const x0 = cx - w / 2;
    const z0 = cz - l / 2;
    const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
    const up = V(0, h, 0);
    this.quad(V(x0, y0, z0 + l), V(w, 0, 0), up, tile, [0, vOffset]); // +Z face
    this.quad(V(x0 + w, y0, z0), V(-w, 0, 0), up, tile, [0, vOffset]); // -Z face
    this.quad(V(x0 + w, y0, z0 + l), V(0, 0, -l), up, tile, [0, vOffset]); // +X face
    this.quad(V(x0, y0, z0), V(0, 0, l), up, tile, [0, vOffset]); // -X face
    top?.quad(V(x0, y0 + h, z0 + l), V(w, 0, 0), V(0, 0, -l), topTile);
  }
  geometry(): THREE.BufferGeometry | null {
    if (!this.pos.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    return g;
  }
}

function hash(n: number) {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

function buildBuildings(list: Extract<Decor, { type: 'building' }>[], track: Track, windowGlow: number): THREE.Group {
  const g = new THREE.Group();
  g.name = 'buildings';
  const facades = new Map<number, { store: QuadSoup; upper: QuadSoup }>();
  const trim = new QuadSoup();
  const roof = new QuadSoup();
  const GROUND = 4.2;
  list.forEach((b, i) => {
    let f = facades.get(b.color);
    if (!f) facades.set(b.color, (f = { store: new QuadSoup(), upper: new QuadSoup() }));
    const r1 = hash(i + b.cx * 0.37 + b.cz * 0.11);
    const r2 = hash(i * 7.3 + 1);
    // Ground floor: storefront, set back slightly under a projecting ledge.
    f.store.box(b.cx, 0, b.cz, b.w - 0.3, GROUND, b.l - 0.3, [8, GROUND]);
    trim.box(b.cx, GROUND - 0.05, b.cz, b.w + 0.25, 0.35, b.l + 0.25, [4, 4], roof, [6, 6]);
    // Upper floors, optional setback tier on taller blocks.
    const tier = b.h > 13 && r1 > 0.35;
    const h1 = tier ? b.h * (0.62 + r2 * 0.12) : b.h;
    f.upper.box(b.cx, GROUND + 0.3, b.cz, b.w, h1 - GROUND - 0.3, b.l, [8, 9.6]);
    trim.box(b.cx, h1 - 0.05, b.cz, b.w + 0.45, 0.32, b.l + 0.45, [4, 4]); // cornice
    trim.box(b.cx, h1 + 0.27, b.cz, b.w + 0.1, 0.55, b.l + 0.1, [4, 4], roof, [6, 6]); // parapet
    if (tier) {
      const inset = 2 + r2 * 1.5;
      f.upper.box(b.cx, h1 + 0.27, b.cz, b.w - inset * 2, b.h - h1, b.l - inset * 2, [8, 9.6], undefined, [8, 8], 0.35);
      trim.box(b.cx, h1 + 0.27 + b.h - h1, b.cz, b.w - inset * 2 + 0.35, 0.35, b.l - inset * 2 + 0.35, [4, 4], roof, [6, 6]);
    }
    // Rooftop plant boxes.
    for (let k = 0; k < 2; k++) {
      const top = tier ? b.h + 0.62 : h1 + 0.82;
      const px = b.cx + (hash(i + k * 3.1) - 0.5) * (b.w * 0.4);
      const pz = b.cz + (hash(i + k * 5.7) - 0.5) * (b.l * 0.5);
      trim.box(px, top, pz, 1.6, 1.1, 2.2, [4, 4], roof, [6, 6]);
    }
  });
  const add = (soup: QuadSoup, mat: THREE.Material) => {
    const geo = soup.geometry();
    if (!geo) return;
    const mesh = new THREE.Mesh(track(geo), track(mat));
    mesh.castShadow = mesh.receiveShadow = true;
    g.add(mesh);
  };
  for (const [color, f] of facades) {
    // Shop windows lit from inside (stronger on overcast days and at dusk).
    add(f.store, new THREE.MeshStandardMaterial({ ...storefrontMaps(color), roughness: 1, metalness: 1, emissive: 0xffffff, emissiveIntensity: windowGlow }));
    add(f.upper, new THREE.MeshStandardMaterial({ ...facadeMaps(color), roughness: 1, metalness: 1, emissive: 0xffffff, emissiveIntensity: windowGlow > 1 ? 0.8 : 0.12 }));
  }
  const trimMat = new THREE.MeshStandardMaterial({ map: concreteTexture(), color: 0xe4e0d6, roughness: 0.9 });
  applySurface(trimMat, 'concrete', [1.5, 1.5], track);
  add(trim, trimMat);
  add(roof, new THREE.MeshStandardMaterial({ map: roofTexture(), roughness: 1 }));
  return g;
}

// ---------------------------------------------------------------------------
// Trees: instanced trunk with limbs + a crown of leaf cards
// ---------------------------------------------------------------------------

function buildTrees(list: Extract<Decor, { type: 'tree' }>[], trunkMat: THREE.MeshStandardMaterial, track: Track): THREE.Group {
  const g = new THREE.Group();
  g.name = 'trees';
  applySurface(trunkMat, 'bark', [1, 2.5], track);
  const limb = (r0: number, r1: number, from: THREE.Vector3, to: THREE.Vector3) => {
    const d = to.clone().sub(from);
    const c = new THREE.CylinderGeometry(r1, r0, d.length(), 8, 1, true);
    c.translate(0, d.length() / 2, 0);
    c.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()));
    return c.translate(from.x, from.y, from.z);
  };
  const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  const wood = [
    limb(0.16, 0.1, V(0, 0, 0), V(0.03, 2.3, 0)),
    limb(0.09, 0.03, V(0.03, 2.2, 0), V(0.05, 4.1, 0.05)),
    limb(0.07, 0.025, V(0.03, 2.0, 0), V(0.85, 3.1, 0.4)),
    limb(0.07, 0.025, V(0.03, 2.1, 0), V(-0.8, 3.2, -0.3)),
    limb(0.06, 0.02, V(0.03, 2.2, 0), V(0.15, 3.1, -0.9)),
    limb(0.06, 0.02, V(0.03, 2.1, 0), V(-0.2, 3.3, 0.85)),
  ];
  const trunk = track(mergeGeometries(wood)!);
  wood.forEach((w) => w.dispose());
  // Crown lobes: center + radius.
  const lobes: [number, number, number, number][] = [
    [0, 3.3, 0, 1.3],
    [0.75, 3.0, 0.35, 0.95],
    [-0.7, 3.1, -0.25, 1.0],
    [0.15, 3.0, -0.8, 0.9],
    [-0.2, 3.25, 0.75, 0.9],
    [0.05, 4.1, 0.05, 0.95],
  ];
  const CARDS = 34; // per lobe
  const pos: number[] = [];
  const nrm: number[] = [];
  const uvs: number[] = [];
  const col: number[] = [];
  const mid = V(0, 3.2, 0);
  let seed = 1;
  const rnd = () => hash(seed++);
  for (const [cx, cy, cz, rad] of lobes)
    for (let k = 0; k < CARDS; k++) {
      const y = 1 - (2 * (k + 0.5)) / CARDS;
      const a = k * 2.39996 + rnd();
      const out = V(Math.cos(a) * Math.sqrt(1 - y * y), y, Math.sin(a) * Math.sqrt(1 - y * y));
      const c = V(cx, cy, cz).addScaledVector(out, rad * (0.55 + rnd() * 0.32));
      // Face outward, tipped at random so no two sprays lie in one plane.
      const face = out.clone().add(V(rnd() - 0.5, rnd() - 0.3, rnd() - 0.5).multiplyScalar(1.3)).normalize();
      const u = V(0, 1, 0).cross(face).normalize().applyAxisAngle(face, rnd() * 6.28);
      const v = face.clone().cross(u);
      const half = 0.42 + rnd() * 0.2;
      // Lit as one round crown, not as separate cards; deeper and lower leaves get less sky.
      const n = c.clone().sub(mid).normalize().add(V(0, 0.35, 0)).normalize();
      const depth = Math.min(1, c.distanceTo(mid) / 1.5);
      const shade = (0.45 + 0.55 * depth) * (0.72 + 0.28 * Math.max(0, Math.min(1, (c.y - 2.2) / 2.2))) * (0.88 + rnd() * 0.24);
      const P = [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ];
      for (const i of [0, 1, 2, 0, 2, 3]) {
        const q = c.clone().addScaledVector(u, P[i][0] * half).addScaledVector(v, P[i][1] * half);
        pos.push(q.x, q.y, q.z);
        nrm.push(n.x, n.y, n.z);
        uvs.push((P[i][0] + 1) / 2, (P[i][1] + 1) / 2);
        col.push(shade, shade, shade);
      }
    }
  const canopy = track(new THREE.BufferGeometry());
  canopy.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  canopy.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  canopy.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  canopy.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  const leafMat = track(foliageMaterial());
  const trunks = new THREE.InstancedMesh(trunk, trunkMat, list.length);
  const crowns = new THREE.InstancedMesh(canopy, leafMat, list.length);
  const m4 = new THREE.Matrix4();
  list.forEach((t, i) => {
    const s = 0.85 + hash(t.x * 3.7 + t.z * 1.3) * 0.35;
    m4.compose(new THREE.Vector3(t.x, 0.15, t.z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), hash(t.z + i) * 6.28), new THREE.Vector3(s, s, s));
    trunks.setMatrixAt(i, m4);
    crowns.setMatrixAt(i, m4);
  });
  for (const m of [trunks, crowns]) {
    m.castShadow = m.receiveShadow = true;
    m.computeBoundingSphere();
    g.add(m);
  }
  return g;
}
