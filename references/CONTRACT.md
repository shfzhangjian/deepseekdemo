# Kamakurakokomae Crossing — module contract (v1)

Stack: **three@0.187.0** with `WebGPURenderer`, TSL, **VXGI** (`vxgi()` node) and a TSL post chain.
Vite aliases `three` → `three/webgpu`, `three/tsl`, `three/addons/*`. **Always `import * as THREE from 'three'`** (never `three/src/...`, never GLSL `ShaderMaterial` / `RawShaderMaterial` — they do not work with the WebGPU backend). Use TSL `MeshBasicNodeMaterial`/`NodeMaterial` for custom shaders, or plain `MeshStandardMaterial` / `MeshPhysicalMaterial` / `MeshBasicMaterial` everywhere else.

World axes (see `src/config.js`): **+X west, -X east, +Z inland/uphill, -Z sea/south**, metres, sea level y=0.
Sun: low golden-hour sun toward (+X, -Z), `SUN.dir ≈ (0.40, 0.165, -0.90)` — strong back/side light from over Sagami Bay / Enoshima. Shadows fall toward the camera / east-north-east.
Camera looks toward -Z for the classic slope view.

## Layers (critical for VXGI)
- `LAYER.STATIC = 0`: all static, voxelised geometry (terrain, buildings, walls, tracks, static props, poles, wires, guard rails, vegetation). Default.
- `LAYER.DYNAMIC = 1`: moving / animated meshes (train, barrier arms, flashing lamp lenses, moving cars, people). NOT voxelised but receives GI and casts real-time shadows. **Call `setLayerRecursive(obj, LAYER.DYNAMIC)` on every dynamic mesh.** (Layers do not inherit.)
- `LAYER.ENV = 2`: sky, ocean, far scenery, haze, cloud billboards. NOT voxelised, no shadows.
- Helper: `import { LAYER, setLayerRecursive, markShadows } from './config.js'`.
- VXGI volume only tests layer 0. The camera sees 0, 1, 2.

## Materials & shading
- `scene.environment` is an HDR equirect map built by the environment module; standard/physical materials get image-based specular + diffuse.
- Direct sun = one shadow-casting `DirectionalLight` created by environment module. VXGI adds indirect diffuse bounce + AO on top.
- Emissive materials: set `emissive` + `emissiveIntensity` > 1 on `MeshStandardMaterial` for HDR bloom (red signal lamps, train headlights, interior lights). `MeshBasicMaterial` with color > 1 can also be used for emitters.
- Keep matte things matte (roughness 0.75–0.98: asphalt, ballast, concrete, sand, stucco) and wet/glossy things glossy (roughness 0.03–0.25, metalness 0.7–1: rails, guard rails, mirror, train paint/clearcoat, glass).
- Textures: all generated procedurally in `src/textures.js` via `createTextureLibrary()`; **no external asset downloads** required at runtime.

## Files & ownership
- `src/config.js` — shared constants, height functions (READ ONLY).
- `src/textures.js` — **texture agent**. `export function createTextureLibrary()` returns `T` (see below).
- `src/environment.js` — **environment agent**. `export async function createEnvironment(scene)` → env API.
- `src/world.js` — **world agent**. `export function createWorld(scene, textures)` → `{ group, ... }`.
- `src/props.js` — **props agent**. `export function createProps(scene, textures)` → props API.
- `src/render.js`, `src/main.js`, `index.html`, `src/style.css` — lead.

## Texture library API (`src/textures.js`)
`createTextureLibrary()` must return synchronously an object `T` with texture *sets* (each `{ map, roughnessMap?, bumpMap?, normalMap? }`, `map` in `SRGBColorSpace`, data maps in `NoColorSpace`) using `CanvasTexture` / `DataTexture` with `RepeatWrapping`, anisotropy 8:
```
T.asphalt          T.asphaltWorn      T.asphaltPatch
T.concrete         T.stoneWall        T.ballast
T.sand             T.sandWet          T.roofTile
T.stucco           T.wood             T.rustedMetal
T.corrugated       T.trainCream       T.trainGreen
T.paintedWhite     T.tactileYellow
```
Each set has at least `map`; matte ground/wall sets also include `roughnessMap` and `bumpMap`.
Plus helpers:
```
T.makeTextTexture(text, { font='900 180px "Yu Gothic", "Microsoft YaHei", sans-serif', color='#f2f1e8', width=1024, height=512, wear=0.35, stroke=null, bg=null })
  -> CanvasTexture (alpha background when bg=null, worn/flaked paint erosion, SRGB, clamp)
T.makeSignTexture(kind) -> CanvasTexture
  kinds: 'stop' (inverted red 止まれ triangle), 'crosswalk' (blue pedestrian crossing),
         'noparking' (blue/red round), 'speed30', 'station' (鎌倉高校前 / Kamakura-koko-mae),
         'direction' (white arrow lens), 'crossingName' (鎌倉高校前1号踏切), 'busStop', 'schoolRoute'
T.makeLabelTexture(text, { width=512, height=128, bg='#fff', color='#111', font, border=null })
  -> CanvasTexture (for destination signs, number plates, vending machines, shop signs)
```
Textures must tile reasonably seamlessly (at least ground/wall sets) and read as sun-bleached, salt-damaged, weathered Japanese seaside infrastructure.

## Environment API (`src/environment.js`)
`export async function createEnvironment(scene)` resolves to:
```
{
  update(t, dt, camera),          // animate ocean/sky/clouds/haze; move sky dome with camera
  sunDir: THREE.Vector3,          // toward sun
  sunLight,                       // DirectionalLight (shadow-casting; castShadow=true, mapSize 4096, ortho bounds cover x∈[-45,45], z∈[-28,52])
  sunColor, sunIntensity,
  fogColor, fogDensity,
  exposureBias,                   // suggested base exposure (number)
  sky, ocean, group,
  setQuality(q)                   // optional
}
```
Creates and adds: TSL sky dome (`isSkyMesh = true`, layer ENV), TSL ocean shader plane (layer ENV, z from -57 to -4000, x ±4000, y=0), distant scenery (Enoshima island with lighthouse, Izu/Oshima hills, far coastline, ships, buoys, breakwater — layer ENV, unlit/emissive atmospheric silhouettes), low sea-mist/haze billboards (layer ENV), `scene.fog = FogExp2`, HDR equirect environment texture → `scene.environment` (and environmentIntensity), sun `DirectionalLight`, soft `HemisphereLight` fill. Does NOT create terrain, roads, tracks, buildings, props, train.

## World API (`src/world.js`)
`export function createWorld(scene, textures)` returns `{ group, update(t, dt) }`.
Builds static layer-0 geometry with `textures` sets and `config.js` heights:
- Slope street (asphalt, z 3→48, width 6.2, uphill y per `slopeY`), short ramp (z -3→-8.6), Route 134 (x ±75, z -8.6→-19.0, y 2.25), inland and sea-side sidewalks/curbs (sea-side y 2.40, z -19.0→-20.6), concrete seawall + beach stairs (x 12.2–16.0), beach terrain (z -21.4→-58, sand, slope per `beachY`), and a broad underlay plane so no holes are visible.
- Ballast bed (z -2.1→2.1, y≈3.22, crushed stone, sloped shoulders) along the whole track; two rails (gauge 1.067, rail top y=3.50, x ±130, dark rusty web + bright polished running surface), sleepers (concrete/wood, ~0.55 m spacing), rail fasteners; crossing deck at x∈[-3.6,3.6], z∈[-3.0,3.0] with yellow/ochre anti-slip panels flush with rail tops and dark rubber flangeway edges; yellow/white edge markings. Leave the asphalt crossing surface for the crossing deck (not a flat asphalt sheet).
- Slope retaining walls: east/left side (x≈-3.35, z 3.2→47) tall concrete + stone lower section rising with slope + 2.2–3.2 m, weathered, with drainage pipes, stains, moss; west/right side lower concrete wall (x≈+3.35) + curb, step walls, terraces.
- Road markings (as thin decals 1–2 cm above surface, polygonOffset or slight y offset, no z-fight): crosswalk zebra across slope bottom (z≈4.3–6.0), stop line + large 止まれ + 停车 paint, Route 134 lane lines (white dashed center, solid edge lines, yellow center section near crossing), second crosswalk across Route 134 at x≈-3..3, stop lines, arrows, worn patches, manholes/drain grates. Use `textures.makeTextTexture` for 止まれ / 停车 and worn paint material.
- Buildings (layer 0, cast/receive shadows): left/east above wall — Kamakura High School-like white modern building with curved corner, big windows, green mesh fence, palm trees; right/west — 3–4 Japanese seaside houses (stucco, tiled roofs, balconies, windows, AC units, hedges), low walls, steps. Also small kiosks/beach huts on Route 134 near x≈-18..-28 and surfboard racks, plus a small Enoden station canopy hint far east (x≈-48, z≈4.5) if space allows. Keep the view corridor down the slope open and believable.
- Optional small `update` for subtle things (flags, palm sway) but prefer static.

## Props API (`src/props.js`)
`export function createProps(scene, textures)` returns:
```
{
  group, update(t, dt, camera?),
  crossing: { setActive(bool), isActive(), state, trigger(), timeToTrain },
  train,                        // THREE.Group (Enoden 2001F two-car set), starts on track west of crossing
  reset(), setTrainPhase(p),    // p∈[0,1) debug placement along the run
  lights,                       // { warningLights, headlights, ... }
}
```
Builds:
- Four crossing barrier units (north & south side of road, both sides of carriageway): yellow-black banded pedestal, pivot housing, long striped arm (raised ~vertical at rest, lowers to horizontal across lane over ~3 s), counterweight, warning lamp. Dynamic arms on layer DYNAMIC. `crossing.setActive(true/false)` drives barriers, flashing red lamps, direction indicators, bells (optional audio via WebAudio, only after user gesture).
- Four crossing alarm signal posts (both sides, north & south): grey/black-yellow striped pole, X-shaped yellow/black crossbuck, twin red lamps with visors (alternating flash when active, HDR emissive + small red PointLights), direction indicator arrow box (white/amber arrow, red pointer), speaker horn, control box, "踏切あり" plate. Lamps/indicator layer DYNAMIC; posts layer STATIC.
- **Enoden 2001F retro train**: 2 cars, each ~12.6 m × 2.35 m × 3.55 m, along X on track z=0, wheel/rail contact y=3.50. Cream upper body + Enoden green lower band + cream waist stripe, green window surrounds, dark reflective windows with warm interior glow, visible seats/straps/driver silhouette, front windshield, round headlights (warm HDR emissive + SpotLights/PointLights), red taillights, destination sign 藤沢, car number 2001, 江ノ電 lettering, doors, wipers, mirrors, pantograph diamond frame, roof vents/AC, bogies, wheels, underfloor boxes, couplers. Dynamic layer. Smooth motion along X: approaches from +X (west / Enoshima side), passes crossing, exits to -X, loops with ~28 s period; decelerates slightly near crossing.
- Catenary: weathered steel/concrete masts (south side, x≈-34,-13,10,33 and more) with cantilevers, insulators, brackets, messenger + contact wires (sagging catenary curves, TubeGeometry or thin cylinders), droppers, feeder wires, section insulators. Contact wire height ≈ 8.2 m? (rail top 3.5 → contact wire 7.8–8.2). Must line up with train pantograph (pantograph top ≈ 7.9).
- Utility poles along slope west side (x≈+3.7, z≈8, 18, 28, 38) and Route 134, 8–10 m concrete poles, crossarms, insulators, pole transformers, street lamps, many sagging black power/telecom wires crossing above the street and down to buildings. Avoid floating wire ends.
- Guard rails / pedestrian fences: weathered galvanized steel guardrail along sea-side promenade (z≈-20.3, gap at beach stairs x 12.2–16.0), pipe railings along slope west sidewalk, vertical-bar fence near crossing, chain-link fence on left wall top, road-side white guardrail sections. Mostly layer STATIC; rusted bolts/patches.
- Convex traffic mirror (orange pole + round mirror, high metalness + low roughness with slight distortion via normal/bump or segmented dish), road signs (止まれ, pedestrian crossing, no-parking, speed 30, 通学路, bus stop, crossing name plate), small notice boards, bollards, red/white cones, utility boxes, vending machines (lit panels, layer STATIC), planters.
- Vehicles: 3–4 simple but believable Japanese cars/kei van/kei truck on Route 134 (parked or slowly moving; moving ones layer DYNAMIC with headlights/taillights), maybe a scooter/bicycle near crossing. Avoid blocking the classic view down the slope excessively.
- Vegetation: palm trees (left terrace + beach road), coastal pine, hedges, grass tufts on wall cracks, potted plants. Static layer; use instancing for many leaves/fronds where practical.
- Optional: 2–3 distant pedestrian silhouettes (static, layer 0 or dynamic) near viewpoint, but do not clutter the classic shot.

## Performance / QA
- Target 60 fps at 1600×900 on RTX 4060; VXGI at 192. Keep triangle counts sane (instancing for repeated sleepers, fence bars, leaves, ballast stones if any).
- All modules must be side-effect-free on import, no top-level await except environment creation if required, no global CSS, no DOM manipulation except props audio (guarded).
- Do not edit files outside your ownership. Use `node --check` or `npx vite build` to sanity check syntax. Report API deviations clearly.
