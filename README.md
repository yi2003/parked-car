# ParkSim 3D: realistic web parking simulator

A browser parking simulator (Three.js + React + TypeScript + Vite) built on a
metric Ackermann kinematics core. 1 world unit = 1 m. The ground is the X/Z plane
with +Y up. Cars face +Z, so a car's right side is −X (glTF convention).

```bash
npm install      # also copies the Draco decoder to public/draco/
npm run dev      # http://localhost:5180
npm test         # physics, collision and 8-scenario Auto-Demo verification
npm run build
```

## Screenshots

| Chase camera (Mall 90° Reverse Bay) | Driver camera while reversing |
|---|---|
| ![Chase camera view of the mall parking lot](docs/screenshots/chase-view.png) | ![Driver view while reversing, with mirrors and backup camera](docs/screenshots/driver-view.png) |
| **Replay mode with timeline and tire-path trail** | **Top-down camera (Mall 90° Reverse Bay)** |
| ![Replay mode with the playback bar, collision markers and cyan tire-path trail](docs/screenshots/replay-mode.png) | ![Top-down view of the mall parking bays](docs/screenshots/top-down-view.png) |

## Modes
- **Learn**: top-down orthographic view. Overlays show 4-wheel Ackermann path ribbons,
  the front-overhang swing (red) and rear cut-in (yellow) zones, and rear-axle,
  B-pillar and mirror sightlines. Guided steps follow each maneuver. The **Auto-Demo**
  plays a solved, collision-free maneuver with play/pause, 0.5×/1×/2× and a scrubbable
  timeline. Any vehicle works in any scenario. Contacts are explained in plain driving terms.
- **Challenge**: 8 scenarios, each with a fixed vehicle. A traffic NPC waits behind you
  if you block the lane (patience bar, then headlight flashes, then horn). Contacts
  add itemized repair bills. Shift to **P** inside the space to be graded S–F on
  centering, heading, curb distance, gear shifts, time and repairs. The result card
  downloads as a PNG, and best grades persist in `localStorage`.

## Replay & video
- **Replay**: every attempt is recorded automatically (60 Hz keyframes, capped at the last 3 minutes).
  After finishing (result card → **Watch Replay**) or resetting (**Replay** in the top bar) you get a
  playback bar: play/pause, a scrubbable timeline with red ticks for contacts (amber for soft curb
  touches) and a green/red end marker, 0.5×/1×/2×, loop, a trajectory **Trail** (rear-axle path,
  cyan forward / orange reverse, red dots at contacts) and any camera (**C**). Driving is paused, not
  reset: **Exit Replay** returns to the result card or to where you were.
- **Video**: **REC** in the top bar records the live view (press again to stop and download).
  **Export Video** in the replay bar plays the whole attempt once at 1× with the current camera and
  downloads it. Choose **16:9** (native canvas) or **9:16** (720×1280 crop that follows the car), and
  toggle the **Overlay** (level title, live speed/gear/repairs, result card at the end). Files are
  `parksim-<level>-<pass|fail|live>-<YYYYMMDD-HHMMSS>.mp4` (H.264 where the browser supports it,
  otherwise WebM) with the game audio unless muted. Everything runs in the browser (MediaRecorder);
  the DOM HUD and the blinking REC indicator never appear in the file.

## Controls
GTA-style: `W`/`↑` drives forward, `S`/`↓` brakes, and holding `S` after the car stops
shifts into R and reverses (`S` is then the throttle and `W` the brake; holding `W` at a
standstill returns to D). `Space` handbrake · drag the mouse to look around in chase/driver
view · `A/D` `←/→` steer · `1–4` or `Q/E` select P/R/N/D manually ·
`C` camera · `Z/X` glance · `B` backup cam · `H` overlays · `P` Auto-Demo · `R` reset · `M` mute.
On touch screens: a multi-turn steering wheel, pressure-sensitive pedals and a P/R/N/D column.

## Architecture
| Module | Responsibility |
|---|---|
| `src/physics/ackermann.ts` | Exact-arc bicycle model at 60 Hz. Ackermann wheel angles, rate-limited steering (2.75–3 turns lock-to-lock, slower dry-steer, caster return only when rolling forward), P/R/N/D with creep and interlock, visual suspension spring |
| `src/physics/collision.ts` | Chamfered-OBB footprint, convex SAT (normal, depth, contact point), tire patches vs curbs |
| `src/physics/sensors.ts` | 8-sensor ultrasonic PDC with ray fans, zones and beep cadence |
| `src/game/simulation.ts` | Fixed-step world: collision response (bisected stop point), curb soft-stop vs curb rash, damage billing, traffic NPC, Learn-mode diagnostics |
| `src/game/grading.ts` | Park metrics and S/A/B/C/F grade |
| `src/levels/vehicles.ts`, `scenarios.ts` | Metric vehicle roster, 8 procedural scenario layouts (parallel gaps scale with car length) |
| `src/learn/demoSolver.ts` | Backward ("unparking") Hybrid A* over (x, z, θ, δ) with a Reeds–Shepp + obstacle-aware heuristic, steering-rate limits and dry-steer at gear changes; time-parameterized 60 Hz playback. Runs in a Web Worker |
| `src/learn/guide.ts` | Step-by-step guidance state machine per maneuver |
| `src/assets/carBuilder.ts` | Sculpted car generator (lofted superellipse body, wheel arches, greenhouse, lamps, grille, plates, multi-spoke rims, clearcoat paint, cockpit with dash, binnacle and steering wheel). Source of the shipped `.glb` files and of the procedural fallback |
| `src/assets/vehicleLoader.ts`, `proceduralCar.ts`, `carBatches.ts` | `.glb` + Draco loader following the Blender contract (preloaded at startup), procedural fallback with the identical node hierarchy, instanced parked-car batches with per-car paint |
| `src/render/*` | Scene and lighting moods with procedural PMREM reflection maps, procedural environments (instanced parked cars with contact shadows, wheel stops, pillars, merged buildings, instanced trees), ground overlays, camera rig (top / chase / driver / orbit + 30 Hz mirror and backup render targets) |
| `src/replay/*` | Attempt recorder (typed-array keyframes + timeline events), interpolating player driving a never-stepped `Simulation`, trajectory ribbon |
| `src/video/videoExporter.ts` | MediaRecorder capture: mime negotiation, 16:9 / 9:16 composite canvas with overlay, Web Audio track, download naming |
| `src/audio/sfx.ts` | Synthesized Web Audio: engine, gear click, tire scrub, curb thud, crunch, horn, PDC |
| `src/ui/*` | React HUD, panels, touch controls, result card and PNG export |

See [`docs/BLENDER_ASSET_GUIDE.md`](docs/BLENDER_ASSET_GUIDE.md) to add your own cars.

Dev helpers: `npx vite-node scripts/solve-all.ts [id]` prints every demo plan,
`npx vite-node scripts/plot-scenario.ts <id> out.svg` plots a layout and its path,
`npm run build:vehicles [-- id]` rebuilds the vehicle `.glb` files in Blender
(`BLENDER=/path/to/blender`, 4.2+; see the asset guide), and
`/dev/vehicle-viewer.html` previews a model on the dev server.
