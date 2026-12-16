# MiniMac model library

This is the original, procedurally built 3D kit for the robot lab. Every model comes from a Blender Python
builder in `assets/blender/families/`. The kit is `assets/blender/minimac_kit.py` and the driver is
`assets/blender/build_models.py`. The Lake Synevyr builder uses a local shoreline extract. All models are built locally.
The two Unitree G1 humanoids are built from a third-party robot description; see [Credits](#credits).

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
/Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup -t 4 \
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
| `assets/models/maps/<name>.<detail>.<kind>.png` | Baked maps of the hero and room tiers, for models built with `bake = True`. `kind` is `colour` (sRGB, multiplies the vertex colour) or `orm` (red 1, green roughness, blue metalness). The lab serves only files the manifest lists, after checking their sha256. |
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
- **`uv`** (optional): two floats per vertex. Present only on tiers that have maps.
- **`textures`** (optional): `{colour, orm}` paths relative to `assets/models/`, for the hero and room tiers of
  baked models. Emissive parts never take maps.

A model opts in to three extras on its `Model`: `occlusion` (0 to 1; darkens the vertex colours by ambient
occlusion traced against the model itself), smooth faces (their normals are averaged within 42° on one
piece) and `bake = True`. A baked model is unwrapped and its procedural finishes are rendered in Cycles: carbon
weave, brushed and anodised metal, rubber, paint, grain and smudged glass, chosen per part and colour, or set
by `finish`. Ambient occlusion stays in the vertex colours, so the red channel of `orm` is 1. A model that
opts in to nothing exports byte for byte what it did before (`tests/unit/test_exporter_identity.py`).

`material` names one of the material families: `painted_metal`, `bare_metal`, `galvanised`, `rubber`,
`plastic`, `wood`, `cardboard`, `concrete`, `masonry`, `fabric`, `glass`, `emissive`, `hazard` or `label`.
The Blender materials carry the same family as the custom property `minimac_material`.
Two part names are emissive: `glow` (indicators, beacons and older lit parts) and `lamp` (light fittings and lit
signs, so the page can treat them differently by day; used from the 'L' platform kit on).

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
| `maps` (optional) | `{hero, room}`, each `{colour, orm}` of `{file, sha256, bytes}`. |
| `source` (optional) | For a part: `{part_of, parent, pivot}`, the whole model's name, the part it hangs from and its pivot in model space, plus `range` (`"lo,hi"` in degrees) and rig points where a section below names them. For a carrier: `{carries, release}`, the parcel models that fit (a list) and how it lets one go (`lid`, `winch` or `slide`). |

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

- Materials are shared per family, roughness, metalness, emissive, opacity and maps. `userData.family` holds the
  material family.
- Maps are fetched (not loaded through an image element, which the lab's content policy refuses) and
  decoded with `createImageBitmap`. A mesh is drawn plain at once; its maps are applied only when every map
  of the model has loaded. `mesh.userData.maps` resolves to `true` then, or to `false` when the model has
  no maps or one of them failed, in which case the materials stay exactly as they were. The world lab
  builds library models through the same `geometry` and `dressed` functions and stores a model only after
  its maps are on, with `asset.maps` true.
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

### Drop points, pickup points and parcels

Every point below is in the model's own Three.js frame. To find it in the world, apply the instance's
position and rotation. Hand-over shelves and landing decks are flat. A "drone point" has open sky above it;
a "front point" is reached from the +z side at the given height. In the wall-mounted models the wall's
street face is the plane z = 0 and the building is behind it (−z); the origin is the centre of the opening
at ground level. Every other model has its origin at the centre of its footprint.

#### Drop points (where an order is left)

| Model | What it is | Footprint x × z | Height | Set-down point (x, y, z) | Approach and moving parts |
| --- | --- | --- | --- | --- | --- |
| `delivery_locker_column` | One 0.72 m column of a parcel-locker bank: five slots with a screen, keypad and scanner. `repeat` builds a bank and finishes it with `delivery_locker_end`. | 0.72 × 0.66 | 2.08 | Each slot floor is at y0 + 0.006. Slots y0–y1: 0.12–0.66, 0.66–1.04, 1.04–1.42, 1.42–1.67, 1.67–1.92. Clear width x ±0.33, depth z −0.305 to 0.29. | Front point (courier). Doors are separate models: `delivery_locker_door_large` (bottom slot), `_medium` (next two) and `_small` (top two), hinged at (−0.33, y0 + 0.014, 0.29). Rotate about y by −105° to open. |
| `delivery_rooftop_pad` | Rooftop drop pad: 3 × 3 m deck on legs with a parcel hatch at its centre, edge lights and a windsock. | 3.04 × 3.04 | 1.72 | Deck y 0.330. The hatch centre (0, 0.33, 0) leads to a well floor at (0, 0.08, 0). | Drone point. Place `delivery_pad_hatch` at (−0.31, 0.33, 0); open it with rotation.z from 0 to +100°. |
| `delivery_pole_mailbox` | Drone mailbox on a 3.25 m pole, with a parcel cabinet at its foot. | 0.92 × 0.92 | 3.43 | Landing deck y 3.250, with the hatch at its centre (0, 3.25, 0). | Drone point. Same hatch: `delivery_pad_hatch` at (−0.31, 3.25, 0). |
| `delivery_courtyard_mat` | Ground landing mat with a target ring, sandbag weights and a drop bin. | 2.61 × 1.80 | 0.64 | Mat target (−0.42, 0.018, 0). Bin floor (0.90, 0.13, 0); bin opening ±0.36 at y 0.64. | Drone point (mat or bin). |
| `delivery_balcony_shelf` | Fold-out landing tray on a balcony railing. | 1.62 × 0.80 | 1.17 | Tray (0, 1.10, 0), clear ±0.45 × ±0.40. | Drone point. |
| `delivery_doorstep_box` | Doorstep parcel box with a tip-out hopper flap above a keypad door. | 0.68 × 0.63 | 1.05 | Hopper mouth (0, 0.78, 0.30). The flap spans y 0.62–0.95 and is hinged at its bottom edge. | Front point. The lid is pitched, so a drone cannot land on it. Rover stop (inferred): origin (0, 0, 0.75), heading 0. |
| `delivery_curbside_pod` | Kerbside pickup pod. Customer window and screen on +z, rover port on −z. | 1.42 × 1.24 | 2.10 | Rover port: rollers top at y 0.72, shelf z −0.45 to −0.59, opening x ±0.28. Customer shelf top y 0.83 at z 0.46–0.65. | Rover stop: origin (0, 0, −1.09), heading −90° (facing +z, towards the port). |
| `delivery_concierge_hatch` | Wall hatch with a glass canopy, intercom and sill. | 2.06 × 0.93 | 2.58 | Sill top (0, 0.72, 0.13), clear x ±0.41, z 0–0.26. | Front point. The canopy covers z 0–0.50 at y 1.24–1.34, so there is no vertical drone descent onto the sill. |

#### Pickup points (where an order is collected)

| Model | What it is | Footprint x × z | Height | Hand-over point (x, y, z) | Approach |
| --- | --- | --- | --- | --- | --- |
| `delivery_restaurant_window` | Takeaway window in a brick wall, with a striped awning, heat lamps and a blade sign. | 2.46 × 1.24 | 3.08 | Counter top (0, 1.02, 0.13), clear x ±0.65, z 0–0.26. | Front point. The awning runs from y 2.45 at the wall down to 2.05 at z 0.90; its scallops reach y 1.93. |
| `delivery_food_truck` | Food truck. Serving hatch on +z with the flap propped open; gas bottles at the rear (−x); cab at +x. | 6.48 × 3.28 | 3.47 | Counter top (−0.5, 1.42, 1.30), clear x −1.70 to 0.70, z 1.15–1.45. | Front point. The flap overhangs the counter. |
| `delivery_pharmacy_hatch` | Pharmacy pass-through drawer with a lit cross sign and frosted window. | 2.06 × 0.88 | 2.88 | Drawer tray (0, 1.02, 0.10), clear x ±0.27, z −0.20 to 0.22. | Front point. A lamp hood covers z 0–0.25 at y 1.30. |
| `delivery_grocery_hub` | Small grocery fulfilment hub: clad shed with racks of totes, a roller-door bay and a roller conveyor. | 4.10 × 3.65 | 3.90 | Conveyor end (1.40, 0.72, 2.00), clear width 0.38 between the rails. | Rover stop (as previewed): origin (1.40, 0, 2.60), heading 90° (facing −z). For the door, place `delivery_roller_door` at (0, 2.40, 1.55). |
| `delivery_roller_door` | Roller shutter curtain for the hub bay. | 1.96 × 0.06 | 2.41 | Origin at the top centre of the opening; the curtain hangs to y −2.40. | To open, scale y from 1 towards 0.03. |
| `delivery_dark_kitchen_pod` | Clad delivery-kitchen pod. Pass window on +z, rover port on +x, flue and condenser on the roof. | 2.63 × 2.31 | 3.62 | Rover shelf top (1.30, 0.72, 0), clear z ±0.30. Pass counter top (−0.20, 1.02, 1.14). | Rover stop: origin (1.90, 0, 0), heading 180° (facing −x). |

The 0.72 m port height is an invention. It sits just above the rover's lid hinge (0.70). The rover
has no lift, and no transfer mechanism is modelled.

#### Parcels (dressing; origin at the bottom centre)

| Model | Size x × y × z | Label or seal site |
| --- | --- | --- |
| `delivery_carton_small`, `_medium`, `_large` | 0.36 × 0.22 × 0.30, 0.54 × 0.30 × 0.50, 0.64 × 0.46 × 0.54 | Top centre. |
| `delivery_food_bag` | 0.30 × 0.40 × 0.18 | Tamper seal over the top fold, at (0, 0.40, 0). |
| `delivery_pizza_stack` | 0.42 × 0.16 × 0.42 (three boxes) | Paper band along z over the top, at (0, 0.16, 0). |
| `delivery_cooler_tote` | 0.56 × 0.32 × 0.40 (handles to 0.41) | Clear label pocket on the lid, at (0, 0.32, 0). |
| `delivery_pharmacy_tote` | 0.44 × 0.26 × 0.34 | Seal tag on the lid, at (0, 0.263, 0). |

The rover's bay floor is at (0, 0.366, 0) in rover space. Its lid is `delivery_rover_lid`, hinged at
(−0.44, 0.70, 0); open it with rotation.z (100° looks fully open). The winch hook's saddle is at
(0, −0.447, 0) below its origin.

#### Delivery rover (`delivery_rover`, category `robot`)

A six-wheeled kerbside rover, 0.94 m long over the light bars, 0.77 m wide over the tyres and 0.73 m to the lid,
with a sensor mast to 1.62 m. The upper shell is white over a grey lower shell, split by the fleet's cobalt
band (`#2f5fb3`, the same paint as the drone's shoulder band), on a graphite tub with rocker-bogie arms. The
nose faces +x. Its hero and room tiers are baked.

| Point | Model space (x, y, z) |
| --- | --- |
| Wheel axles | x −0.32, 0, 0.32 at z ±0.345, radius 0.12. Bogie pivots at (−0.06, 0.27, ±0.296). |
| Bay floor | (0, 0.366, 0). The lid hinge is at (−0.44, 0.70, 0). |
| Carries | `source.carries`: `delivery_carton_small`, `delivery_carton_medium`, `delivery_pizza_stack` and `delivery_pharmacy_tote`, the parcels that fit the well (0.80 × 0.54 m, 0.30 m from the mat to the closed lid's underside). `source.release` is `lid`. |
| Sensor mast | (−0.30, y, −0.34), outside the lid's sweep. The lidar housing spans y 0.975 to 1.041 (radius 0.04), the pennant flies toward −x between y 1.42 and 1.58, and an amber beacon tops it at y 1.605. |
| Light bars | Warm white across the nose at x 0.47 and red across the tail at x −0.47, both y 0.405 to 0.43 and z ±0.2. Amber side markers sit at each corner, y 0.378 to 0.398. |
| Reflectors | Red on the tail and clear on the nose at y 0.225 to 0.25; amber on both flanks of the tub at y 0.305 to 0.322. |
| Fleet number | `0418` on both flanks, centred at y 0.41 to 0.456, and on the lid, readable from behind. |
| Bumper and skid plate | Grey rubber bumper across the nose to x 0.462, y 0.15 to 0.205; a stainless skid plate under it from x 0.30 to 0.452. |

#### Delivery drone (`delivery_quad`, category `robot`)

A delivery quadcopter about 0.82 × 0.82 m across the rotor guards and 0.30 m tall: a white two-part hull on a
dark chassis, carbon arms folding at a hinge, motor pods, 3-spoke rotor guards, skids, a camera gimbal under
the nose and a winch with a hook in the belly. The nose faces +x. Its hero and room tiers are baked (carbon
weave on the arms, brushed motor bells, painted hull).

| Point | Model space (x, y, z) |
| --- | --- |
| Motor axes | (±0.228, y, ±0.228). Blades are not modelled: the page draws them in the plane y 0.26. |
| Top deck (light bar seat) | y 0.271, x and z within ±0.04 and ±0.09. |
| Winch hook saddle | (−0.02, 0.092, 0); the line pays out straight down. |
| Carries | `source.carries`: `delivery_carton_small`, `delivery_food_bag` and `delivery_pharmacy_tote`, hung from the hook by the top centre. `source.release` is `winch`. The list is a size judgement: no parcel has a modelled hook loop and no weights are modelled. |
| Navigation lights | Red on the front port arm tip (−z), green on the front starboard arm tip (+z), white on both rear arm tips and a white strobe at the tail (−x), as on aircraft. |
| Tail number | `0127` on both flanks. |
| Fleet band | Cobalt (`#2f5fb3`) around the hull shoulder, y 0.236 to 0.2445, matching the rover's band. |

It stands on two skids along x (±0.165) at z ±0.118, with rubber pads at x ±0.11; the lowest point is y 0.

## People (`families/people.py`)

Four pedestrians of different builds, each built as a whole model and as nine rigid parts that hang from pivots.
All 40 entries are category `dressing`, family `people`, with no collision. The whole has variant `whole` and
each part has variant `part`. Coordinates are Three model space in metres: the origin is on the ground between
the feet, the person faces +x, and the person's left is −z.

| Whole | Who | Height | Room / far / hero triangles |
| --- | --- | --- | --- |
| `person_commuter` | Tall man in a jacket with a shirt and tie, charcoal trousers, briefcase in the right hand | 1.81 | 2076 / 408 / 6036 |
| `person_student` | Slim young woman in a hoodie with drawstrings and slim jeans, ponytail, backpack, white trainers | 1.69 | 2288 / 416 / 6372 |
| `person_elder` | Broad older man with a belly, zipped parka, flat cap, glasses (hero), khaki trousers, cane in the right hand | 1.76 | 2048 / 452 / 5876 |
| `person_shopper` | Short woman in a tunic with three-quarter sleeves, leggings, ankle boots, scarf, long hair, tote in the left hand | 1.63 | 2396 / 520 / 6516 |

### Parts

Each whole `W` has the parts `W_body`, `W_arm_l`, `W_arm_r`, `W_thigh_l`, `W_thigh_r`, `W_shin_l`, `W_shin_r`,
`W_foot_l` and `W_foot_r`.
The entry's `source` is `{part_of, parent, pivot}`:

- `parent` is `W` for the body, `W_thigh_<side>` for a shin, `W_shin_<side>` for a foot and `W_body` for
  everything else.
- `pivot` is `"x,y,z"`: the joint in the whole model's rest pose, not relative to the parent.
- Each part's geometry is stored with its pivot at the origin.

| Part | Holds | Pivot |
| --- | --- | --- |
| `body` | Pelvis, torso, neck, head, hair, and any hat, scarf, hood or backpack | Hip centre (0, hip, 0) |
| `arm_l`, `arm_r` | Upper arm, forearm and hand, plus anything carried in that hand | Shoulder joint |
| `thigh_l`, `thigh_r` | Thigh, with a ball top centred on the hip joint | Hip joint |
| `shin_l`, `shin_r` | Shin, and the boot shaft on the shopper | Knee |
| `foot_l`, `foot_r` | Shoe | Ankle |

Placing every part at its pivot with no rotation rebuilds the whole exactly in every tier: the same vertices and
the same triangle count. `test_parts_assemble_into_their_whole` checks this.

### Draw contract

- **Transforms.** All joints rotate about the model's z axis, the lateral axis. A positive angle swings the limb
  forward, toward +x:
  - `M_body = M_person · T(p_body + (0, bob, 0)) · Rz(θ_body)`
  - `M_part = M_parent · T(p_part − p_parent) · Rz(θ_part)`
- **Gait (suggested; the angles are chosen by eye, the rest is measured from the models).** The phase φ
  advances 360° per stride (two steps). Each leg has its own phase: ψ = φ for the left side and ψ = φ + 180° for
  the right. `bump(x, start, width)` is `sin²(180°·u)` with `u = ((x − start) mod 360°) / width` when `u ≤ 1`,
  and 0 otherwise. All angles are in degrees.
  - `thigh = A·sin ψ` and `arm = −B·sin ψ`.
  - `shin = −K·bump(ψ, 270°, 160°)`. The knee starts to bend as the other heel lands, peaks early in swing and
    is straight again by ψ = 70°, before heel strike at ψ = 90°.
  - `bob = −D·sin²φ + 0.02·bump(φ mod 180°, 10°, 80°)`, where `D = (Lt + Ls)·(1 − cos A)`. The first term is
    the stance leg vaulting over a level foot: both feet are flat at heel strike. The second term lifts the hip
    2 cm in late single support so that the swinging foot clears the ground.
  - `foot = −r − thigh − shin`, which keeps the sole level except for a toe roll `r` on the trailing stance leg.
    That is the leg with `180° < ψ mod 360° < 270°`. Let `y = hip + bob − Lt·cos(thigh) − Ls·cos(thigh + shin)`
    be its ankle height. If `y > a`, then `r = asin(y / √(tx² + a²)) − atan2(a, tx)`, so the toe stays on the
    ground while the hip lifts. Otherwise `r = 0`. The roll is at most 6°.
  - Drive φ by the distance walked, not by time. With `L = Lt + Ls` and step `S = 2·L·sin A`, write a distance
    `d` as `n·S + s` with `0 ≤ s < S`. Then `φ = 180°·n + 180° − asin(asin(sin A − s/L) / A)`. At constant
    speed instead, the planted foot slips by ±5 to ±7 cm within a stride. Two figures hold for the planted
    foot, and they are not the same:
    - **Slide in the body's own frame: 0.** `test_models.py` checks this: the planted heel or toe moves forward
      by at most 1 mm over the cycle.
    - **Planted point as drawn on the ground: within 1 cm.** The page side tests this. The ground engineer
      measured up to 8.1 mm of drift during toe roll.
  - The model values per person: `hip` is the thigh pivot height, `Lt` is hip to knee, `Ls` is knee to ankle,
    and the sole points in foot-part space are heel `(hx, −a)` and toe `(tx, −a)`.

  | Person | A, K, B | hip, Lt, Ls, a | heel hx, toe tx | D | Stride |
  | --- | --- | --- | --- | --- | --- |
  | Commuter | 20, 62, 16 | 0.954, 0.441, 0.4374, 0.0756 | −0.072, 0.218 | 0.053 | 1.20 m |
  | Student | 22, 64, 18 | 0.8904, 0.4116, 0.4082, 0.0706 | −0.067, 0.203 | 0.060 | 1.23 m |
  | Elder | 15, 55, 12 | 0.9222, 0.4263, 0.4228, 0.0731 | −0.070, 0.211 | 0.029 | 0.88 m |
  | Shopper | 19, 60, 14 | 0.8586, 0.3969, 0.3937, 0.068 | −0.065, 0.196 | 0.043 | 1.03 m |

  The elder's arm swing of 12° keeps the cane tip above the ground at the lowest bob.
  `test_people_gait_keeps_feet_planted_and_bobs_smoothly` samples the cycle every 2.5° from the manifest's pivots
  and foot geometry. It requires:
  - the bob changes by at most 1 cm per 5° of phase (it measures 0.56 to 0.76 cm);
  - no posed vertex of any part goes more than 1 mm below the ground, and the lowest sits within 2 mm of it;
  - the planted heel or toe moves forward by at most 1 mm over the cycle.

  The formula this replaces failed the bob bound, at 1.6 to 2.0 cm per 5°. The joints stay closed out to hip
  ±28° and knee −65°.
- **Tint.** One instance colour per person, shared by all of its parts. Only the top garment carries tintable
  vertices (every channel at least sRGB 231): the torso, sleeves and hood. Everything else is at most 221:
  trousers, skin, hair, shoes and bags, and the thighs and shins carry no tintable vertex at all.
  `test_people_tint_only_the_top_garment` checks this.
- **Lamps.** None. No person colour is a lamp colour.
- **Old shear shader.** The `walk: [hip, shoulder, arm]` shader still works on the whole model, as long as each
  whole uses its own triple:

  | Whole | `walk` triple |
  | --- | --- |
  | Commuter | [0.837, 1.44, 0.172] |
  | Student | [0.781, 1.344, 0.149] |
  | Elder | [0.809, 1.392, 0.192] |
  | Shopper | [0.753, 1.296, 0.158] |

  With these triples no torso or leg vertex is swung as an arm, and no body vertex below the hip threshold
  crosses the centre line. A few deltoid vertices within 7 cm of the shoulder stay with the torso, which
  stretches them by at most 3.3 cm at full swing.

## Couriers (`families/couriers.py`)

### Walker courier (`walker_courier`, category `robot`)

A four-legged kerbside courier for doorsteps that a wheeled rover cannot reach: steps, kerbs and broken paving.
It is 1.04 m long from the stereo cameras to the gate handle, 0.56 m wide over the cradle walls and 0.81 m to
the top of the walls; the mast's beacon reaches 1.155 m. The origin is on the ground under the trunk's centre. The nose faces +x and its left is −z. The
shell is the rover's white (`#e9ece8`, every channel at least sRGB 231, so it takes the fleet tint the same way)
over a grey lower shell, with the fleet's cobalt band (`#2f5fb3`), a graphite tail and carbon shins on rubber
ball feet. A parcel rides in an open cradle on its back and leaves over a hinged tail gate.

| Point | Model space (x, y, z) |
| --- | --- |
| Sensor head | Box x 0.43 to 0.515, y 0.50 to 0.598. Warm white headlamps (glass) at (0.512, 0.513, ±0.085), a stereo camera pair at (0.524, 0.5625, ±0.06) and dark side windows. |
| Lidar | Centred on (0.38, y, 0), y 0.615 to 0.669, radius 0.05. |
| Mast | (0.36, y, −0.12), from the trunk top at y 0.615. An amber beacon (a marker colour, not a lamp) spans y 1.125 to 1.155, and the flag flies toward −x between y 1.0 and 1.11. |
| Tail | Graphite housing x −0.47 to −0.445, y 0.51 to 0.57, z ±0.11. Red tail lamps (glass) at z ±0.075. A rear camera sits between them: a dark window at y 0.526 to 0.556, z ±0.032, with two plastic lenses. It is not glass, so the page does not light it. |
| Fleet number | `0611` on both flanks of the trunk and on both cradle walls. |
| Carries | `source.carries`: `delivery_carton_small` and `delivery_carton_medium`. `source.release` is `slide`. |

| Model | Room / far / hero triangles |
| --- | --- |
| `walker_courier` | 7336 / 888 / 44592 |
| `walker_courier_body` | 2448 / 268 / 16000 |
| `walker_courier_cradle` | 692 / 84 / 3404 |
| `walker_courier_gate` | 212 / 24 / 564 |
| each `walker_courier_thigh_*` | 528 / 60 / 2112 |
| each `walker_courier_shin_*` | 468 / 68 / 4044 |

### Parts

The whole `walker_courier` has eleven parts, each a `dressing` entry with variant `part`, family `couriers` and no
collision. The entry's `source` is `{part_of, parent, pivot}` as for people, with each part's geometry stored with
its pivot at the origin, plus:

- `range`: `"lo,hi"`, the joint's limits in degrees, on every part but the body;
- `knee` on each thigh: `back` (front legs) or `forward` (rear legs), the side the knee bends to;
- `foot` and `foot_radius` on each shin: the rest centre of the ball foot in whole-model space, and its radius
  (0.035);
- `seat` on the cradle: where a parcel's origin (its bottom centre) sits, in cradle-part space.

| Part | Holds | Parent | Pivot | Range |
| --- | --- | --- | --- | --- |
| `body` | Trunk, hips, sensor head, lidar, mast, tail, handle, cradle rails | `walker_courier` | (0, 0.535, 0) | none |
| `thigh_fl`, `thigh_fr` | Thigh with hip and knee drums | `body` | (0.33, 0.535, ∓0.235) | −30, 30 |
| `thigh_rl`, `thigh_rr` | The same | `body` | (−0.33, 0.535, ∓0.235) | −30, 30 |
| `shin_fl`, `shin_fr` | Shin, ankle collar and ball foot | `thigh_f*` | (0.1372, 0.3052, ∓0.235) | −20, 30 |
| `shin_rl`, `shin_rr` | The same | `thigh_r*` | (−0.1372, 0.3052, ∓0.235) | −60, 20 |
| `cradle` | Floor, liner, walls and livery | `body` | (−0.475, 0.64, 0) | 0, 30 |
| `gate` | Tail gate with handle, stripe and reflectors | `cradle` | (−0.481, 0.645, 0) | 0, 95 |

Placing every part at its pivot with no rotation rebuilds the whole in every tier, and the parts' triangles sum
to the whole's. `test_parts_assemble_into_their_whole` checks this for the walker and the people.

### Walking contract

All values are metres and degrees in model space. The rest pose (every joint at 0) stands the walker on its four
balls: the lowest vertex is at y −0.0001.

- **Transforms.** As for people: every joint turns about z, and a positive angle swings toward +x (raises the
  front of the body, the cradle and the gate; swings a thigh or shin forward).
  - `M_body = M_walker · T(p_body + (0, lift, 0)) · Rz(pitch)`
  - `M_part = M_parent · T(p_part − p_parent) · Rz(θ_part)`
- **Legs.** Hips at (±0.33, 0.535, ∓0.235). The thigh is `Lt` = 0.30 from hip to knee and the shin is `Ls` = 0.33
  from knee to the ball centre. At rest the front knees point back and the rear knees forward (an X stance):
  the thigh leaves the hip at −40° (front) or +40° (rear) from straight down, and the shin at +35° or −35°. The
  rest ball centres are (±0.3264, 0.0349, ∓0.235); the ball radius is 0.035, so the ball touches the ground.
- **Two-link IK.** Work in the body's rest frame: take the ball target in model space, subtract `(0, lift)`,
  then rotate it by −pitch about the body pivot. Let `dir(v) = atan2(v.x, −v.y)` (0 is straight down, positive
  toward +x) and `σ` = +1 for a `back` knee and −1 for a `forward` knee. With `r = |T − H|`:
  - `β = acos((Lt² + r² − Ls²) / (2·Lt·r))` and `upper = dir(T − H) − σ·β`;
  - the knee is `K = H + Lt·(sin upper, −cos upper)`;
  - `thigh = upper − dir(K₀ − H)` and `shin = dir(T − K) − dir(F₀ − K₀) − thigh`, where `K₀` and `F₀` are the
    rest knee pivot and ball centre from the manifest.
  With the wrong `σ` the trot asks for thigh angles near ±80°, outside every range, so
  `test_walker_trot_fails_with_the_knees_reversed` catches a reversed knee.
- **Trot (foot-centre paths).** Diagonal pairs move together: `fl` with `rr` at leg phase `ψ = φ`, and `fr` with
  `rl` at `ψ = φ + 180°`. Each ball moves about its rest centre `(fx, fy)` in the body frame, with stance sweep
  `S` = 0.36 and lift `h` = 0.08:
  - stance, `0 ≤ ψ < 180°`: `x = fx + S/2 − S·ψ/180°`, `y = fy`;
  - swing, `180° ≤ ψ < 360°`, `u = (ψ − 180°)/180°`: `x = fx − S/2 + S·(1 − cos 180°u)/2`,
    `y = fy + h·sin²(180°u)`.
  One cycle covers a stride of 0.72 (two steps of 0.36).
- **Phase by distance.** Drive `φ` by the distance walked `d`, not by time: after the start step,
  `φ = 360°·(d − 0.18)/0.72`. A planted ball then stays exactly still; the test measures it within 1 mm on the
  posed chain. At 1.2 m/s a cycle takes 0.6 s.
- **Body.** Height and pitch are fixed in the trot: `lift` = 0 and `pitch` = 0. There is no bob.
- **Start.** From rest, `fl` and `rr` take a half step: over the first 0.18 of travel they go from `fx` to
  `fx + 0.18` with the same `h·sin²` lift, while `fr` and `rl` stay planted (`fx` to `fx − 0.18` in the body
  frame). That is the trot at `φ = 0`.
- **Stop.** Stop only at `φ ≡ 0` or `φ ≡ 180°`. At `φ ≡ 0`, `fr` and `rl` finish: over 0.18 of travel they step
  from `fx − 0.18` to `fx` while `fl` and `rr` stay planted. At `φ ≡ 180°`, `fl` and `rr` finish the same way.
  All four balls are then at rest.
- **Ranges in the trot.** Measured over start, one cycle and stop: front thighs −23.0 to 25.0, front shins −10.4 to 21.5, rear
  thighs −25.0 to 23.0, rear shins −21.5 to 10.4. The lowest vertex stays between −0.2 and 0.5 mm.

### Sit and release

The release is a doorstep slide. The walker stops with its tail to the drop spot, sits back, tips the cradle
and opens the gate into a chute, and the parcel slides off the end. Each joint step eases with
`(1 − cos 180°u)/2` over its duration. The feet stay planted at their rest centres throughout, so every leg
angle comes from the IK above. The parcel is the medium carton; its origin (bottom centre) and its z rotation are
given in model space.

| t (s) | Step | Joints at the end of the step | Parcel origin, rotation |
| --- | --- | --- | --- |
| 0 | Halted at rest, loaded | All 0 | (−0.191, 0.654, 0), 0° |
| 0 to 0.8 | Sit | `pitch` 0 → 20, `lift` 0 → −0.135 (body pivot down to y 0.40); front thighs −21.0, front shins 6.3, rear thighs 9.0, rear shins −58.0 | rides on the seat: (−0.220, 0.446, 0), 20° |
| 0.8 to 1.4 | Tip | `cradle` 0 → 30; the floor slopes 50° to the rear | (−0.310, 0.563, 0), 50° |
| 1.4 to 1.9 | Open | `gate` 0 → 90; it lies in the floor's plane as a chute ending at (−0.612, 0.189, 0) | held, (−0.310, 0.563, 0), 50° |
| 1.9 to 2.5 | Slide | Held | slides 0.45 along the floor toward the rear, `s = 0.45·(τ/0.6)²`, to (−0.600, 0.218, 0), 50°; its lowest corner is then 0.011 above the ground |
| 2.5 to 2.7 | Drop | Held | set down flat behind the lip: (−0.912, 0, 0), 0° |
| 2.7 to 3.1 | Close | `gate` 90 → 0 | on the ground |
| 3.1 to 3.6 | Untip | `cradle` 30 → 0 | on the ground |
| 3.6 to 4.4 | Stand | `pitch` 20 → 0, `lift` −0.135 → 0 | on the ground; the walker can start again |

The seat (cradle part space) is (0.284, 0.014, 0). While the parcel rides, its origin in model space is the
cradle's posed transform applied to `seat − (s, 0, 0)`, and its rotation is `pitch + cradle`. The close, untip
and stand steps retrace the open, tip and sit paths, so the same checks cover them. The drop is set by script,
not simulated: on leaving the chute the parcel is placed flat with its front edge 0.03 behind the lip.

`test_walker_release_keeps_the_walker_out_of_the_parcel` steps through the sit, tip, gate and slide. Every joint
stays in range, no vertex goes below the ground, and no walker vertex enters the small or medium carton (shrunk by
5 mm). `test_walker_seat_holds_its_parcels_clear_of_the_walls` checks the seated parcels at rest, and checks that
the large carton would not fit.

## Unitree G1 (`families/open_g1.py`)

Two humanoids built from Unitree's G1 description in MuJoCo Menagerie (see [Credits](#credits)). The family reads
`data/assets/mujoco_menagerie/unitree_g1/g1.xml` and its STL meshes, poses the joints, and decimates each link to
a per-part triangle target for each tier. Without those raw files the family has no specs: a partial build leaves
the published entries alone, but a full build prunes them. `python3 assets/blender/import_open.py` prints
`ready` or `not downloaded` for the source.

Both stand 1.323 m tall on their soles. The origin is on the ground under the pelvis, the front is +x and the
left is −z. Each whole is category `robot`, theme `open`, with a far budget of 900.

| Model | What it is | Box x, y, height |
| --- | --- | --- |
| `unitree_g1` | The G1 as imported, in the source's metal and black. The elbows are bent 1.28 rad and the shoulders rolled out 0.2 rad. The Unitree logo is on the hero tier only. | 0.2294, 0.5143, 1.323 |
| `g1_courier` | The G1 in its zero pose, forearms forward, carrying an open fleet tote. It has no Unitree logo. | 0.5377, 0.408, 1.323 |

The courier's additions are ours, in model space:

| Point | Model space (x, y, z) |
| --- | --- |
| Tote | Open, fleet cobalt (`#2f5fb3`) with a graphite rim and a white band on each side. Box x 0.095 to 0.455, z ±0.20, y 0.957 to 1.147. The far tier is a solid box. |
| Runners | Eight graphite feet, x 0.10 to 0.145 and 0.395 to 0.44, at \|z\| 0.092 to 0.100 and 0.186 to 0.194, standing on y 0.823. A rubber pad joins each pair, x 0.10 to 0.44, from y 0.952 up to the tote floor. The hands sit in the channel under the pad. No runners on the far tier. |
| Front lamp | Warm white bar (`#ffe7a8`, kind `lamp`), x 0.455 to 0.461, z ±0.13, y 1.089 to 1.107. A camera window with a glass lens sits below it at y 1.004 to 1.029. |
| Tail lamp | Red (`#e3160f`, kind `lamp`) on the back of the torso at x −0.082, z ±0.056, y 1.053 to 1.063, on a graphite housing. |
| Badge | Three fleet-cobalt chest panes at y 1.046 to 1.079. |
| Seat | `source.seat` is (0.2750, 0.9673, 0): the parcel's origin (its bottom centre) on the tote floor. |
| Carries | `source.carries`: `delivery_carton_small` and `delivery_food_bag`. `source.release` is `set_down`. |

| Model | Room / far / hero triangles |
| --- | --- |
| `unitree_g1` | 10044 / 692 / 103885 |
| `unitree_g1_body` | 3779 / 228 / 39919 |
| `g1_courier` | 10125 / 728 / 104633 |
| `g1_courier_body` | 3860 / 264 / 40667 |
| each `*_arm_*` | 1288 to 1290 / 90 to 94 / 15989 to 15991 |
| each `*_thigh_*` | 695 to 696 / 45 / 5995 to 5996 |
| each `*_shin_*` | 700 / 50 / 5999 to 6000 |
| each `*_foot_*` | 448 / 45 / 3998 |

### Parts

Each whole has the nine parts of the people contract (`body`, `arm_l`, `arm_r`, `thigh_l`, `thigh_r`, `shin_l`,
`shin_r`, `foot_l`, `foot_r`), named `<whole>_<part>`, each a `dressing` entry with variant `part`, family
`open_g1` and no collision. Each part's `source` is the credit fields plus `{part_of, parent, pivot}`, with its
geometry stored with the pivot at the origin. A part turns about z at its pivot.

| Part | Parent | Pivot |
| --- | --- | --- |
| `body` (pelvis, waist, torso, head; on the courier also the tote and lamps) | the whole | (0, 0.6896, 0) |
| `thigh_l`, `thigh_r` | `body` | (0, 0.6896, ∓0.0645) |
| `shin_l`, `shin_r` | `thigh_*` | (0, 0.3530, ∓0.1186) |
| `foot_l`, `foot_r` | `shin_*` | (0, 0.0530, ∓0.1185) |
| `arm_l`, `arm_r` | `body` | (0, 1.0841, ∓0.1002) |

The thigh pivot is the hip pitch joint, the shin the knee, the foot the ankle pitch and the arm the shoulder pitch.
The body pivot is at the hip joints' height.

### Inferred values

Some fields are our estimates, not the maker's figures. Their names end in `_inferred`, and the values are strings:

- `arm_swing_deg_inferred` on each whole: 12 on `unitree_g1`, 0 on `g1_courier`, whose hands hold the tote.
- `walk_pace_inferred` on each whole: 0.7 m/s.
- `rated_parcel_kg_inferred` on `g1_courier`: 5.

A static study of the set-down suggests that at 5 kg the courier keeps within 80% of the G1's peak joint torques
for set-down surfaces 0.65 to 1.10 m high (inferred). The tote lands on its feet, the hands drop 1.5 cm clear of the
pad and come out of the channels backwards, so the courier steps back at least 0.35 m before it turns. The set-down
poses used for that study are not in the library.

The nine parts walk and carry but cannot show the set-down: the tote is part of `body`, each arm is one rigid
part, and there is no waist joint. Showing it would take 13 parts: a separate tote model placed from
`source.seat`, each arm split at the elbow into an upper arm and a forearm, and the torso split at the waist pitch
joint of `g1.xml`, with the root pitch applied to the body.

## Chicago 'L' stair head (`chicago_l_stair_head`, `families/chicago.py`)

A street-to-platform stair for an elevated 'L' station. Four flights of 16 risers switch back inside a riveted
steel tower with lattice columns, girts at every landing and X-braced end bays. The treads are wood with a steel
nosing. A station-house end and a hipped roof sit over the top landing, a 2.4 m mesh fence closes the base except
the entry, and the station sign hangs over the entry. The category is `structure`, the theme `chicago`, and one
collision box covers the whole tower (x −1.80 to 6.00, z −1.14 to 2.66, y 0 to 14.84), so robots route round it
and only riders on the walk line enter.

All points are in model space (x, y, z) with y up. The origin is the stair foot: the centre of the first riser's
front edge, on the sidewalk. The stair climbs +x.
- **Lane A** is at z 0. Flights 1 and 3 climb +x on it.
- **Lane B** is at z 1.52. Flights 2 and 4 climb −x on it.

Measured bounds are x −1.85 to 6.05, y 0 to 14.84 and z −1.19 to 2.71 (7.90 × 14.84 × 3.90 m, roof overhang
included). The columns stand on x −1.5, 0, 4.2 and 5.7.

| Point | Model space |
| --- | --- |
| Platform | `STAIR_PLATFORM` = 11.24. This is the page's rail deck (10 m), plus the train's rail lift (0.24), plus the `chicago_l_car` floor (1.0). The rise follows from it: 11.24 / 64 = 0.1756. Changing this constant alone does not give a working stair (see the note below the table). |
| Entry | (−1.5, 0, 0), on the −x end into lane A. The opening between the column base plates is z −0.62 to 0.52, clear to 2.03 m. |
| Flights | Each runs 4.2 m and rises 2.81: 16 risers of 0.1756 on a 0.28 going (2R + G = 0.631). The clear width between stringers is 1.40 per lane. |
| Landings | 1.5 m deep across both lanes: x 4.2 to 5.7 at y 2.81 and 8.43, and x −1.5 to 0 at y 5.62 and 11.24 (the top). |
| Station house | Over lane A on the top level: x 0.25 to 5.68, y 11.24 to 14.04, z −0.82 to 0.70. It has a 1.2 m door in its −x wall, onto the top landing. |
| Hide point | (0.65, 11.24, 0), just inside the door. Riders leaving the street are removed here, and arrivals start here. |
| Sign | On the −x face over the entry, y 2.75 to 3.45. A side panel of the same size is on each long face, over x −1.47 to −0.03, so the name reads from both sides of the street. |

**Changing the platform height.** Four parts were fitted at 11.24 and must be refitted for any other height:
the stringer foot of flight 1, the far tier's first slab, the 2.4 m fence and the sign heights. A scratch build at
9.2 m with only the constant changed fails the kit's floor check, so rerun the stair tests after refitting.

With four flights of 16, the platform can only lie between 9.12 m and 11.39 m (computed, not built):
- **Lower limit, 9.12 m.** The station house sits over the third landing, and the lamp under it must clear that
  landing by 2.03 m.
- **Upper limit, 11.39 m.** This is the 0.178 riser cap.

The real structure (about 7 m) and the kit station (7.9 m) are below that range, so they need a different number
of flights:
- **7.0 m:** two flights of 20 risers of 0.175. The tower is about 8.3 m long.
- **7.9 m:** three flights of 15 risers of 0.1756. The top then lands at the far end, so the sign, station house
  and entry no longer stack at one end.

### Source fields

| Field | Value |
| --- | --- |
| `origin` | a description of the origin |
| `climb` | `+x` |
| `entry` | `"-1.500,0.000,0.000"` |
| `walk_line` | 19 points: entry, then for each flight its foot and top and the two corners of its turn, then the door (0.25, 11.24, 0) and the hide point. Between a flight's foot and top, the feet follow the treads, which lie within one riser of the line. |
| `rise`, `going`, `risers`, `flights` | `0.1756`, `0.280`, `64`, `4` |
| `platform` | `11.240` |
| `clear_width` | `1.40`, per lane between the stringers. That is above the 1.12 m code minimum; two people passing take about 0.6 m each (inferred). |
| `hide` | `"0.650,11.240,0.000"` |
| `house` | `"x0,y0,z0,x1,y1,z1"`, the station-house box |
| `footprint` | `"-1.74,-1.10,5.94,2.62"`: x0, z0, x1, z1 over the column base plates on the sidewalk |
| `open_side`, `opening` | `-x`, and the z span `"-0.620,0.520"` of the entry between the base plates |

### Night

The page lights static models with emissive parts only. These parts glow:
- the station-house windows, in the page's office-window tone `#ffd499`, and its interior;
- a lamp lens under each of the four landing levels, plus two under the roof;
- the name blocks and line chips on all three sign faces;
- faint photoluminescent nosings on the first tread of each flight and on each landing edge.

The far tier keeps the lit windows, the lamps and the sign faces. It drops the fence and the line chips.

There is no day/night switch for static models, so these parts glow by day too.

The pink and purple chips are `#d59fc0` and `#3f2d9f`, not the CTA's `#e27ea6` and `#522398`. The CTA colours
fall in the marker colour range.

| Tier | Triangles |
| --- | --- |
| Room | 7358 |
| Far | 870 |
| Hero | 54530 |

### Tests

The stair tests in `test_models.py` measure the mesh itself, by casting rays into the room and hero tiers. They
do not read the source back.

- **Treads.** Every flight has 16 risers between 0.102 and 0.178, and its goings are at least 0.279. Risers and
  goings each vary by no more than 9.5 mm.
- **Walk line.** It never descends, and the flights alternate direction. Every flight sample has 0.70 m of side
  clearance at 0.3, 1.0 and 1.8 m above the tread.
- **Headroom.** There is at least 2.03 m of headroom, and a supporting floor, under every 0.1 m of the walk line.
- **Hide point.** It is roofed and walled on three sides, and open through the door.
- **Footprint.** Every ground vertex in all three tiers lies inside the footprint.
- **Entry and sides.** The entry opening is clear from the street to the first riser, and the other sides are
  closed at ground level.

## Chicago 'L' platform kit (`families/l_platform.py`)

Pieces that dress a platform deck the page draws from a station's mapped outline: guard rails, canopy bays,
furniture, stair rail posts and a lit portal for the stair foot. A fallback deck and its stool cover a station
with no mapped platform. Every piece is category `dressing`, theme `chicago` and family `l_platform`. None carries
collision boxes, so the rails stop no one; drones and robots keep off platforms under the fleet's own rules.

### Frame

A piece belongs to one edge of the deck: the **track edge** (the inner edge, at the train) or the **outer
edge** (the street side and the platform ends).
- **Origin:** on the deck top, at that edge, mid-length of the piece.
- **Axes:** +x runs along the edge, +y is up and +z points off the deck across that edge.
- **Rule:** nothing lies at z > 0, so a piece never overhangs its edge. Only the fallback deck and its stool go
  below y 0.
- **No assumed shape:** no piece assumes a deck height, a deck width or a straight edge. The page places each piece
  by arc length along the outline. It turns the piece so that +z is the outward normal of the edge at that point,
  which is a yaw of atan2(−dz, dx) for an edge traversed along (dx, dz).
- **Traversal direction:** outer edges and platform ends are traversed with the deck on the left. The track edge is
  traversed the other way, so that +z still points at the track.
- **Stretch:** run pieces stretch along x by 0.870 to 1.15, the kit's log-symmetric limit (1/1.15 to 1.15). Canopy
  bays also stretch in depth, and the portal stretches in width.

### Pieces

| Model | What it is | Size x × y × z (m) | Room / far / hero |
| --- | --- | --- | --- |
| `chicago_l_platform_rail` | 2 m guard rail module: post at −x, top, mid and bottom rails, pickets | 2.03 × 1.07 × 0.07 | 144 / 12 / 300 |
| `chicago_l_platform_rail_short` | The 1 m module that makes up a run's odd metre | 1.03 × 1.07 × 0.07 | 96 / 12 / 168 |
| `chicago_l_platform_rail_end` | Newel that closes a rail run | 0.17 × 1.15 × 0.16 | 24 / 12 / 36 |
| `chicago_l_platform_rail_gap` | Two newels 2 m apart, in place of a module where a stair arrives | 2.17 × 1.15 × 0.16 | 48 / 24 / 72 |
| `chicago_l_platform_edge` | 2 m tactile edge module with domes (hero tier only) | 2.00 × 0.006 × 0.61 | 12 / 12 / 2412 |
| `chicago_l_platform_canopy` | 5 m canopy bay on its own post at −x, two lamp rows | 5.22 × 3.27 × 3.65 | 252 / 60 / 408 |
| `chicago_l_platform_canopy_start` | First bay of a row, with a gable at −x | 5.22 × 3.27 × 3.65 | 260 / 68 / 416 |
| `chicago_l_platform_canopy_end` | Last bay, with a second post and a gable at +x | 5.20 × 3.26 × 3.65 | 284 / 80 / 500 |
| `chicago_l_platform_lamp` | 4 m lamp post with its head over the deck | 0.30 × 4.07 × 1.40 | 112 / 48 / 152 |
| `chicago_l_platform_bench` | Wood-slat bench on steel ends | 1.80 × 0.86 × 0.50 | 72 / 24 / 132 |
| `chicago_l_platform_windbreak` | Three-sided glass windbreak with a leaning rail | 2.46 × 2.22 × 0.94 | 120 / 36 / 120 |
| `chicago_l_platform_sign` | Station name sign, lit on both faces | 3.00 × 2.75 × 0.10 | 468 / 60 / 468 |
| `chicago_l_platform_heater` | Glass heater shelter with push-button heat lamps and a bench | 2.80 × 2.40 × 1.35 | 264 / 48 / 324 |
| `chicago_l_stair_post` | Stair guard post | 0.12 × 1.07 × 0.10 | 24 / 12 / 36 |
| `chicago_l_stair_newel` | Stair newel | 0.20 × 1.24 × 0.20 | 36 / 12 / 36 |
| `chicago_l_stair_portal` | Roof over the stair foot, with a lit name sign facing the street | 3.01 × 3.92 × 2.70 | 324 / 96 / 324 |
| `chicago_l_platform_deck` | Fallback 4 m deck module, 3.6 m deep | 4.12 × 0.58 × 3.60 | 396 / 24 / 468 |
| `chicago_l_platform_stool` | Steel stool that carries the fallback deck on the beam top | 0.32 × 0.67 × 3.02 | 128 / 12 / 200 |

The far tier of each piece keeps its silhouette, and no far tier falls back to a hull.

### Placement rules

**Tactile strip.** The page draws the strip along the track edge as a material band, not as a model:
- colour `#d8b23a`;
- 0.61 m wide from the edge;
- top 0.006 m above the deck;
- roughness 0.60.

`chicago_l_platform_edge` adds the 28 mm truncated domes on 100 mm centres. Use it only in the hero tier, and lay
it in place of the strip, never on top of it, because the two are coplanar.

**Guard rails.**
- **Newels.** Each run lies between newels. A `rail_end` goes at each end of a run and at every outline corner
  sharper than 10°. A `rail_gap` replaces one module where a stair arrives through the outer edge.
- **Filling a run.** A run of length L between newel centres takes T whole metres of modules: 2 m modules plus at
  most one `rail_short`, all stretched alike by L / T within 0.870 to 1.15. T metres fit when
  0.870 T − 0.12 ≤ L ≤ 1.15 T + 0.12.
- **Run ends.** The first module's post may sit up to 0.045 m either side of its newel's centre. The last module's
  bars may end up to 0.075 m either side of theirs. Both stay inside the newel's body, under its cap.
- **Runs that cannot be filled.** Runs of 1.27 to 1.62 m and of 2.42 to 2.49 m cannot be filled as one run. Give
  them a `rail_end` at mid-run.
- **Short runs.** A run under 0.25 m needs no module, because its newels leave less than 0.10 m open. A run that
  still cannot be filled (0.25 to 0.75 m, or 1.27 to 1.50 m) is merged with its neighbour: leave out the newel
  at the gentler of its two corners and fill the merged run.
- **End fences** across the platform ends start at the tactile strip, not at the track edge, because a newel
  reaches 0.085 m along x.
- **Clear width** of a `rail_gap`: 1.83 m between the newel caps (1.59 to 2.10 m stretched).

**Heights.**

| Rail | Height |
| --- | --- |
| Platform guard top | 1.07 m above the deck |
| Mid rail | 0.53 to 0.56 m |
| Bottom rail | 0.08 to 0.11 m |
| Pickets | 0.016 m, at 0.10 m in the hero tier and 0.25 m in the room tier |
| Newel cap top | 1.15 m |

**Canopy bays.**
- Bays sit on the track edge at a 5 m pitch: `canopy_start`, then `canopy` bays, then `canopy_end`. Each bay
  joins the next at x ±2.5. A 0.12 m flashing over the +x joint covers the seam.
- The posts stand 1.90 m from the track edge, which leaves 1.19 m between the strip and the post line. A post's
  foot needs 2.10 m from the track edge.
- Eaves are 2.65 m high over the track edge and 2.70 m high 3.70 m in. The ridge is 3.26 m, over the post line.
- On a narrower deck, scale z (across the deck; the manifest's `d` axis) by (deck width − 0.05) / 3.70 within
  0.870 to 1.15, so that the outer eave stays inside the outer rail. That factor is 0.96 on the fallback deck.
- Leave the canopy out on decks narrower than 3.27 m.

**Furniture.** The lamp, bench, windbreak, sign and heater shelter stand on the outer edge. Keep an accessible
route at least 0.92 m wide between each piece and the tactile strip or the canopy post line.

**Stair rails.** The page draws flights from the map, so it also draws the stair rails, as tubes between posts:
- **Posts:** `chicago_l_stair_post` at most 1.50 m apart along each flight.
- **Newels:** `chicago_l_stair_newel` at each end of a flight and at each landing.
- **Origin:** the foot of the post, on the stringer top at the stair's side edge, 0.06 m below the nosing line.
  +x runs along the flight; both pieces are symmetric in x. +z points off the stair.
- **Handrail:** a 0.042 m tube, its top 0.90 m above the nosing line and 0.10 m inboard of the posts.
- **Guard rail:** a 0.06 × 0.04 m bar at the post top, 1.07 m above the post foot (1.01 m above the nosing).
- **Infill:** pickets 0.016 m at 0.10 m, or a mesh band, in `#3e4a44`.

**Portal.**
- **Origin:** on the sidewalk, at the centre of the first riser's front edge. +x runs up the stair.
- **Clear width:** 2.20 m between the posts (1.91 to 2.53 m stretched).
- **Headroom:** 2.10 m over a 0.183 / 0.280 stair, and 2.13 m over a 0.178 / 0.280 stair.
- **Sign:** the name sign faces the street, above the roof at −x.

**Fallback deck.**
- `chicago_l_platform_deck` is 3.6 m deep on a 4 m pitch, joining at x ±2. A 0.12 m cover plate closes the
  joint.
- Its bearer rests on `chicago_l_platform_stool`. The stool reaches 1.24 m down to the beam top, so it needs a
  beam half width of at least the edge offset + 3.31 m.
- On a narrower beam, a bracket that carries the bearer box can replace the stool.

### Lamps

Lit parts are named `lamp` (material `emissive`), so the page can tell a lamp from an indicator. They are:
- the canopy's two lamp rows;
- the lamp post's lens;
- the portal's roof lamp;
- the letters and line chips on every sign face;
- the heater bars.

The far tier keeps every lamp row, lens and roof lamp, and the name letters on each face. It drops only the line
chips. The pink and purple chips use the stair head's `#d59fc0` and `#3f2d9f`.

### Source fields

| Field | Pieces | Value |
| --- | --- | --- |
| `origin`, `axes`, `edge_plane`, `edge` | all | The frame above. `edge` is `track edge` or `outer edge`. |
| `pitch` | rails, edge, canopy, deck | The module length (`2.000`, `1.000`, `5.000`, `4.000`). |
| `top` | rails, newels, stair post and newel | The guard or cap height. |
| `run`, `run_ends`, `fill` | rails | The fill rule above. |
| `clear_width` | `rail_gap`, portal | The clear width, with its stretched range. |
| `strip_colour`, `strip_width`, `strip_top`, `strip_roughness`, `domes` | edge | The tactile strip the page draws. |
| `joins`, `post`, `eave`, `ridge`, `depth`, `deck_width`, `cover` | canopy | The joins, the post foot point, the heights and the rule for scaling across the deck. |
| `lamps` | canopy, lamp, heater, portal | Three-space points on the lit lenses. |
| `label_sites` | sign, portal | Rectangles `x0,y0,z0,x1,y1,z1` on each lit face, covering the letters and chips. |
| `keep_clear` | furniture | The 0.92 m route. |
| `spacing`, `rails_drawn_by_page` | stair post, newel | The post spacing and the rails the page draws. |
| `headroom` | portal | As above. |
| `role`, `bearer`, `support`, `bears_on`, `needs` | deck, stool | How the fallback deck is carried. |

### Tests

The tests are in `test_models.py`.
- **Library entries.** All 18 pieces are present as dressing, in family `l_platform`, with no collision boxes.
- **Frame.** At both ends of the stretch range, nothing in any tier lies at z > 0 (except on the portal), and
  nothing lies below y 0 (except on the deck and stool).
- **Lamps.** Exactly the emissive parts are named `lamp`.
- **Rail ends.** Each rail module's post is at −x and its bars end at +x, and both fit inside the newel's body
  at the stated slack. The rail top matches `top`.
- **Rail gap.** The clear width of `rail_gap` matches its source.
- **Canopy joins.** Every point of a bay's +x section is matched on the next bay's −x section. The only extra
  points there are the post and its braces, which stay under the ridge.
- **Stair posts.** The post and newel stand on their foot at the origin.
- **Portal headroom.** Over a 0.183 / 0.280 stair, rays cast up through the clear width find at least 2.03 m, and
  the least of them matches `headroom`.
- **Label sites.** Each label site lies on a lit sign face and covers its letters.
- **Far tiers.** Every lamp point and label site is still lit in every tier.
- **Edge module.** It matches the strip's width and top.

## Credits

Most of the library is our own procedural work. The models below are built from third-party files, which stay
in the git-ignored `data/assets/` folder and are never committed. `assets/open_sources.json` lists each source.
`assets/NOTICE.open-models.md`, written by `python3 assets/blender/import_open.py`, carries each source's notice
and its full licence text, and `assets/licences/` holds the licence texts unchanged. Each manifest entry built
from a source names it in `source` (`title`, `url`, `licence`, `copyright`, `attribution`, `kind: open`).

### Unitree G1

- Entries: `unitree_g1`, `g1_courier` and their eighteen parts, built by `families/open_g1.py`.
- Source: MuJoCo Menagerie, `unitree_g1/g1.xml` at commit c78175e,
  https://github.com/google-deepmind/mujoco_menagerie/tree/main/unitree_g1.
- Copyright (c) 2016-2023 HangZhou YuShu TECHNOLOGY CO.,LTD. ("Unitree Robotics"). Used under the BSD 3-Clause
  licence; the full text is in `assets/licences/unitree_g1.txt` and `assets/NOTICE.open-models.md`.
- Theirs: the base model, its meshes and its joints. We decimated the meshes for the room and far tiers.
- Ours: the tote, its runners and pads, the lamps, the chest badge and the fleet livery on `g1_courier`. The
  courier does not carry the Unitree logo; `unitree_g1` keeps it on the hero tier only.
- The licence does not allow the Unitree name to be used to endorse or promote our work. It appears here only to
  credit the source.
