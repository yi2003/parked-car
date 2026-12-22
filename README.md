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
  The roster: compact hatchback, midsize sedan, **Lexus ES 200**, midsize SUV and full-size pickup.
- **Challenge**: 8 scenarios, each with a fixed vehicle. Contacts
  add itemized repair bills. Shift to **P** inside the space to be graded S–F on
  centering, heading, curb distance, gear shifts, time and repairs. The result card
  downloads as a PNG, and best grades persist in `localStorage`.

## Streets & traffic
- **Lived-in levels**: the streets have shops with striped awnings (red/white, green/white,
  navy/cream), lit windows and CAFE / BAKERY / BOOKS / MARKET signs. The sidewalks have café
  tables, chairs and umbrellas, planters, benches, people, streetlamps with warm light cones,
  bins, mailboxes, hydrants and yellow corner bollards. The road has crosswalks, red/yellow curb
  paint, manholes, leaves and lane arrows. The mall and angled lots get a store entrance canopy,
  cart corrals with carts, light poles, planter islands and wheel stops. Props stand only on
  sidewalks, islands and aprons. Hydrants, bins, mailboxes and bollards are solid and go on the
  repair bill. Props are merged per material, so they add a handful of draw calls. The chase
  camera rises over awnings, umbrellas and tree crowns instead of clipping through them.
- **Moving traffic** (`src/game/traffic.ts`): each level defines lanes with a path, cruise speed,
  spawn interval and a vehicle mix (sedans, hatchbacks, SUVs, delivery vans and yellow taxis with
  a lit roof sign). The cars are built from the same `.glb` models in their decimated `.lod.glb`
  form. Early levels are calm (one car every 10–14 s or less often); later levels are busier.
  Cars never spawn on you or in the target space. They look ahead along their lane, brake
  smoothly to stop about 3 m from the next obstacle with brake lights on, and hold back before
  the target space while you maneuver into it. Blocked by you for 2.5 s, a driver double-taps
  the horn (muted with **M**) and flashes the headlights, at most every 5 s. Cars move on when the
  road clears and leave at the far end. They never drive into you; backing into one is a normal
  contact on the repair bill, not an instant fail.
- **Traffic on/off**: the **Traffic** pill in the top bar, the mobile menu or **T**. It is on by
  default and remembered in `localStorage`. During **Auto-Demo**, traffic queues before the
  stretch the demo drives through and waits quietly, so the demo always finishes with $0.
  Replays record every traffic car's pose and brake lights, and the mirrors and backup camera
  show props and traffic.

## Driver's view
The driver camera (`C` cycles cameras) sits in a detailed cockpit built at runtime for the
player's car and fitted to each body by ray-measuring its windshield, belt line, doors and
A-pillars (the exterior `.glb` is untouched):
- two-tier soft-touch dash with a stitched lip, satin trim strip, knee bolster, glovebox and
  four louvred vents; a low anti-glare binnacle kept under the eye-to-bonnet sightline;
- live instrument cluster (tachometer, km/h speedometer, gear, digital speed, parking-sensor
  arcs, turn / hazard / parking-brake lamps) and an infotainment screen (clock, level, gear,
  sensors; **REAR CAM ACTIVE** with steering-bent guides in R), redrawn at most 20 Hz;
- 3-spoke wheel with a 12 o'clock stripe that turns with the real multi-turn steering angle,
  column stalks, shifter with lit P R N D strip, console, seats, fabric A-pillars, visors,
  interior mirror, door cards and wipers.

The view width cycles Normal / **Wide** (default) / Ultra-wide with `V`, the **View** pill or the
mobile menu (remembered per device). It is set as a horizontal angle — about 104° / 118° / 130° —
so phones in portrait get a much wider view too. Driving forward, the camera also turns gently
into the turn (up to ~15° at full lock), like a driver turning their head; `Z`/`X` and dragging
still look further around.

**See-through car** (`G`, the **See-through** pill, or the mobile menu; on by default): in the driver
view the doors, pillars and the passenger half of the dashboard turn to tinted glass, so the car parked
beside you, the curb and the gap stay in sight. The gauges, steering wheel and the road ahead stay solid.
A light-blue line marks the edge of your own car, with a pole on each front corner, so you can line it up.
The right door mirror is drawn as an outline only, so it doesn't cover the car beside you.
Next to a parked car, a bar reaches out from your mirror and theirs is highlighted: amber, then green when the two are level.
It draws the scene twice, so switch it off if a slow device stutters (`src/render/seeThrough.ts`).

**Head tracking** (`F`, the **Head track** pill, or the mobile menu): the webcam / front camera
follows your head. Turn your head a little to the right and the driver's view turns right — amplified,
so about 28° of head turn looks ~85° to the side (out of the passenger window at the car next to you),
with a small dead zone so the view stays steady when you look at the screen. It calibrates
"straight ahead" when it starts (**Re-centre** redoes that), eases back if it loses your face, and while
you look out of a side window that side's mirror picture moves out of the way. It runs MediaPipe's
face landmarker in the browser; the runtime and model are served by the app itself and no camera
image leaves the device.

Everything follows the simulation state, so the Auto-Demo and replays animate it too. Turn
signals light automatically when the wheel is past ~170° below 15 km/h, and hazards flash for
4 s after each new repair item. The cockpit stays under 15k triangles and about 25 draw calls
and is hidden from the mirror and backup feeds.

## Lexus ES 200
A real car, built to its published numbers: 4975 × 1865 × 1445 mm, 2870 mm wheelbase,
215/55 R17, 5.8 m minimum turning radius. The Blender model has the spindle grille, the number
plate on the boot lid under a chrome garnish, and the four flush sensors in each bumper.
- **Parking sensors** sit exactly where the game measures from (the Blender build takes their
  positions from `pdcSensors`). They use the Lexus detection ranges: front centre ≈ 1.0 m,
  corners ≈ 0.6 m, rear centre ≈ 1.5 m.
- **Backup camera**: the camera anchor is the lens in the garnish (centred, ≈ 0.8 m up, pitched
  34° down). The image is mirrored like a real backup display, and the 0.5 / 1 / 2 m guide lines
  are drawn on the ground in the world, so they land at the true distance behind the bumper.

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
Hold to move, release to stop: hold `W`/`↑` to drive forward and `S`/`↓` to reverse; let go and
the car brakes smoothly to 0 km/h (about 0.35 s from 8 km/h, 0.55 s from 15 km/h) and holds — no
idle creep. A quick tap nudges it about 5 cm. Speed builds gently (about 5 km/h after 1 s, 10 km/h
after 2 s) up to 20 km/h forward and
10 km/h in reverse. Asking for the other direction while rolling stops first, pauses 0.15 s at
zero, then flips D/R by itself (from P or N it shifts at once), with the reverse lights and backup
camera following. `A/D` `←/→` turn the wheel gently at first (a tap is a ~15° correction) and speed up while held ·
`Space` handbrake (instant stop) · drag the mouse to look around in chase/driver
view · `A/D` `←/→` steer · `1–4` or `Q/E` select P/R/N/D manually ·
`L` Easy / Real steering · `C` camera · `Z/X` glance · `V` driver-view width · `F` head tracking (webcam) · `B` backup cam · `H` overlays · `P` Auto-Demo · `R` reset · `M` mute · `T` traffic on/off.
Gamepad: left stick X steers, right stick Y drives (up forward, centre stop, down reverse; speed follows the deflection), A parks (P), B closes the result card, Y cycles the camera, Start resets.

**Steering: Easy / Real** (`L`, the steering readout at the bottom, or the phone menu; Easy by default) only
changes how quickly you can turn the wheel. The car's steering ratio, lock and turning circle, and the demos,
are the same in both. Easy follows what driving games do: quicker hands, a wheel that unwinds faster than it
winds on, and a touch wheel geared 2:1. Values are in `STEERING` (`src/game/input.ts`).

The game pauses while Help or the phone menu is open. Shifting to P outside the space never ends the
attempt, and after closing the result card you can drive on and park again.

## Mobile
Phones and tablets (coarse pointer, or any window under 900 px wide) get a steering wheel and a drive stick:
- **Steering wheel** (bottom-left): put a thumb anywhere on it and turn it round, up to the car's full lock:
  about ¾ of a turn each way with Easy steering, 1.5 turns (1:1, re-grip to keep going) with Real.
  Grabbing never jerks it. The stripe at the top is green when straight, the outer arc fills toward
  full lock (orange at the stop), and the middle reads the real hand-wheel angle, e.g. `L 270°`.
  Let go and it stays where it is, like a real wheel (it self-centres slowly when rolling forward);
  double-tap it to straighten automatically.
- **Right thumbstick** (bottom-right), one vertical axis:
  - up: forward, target speed proportional to deflection (a slight push crawls, full push is 20 km/h);
  - the centre band (|y| ≤ 0.18) or letting go: the same smooth stop as the keyboard, then hold;
  - down: reverse, proportional up to 10 km/h.

  Asking for the other direction while rolling stops first, then switches D/R by itself.
  **P** next to it parks.
- Each stick tracks its own `pointerId`, so both thumbs work at once. Scrolling, pinch-zoom,
  double-tap zoom, text selection and long-press menus are all blocked.
- **Phone in landscape** (under 500 px tall): the windshield stays clear. The mirrors sit in the top
  edge between the buttons, speed / timer / guide step sit over the dashboard, the driver's view is
  tilted up, and the backup camera takes the rear mirror's place. A **fullscreen** button (not on
  iPhone, where Safari does not allow it) hides the browser's address bar.
- **Top strip** in portrait and on tablets (all buttons ≥ 44 px):
  - left: menu, level, timer;
  - centre: gear/speed badge (D / R / BRAKE / P) and repair bill;
  - right: camera, guide lines (backup camera in Challenge) and restart.
- **Menu**: everything else slides over from the left (mode, level, car, Auto-Demo, backup camera,
  sound, replay, video, help).
- **Screen layout**:
  - mirrors and the backup feed stay in a band under the strip, clear of the stick corners;
  - safe-area insets are respected;
  - portrait shows a "Rotate for a wider view" hint.
- **Performance**: pixel ratio capped at 2 (1.5 on ≤ 4-core / ≤ 4 GB devices), smaller non-MSAA
  mirror targets, 1024 px shadows.
- **Desktop testing**: the **Sticks** pill in the desktop top bar shows the sticks for mouse testing.

## Architecture
| Module | Responsibility |
|---|---|
| `src/physics/ackermann.ts` | Exact-arc bicycle model at 60 Hz. Ackermann wheel angles, rate-limited steering (2.75–3 turns lock-to-lock, slower dry-steer, caster return only when rolling forward), P/R/N/D with a hold-to-move / release-to-stop speed governor (no creep) and interlock, visual suspension spring |
| `src/physics/collision.ts`, `outlines.ts` | Car footprints from each model's measured top-down body outline (rounded bumper corners, so what you see is what you hit), convex SAT (normal, depth, contact point), tire patches vs curbs |
| `src/physics/sensors.ts` | 8-sensor PDC: each sensor reports the exact gap between its stretch of bumper (body outline) and the nearest obstacle in front of it, within its range; zones and beep cadence |
| `src/game/input.ts` | Keyboard (hold to move, tap to nudge), on-screen stick and Gamepad API mapping to pedals/steering, with automatic D/R at a standstill |
| `src/game/simulation.ts` | Fixed-step world: collision response (bisected stop point), curb soft-stop vs curb rash, damage billing, Learn-mode diagnostics |
| `src/game/traffic.ts` | Ambient traffic: lane paths with rounded corners and curvature speed caps, seeded spawning, lookahead braking, hold lines, horn and flash with cooldown, Auto-Demo hold, replay puppets |
| `src/levels/dressing.ts` | Street and lot props laid out in sidewalk bands (curbside, furniture, facade) around driveways, trees, lamps and the target space |
| `src/game/grading.ts` | Park metrics and S/A/B/C/F grade |
| `src/levels/vehicles.ts`, `scenarios.ts` | Metric vehicle roster, 8 procedural scenario layouts (parallel gaps scale with car length) |
| `src/learn/demoSolver.ts` | Backward ("unparking") Hybrid A* over (x, z, θ, δ) with a Reeds–Shepp + obstacle-aware heuristic, steering-rate limits and dry-steer at gear changes; time-parameterized 60 Hz playback. Runs in a Web Worker |
| `src/learn/guide.ts` | Step-by-step guidance state machine per maneuver |
| `src/assets/carBuilder.ts` | Sculpted car generator (lofted superellipse body, wheel arches, greenhouse, lamps, grille, plates, multi-spoke rims, clearcoat paint, cockpit with dash, binnacle and steering wheel). Source of the shipped `.glb` files and of the procedural fallback |
| `src/assets/vehicleLoader.ts`, `proceduralCar.ts`, `carBatches.ts` | `.glb` + Draco loader following the Blender contract (preloaded at startup), procedural fallback with the identical node hierarchy, instanced parked-car batches with per-car paint |
| `src/render/*` | Scene and lighting moods with photo skies, matching fog and PMREM reflection maps, environments with photo surfaces (`photoTextures.ts`, with drawn fallbacks in `textures.ts`), painted building fronts and leaf cards (`facades.ts`) (instanced parked cars with contact shadows, wheel stops, pillars, merged buildings with backlit shop windows, instanced trees, garage ramp portal), merged street props (`props.ts`), pooled traffic rigs (`trafficRenderer.ts`), ground overlays, camera rig (top / chase / driver / orbit + 30 Hz mirror and backup render targets), driver cockpit (`cockpit/`: cabin measurement, procedural textures, geometry, live cluster / screen painters) |
| `src/replay/*` | Attempt recorder (typed-array keyframes + timeline events), interpolating player driving a never-stepped `Simulation`, trajectory ribbon |
| `src/video/videoExporter.ts` | MediaRecorder capture: mime negotiation, 16:9 / 9:16 composite canvas with overlay, Web Audio track, download naming |
| `src/audio/sfx.ts` | Synthesized Web Audio: engine, gear click, tire scrub, curb thud, crunch, horn, PDC |
| `src/ui/*` | React HUD (desktop `App`, mobile `MobileHud`), shared `panels`, `DualSticks` thumbsticks, result card and PNG export |

See [`docs/BLENDER_ASSET_GUIDE.md`](docs/BLENDER_ASSET_GUIDE.md) to add your own cars.

Dev helpers: `npx vite-node scripts/solve-all.ts [id]` prints every demo plan,
`npx vite-node scripts/plot-scenario.ts <id> out.svg` plots a layout and its path,
`npm run build:vehicles [-- id]` rebuilds the vehicle `.glb` files in Blender
(`BLENDER=/path/to/blender`, 4.2+; see the asset guide), and
`/dev/vehicle-viewer.html` previews a model on the dev server.

## Scene photo credits

The skies and the road, pavement, brick, concrete, grass and bark photos in `public/textures/` come from
[Poly Haven](https://polyhaven.com) (CC0). `scripts/build-scene-textures.mjs` downloads and prepares them.
