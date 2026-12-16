# City layers (`minimac.city.v1`)

`scripts/index_city.py` turns the downloaded OpenStreetMap tiles in `data/maps/<city>/` into one compact,
renderer-ready layer per city, `assets/cities/<slug>.json.gz`, and an index, `assets/cities/index.json`.
The lab server hands them to the browser at `GET /cities.json` and `GET /city/<slug>.json`.

Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), ODbL 1.0. Every layer and the
index carry this credit in `credit`; show it wherever a city is drawn.

## Build

```sh
/opt/anaconda3/bin/python3 -I scripts/index_city.py                     # every settled city folder
/opt/anaconda3/bin/python3 -I scripts/index_city.py --city chicago-downtown
/opt/anaconda3/bin/python3 -I scripts/index_city.py --changed           # only folders whose tiles changed
/opt/anaconda3/bin/python3 scripts/preview_city.py chicago-downtown     # top-down PNG for checking
/opt/anaconda3/bin/python3 -m pytest tests/unit/test_index_city.py -q
```

Run the indexer with `-I`: the tiles are downloaded data, and the indexer imports only the standard library and
numpy. It reads `tile_<west>_<south>_<east>_<north>.osm` and `.osm.gz`, refuses DTDs and entity declarations, caps
each tile at 512 MiB decompressed, and bounds tag, reference and member counts. A tile that fails to parse, or any
tile touched in the last two minutes, defers its whole city; rerun later with `--changed`. `--allow-partial`
writes a city from the tiles that did parse. Ways and relations repeated across tiles are kept once, at the
highest `version`. Output is deterministic: rerunning on the same tiles writes the same bytes and SHA-256.

## Frames and units

A city has one or more **areas**: groups of tiles that share an edge. New York's Midtown and Lower Manhattan,
for example, are two areas of one layer. Each area has its own local frame:

- origin at the centre of the area's bounding box (`center`, latitude and longitude);
- **x is east and z is south**, in metres, so north is −z (the convention of `scripts/index_scenery.py`);
- y is up. Heights are metres above local ground.

Tiles only hold complete data inside their own boxes. Every line and water polygon is therefore clipped to the
area's **coverage**, the union of its tiles (`coverage` lists the tile boxes, and `outline` is their union).
The coverage is not always a rectangle; Chicago's is not.

### Geometry encoding

Every array named `g` is **delta-encoded integer decimetres**. The first pair is absolute `[x, z]` × 10; each
later pair is the difference from the previous point. A line is one such array. A polygon is a list of rings:
the outer ring first, then holes. Rings do not repeat their first point.

```js
const decode = g => { const out = []; let x = 0, z = 0;
  for (let k = 0; k < g.length; k += 2) { x += g[k]; z += g[k + 1]; out.push([x / 10, z / 10]); }
  return out; };
```

Outer rings wind counter-clockwise and holes clockwise when seen from above with north up. Because z points
south, the shoelace sum over raw `(x, z)` is negative for outer rings. To build a `THREE.Shape`, use `(x, -z)`
and rotate the shape −90° about X.

Single positions, named `p`, are plain `[x, z]` metres rounded to 0.1. Heights and widths are metres rounded to
0.1. Geometry is simplified with Douglas–Peucker at 0.25 m before rounding; no feature is dropped for size.

## Layer

```text
{ schema: "minimac.city.v1", type: "city", slug, name, credit: {copyright, license, licenseUrl},
  source: {tiles, osmTimestamp, generator}, encoding: {unit: 0.1, geometry: "delta", axes},
  areas: [Area] }
```

### Area

| key | meaning |
| --- | --- |
| `name` | nearest named suburb, quarter or neighbourhood (places with a Wikidata id first, suburbs weighted), else the nearest landmark with a Wikidata id |
| `center` | `[lat, lon]` of the frame origin |
| `bounds` | `[south, west, north, east]` degrees of the coverage's bounding box |
| `box` | `[minX, minZ, maxX, maxZ]` metres |
| `coverage` | tile boxes, each `[minX, minZ, maxX, maxZ]` metres |
| `outline` | the coverage union as one encoded ring |
| `buildings`, `parts`, `roads`, `paths`, `rail`, `stations`, `water`, `waterways`, `green`, `surfaces`, `trees`, `landmarks`, `places` | feature lists below |
| `stats` | counts, `railTrackKm`, `placeCategories`, `buildingsInWater` and `notes` |

Every feature has `id`: `n`, `w` or `r` plus the OSM node, way or relation id. One OSM feature can produce
several entries, for example a road clipped into two pieces or a multipolygon with two outer rings; they share
the `id`.

### Buildings and parts (Simple 3D Buildings)

`buildings` are outlines (`building=*`); `parts` are `building:part=*`. Both have these keys:

| key | meaning |
| --- | --- |
| `g` | polygon with holes; multipolygon relations included |
| `h`, `mh` | top and base height in metres (`mh` omitted when 0) |
| `hs` | where `h` came from: `tag` (`height`), `levels` (3 m per `building:levels` + `roof:levels`), `parts` (outline only: tallest part), `outline` (part only: its outline's real height), `estimate` |
| `k` | the `building` or `building:part` value |
| `n`, `ne` | name, English name |
| `lv` | `building:levels` |
| `c`, `m`, `rs`, `rh`, `rc`, `rm` | colour, material, roof shape, roof height, roof colour, roof material, as tagged |
| `of` | part only: id of the outline it belongs to, from a `type=building` relation or by containment |
| `parts` | outline only: number of parts inside it |
| `skip` | outline only: `1` when its parts cover at least half its footprint. **Draw the parts and not this outline.** Keep it for picking, ground footprint and labels. |

An outline keeps a height even when it is skipped, so a 442 m tower stays 442 m for labels and landmarks.
Estimates are deterministic. Small kinds (garages, sheds, kiosks) use fixed heights. Other buildings use the
median real height of buildings in the same area with a similar footprint, falling back to a per-kind level
count. A ±15 % jitter keyed on the id is applied, and the result is capped below 150 m. Underground buildings
(`location=underground`, `parking=underground`, or a negative layer and level with no height) are left out, so
a buried car park cannot claim the parts of the towers above it.

### Roads, paths, rail and elevation

| list | keys |
| --- | --- |
| `roads` | `c` highway class, `n`/`ne`, `w` width (from `width` unless it is wider than 6.6 m per tagged lane, which marks a right-of-way width; else `lanes` × 3.3 m; else a class default), `o` one-way (geometry already points in the direction of travel), `b`, `t`, `l`, `y`, `g` |
| `paths` | `c` footway, sidewalk, crossing, path, steps, cycleway, bridleway or pier; `w`, `b`, `t`, `l`, `y`, `g`. Drop them at distance. |
| `rail` | `c` rail, light_rail, subway, tram, monorail, narrow_gauge or funicular; `e` elevated, `s` service (yard, siding…), `b`, `t`, `l`, `y`, `g`. Abandoned, disused, planned, platform and signal-box ways are left out. |
| `stations` | `k` train, subway, light_rail, tram, monorail or funicular; `n`, `p` |
| `waterways` | river, canal, stream, drain or ditch centrelines: `k`, `n`, `w`, `t` (culvert or tunnel), `g` |

Elevation is encoded the same way on every line:

- `b: 1` bridge, `t: 1` tunnel (`building_passage` counts as ground), `l` the OSM layer;
- `y` is a **suggested deck height** in metres: 5 m per layer level for bridges (at least 5), −5 m per level for
  tunnels, and, for rail only, 5 m per positive layer even without a bridge tag. OSM does not record the real
  clearance, so treat `y` as a starting point;
- `e: 1` on rail marks elevated track: a bridge, or a positive layer outside a tunnel. Chicago's 'L' is tagged
  `railway=subway` with `bridge=yes` and `layer=2`, and comes out with `e: 1` and `y: 10`. `subway` never implies
  underground.

The ends of a bridge way meet ground-level ways, so ramp between them.

### Water, green and surfaces

`water` items are polygons, `{id, k, n, ne, l, g}`. `k` is the `water=*` value (lake, river, pond, harbour,
basin, fountain…), `river` for `waterway=riverbank`, `dock`, `basin`, `reservoir`, or `sea` for land/sea built
from `natural=coastline`. Polygons may overlap, for example a harbour inside a lake, so draw them at one height.

How the side of the water is decided:

- **Coastline** has water on the right of the way direction. Coastline chains are clipped to the coverage and
  closed along its edge. A coverage with no crossing coastline is sea when it holds island rings, or when it lies
  on the water side of the nearest coastline segment.
- **Complete rings** use their role: outer rings are water and inner rings are islands.
- **Partial rings**, where the tiles hold only part of a huge multipolygon such as Lake Michigan or Sydney
  Harbour, are clipped to the coverage. The crossings along the coverage edge alternate land and water, which
  leaves two candidates. The indexer keeps the one with fewer building centroids and ground-level road nodes in
  the water and more river-centreline nodes in it. On a tie it keeps the smaller one. Way direction and roles of
  partial rings are ignored.
- Unnamed river polygons take the name of the river centrelines inside them.

`stats.buildingsInWater` is the share of building centroids that fall in water. Bridgehouses, boathouses and
wharf sheds put it slightly above zero; a large value means a water side is wrong.

`green` items are `{id, k, n, g}`, where `k` is park, garden, grass, wood, scrub, pitch, playground, golf or
cemetery. `surfaces` are piers, bridges (`man_made=bridge` areas) and plazas (pedestrian areas and
`place=square`), as `{id, k, n, l, g}`. `trees` are `[x, z, height]` triples, with height 0 when not tagged.

### Landmarks and places

`landmarks`: `{id, k, n, ne, p, h, b, wd}`.

- `k` is attraction, artwork, museum, stadium, bridge, fountain, or tower (a named building of 150 m or more
  with a real height).
- `b` is the building the landmark is or stands in. `h` is its own `height` tag, else the real height of `b`.
- `wd` is the Wikidata id, for swapping in a hand-built model.
- Landmarks with the same name are merged when they are within 300 m (3 km for bridges).

`places` are where delivery orders start and end: `{id, c, t, n, a, p}`.

- `c` is restaurant, cafe, fast_food, pharmacy, hospital, fire_station, school, hotel, shop, office, park,
  square, or `address`.
- `address` is a building with `addr:housenumber` and `addr:street` that is not already a place.
- `t` is the sub-type (`shop=bakery` gives `t: "bakery"`), `n` the name or else the address, and `a` the street
  address when tagged.
- Points are inside the coverage; for areas they are an interior point of the polygon.

## Index

```text
{ schema: "minimac.city.v1", type: "index", credit, cities: [
  { slug, name, aliases, center, areas: [{name, center, bounds, box, coverage}],
    counts: {buildings, parts, roads, …, railTrackKm}, heightShare: {real, tagged},
    file, bytes, rawBytes, sha256, fingerprint } ] }
```

`heightShare.real` is the share of outlines whose height is not an estimate. `fingerprint` hashes tile names and
sizes, so `--changed` can skip unchanged cities. The server serves a layer only if its SHA-256 matches the index.

## Server

`scripts/world_lab.py` serves `GET /cities.json` (the index) and `GET /city/<slug>.json` (the layer). Both follow
the same loopback, same-origin and security-header rules as the other routes.

- The slug must match `[a-z][a-z0-9-]{0,47}`, appear in the index, name the file `<slug>.json.gz`, and match its
  SHA-256. Anything else is a 404, as is a query string.
- The stored gzip is sent as is with `Content-Encoding: gzip` when the request accepts gzip, which browsers
  always do. Otherwise it is decompressed and sent as plain JSON.
