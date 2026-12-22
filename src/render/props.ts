// Street and lot props (src/levels/dressing.ts) as a handful of merged
// meshes, one per material: matte (painted/wood/concrete/people, vertex
// colors), metal, striped fabric (awnings, umbrellas), signs (atlas),
// warm lamp heads, additive glow cones (dusk/overcast only) and flat ground
// decals (crosswalks, curb paint, manholes, leaves). A whole street costs
// about seven draw calls. Also returns camera keep-out boxes around the tall
// canopies so the chase camera never ends up inside an awning or umbrella.

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { BuiltScenario, Decor, Lighting, PropKind } from '../levels/scenarios';
import { foliageMaterial } from './facades';
import { signAtlasTexture, signUv, stripeAtlasTexture, stripeBandV, SIGN_ROWS } from './textures';

type Track = <T extends { dispose(): void }>(x: T) => T;
type MatKey = 'matte' | 'metal' | 'fabric' | 'sign' | 'lamp' | 'cone' | 'decal' | 'leaf';

const SKIN = [0xe0b48f, 0xc68a62, 0x8d5a3b, 0xf1c9a5, 0x6b4430, 0xd9a27a];
const SHIRT = [0x2f6fd6, 0xc0392b, 0xf0f0ea, 0x2e7d4f, 0xe7a33c, 0x6c3483, 0x34495e, 0xd35d6e];
const PANTS = [0x2c3e50, 0x3b3b3b, 0x5d4a3a, 0x1f2f57, 0x7f8c8d];
const HAIR = [0x2b1d14, 0x5a3a22, 0xc9a35b, 0x1a1a1a, 0x8c8c8c];
const PRODUCE = [0xc0392b, 0xf39c12, 0x6ab04c, 0xe84393, 0xf1c40f, 0x8e44ad];

/** Lamp-head emission and glow-cone opacity per lighting mood. */
const GLOW: Record<Lighting, { head: number; cone: number; sign: number }> = {
  day: { head: 0.35, cone: 0, sign: 0.12 },
  overcast: { head: 0.9, cone: 0.045, sign: 0.3 },
  dusk: { head: 2.4, cone: 0.13, sign: 0.9 },
  garage: { head: 1.6, cone: 0, sign: 0.5 },
};

class Soup {
  readonly parts: Record<MatKey, THREE.BufferGeometry[]> = { matte: [], metal: [], fabric: [], sign: [], lamp: [], cone: [], decal: [], leaf: [] };
  private m = new THREE.Matrix4();

  /** Add `geo` (consumed) under `place` · `local`, tinted `color`, with optional UV rewrite. */
  add(key: MatKey, geo: THREE.BufferGeometry, place: THREE.Matrix4, local: THREE.Matrix4 | null, color = 0xffffff, uv?: (u: number, v: number) => [number, number]) {
    const g = geo.index ? geo.toNonIndexed() : geo;
    if (g !== geo) geo.dispose();
    this.m.copy(place);
    if (local) this.m.multiply(local);
    g.applyMatrix4(this.m);
    const n = g.getAttribute('position').count;
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    let uvA = g.getAttribute('uv') as THREE.BufferAttribute | undefined;
    if (!uvA) g.setAttribute('uv', (uvA = new THREE.BufferAttribute(new Float32Array(n * 2), 2)));
    if (uv) for (let i = 0; i < n; i++) uvA.setXY(i, ...uv(uvA.getX(i), uvA.getY(i)));
    for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') g.deleteAttribute(k);
    const c = new THREE.Color(color);
    const col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) c.toArray(col, i * 3);
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.morphAttributes = {};
    this.parts[key].push(g);
  }
}

const L = (x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) =>
  new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(sx, sy, sz));

const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d).translate(0, h / 2, 0);
const cyl = (r0: number, r1: number, h: number, seg = 10) => new THREE.CylinderGeometry(r1, r0, h, seg).translate(0, h / 2, 0);

function pointInPoly(p: { x: number; z: number }, poly: { x: number; z: number }[]) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.z > p.z !== b.z > p.z && p.x < ((b.x - a.x) * (p.z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

export interface PropsResult {
  group: THREE.Group;
  keepOut: THREE.Box3[];
}

export function buildProps(b: BuiltScenario, track: Track): PropsResult {
  const Lay = b.layout;
  const glow = GLOW[Lay.lighting];
  const soup = new Soup();
  const keepOut: THREE.Box3[] = [];
  const groundY = (x: number, z: number) => {
    for (const c of Lay.curbs) if (pointInPoly({ x, z }, c.poly)) return c.height;
    return 0;
  };
  const place = (x: number, z: number, heading: number, y = groundY(x, z)) => L(x, y, z, 0, heading);
  const keep = (x: number, z: number, hw: number, y0: number, y1: number, hl = hw) =>
    keepOut.push(new THREE.Box3(new THREE.Vector3(x - hw, y0, z - hl), new THREE.Vector3(x + hw, y1, z + hl)));

  for (const d of Lay.decor) {
    switch (d.type) {
      case 'prop':
        buildProp(soup, d, place(d.x, d.z, d.heading), glow.cone > 0, keep);
        break;
      case 'awning': {
        const P = place(d.x, d.z, d.heading, 0);
        const yTop = 3.25;
        const yBot = 2.5;
        const W = d.width;
        const v = stripeBandV(d.variant);
        const uvs = (scaleU: number) => (u: number) => [u * scaleU, v] as [number, number];
        // Sloped canopy: a plane from the wall (top) out to the valance (bottom).
        const slope = Math.atan2(yTop - yBot, d.depth);
        const len = Math.hypot(d.depth, yTop - yBot);
        soup.add('fabric', new THREE.PlaneGeometry(W, len, Math.ceil(W / 0.5), 1), P, L(0, (yTop + yBot) / 2, d.depth / 2, -Math.PI / 2 + slope), 0xffffff, uvs(W / 0.5));
        // Valance and side panels.
        soup.add('fabric', new THREE.PlaneGeometry(W, 0.28, Math.ceil(W / 0.5), 1), P, L(0, yBot - 0.14, d.depth), 0xffffff, uvs(W / 0.5));
        for (const s of [-1, 1]) {
          const tri = new THREE.BufferGeometry();
          tri.setAttribute('position', new THREE.Float32BufferAttribute([0, yTop, 0, 0, yBot - 0.28, d.depth, 0, yBot, d.depth].map((q, i) => (i % 3 === 0 ? s * W / 2 : q)), 3));
          tri.setAttribute('uv', new THREE.Float32BufferAttribute([0, v, 0.5, v, 0.5, v], 2));
          tri.computeVertexNormals();
          soup.add('fabric', tri, P, null);
        }
        // Folding arms.
        for (const s of [-1, 1]) soup.add('metal', box(0.03, 0.03, d.depth * 1.02), P, L((s * W) / 2 - s * 0.15, yTop - 0.35, d.depth / 2 - 0.02, -slope * 0.6), 0x2b2b2b);
        const c = new THREE.Vector3(0, 0, d.depth / 2).applyMatrix4(P);
        const hx = Math.abs(Math.sin(d.heading)) * (d.depth / 2) + Math.abs(Math.cos(d.heading)) * (W / 2);
        const hz = Math.abs(Math.cos(d.heading)) * (d.depth / 2) + Math.abs(Math.sin(d.heading)) * (W / 2);
        keep(c.x, c.z, hx + 0.3, yBot - 0.6, yTop + 0.4, hz + 0.3);
        break;
      }
      case 'sign': {
        const P = place(d.x, d.z, d.heading, 0);
        soup.add('matte', box(d.width + 0.1, d.height + 0.1, 0.06), P, L(0, d.y - d.height / 2 - 0.05, 0.03), 0x262626);
        const [u0, v0, u1, v1] = signUv(d.text, d.width / d.height);
        soup.add('sign', new THREE.PlaneGeometry(d.width, d.height), P, L(0, d.y, 0.062), 0xffffff, (u, v) => [u0 + u * (u1 - u0), v0 + v * (v1 - v0)]);
        break;
      }
      case 'storeCanopy': {
        const P = place(d.x, d.z, d.heading, 0);
        const y0 = groundY(d.x + Math.sin(d.heading) * 1, d.z + Math.cos(d.heading) * 1);
        const H = 3.6;
        soup.add('matte', box(d.width, 0.28, d.depth), P, L(0, H, d.depth / 2), 0xe6e2d8);
        soup.add('matte', box(d.width + 0.04, 0.62, 0.08), P, L(0, H - 0.2, d.depth), 0x3a3f46);
        const [u0, v0, u1, v1] = signUv(d.text, 4 / 0.5);
        soup.add('sign', new THREE.PlaneGeometry(4, 0.5), P, L(0, H + 0.11, d.depth + 0.045), 0xffffff, (u, v) => [u0 + u * (u1 - u0), v0 + v * (v1 - v0)]);
        for (const s of [-1, 1]) soup.add('metal', cyl(0.14, 0.14, H - y0, 12), P, L((s * d.width) / 2 - s * 0.45, y0, d.depth - 0.35), 0xd8dadc);
        // Entrance: lit glass doors in a frame.
        soup.add('metal', box(5, 2.8, 0.08), P, L(0, y0, 0.04), 0x9aa1a8);
        soup.add('lamp', new THREE.PlaneGeometry(4.6, 2.5), P, L(0, y0 + 1.3, 0.085), 0xffe6c4);
        for (const x of [-1.15, 0, 1.15]) soup.add('metal', box(0.06, 2.5, 0.04), P, L(x, y0 + 0.05, 0.1), 0x5b6168);
        // Soffit downlights.
        for (const x of [-4, -1.4, 1.4, 4]) soup.add('lamp', new THREE.CircleGeometry(0.16, 12), P, L(x, H - 0.005, d.depth / 2, Math.PI / 2), 0xfff1d6);
        const c = new THREE.Vector3(0, 0, d.depth / 2).applyMatrix4(P);
        keep(c.x, c.z, d.width / 2 + 0.4, H - 0.5, H + 1, d.depth / 2 + 0.4);
        break;
      }
      case 'crosswalk': {
        const P = place(d.x, d.z, d.heading, 0);
        const n = Math.floor(d.width / 1);
        for (let i = 0; i < n; i++) {
          const x = -d.width / 2 + 0.5 + i + (d.width - n) / 2;
          soup.add('decal', new THREE.PlaneGeometry(0.5, d.length), P, L(x, 0.006, 0, -Math.PI / 2), 0xeeeeea);
        }
        break;
      }
      case 'curbPaint': {
        const P = place(d.x, d.z, d.heading, 0);
        const c = d.color === 'red' ? 0xb3261e : 0xe2b100;
        soup.add('decal', new THREE.PlaneGeometry(d.length, 0.14), P, L(0, 0.152, -0.07, -Math.PI / 2), c);
        soup.add('decal', new THREE.PlaneGeometry(d.length, 0.15), P, L(0, 0.075, 0.003), c);
        break;
      }
      case 'manhole': {
        const P = place(d.x, d.z, 0, 0);
        soup.add('decal', new THREE.CircleGeometry(0.36, 18), P, L(0, 0.006, 0, -Math.PI / 2), 0x5a5a58);
        soup.add('decal', new THREE.CircleGeometry(0.31, 18), P, L(0, 0.007, 0, -Math.PI / 2), 0x343433);
        for (const s of [-1, 1]) soup.add('decal', new THREE.PlaneGeometry(0.5, 0.035), P, L(0, 0.008, s * 0.08, -Math.PI / 2), 0x4a4a48);
        break;
      }
      case 'leaves': {
        let s = d.seed % 233280 || 1;
        const rnd = () => (s = (s * 9301 + 49297) % 233280) / 233280;
        for (let i = 0; i < 26; i++) {
          const a = rnd() * Math.PI * 2;
          const r = Math.sqrt(rnd()) * d.r;
          const x = d.x + Math.cos(a) * r;
          const z = d.z + Math.sin(a) * r;
          const y = groundY(x, z) + 0.006 + i * 0.0002;
          soup.add('decal', new THREE.PlaneGeometry(0.09, 0.06), L(x, y, z, -Math.PI / 2, 0, rnd() * Math.PI), null, [0xb5651d, 0xd2a03a, 0x8b3a1a, 0xc77d2a, 0x9a7b2f][i % 5]);
        }
        break;
      }
      case 'lamp':
        // Street lamps are drawn by the environment; add their warm glow cone here.
        if (glow.cone > 0) addCone(soup, d.x + d.heading * 1.05, 4.52, d.z, 2.3);
        keep(d.x + d.heading * 0.6, d.z, 0.8, 4.2, 5);
        break;
      case 'tree':
        keep(d.x, d.z, 1.7, 1.9, 5);
        break;
    }
  }

  const group = new THREE.Group();
  group.name = 'props';
  const stripes = stripeAtlasTexture();
  const signs = signAtlasTexture();
  const mats: Record<MatKey, THREE.Material> = {
    matte: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82 }),
    metal: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.4, metalness: 0.6 }),
    fabric: new THREE.MeshStandardMaterial({ map: stripes, roughness: 0.9, side: THREE.DoubleSide }),
    sign: new THREE.MeshStandardMaterial({ map: signs, emissiveMap: signs, emissive: 0xffffff, emissiveIntensity: glow.sign, roughness: 0.6 }),
    lamp: new THREE.MeshStandardMaterial({ vertexColors: true, color: 0x111111, emissive: 0xffd9a0, emissiveIntensity: glow.head }),
    cone: new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: glow.cone, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: true }),
    decal: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
    leaf: foliageMaterial(),
  };
  for (const k of Object.keys(soup.parts) as MatKey[]) {
    const list = soup.parts[k];
    if (!list.length) {
      mats[k].dispose();
      continue;
    }
    const geo = track(mergeGeometries(list)!);
    list.forEach((g) => g.dispose());
    const mesh = new THREE.Mesh(geo, track(mats[k]));
    mesh.name = `props-${k}`;
    mesh.castShadow = k === 'matte' || k === 'metal' || k === 'fabric' || k === 'leaf';
    mesh.receiveShadow = k !== 'cone' && k !== 'lamp';
    if (k === 'cone') mesh.renderOrder = 2;
    group.add(mesh);
  }
  return { group, keepOut };
}

/** Additive light cone from a lamp head down to the ground, bright at the top (black adds nothing). */
function addCone(soup: Soup, x: number, y: number, z: number, r: number) {
  const g = new THREE.ConeGeometry(r, y, 18, 1, true);
  g.translate(0, y / 2, 0);
  soup.add('cone', g, L(x, 0, z), null);
  const geo = soup.parts.cone[soup.parts.cone.length - 1];
  const col = geo.getAttribute('color') as THREE.BufferAttribute;
  const p = geo.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const k = Math.max(0, Math.min(1, p.getY(i) / y)) ** 1.5;
    col.setXYZ(i, k, 0.79 * k, 0.54 * k);
  }
}

/** A low shrub: leaf cards around an ellipsoid (half sizes rx, ry, rz) centered at height y. */
function addShrub(soup: Soup, P: THREE.Matrix4, y: number, rx: number, rz: number, ry: number) {
  const N = 26;
  for (let i = 0; i < N; i++) {
    const t = 1 - (1.5 * (i + 0.5)) / N; // skip the underside
    const a = i * 2.39996;
    const s = Math.sqrt(1 - t * t);
    const out = new THREE.Vector3(Math.cos(a) * s, t, Math.sin(a) * s);
    const g = new THREE.PlaneGeometry(0.42, 0.42);
    g.rotateZ(a * 3);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), out.clone().add(new THREE.Vector3(Math.sin(i * 5) * 0.5, 0.2, Math.cos(i * 7) * 0.5)).normalize()));
    const n = g.getAttribute('normal');
    for (let k = 0; k < n.count; k++) n.setXYZ(k, out.x, out.y, out.z);
    const shade = 0.55 + 0.4 * Math.max(0, t);
    soup.add('leaf', g, P, L(out.x * rx * 0.75, y + out.y * ry * 0.75, out.z * rz * 0.75), new THREE.Color(shade, shade, shade).getHex());
  }
}

function buildProp(
  soup: Soup,
  d: Extract<Decor, { type: 'prop' }>,
  P: THREE.Matrix4,
  night: boolean,
  keep: (x: number, z: number, hw: number, y0: number, y1: number, hl?: number) => void,
) {
  const v = d.variant ?? 0;
  const kind: PropKind = d.kind;
  switch (kind) {
    case 'table': {
      const top = v === 1 ? 0x6b4a32 : 0xe9e7e1;
      soup.add('metal', cyl(0.2, 0.2, 0.03, 14), P, null, 0x2a2c2e);
      soup.add('metal', cyl(0.035, 0.035, 0.72, 8), P, null, 0x2a2c2e);
      soup.add('matte', cyl(0.36, 0.36, 0.035, 18), P, L(0, 0.72), top);
      break;
    }
    case 'chair': {
      const c = 0x1f3d2b;
      soup.add('metal', box(0.42, 0.035, 0.4), P, L(0, 0.45), c);
      soup.add('metal', box(0.42, 0.36, 0.03), P, L(0, 0.5, -0.2, -0.12), c);
      for (const [x, z] of [[-0.18, -0.17], [0.18, -0.17], [-0.18, 0.17], [0.18, 0.17]]) soup.add('metal', box(0.025, 0.45, 0.025), P, L(x, 0, z), c);
      break;
    }
    case 'umbrella': {
      soup.add('metal', cyl(0.025, 0.02, 2.35, 8), P, null, 0xf0f0ea);
      const vb = stripeBandV(v);
      const g = new THREE.ConeGeometry(1.15, 0.42, 8, 1, true);
      soup.add('fabric', g, P, L(0, 2.24, 0, 0, Math.PI / 8), 0xffffff, (u) => [u * 4, vb]);
      soup.add('matte', new THREE.SphereGeometry(0.05, 8, 6), P, L(0, 2.47), 0xf0f0ea);
      const c = new THREE.Vector3().setFromMatrixPosition(P);
      keep(c.x, c.z, 1.35, 1.7, 2.75);
      break;
    }
    case 'planter': {
      const body = v === 1 ? 0xb8b4aa : 0x8a6040;
      soup.add('matte', box(1.1, 0.48, 0.44), P, null, body);
      soup.add('matte', box(1.04, 0.04, 0.38), P, L(0, 0.46), 0x3b2a1c);
      addShrub(soup, P, 0.64, 0.5, 0.24, 0.2);
      // Blossoms scattered over the top of the shrub.
      for (let i = 0; i < 16; i++) {
        const a = i * 2.4;
        const q = Math.sqrt((i + 0.5) / 16);
        const y = 0.66 + 0.2 * Math.sqrt(1 - q * q * 0.8);
        soup.add('matte', new THREE.IcosahedronGeometry(0.035, 0), P, L(Math.cos(a) * q * 0.5, y, Math.sin(a) * q * 0.2, a, a), v === 1 ? 0xd35d8a : 0xe9c46a);
      }
      break;
    }
    case 'planterRound': {
      soup.add('matte', cyl(0.5, 0.58, 0.55, 16), P, null, 0xbdb8ad);
      soup.add('matte', cyl(0.46, 0.46, 0.02, 16), P, L(0, 0.54), 0x3b2a1c);
      addShrub(soup, P, 0.8, 0.44, 0.44, 0.3);
      break;
    }
    case 'bin': {
      const c = v === 1 ? 0x4a4f55 : 0x2f4f3a;
      soup.add('metal', cyl(0.25, 0.27, 0.88, 14), P, null, c);
      soup.add('metal', cyl(0.29, 0.29, 0.07, 14), P, L(0, 0.88), c);
      soup.add('matte', cyl(0.12, 0.12, 0.02, 10), P, L(0, 0.95), 0x111111);
      break;
    }
    case 'hydrant': {
      const red = 0xc0281f;
      soup.add('metal', cyl(0.16, 0.16, 0.05, 12), P, null, red);
      soup.add('metal', cyl(0.11, 0.1, 0.55, 12), P, null, red);
      soup.add('metal', cyl(0.15, 0.15, 0.05, 12), P, L(0, 0.48), red);
      soup.add('metal', new THREE.SphereGeometry(0.12, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2), P, L(0, 0.55), red);
      soup.add('metal', cyl(0.025, 0.025, 0.06, 6), P, L(0, 0.66), 0xd9d9d9);
      for (const s of [-1, 1]) soup.add('metal', cyl(0.045, 0.045, 0.12, 8), P, L(s * 0.1, 0.36, 0, 0, 0, (s * Math.PI) / 2), 0xd9d9d9);
      soup.add('metal', cyl(0.06, 0.06, 0.12, 8), P, L(0, 0.36, 0.09, Math.PI / 2), red);
      break;
    }
    case 'mailbox': {
      const blue = 0x1f4e9c;
      for (const x of [-0.16, 0.16]) soup.add('metal', box(0.06, 0.32, 0.36), P, L(x, 0), blue);
      soup.add('metal', box(0.48, 0.55, 0.44), P, L(0, 0.32), blue);
      soup.add('metal', new THREE.CylinderGeometry(0.24, 0.24, 0.44, 14, 1, false, 0, Math.PI), P, L(0, 0.87, 0, Math.PI / 2, 0, Math.PI / 2), blue);
      soup.add('matte', box(0.3, 0.04, 0.02), P, L(0, 0.8, 0.225), 0x111111);
      soup.add('matte', box(0.22, 0.12, 0.01), P, L(0, 0.5, 0.225), 0xf0f0ea);
      break;
    }
    case 'bollard': {
      soup.add('matte', cyl(0.11, 0.11, 0.86, 14), P, null, 0xf2c200);
      soup.add('matte', new THREE.SphereGeometry(0.11, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2), P, L(0, 0.86), 0xf2c200);
      soup.add('matte', cyl(0.114, 0.114, 0.07, 14), P, L(0, 0.66), 0x151515);
      soup.add('matte', cyl(0.114, 0.114, 0.07, 14), P, L(0, 0.5), 0x151515);
      break;
    }
    case 'bench': {
      for (let i = 0; i < 3; i++) soup.add('matte', box(1.6, 0.035, 0.12), P, L(0, 0.44, -0.14 + i * 0.14), 0x8a5a3a);
      for (let i = 0; i < 2; i++) soup.add('matte', box(1.6, 0.1, 0.03), P, L(0, 0.6 + i * 0.15, -0.22, -0.15), 0x8a5a3a);
      for (const x of [-0.68, 0.68]) {
        soup.add('metal', box(0.05, 0.44, 0.42), P, L(x), 0x2b2b2b);
        soup.add('metal', box(0.05, 0.4, 0.04), P, L(x, 0.44, -0.22, -0.15), 0x2b2b2b);
      }
      break;
    }
    case 'person':
    case 'personSeated': {
      const skin = SKIN[v % SKIN.length];
      const shirt = SHIRT[(v * 3 + 1) % SHIRT.length];
      const pants = PANTS[(v * 7 + 2) % PANTS.length];
      const hair = HAIR[(v * 5 + 3) % HAIR.length];
      const seated = kind === 'personSeated';
      const hip = seated ? 0.47 : 0.84;
      if (seated) {
        for (const x of [-0.09, 0.09]) {
          soup.add('matte', box(0.14, 0.14, 0.44), P, L(x, hip, 0.17), pants);
          soup.add('matte', box(0.13, hip, 0.14), P, L(x, 0, 0.36), pants);
          soup.add('matte', box(0.13, 0.07, 0.24), P, L(x, 0, 0.42), 0x222222);
        }
      } else {
        for (const x of [-0.09, 0.09]) {
          soup.add('matte', box(0.14, hip - 0.06, 0.16), P, L(x, 0.06), pants);
          soup.add('matte', box(0.13, 0.07, 0.25), P, L(x, 0, 0.04), 0x222222);
        }
      }
      soup.add('matte', new THREE.CapsuleGeometry(0.17, 0.3, 2, 8), P, L(0, hip + 0.33, seated ? -0.02 : 0, 0, 0, 0, 1, 1, 0.62), shirt);
      // Arms: down at the sides standing, forward onto the table seated.
      for (const s of [-1, 1]) {
        if (seated) soup.add('matte', box(0.09, 0.09, 0.42), P, L(s * 0.22, hip + 0.32, 0.12, -0.3), shirt);
        else soup.add('matte', box(0.09, 0.56, 0.1), P, L(s * 0.235, hip + 0.02, 0, 0, 0, s * 0.06), shirt);
      }
      const head = hip + 0.7;
      soup.add('matte', cyl(0.05, 0.05, 0.08, 8), P, L(0, head - 0.07), skin);
      soup.add('matte', new THREE.SphereGeometry(0.11, 10, 8), P, L(0, head + 0.1, seated ? -0.02 : 0, 0, 0, 0, 0.92, 1.08, 1), skin);
      soup.add('matte', new THREE.SphereGeometry(0.115, 10, 6, 0, Math.PI * 2, 0, Math.PI * 0.55), P, L(0, head + 0.12, -0.015), hair);
      break;
    }
    case 'crate': {
      soup.add('matte', box(0.8, 0.55, 0.5), P, L(0, 0, 0, -0.18), 0x8a6040);
      soup.add('matte', box(0.82, 0.04, 0.52), P, L(0, 0.55, -0.05, -0.18), 0x6b4a32);
      const c = PRODUCE[v % PRODUCE.length];
      for (let i = 0; i < 5; i++) soup.add('matte', new THREE.IcosahedronGeometry(0.09, 1), P, L(-0.28 + i * 0.14, 0.64, -0.05 + (i % 2) * 0.06, 0, 0, 0, 1, 0.8, 1), c);
      soup.add('matte', new THREE.IcosahedronGeometry(0.3, 1), P, L(0, 0.58, -0.04, 0, 0, 0, 1.25, 0.32, 0.7), c);
      break;
    }
    case 'cartCorral': {
      const g = 0xb8bec4;
      for (const [x, z] of [[-0.6, -1.7], [0.6, -1.7], [-0.6, 1.7], [0.6, 1.7]]) soup.add('metal', cyl(0.035, 0.035, 1.0, 8), P, L(x, 0, z), g);
      for (const x of [-0.6, 0.6]) for (const y of [0.45, 0.95]) soup.add('metal', box(0.04, 0.04, 3.4), P, L(x, y, 0), g);
      soup.add('metal', box(1.24, 0.04, 0.04), P, L(0, 0.95, 1.7), g);
      soup.add('matte', box(0.7, 0.32, 0.03), P, L(0, 1.05, 1.72), 0x1f4e9c);
      soup.add('matte', box(0.5, 0.06, 0.035), P, L(0, 1.18, 1.73), 0xf0f0ea);
      break;
    }
    case 'cart': {
      const m = 0xc5c9cd;
      soup.add('metal', box(0.5, 0.02, 0.8), P, L(0, 0.5), m);
      for (const x of [-0.25, 0.25]) soup.add('metal', box(0.02, 0.36, 0.8), P, L(x, 0.5), m);
      soup.add('metal', box(0.5, 0.36, 0.02), P, L(0, 0.5, 0.4), m);
      soup.add('metal', box(0.5, 0.36, 0.02), P, L(0, 0.5, -0.4, 0.15), m);
      soup.add('matte', box(0.52, 0.04, 0.04), P, L(0, 0.98, -0.5), 0xc0392b);
      for (const x of [-0.2, 0.2]) soup.add('metal', box(0.025, 0.5, 0.025), P, L(x, 0.06, -0.3), m);
      for (const x of [-0.18, 0.18]) soup.add('metal', box(0.025, 0.5, 0.025), P, L(x, 0.06, 0.3), m);
      for (const [x, z] of [[-0.2, -0.3], [0.2, -0.3], [-0.18, 0.3], [0.18, 0.3]]) soup.add('matte', box(0.03, 0.07, 0.07), P, L(x, 0, z), 0x1a1a1a);
      break;
    }
    case 'lightPole': {
      soup.add('metal', cyl(0.11, 0.07, 7.4, 10), P, null, 0x6f767d);
      soup.add('metal', cyl(0.2, 0.2, 0.4, 10), P, null, 0x9aa0a6);
      soup.add('metal', box(0.08, 0.08, 2.4), P, L(0, 7.35), 0x6f767d);
      for (const z of [-1.1, 1.1]) {
        soup.add('metal', box(0.36, 0.12, 0.62), P, L(0, 7.24, z), 0x50565c);
        soup.add('lamp', new THREE.PlaneGeometry(0.3, 0.55), P, L(0, 7.235, z, Math.PI / 2), 0xffffff);
        const c = new THREE.Vector3(0, 0, z).applyMatrix4(P);
        if (night) addCone(soup, c.x, 7.2, c.z, 3.2);
      }
      const c = new THREE.Vector3().setFromMatrixPosition(P);
      keep(c.x, c.z, 1.5, 6.8, 7.8);
      break;
    }
  }
}

export { SIGN_ROWS };
