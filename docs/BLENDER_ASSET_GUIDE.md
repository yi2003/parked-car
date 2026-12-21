# Blender → `.glb` Vehicle Asset Guide

The app ships one Draco `.glb` per vehicle in `public/models/vehicles/`
(`hatchback`, `sedan`, `es200`, `suv`, `pickup`, plus `coupe`, used for the "luxury"
parked cars), each with a `<id>.lod.glb` background copy for parked and
passing cars. They are modelled in Blender by a script, so they can be rebuilt
exactly:

```
BLENDER=/path/to/blender npm run build:vehicles          # all five (≈40 s)
BLENDER=/path/to/blender npm run build:vehicles -- sedan # one
```

`scripts/build-vehicles-blender.ts` passes the metric specs from
`src/levels/vehicles.ts` to `scripts/blender/build_vehicles.py`, runs Blender
(4.2 or newer) headless, then checks every file against the contract below
(nodes, wheel positions, unrotated wheel/steer nodes, materials, generator,
500 KB budget) and fails the build on any problem. What the Blender script does:

- **Body:** a closed lofted shell of designed cross-sections (flat floor,
  tucked rocker, character line, tumblehome, tight shoulder, crowned hood and
  deck), wheel-arch haunches and plan-view nose/tail curves. Exact **Boolean** modifiers cut the cabin
  opening (its walls become door cards and floor), add wheel tubs and cut the
  wheel arches (their walls become the well liners). A **Bevel** rounds the cut
  edges, and a **Data Transfer** of custom normals from the uncut skin keeps the
  paint reflections smooth across the cuts.
- **Greenhouse:** lofted window frame given real thickness with **Solidify**
  (headliner on the inside), plus separate glass panes.
- **Details:** lamp units with depth (reflector housing, LED light guides,
  projector lenses and a clear domed cover, wrapping round the body corners),
  a recessed slatted grille with surround, plates, door shut lines, handles,
  rocker cladding (bisected along an exact line) and wheel-arch flares that
  follow the body surface. Plate text is extruded Blender font geometry.
- **Wheels:** lathed tyre with shoulders and tread grooves, a rim face with
  Boolean-cut spoke windows and a bevel, hub, lug nuts, brake disc and caliper.
  One mesh is shared by all four wheels.
- **Cabin:** bevelled dash, binnacle, gauges, screen, vents, seats, steering
  column and wheel, interior mirror, and all camera Empties.
- **LOD:** after the full export, the script deletes the cabin meshes (the
  `interior` and `steering_wheel` Empties stay) and adds a mirrored **Decimate**
  (collapse) and **Weighted Normal** pair to every dense mesh. It then exports
  `<id>.lod.glb`, about 20k triangles against 64–74k. Parked cars (instanced)
  and traffic cars use it, and fall back to the full file when it is missing.

The script models directly in glTF axes (+Y up, +Z forward) and exports with
*+Y Up* **off**, so coordinates are written unchanged. To edit a car by hand,
import its `.glb` (the importer converts it to Blender's Z-up), then export it
with the settings in section 3.

`npm run build:vehicles:procedural` still writes the older TypeScript-generated
versions (`src/assets/carBuilder.ts`), which are also the runtime fallback.

To use a Blender model instead, export it to `public/models/vehicles/<id>.glb`
following this contract. It replaces the generated car everywhere: the player's
car, the traffic cars and the parked cars (which are instanced from the same
file with per-car paint). No code changes. A hand-made `<id>.lod.glb` that
follows the same contract is optional; without one, background cars use the
full model.

If the file is missing, still loading, or breaks the contract, the app keeps
the procedural model and logs the reason in the console
(`[vehicleLoader] …`). The FPS line at the bottom right shows `.glb model` when
yours is active.

## 1. Units, origin, orientation

- [ ] Scene units: **Metric, Unit Scale 1.0**, so 1 Blender unit = 1 m.
- [ ] **Apply Scale & Rotation** (Ctrl+A) on every object before export.
- [ ] Origin `(0, 0, 0)` sits **on the ground (Y = 0) directly under the rear-axle center**.
- [ ] The car faces **+Z** in glTF (Blender **−Y** forward with the exporter's default *+Y Up*).
      The car's right side is −X and its left side is +X.
- [ ] Match the metric spec: front axle at `z = wheelbase`, wheel centers at `x = ±track/2`.
      The loader warns if `wheel_FL` is more than 8 cm off the wheelbase.

| id | length × width | wheelbase | track | overhang F / R | wheel radius |
|---|---|---|---|---|---|
| hatchback | 4.28 × 1.79 | 2.62 | 1.54 | 0.86 / 0.80 | 0.315 |
| sedan | 4.88 × 1.84 | 2.82 | 1.58 | 0.98 / 1.08 | 0.33 |
| es200 (Lexus ES 200) | 4.975 × 1.865 | 2.87 | 1.60 | 1.08 / 1.025 | 0.334 |
| suv | 4.75 × 1.92 | 2.89 | 1.64 | 0.92 / 0.94 | 0.36 |
| pickup | 5.89 × 2.03 | 3.69 | 1.72 | 0.99 / 1.21 | 0.40 |
| coupe (parked cars only) | see `MODEL_SPECS` in `src/levels/vehicles.ts` | | | | |

Collision uses the metric spec's length × width box with each shipped model's
measured top-down body outline (`src/physics/outlines.ts`: convex hull of the
`body_shell` meshes between 0.12 and 0.95 m, normalized to that box). Keep the
body within the length × width box. If you reshape a body's corners, re-measure
its outline; unknown models fall back to a chamfered box (`chamfer`).

## 2. Required hierarchy (object names are case-sensitive)

```
<root>                     any name; origin as above
├── body                   REQUIRED  chassis + interior; receives suspension pitch/roll
│   ├── interior           optional  cabin (dash, seats…): hidden in mirror feeds, skipped for parked cars
│   │   └── … steering_wheel  optional  pivot at hub; rotates on its local Z (engine sets rotation.z)
│   ├── light_head         optional  emissive material(s)   (alias: headlights)
│   ├── light_brake        optional  emissive material(s)   (alias: brakelights)
│   ├── light_reverse      optional  emissive material(s)   (alias: reverselights)
│   ├── turn_L / turn_R    optional  emissive amber lenses
│   ├── cam_driver         optional  Empty at the driver's eyes, 1.15–1.45 m high
│   ├── cam_mirror_L       optional  Empty at the left mirror glass
│   ├── cam_mirror_R       optional  Empty at the right mirror glass
│   ├── cam_mirror_rear    optional  Empty at the interior mirror
│   └── cam_backup         optional  Empty at the rear camera (tilted down ~30°)
├── steer_FL               recommended  Empty at the FL hub; the engine yaws it (Y)
│   └── wheel_FL           REQUIRED  origin at the hub center; spins about local X
├── steer_FR
│   └── wheel_FR           REQUIRED
├── wheel_RL               REQUIRED
└── wheel_RR               REQUIRED
```

- `steer_FL` / `steer_FR` are generated automatically if missing.
- Camera Empties look along their **local +Z** in glTF terms (the same as the car's
  forward axis). Rotate mirror and backup Empties 180° to face backwards. Missing
  camera Empties get sensible defaults from the vehicle spec.
- `steering_wheel` may sit anywhere under `body` (the generated cars nest it in
  `interior → steering_column` so the column rake carries it).
- Name the car-paint material **`paint`**. Each rig gets its own clone of it, so traffic
  and parked cars can be recolored; parked-car instancing tints it per instance.
- Use one material per light group with **Emission** enabled. The loader clones
  light materials and drives `emissiveIntensity` itself: brake = brake pedal,
  reverse = gear R, head = scene lighting.
- The engine overwrites `steering_wheel.rotation.z` with −(steering angle), up to
  ±540°, so a left turn is counter-clockwise from the driver's seat. Model the wheel at
  its straight-ahead pose.

## 3. Export settings (File → Export → glTF 2.0)

- [ ] Format: **glTF Binary (.glb)**
- [ ] Include: Selected Objects or Visible Objects; **Custom Properties off**
- [ ] Transform: **+Y Up** on
- [ ] Data → Mesh: Apply Modifiers, UVs, Normals; Materials: Export
- [ ] Data → Compression: **Draco on** (level 6, position 14 bits, normal 10, UV 12)
- [ ] Animation: off (the engine animates the named nodes)
- [ ] Target **≤ 500 KB** per vehicle (the shipped cars: 64–74k triangles, ~175–185 KB), shared Principled BSDF
      materials (matte trim, metallic paint, glass with Alpha Blend), 1k textures at most.

The Draco decoder ships in `public/draco/` (copied from three.js by `npm install`),
so it also works offline.

## 4. Verify

`/dev/vehicle-viewer.html` (dev server only) shows one model on a turntable:
`?model=suv&src=glb|proc&env=day|garage`, with buttons to steer, brake and
reverse, and `&cam=x,y,z,tx,ty,tz&fov=72` for a fixed camera (e.g. the driver's eye).


1. `npm run dev`, choose a scenario that uses your vehicle (or pick it in Learn Mode).
2. Bottom-right must read `.glb model`. Read any `[vehicleLoader]` console warnings.
3. Press **C** to step through the cameras. In Driver view, check the eye height, the
   A-pillar and that the mirrors show the car's own flanks. Steer to check that
   the front wheels yaw (inner > outer), all four wheels spin and the steering
   wheel turns.
4. Press **2** (R). The reverse lights should glow and the backup camera should open.

For a starter file to edit in Blender, import one of the shipped `.glb` files. They
already follow this contract, including the camera Empties.
