# MiniMac model library

This is the original, procedurally built 3D kit for the robot lab. Every model comes from a Blender Python
builder in `assets/blender/families/`. The kit is `assets/blender/minimac_kit.py` and the driver is
`assets/blender/build_models.py`. The Lake Synevyr builder uses a local shoreline extract. All models are built locally.

## Build, test, view

Before a full build, save the [Lake Synevyr extract](https://api.openstreetmap.org/api/0.6/map?bbox=23.678,48.614,23.688,48.620)
as `lake.osm` and run `python3 scripts/index_scenery.py lake.osm`. The adapted map data is
© [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), ODbL 1.0.
Download cities15000.zip, countryInfo.txt and admin1CodesASCII.txt from
[GeoNames](https://download.geonames.org/export/dump/) (CC BY 4.0) and run
`python3 -m scripts.index_places cities15000.zip countryInfo.txt admin1CodesASCII.txt loop.osm`.
The optional last argument is the [Chicago Loop extract](https://api.openstreetmap.org/api/0.6/map?bbox=-87.6368,41.8790,-87.6256,41.8870).
This adapted layer is also © OpenStreetMap contributors, ODbL 1.0.
Omit the extract to use generated districts everywhere. The simulator uses only local files at runtime. To display the labelled samples
in an existing Blender workspace, run `assets/blender/show_library.py` in the Scripting tab after building.

```
/Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup \
  --python assets/blender/build_models.py -- [--only a,b] [--family crate]
PYTEST_DISABLE_PLUGIN_AUTOLOAD=1 python3 -m pytest -q tests/unit/test_models.py
python3 -m scripts.model_gallery            # http://127.0.0.1:7461/
```

- Only one Blender process should run at a time.
- A partial build (`--only` or `--family`) keeps every other manifest entry whose files still exist. A full
  build prunes files that no spec produces.
- The manifest is rewritten atomically after every model.

## Files

| Path | What it holds |
| --- | --- |
| `assets/models/manifest.json` | The library index (format `minimac-model-library`, version 3). |
| `assets/models/<name>.json` | The room tier. |
| `assets/models/far/<name>.json` | The far tier. |
| `assets/models/hero/<name>.json.gz` | The hero tier, gzip with mtime 0. The gallery sends it with `Content-Encoding: gzip`. |
| `assets/blender/models/<name>.blend` | The hero object `MM_<name>` and the room object `MM_<name>_room`. |

## Tiers

All three tiers come from one parametric builder, run at three detail levels.

| Tier | Triangle budget | Used for |
| --- | --- | --- |
| `hero` | up to 150,000 (obstacles aim for 40k to 120k; the robot gets more) | Close-ups, loaded only on demand. |
| `room` | obstacle 8,000, structure 8,000, module 6,000, robot 20,000, dock 12,000 | The robot lab: one mesh, one material list, shared by every copy (instancing). |
| `far` | about 600 per model | Distant views. |

How each tier is built:

- **Hero**: real geometry throughout. This includes chamfered planks, nails, screws, bolts, straps, buckles,
  hinges with knuckles, louvres, latches and stencils as raised geometry. Dents and wear are modelled
  variation, not textures.
- **Room**: the same builder with fewer segments and no small fasteners.
- **Far**: the builder in far mode, which drops pieces below a size threshold. The threshold rises until the
  budget fits. If the silhouette would be lost, the driver falls back to a hull: the collision boxes, face
  cells coloured by raycasts into the room mesh. Either way the far tier keeps the same silhouette and
  colours.

## Mesh JSON (every tier)

These fields are common to every tier file:

- `format: "minimac-model"`, `version: 3`
- `name`, `detail` (one of `hero`, `room`, `far`)
- `triangles`, `vertices`
- `bounds: [[x, y, z], [x, y, z]]`

The geometry is stored as follows:

- **Coordinates**: Three.js coordinates, metres, y up. Blender (x, y, z) becomes (x, z, -y). Positions are
  rounded to 4 decimals.
- **`position`**: flat floats.
- **`normal`**: int8 values scaled by 127.
- **`color`**: sRGB bytes. Wear is baked into the vertex colours: per-piece jitter, lightened bevelled edges
  and floor dirt.
- **`index`**: the triangle list.
- **`parts`**: contiguous index ranges `{name, material, roughness, metalness, emissive, opacity, start, count}`.

`material` names one of the material families: `painted_metal`, `bare_metal`, `galvanised`, `rubber`,
`plastic`, `wood`, `cardboard`, `concrete`, `masonry`, `fabric`, `glass`, `emissive`, `hazard` or `label`.
The Blender materials carry the same family as the custom property `minimac_material`.

## Manifest entry

The manifest's top-level keys are:

- `format`, `version`, `generator`, `blender`
- `budgets`, `hero_cap`
- `families`, `tags`
- `max_stretch` (1.15)
- `library_sha256`: the sha256 of `name:room_sha:far_sha:hero_sha;` over all models in manifest order. It
  changes whenever any export changes.
- `models`, sorted by category, tag, family and name.

Each model entry holds:

| Field | Meaning |
| --- | --- |
| `name`, `family`, `variant`, `theme` | Identity. |
| `category` | `robot`, `dock`, `obstacle` (fills its box: any recess at the sensor heights is under 0.045 m deep), `structure` (true 3D, with its own collision boxes), `module` (building kit piece with collision boxes) or `dressing`. |
| `tag` | One of `wall`, `column`, `rack`, `pallet`, `crate`, `tote_stack`, `locker`, `bench`, `machine`, `cabinet`, `desk`, `container`, `vehicle`, `fence`, `barrier`, `door_frame`, or null for untagged kit pieces. |
| `box` | The native size `[w, d, h]` in metres: x, depth, height. |
| `scale`, `range` | The natural size range per axis `w`, `d`, `h`: factors, and the same in metres (`range = box × scale`). Obstacles default to 1/1.15 to 1.15. |
| `repeat` | `{axis: "w", pitch, start, end}` or null. Long boxes are dressed by repeating the model every `pitch` metres. Optional `start` and `end` pieces share the pitch. Models are never stretched to length. |
| `module` | `{pitch: [x, z], joins: ["-x", "+x", "-z", "+z"], profile}` or null. Kit modules occupy exactly their pitch. Every join face of one profile has an identical cross-section, so pieces butt together with no gap or overlap (see `test_modules_butt_together_at_their_pitch`). |
| `collision` | `{boxes: [[cx, cy, cz, sx, sy, sz]...], solid_from, height, solid_at_sensor_height, flat_sim_safe}`. Boxes are in Three coordinates; an obstacle without explicit solids gets its whole box. `solid_at_sensor_height`: the boxes cover the whole footprint (24 x 24 grid) at the sonar height 0.42 m, at both ends of the height range. `flat_sim_safe`: they also cover it at every height the robot body occupies (0.02, 0.12, 0.32, 0.42, 0.6 and 0.72 m, scaled to both range ends). The flat simulator's extruded rectangle is then exact, so only these models are dressed onto flat-sim boxes. The dock is flat-sim safe by definition. |
| `file`, `bytes`, `sha256`, `triangles` | The room tier. |
| `far`, `hero` | `{file, bytes, sha256, triangles}`. The hero entry also has `vertices` and `encoding: "gzip"`. |

## Choosing a model for a box

The pure selection function exists in two versions that give identical results:

- `scripts/model_select.py`: `choose(manifest, tag, (x, z, w, d, h), seed, flat=True) -> Choice`
- `scripts/model_select.js`: `choose(manifest, tag, [x, z, w, d, h], seed, flat = true)`

How it chooses:

- **Candidates**: obstacle, structure and module entries that match the tag, or any tag when `tag` is
  null. With `flat`, only `flat_sim_safe` models are eligible.
- **Fit**: each candidate is tried at quarter turns. The fit factors must lie inside `scale` on every axis.
  With a `repeat` rule, the count is `max(1, floor(L / pitch + 0.5))` and only the per-piece factor must
  fit.
- **Choice**: the candidates with the least stretch, `max |ln factor|`, plus a slack of 0.06 form a pool.
  One is picked by FNV-1a of `seed|tag|milli(x)|milli(z)|milli(w)|milli(d)|milli(h)`, where
  `milli(v) = floor(v * 1000 + 0.5)`. Turns use a quarter-turn table, so Python and JavaScript agree bit
  for bit (`test_browser_and_python_selection_agree`).
- **Result**: `Choice(name, family, variant, turn, scale(x, y, z), count, stretch, placements)`. Each
  placement is `(name, x, z, turn, scale)` in Three coordinates, with turn as quarter turns about +y.
- **No fit**: `name` is None. The caller keeps its plain box.

The largest stretch allowed is 15% per axis (`max_stretch` 1.15). Anything longer is composed: repeated
along a pitch, stacked, or set on a pallet.

## Loading in the browser

`scripts/model_loader.js` is an ES module for the pinned Three.js 0.169 core. It needs no glTF loader.

```js
import {createLibrary} from "/model_loader.js";
const lib = createLibrary(THREE, {base: "/models/"});
await lib.open();                      // reads the manifest and checks the format and version
await lib.load(null, "room");          // or a list of names, and "far" or "hero"
const mesh = lib.create("crate_slatted");             // a Mesh sharing geometry and materials
const many = lib.instanced("crate_slatted", 40);      // an InstancedMesh; set lib.matrix(entry, placement)
lib.place(mesh, lib.entry(name), placement);          // applies a Choice placement
lib.release(name, "hero"); lib.dispose();
```

- Materials are shared per family, roughness, metalness, emissive and opacity. `userData.family` holds the
  material family.
- `markerBox(pixels, w, h)` mirrors the simulator's marker detector: R > 200, G < 94, B > 135.

## Gallery

`scripts/model_gallery.html` is served by `python3 -m scripts.model_gallery` on port 7461. It shows:

- the library by tag, at the room or far tier;
- a hero close-up turntable (double-click a model, or `#hero=<name>`) with orbit, the robot's low camera
  and wireframe;
- a dressed layout beside the plain one (`#mode=layout&scenario=cargo&seed=7`), with a 40-box benchmark
  (`&bench=1`) and a marker check (`&marker=1`).

Deep links follow `hashchange`. The server reads only files listed in the manifest, verifies their sha256,
and refuses foreign Host headers.

## Charging and delivery kit (`families/delivery.py`)

All names start with `delivery_`. Coordinates are Three.js metres (y up). The origin is the centre of the
footprint on the ground, and the front of each model faces +z, unless a row says otherwise. The charging
models use the `dock` category: `model_select` never picks them, so place them by name. Each one carries its
own collision boxes.

### Charging stations

| Model | What it is | Footprint x × z | Height | Landing surface y | Bays and landing points (x, z) |
| --- | --- | --- | --- | --- | --- |
| `delivery_drone_nest` | Rooftop nest for one drone. Clamshell lids shown open, copper contact rails, centring bars, weather skirt, cable run into a roof pitch pocket, weather mast. | 1.60 × 1.34 (body 1.32 × 1.24) | 1.57 | 0.870 | 1 bay: (0, 0). Clear area x ±0.52, z ±0.48. |
| `delivery_charge_deck` | Raised rooftop deck with four bays, grating walkways and an equipment cabinet at -x. | 5.16 × 1.34 | 1.34 | 0.600 | 4 bays: (-1.30, 0), (-0.20, 0), (0.90, 0), (2.00, 0). Plates 1.0 × 1.1. |
| `delivery_swap_cabinet` | Battery-swap cabinet. Landing deck on the roof with a swap port, 15 battery slots behind a glass door, rear ladder. | 1.30 × 1.18 | 2.23 | 2.200 | 1 bay: (0, 0). Clear area x ±0.59, z ±0.49. |
| `delivery_solar_charger` | Charging pad beside a 4 × 3 solar canopy that shades the battery cabinet. The pad is open to the sky so a drone can land straight down. | 2.40 × 2.74 | 2.76 | 0.750 | 1 bay: (0, 0.85). Canopy underside is 2.3 to 2.7 m, over z -1.38 to 0.23. |
| `delivery_mast_charger` | Pole-top perch for one drone on a 4.2 m mast, with a charger cabinet at the foot. | 0.92 × 0.92 | 4.20 | 4.200 | 1 bay: (0, 0). Round plate r 0.45, concentric contact rings. |
| `delivery_rover_dock` | Rover charging dock: backstop tower, spring contacts, wheel guide rails. | 1.42 × 1.07 | 0.65 | none | 1 rover: rover origin at (0.201, 0), heading 0 (facing +x). Rear contacts meet at x -0.235, y 0.17 to 0.21. |
| `delivery_kerb_charger` | Kerbside rover charging post. | 0.32 × 0.36 | 1.04 | none | 1 rover: rover origin at (0.546, 0), heading 0. Contacts at x 0.11, y 0.17 to 0.21. |
| `delivery_battery_pack` | Swappable drone battery (dressing prop). | 0.14 × 0.22 | 0.07 | none | Origin at the bottom centre. Charge LEDs at the +z end, contacts at the -z end. |

Landing surfaces are flat. Copper rails and rings stand 1.5 mm proud and painted marks 1 mm.

**Status light.** Each charger draws its status light as its own part: the `parts` entry with `name: "glow"`,
`material: "emissive"` and an emissive hex no other model uses.

- Bay 1 is `#eef4f0`, bay 2 `#eef4f1`, bay 3 `#eef4f2` and bay 4 `#eef4f3`. Single-bay models use `#eef4f0`.
- To colour a light by state (free, charging, full), find the index `i` where `data.parts[i].emissive`
  matches, clone `mesh.material[i]` for that instance, and set its `emissive`. `model_loader.js` shares
  materials across meshes, so recolour only the clone.
- The base colour is near-white, so the emissive you set decides the look.
- The status part is present in all three tiers.
