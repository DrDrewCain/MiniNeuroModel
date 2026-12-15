# Building-sized robot sites

`src/continual/robot_sites.py` generates larger sites using the original robot, step, sonar and camera. The room scenarios remain available. The simulator opens on the river valley with six drones.

```python
from src.continual.robot_sites import KINDS, SIZES, Site, Zone, build, changes, boxes_at
site = build("site", 7, "x25")          # kind, seed, size; or any "WxD" size such as "64x48"
payload = site.to_json()                 # plain lists and numbers plus "schema" and "sha256"
timeline = changes(site, 3)              # timed doors, pallets and vehicles, as data only
```

## Interface

| Field | Meaning |
|---|---|
| `extent` | `(min_x, max_x, min_z, max_z)` in metres, always centred on the origin, so the simulator's `abs(x) + r > WIDTH / 2` bound works once `WIDTH, DEPTH` follow the site |
| `start` | `(x, z, yaw)` |
| `goals` | `((x, z), ...)`, where `goals[0]` is the dock |
| `boxes`, `tags` | the simulator's own 5-tuple `(x, z, width, depth, height)`, axis-aligned with x/z at the centre, plus one tag per box from `TAGS` |
| `zones` | `Zone(name, kind, rect)`: top-level `racking`, `workshop`, `offices`, `yard`, plus `staging`, `loading_bay`, `corridor`, `room`, `cell`, `containers`, `parking`, `compound`, `barriers`, `yard_block` |
| `doors` | `(x, z, width, axis)`, where `axis` is the direction the wall runs; the gap is free floor and no box |
| `waypoints`, `edges` | straight-line route graph through doorways, aisle ends and lanes; start and every goal are waypoints |
| `params` | the seed-derived parameters (`clutter`, `aisle`, `cross`, `run`, `ring`, `rack`, `door`, `dead`, `loops`, `lattice`, `scale`, `along`); this field is an addition to the agreed interface |

Coordinates are integer millimetres internally and are emitted as `mm / 1000`. JSON is canonical (`sort_keys`, compact separators), and `sha256` covers everything else in the document.

`changes(site, seed)` returns `Change(step, action, ref, box, tag)` with `action` one of `close`, `open`, `appear`, `move`, `leave`.
- `ref` is `door:i` (into `site.doors`), `box:i` (into `site.boxes`) or `new:k`.
- For `close`, `box` is the door panel (`tag="door_frame"`). For `appear` and `move`, it is the new pose; for `open` and `leave`, the pose being removed.
- `boxes_at(site, timeline, step)` returns the boxes and tags present at a step.

## Sizes, kinds and box counts

`SIZES`: `x4` 20 by 16 m, `x9` 30 by 24, `x25` 50 by 40, `x60` 80 by 60, `x144` 120 by 96. The name is the multiple of today's floor area. Any `WxD` from 16 to 200 m a side (at most 200 by 160) also works.

Box counts (mean over 10 seeds, 5 at x144, with min to max), and the slowest generation time:

| kind | x4 | x9 | x25 | x60 | x144 |
|---|---|---|---|---|---|
| racking | 8 (7-10) | 18 (16-19) | 42 (33-47) | 102 (91-122) | 245 (231-269) |
| workshop | 14 (13-16) | 29 (23-34) | 86 (73-101) | 206 (186-238) | 491 (467-509) |
| offices | 26 (22-29) | 54 (47-63) | 149 (120-169) | 358 (324-387) | 845 (800-885) |
| yard | 9 (5-15) | 18 (14-22) | 51 (33-67) | 117 (91-134) | 287 (260-325) |
| site (mixed) | 18 (16-19) | 36 (30-45) | 84 (71-91) | 178 (135-205) | 447 (395-508) |
| slowest build | 0.03 s | 0.07 s | 0.23 s | 0.51 s | 1.24 s |

Site JSON is at most 107 KB (offices at x144).

The kinds:
- **racking**: halls of long racking runs, one box per bay of at most 12 m, with columns hidden in the racks. It has cross aisles, capped dead-end aisles, a ring aisle, staging lanes with pallet rows on an outer wall, and loading bays.
- **workshop**: a main lane, cross lanes and machining cells. Each cell holds a cluster of machines, benches, cabinets, tote stacks, lockers, crates and tool cages.
- **offices**: corridors with rooms on one or both sides. Some rooms have doors to their neighbours, which makes loops; some are merged into open plan. They hold desks, cabinets and lockers.
- **yard**: a perimeter road, wide lanes, container rows, parked vehicles, jersey-barrier lines and fenced compounds with gates. Light poles carry the `column` tag.
- **site**: a mixed site. Zones of every kind are joined through doorways (fences between yards), with dead-end zones and zone loops.

Walls carry door gaps; shared boundaries get one door, or two on long ones. Structural columns sit on a per-site lattice of 5.0, 5.4 or 5.6 m and are placed only where open floor needs them.

## Guarantees and tests

`tests/unit/test_robot_sites.py` (49 tests) checks every seed of every kind at every size: 40 seeds at x4, 24 at x9, 12 at x25, 6 at x60 and 3 at x144, so 85 sites per kind and 425 in all. The checkers are written independently of the generator: float rasters at 0.15 or 0.25 m, a BFS flood, exact segment-to-rectangle distances and pairwise box gaps. A negative test feeds each checker a hand-made faulty site and requires it to fail.

- **Reachability**: all free floor is reachable from the start. Free means the robot's centre fits, at the simulator's `RADIUS` 0.32 m plus half a cell. The planners use exactly `RADIUS` (`overlaps(..., RADIUS, ...)`, distance `<= RADIUS` blocks), with no extra clearance. Every goal is reachable too.
- **Far dock**: the grid route from start to dock is at least half the site's longest side. On the mixed site, the start's zone and the dock's zone share no door when the zone graph allows, so every route crosses at least 3 zones.
- **Passages**: every pair of boxes either touches or leaves at least `MIN_PASSAGE` = 1.8 m, and every door is at least 1.8 m wide.
  - Why 1.8: the sharpest curve (`2 * TURN` per `STEP`) has a 0.41 m radius, so a U-turn without stopping needs 2 × (0.41 + 0.32) = 1.46 m.
  - Clutter may touch at most one other box, so it can never wall off floor.
- **Placement**: no overlaps. Start and goals keep at least 0.9 m from every box (more than `DOCK_RADIUS` 0.42). No box intersects a doorway. Everything is inside the extent, and the perimeter is walled (fences for the yard).
- **Openness**: no point of free floor is farther than `MAX_OPEN` = 4.5 m from something solid. The test uses a 0.2 m raster with a conservative margin. Sonar purpose: over 200 random free poses per kind at x25 and x60, at most 2% may read 5.0 on all 24 beams. Measured during calibration: 0 to 0.3%, for example 1 of 372 at x144 yard.
- **Route graph**: every edge is straight, at most 9 m long, and keeps more than `RADIUS` from every box (the generator uses 0.42 m). The graph is connected, and start and goals are on it.
- **Determinism**: identical sha256 under `PYTHONHASHSEED` 0 and 4242 in separate processes, and a pinned digest for `racking`, seed 1, `x9`.
- **Variation**: over 8 seeds per kind, digests, parameters, zone layouts and door positions all differ, and boxes overlap by less than half. Racking runs appear in both directions.
- **Timed changes**: deterministic, and they leave the `Site` unchanged. At every change step of 2 seeds at x9 and x25 and 1 at x60 per kind, an independent flood still reaches every goal from the start. No boxes overlap, and appearing or moving boxes keep 0.9 m from start and goals. Doors only reopen after closing.
- **Constants**: `RADIUS`, `DOCK_RADIUS`, `STEP` and `TURN` equal `robot_world`'s, and the module imports neither `robot_world` nor `robot_scenarios`.

Run: `PYTEST_DISABLE_PLUGIN_AUTOLOAD=1 /opt/anaconda3/bin/python3 -m pytest -q tests/unit/test_robot_sites.py`. It took about 11 minutes on the loaded machine.

## Previews

`python3 -m scripts.site_preview --seed 1 --output DIR [--kind K] [--size S]` writes a PNG (Pillow) or SVG, plus the site JSON. The picture shows zones, boxes coloured by tag, doors in green, the route graph, the start arrow, the dock and other goals, a scale bar, and today's 10 by 8 m floor at the same scale.

All 25 (kind, size) pairs at seed 1 are in `bench-runs/edge-live-20261213/sites/` (2.2 MB).

## Planner measurements

Run `python -m scripts.benchmark_site_drive --seeds 3 --output site-drive.json` with the local sonar checkpoint. Each row covers the first dock on seeds 0 through 2 for all five site types. Timings include graph planning and swept clearance checks. They exclude rendering, generation and physical travel.

| Size | Area | Exact planned endpoints | Median | p95 | Longest route |
|---|---:|---:|---:|---:|---:|
| x4 | 320 m² | 15/15 | 50 ms | 274 ms | 30.27 m |
| x9 | 720 m² | 15/15 | 84 ms | 281 ms | 54.15 m |
| x25 | 2,000 m² | 15/15 | 127 ms | 508 ms | 63.83 m |
| x60 | 4,800 m² | 15/15 | 351 ms | 1,068 ms | 112.72 m |
| x144 | 11,520 m² | 15/15 | 713 ms | 2,242 ms | 154.75 m |

Use x9 for interactive rover experiments. The largest maps exercise longer routes with more variable planning time. The separate legacy sizing run uses 60 waypoint pairs per size and different endpoints, so the two success rates cannot be compared directly.

## Autonomous inspection

Start `python -m scripts.world_lab --port 7464` and open [the simulator](http://127.0.0.1:7464/). Select a drone label to follow it, or select **Fleet** to see the team. Drag to pan, Shift-drag to orbit, and scroll to zoom.

The drone team surveys automatically. **Find the red parcel** sends drones to candidate positions. Two matching downward-camera frames confirm the label. The observing drone holds position while the others continue surveying. A failed recheck clears the match and restarts the search. **Patrol the river** establishes a station. **Stop** holds the fleet immediately. New orders issued during a flight take effect at the end of the reserved transit. When the tab is hidden the simulator pauses. **Flight record** shows the latest 120 events for that page.

The drone controller uses a local command grammar, known scene bounds, separate flight altitudes and an optical label reader. The model-guided rover uses its trained sonar action scores with a map planner. This simulation assumes open sky and static collision geometry. The labels work on simulated parcels with a fixed downward camera. It does not control hardware.

Run `node --test tests/unit/flight.test.mjs` and `python -m pytest tests/unit/test_site_drive.py` to check behavior. With Playwright and Chrome installed locally and the simulator running on port 7464, `node scripts/verify_fleet.cjs OUT` records an automatic pass, two visual confirmations, a change of station, a return home, and the rover control check. It saves screenshots and the flight JSON to OUT.

Rebuild the editable scene after generating the Blender library with the following commands.

```sh
node scripts/valley_layout.mjs 11 > river-valley.json
blender -b --factory-startup --python-exit-code 1 --python assets/blender/assemble_valley.py -- river-valley.json River-Valley.blend
```

## Outdoor surveys

The seven outdoor sites use Blender terrain dimensions for the survey area.
At small scale the 90 × 72 m area has twelve outer sectors beyond the six
parcel stations. Successive survey passes alternate between reading the
labels and exploring the sectors. Press Home for an overview.

After preparing the library and lake data in [the model guide](assets/MODELS.md),
rebuild the outdoor assets and export an editable example with

```sh
blender -b --factory-startup -t 4 --python-exit-code 1 --python assets/blender/build_models.py -- --family expedition,field
node scripts/valley_layout.mjs 11 canyon > Copper-Basin.json
blender -b --factory-startup --python-exit-code 1 --python assets/blender/assemble_valley.py -- Copper-Basin.json Copper-Basin.blend
```

## City districts

Type a place in the task field or open [Chicago](http://127.0.0.1:7464/?place=Chicago).
The fleet starts automatically. Press Home to see the whole site, scroll to zoom,
drag to pan, and click a drone label to follow that drone. The initial pass
inspects the six supply cases. Later passes alternate between those cases
and new sectors across the district.

With the optional [Loop extract](assets/MODELS.md), Chicago covers approximately
928 by 888 metres in a 232 by 222 metre simulation. Street paths and approximate
building envelopes come from © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright),
ODbL 1.0. Buildings are fitted Blender models with compressed or estimated
heights. Trees, vehicles, materials and parcel placements are simulated.
Other named cities use deterministic 8 by 8 layouts based on
[GeoNames](https://www.geonames.org/export/) place data, CC BY 4.0.

Build the assets and place index as described in [the library guide](assets/MODELS.md).
To export Chicago as an editable scene, run the following commands from the project root.

```sh
node scripts/valley_layout.mjs 4887398 city Chicago > Chicago-Loop.json
blender -b --factory-startup --python-exit-code 1 --python assets/blender/assemble_valley.py -- Chicago-Loop.json Chicago-Loop.blend
node --test tests/unit/flight.test.mjs tests/unit/places.test.mjs
```
