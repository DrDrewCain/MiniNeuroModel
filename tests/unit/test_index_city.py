import gzip
import json
import math
import threading
from collections.abc import Iterator, Sequence
from hashlib import sha256
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from pathlib import Path
from xml.sax.saxutils import quoteattr

import pytest

from scripts.index_city import (OUTPUT, SCHEMA, City, TileError, build_city, decode, frame_at, parse_length,
                                read_tile, write_city)
from scripts.world_lab import THREE, Lab, Library, handler

TILE = "tile_-87.64000_41.88000_-87.63000_41.89000"
EAST_TILE = "tile_-87.63000_41.88000_-87.62000_41.89000"
CENTRE = (41.885, -87.635)
FRAME = frame_at(*CENTRE)

Tags = dict[str, str]
Node = tuple[int, float, float, Tags]
Way = tuple[int, list[int], Tags]
Member = tuple[str, int, str]
Relation = tuple[int, list[Member], Tags]
Point = tuple[float, float]
Json = dict[str, object]


def at(east: float, north: float) -> tuple[float, float]:
    return CENTRE[0] + north / FRAME.ky, CENTRE[1] + east / FRAME.kx


def node(ident: int, east: float, north: float, tags: Tags | None = None) -> Node:
    lat, lon = at(east, north)
    return ident, lat, lon, tags or {}


def square(first: int, east: float, north: float, half: float) -> tuple[list[Node], list[int]]:
    corners = [(-half, -half), (half, -half), (half, half), (-half, half)]
    nodes = [node(first + k, east + dx, north + dn) for k, (dx, dn) in enumerate(corners)]
    return nodes, [n[0] for n in nodes] + [first]


def tags_xml(tags: Tags) -> str:
    return "".join(f"<tag k={quoteattr(k)} v={quoteattr(v)}/>" for k, v in tags.items())


def osm(nodes: Sequence[Node], ways: Sequence[Way] = (), relations: Sequence[Relation] = (), version: int = 1) -> str:
    lines = ['<?xml version="1.0" encoding="UTF-8"?>', '<osm version="0.6" generator="test">']
    for ident, lat, lon, tags in nodes:
        lines.append(f'<node id="{ident}" version="{version}" lat="{lat:.7f}" lon="{lon:.7f}">{tags_xml(tags)}</node>')
    for ident, refs, tags in ways:
        refs_xml = "".join(f'<nd ref="{r}"/>' for r in refs)
        lines.append(f'<way id="{ident}" version="{version}">{refs_xml}{tags_xml(tags)}</way>')
    for ident, members, tags in relations:
        members_xml = "".join(f'<member type="{t}" ref="{r}" role="{role}"/>' for t, r, role in members)
        lines.append(f'<relation id="{ident}" version="{version}">{members_xml}{tags_xml(tags)}</relation>')
    lines.append("</osm>")
    return "\n".join(lines)


def city(tmp_path: Path, tiles: dict[str, str], name: str = "testville") -> City:
    folder = tmp_path / "maps" / name
    folder.mkdir(parents=True, exist_ok=True)
    for stem, text in tiles.items():
        (folder / f"{stem}.osm").write_text(text)
    return build_city(folder)


def area(made: City) -> Json:
    areas = made.layer["areas"]
    assert isinstance(areas, list) and len(areas) == 1
    found = areas[0]
    assert isinstance(found, dict)
    return found


def items(found: Json, key: str) -> list[Json]:
    values = found[key]
    assert isinstance(values, list)
    return [v for v in values if isinstance(v, dict)]


def rings(item: Json) -> list[list[Point]]:
    geometry = item["g"]
    assert isinstance(geometry, list)
    return [decode(ring) for ring in geometry]


def line(item: Json) -> list[Point]:
    geometry = item["g"]
    assert isinstance(geometry, list)
    return decode(geometry)


def shoelace(points: list[Point]) -> float:
    return sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(points, [*points[1:], points[0]])) / 2


def contains(polygon: list[list[Point]], point: Point) -> bool:
    inside = False
    for ring in polygon:
        for a, b in zip(ring, [*ring[1:], ring[0]]):
            if (a[1] > point[1]) != (b[1] > point[1]) and point[0] < (b[0] - a[0]) * (point[1] - a[1]) / (b[1] - a[1]) + a[0]:
                inside = not inside
    return inside


def watery(found: Json, point: Point) -> bool:
    return any(contains(rings(w), point) for w in items(found, "water"))


def stats(found: Json) -> Json:
    value = found["stats"]
    assert isinstance(value, dict)
    return value


@pytest.mark.parametrize("text, metres", [("442", 442.0), ("442 m", 442.0), ("442m", 442.0), ("1450 ft", 441.96),
                                          ("1450'", 441.96), ("12'6\"", 3.81), ("1,450 ft", 441.96), ("12,5", 12.5)])
def test_lengths_parse_metres_feet_and_separators(text: str, metres: float) -> None:
    assert parse_length(text) == pytest.approx(metres, abs=0.01)


@pytest.mark.parametrize("text", ["", "tall", "-5", "0", "99999", "12 parsecs", "1e3"])
def test_lengths_reject_nonsense(text: str) -> None:
    assert parse_length(text) is None


def test_heights_come_from_tags_then_levels_then_a_deterministic_estimate(tmp_path: Path) -> None:
    nodes: list[Node] = []
    ways: list[Way] = []
    specs: list[Tags] = [{"building": "office", "height": "442"}, {"building": "office", "height": "442 m"},
                         {"building": "office", "height": "1450 ft"}, {"building": "apartments", "building:levels": "10"},
                         {"building": "yes"}]
    for k, spec in enumerate(specs):
        made, refs = square(100 + 10 * k, -300 + 120 * k, 0, 15)
        nodes += made
        ways.append((500 + k, refs, spec))
    text = osm(nodes, ways)
    first = city(tmp_path / "a", {TILE: text})
    second = city(tmp_path / "b", {TILE: text})
    assert first.layer == second.layer
    found = {b["id"]: b for b in items(area(first), "buildings")}
    assert (found["w500"]["h"], found["w500"]["hs"]) == (442, "tag")
    assert (found["w501"]["h"], found["w501"]["hs"]) == (442, "tag")
    assert (found["w502"]["h"], found["w502"]["hs"]) == (442, "tag")
    assert (found["w503"]["h"], found["w503"]["hs"]) == (30, "levels")
    estimate = found["w504"]["h"]
    assert found["w504"]["hs"] == "estimate" and isinstance(estimate, (int, float)) and 3 <= estimate <= 60


def test_building_parts_with_setbacks_hide_the_outline(tmp_path: Path) -> None:
    outline_nodes, outline = square(100, 0, 0, 30)
    base_nodes, base = square(200, 0, 0, 29)
    tower_nodes, tower = square(300, 5, 5, 12)
    spire_nodes, spire = square(400, 5, 5, 4)
    text = osm(outline_nodes + base_nodes + tower_nodes + spire_nodes, [
        (10, outline, {"building": "yes", "name": "Setback Tower", "height": "260"}),
        (11, base, {"building:part": "yes", "height": "60", "building:colour": "#aabbcc"}),
        (12, tower, {"building:part": "yes", "height": "200", "min_height": "60", "roof:shape": "flat"}),
        (13, spire, {"building:part": "yes", "height": "260", "min_height": "200"}),
    ])
    found = area(city(tmp_path, {TILE: text}))
    [outline_item] = items(found, "buildings")
    parts = {p["id"]: p for p in items(found, "parts")}
    assert outline_item["id"] == "w10" and outline_item["skip"] == 1 and outline_item["parts"] == 3
    assert outline_item["h"] == 260 and outline_item["n"] == "Setback Tower"
    assert {p["of"] for p in parts.values()} == {"w10"}
    assert (parts["w11"]["h"], parts["w11"].get("mh", 0), parts["w11"]["c"]) == (60, 0, "#aabbcc")
    assert (parts["w12"]["h"], parts["w12"]["mh"], parts["w12"]["rs"]) == (200, 60, "flat")
    assert (parts["w13"]["h"], parts["w13"]["mh"]) == (260, 200)
    tall = [lm for lm in items(found, "landmarks") if lm["n"] == "Setback Tower"]
    assert len(tall) == 1 and tall[0]["k"] == "tower" and tall[0]["b"] == "w10"


def test_parts_without_an_outline_still_get_heights(tmp_path: Path) -> None:
    levelled_nodes, levelled = square(100, 0, 0, 10)
    bare_nodes, bare = square(200, 100, 0, 10)
    text = osm(levelled_nodes + bare_nodes, [(10, levelled, {"building:part": "yes", "building:levels": "4"}),
                                             (11, bare, {"building:part": "roof"})])
    parts = {p["id"]: p for p in items(area(city(tmp_path, {TILE: text})), "parts")}
    assert (parts["w10"]["h"], parts["w10"]["hs"]) == (12, "levels") and "of" not in parts["w10"]
    assert parts["w11"]["hs"] == "estimate" and parts["w11"]["h"] == 4


def test_part_cover_below_half_keeps_the_outline(tmp_path: Path) -> None:
    outline_nodes, outline = square(100, 0, 0, 40)
    part_nodes, part = square(200, 20, 20, 8)
    text = osm(outline_nodes + part_nodes, [(10, outline, {"building": "yes", "building:levels": "3"}),
                                             (11, part, {"building:part": "yes", "height": "40"})])
    found = area(city(tmp_path, {TILE: text}))
    [outline_item] = items(found, "buildings")
    assert outline_item["parts"] == 1 and "skip" not in outline_item


def test_buried_buildings_are_left_out_and_do_not_claim_parts(tmp_path: Path) -> None:
    garage_nodes, garage = square(100, 0, 0, 200)
    vault_nodes, vault = square(200, 60, 60, 20)
    part_nodes, part = square(300, -40, -40, 10)
    text = osm(garage_nodes + vault_nodes + part_nodes, [
        (10, garage, {"building": "yes", "amenity": "parking", "parking": "underground", "layer": "-1"}),
        (11, vault, {"building": "yes", "location": "underground"}),
        (12, part, {"building:part": "yes", "height": "48"})])
    found = area(city(tmp_path, {TILE: text}))
    assert items(found, "buildings") == []
    [loose] = items(found, "parts")
    assert "of" not in loose and loose["h"] == 48


def test_multipolygon_building_keeps_its_hole(tmp_path: Path) -> None:
    outer_nodes, outer = square(100, 0, 0, 20)
    inner_nodes, inner = square(200, 0, 0, 5)
    text = osm(outer_nodes + inner_nodes, [(10, outer, {}), (11, inner, {})],
               [(20, [("way", 10, "outer"), ("way", 11, "inner")],
                 {"type": "multipolygon", "building": "yes", "name": "Courtyard", "height": "12"})])
    found = area(city(tmp_path, {TILE: text}))
    [building] = items(found, "buildings")
    assert building["id"] == "r20" and building["n"] == "Courtyard"
    shell, hole = rings(building)
    assert shoelace(shell) == pytest.approx(-1600, rel=0.02) and shoelace(hole) == pytest.approx(100, rel=0.05)
    assert contains([shell, hole], (12.0, 0.0)) and not contains([shell, hole], (0.0, 0.0))


def test_ways_repeated_across_tiles_are_kept_once_at_the_newest_version(tmp_path: Path) -> None:
    road = [node(1, -300, 0), node(2, 0, 0), node(3, 300, 0)]
    house_nodes, house = square(100, 400, 100, 10)
    old = osm(road + house_nodes, [(10, [1, 2, 3], {"highway": "residential", "name": "Old Street"}),
                                   (11, house, {"building": "house"})], version=1)
    new = osm(road + house_nodes, [(10, [1, 2, 3], {"highway": "residential", "name": "New Street"}),
                                   (11, house, {"building": "house"})], version=2)
    made = city(tmp_path, {TILE: new, EAST_TILE: old})
    found = area(made)
    roads = items(found, "roads")
    assert len(roads) == 1 and roads[0]["n"] == "New Street" and roads[0]["id"] == "w10"
    assert len(items(found, "buildings")) == 1
    points = line(roads[0])
    assert math.dist(points[0], points[-1]) == pytest.approx(600, rel=0.01)
    coverage = found["coverage"]
    assert isinstance(coverage, list) and len(coverage) == 2


def test_roads_are_clipped_to_tile_coverage(tmp_path: Path) -> None:
    road = [node(1, -300, 0), node(2, 0, 0), node(3, 1000, 0)]
    text = osm(road, [(10, [1, 2, 3], {"highway": "primary", "lanes": "4", "oneway": "-1", "bridge": "yes",
                                       "layer": "1"})])
    [item] = items(area(city(tmp_path, {TILE: text})), "roads")
    points = line(item)
    assert points[0][0] == pytest.approx(415, abs=2) and points[-1][0] == pytest.approx(-300, abs=0.2)
    assert (item["w"], item["o"], item["b"], item["l"], item["y"]) == (13.2, 1, 1, 1, 5)


@pytest.mark.parametrize(("tags", "width"), [({"width": "33.5", "lanes": "2"}, 6.6),
                                             ({"width": "13", "lanes": "2"}, 13),
                                             ({"width": "33.5"}, 33.5),
                                             ({"width": "12 m", "lanes": "1"}, 3.3)])
def test_road_width_ignores_a_right_of_way_width_wider_than_its_lanes(tmp_path: Path, tags: dict[str, str],
                                                            width: float) -> None:
    road = [node(1, 0, 0), node(2, 0, 300)]
    text = osm(road, [(10, [1, 2], {"highway": "primary", **tags})])
    [item] = items(area(city(tmp_path, {TILE: text})), "roads")
    assert item["w"] == width


@pytest.mark.parametrize("northward", [True, False])
def test_coastline_puts_water_on_the_right_of_the_way(tmp_path: Path, northward: bool) -> None:
    shore = [node(1, 0, -700), node(2, 30, 0), node(3, 0, 700)]
    refs = [1, 2, 3] if northward else [3, 2, 1]
    text = osm(shore, [(10, refs, {"natural": "coastline"})])
    found = area(city(tmp_path, {TILE: text}))
    sea = items(found, "water")
    assert len(sea) == 1 and sea[0]["k"] == "sea"
    east, west = (200.0, 0.0), (-200.0, 0.0)
    assert watery(found, east if northward else west) and not watery(found, west if northward else east)
    total = abs(sum(shoelace(r) for r in rings(sea[0])))
    half = FRAME.kx * 0.01 * FRAME.ky * 0.01 / 2
    bulge = 2 * 30 * (555.3 - 555.3 ** 2 / 1400)
    assert total == pytest.approx(half - bulge if northward else half + bulge, rel=0.005)


def test_island_coastline_inside_the_box_makes_the_box_sea(tmp_path: Path) -> None:
    island = [node(1, -50, -50), node(2, -50, 50), node(3, 50, 50), node(4, 50, -50)]
    text = osm(island, [(10, [1, 4, 3, 2, 1], {"natural": "coastline"})])
    found = area(city(tmp_path, {TILE: text}))
    assert watery(found, (300.0, 300.0)) and not watery(found, (0.0, 0.0))


@pytest.mark.parametrize("reverse", [False, True])
@pytest.mark.parametrize("houses_west", [True, False])
def test_partial_lake_ring_takes_its_side_from_the_buildings(tmp_path: Path, reverse: bool, houses_west: bool) -> None:
    shore = [node(1, 250, -800), node(2, 260, 0), node(3, 250, 800)]
    refs = [3, 2, 1] if reverse else [1, 2, 3]
    nodes = list(shore)
    ways: list[Way] = [(10, refs, {})]
    for k in range(6):
        made, house = square(100 + 10 * k, -200 + 60 * k if houses_west else 300 + 20 * k, -300 + 100 * k, 6)
        nodes += made
        ways.append((50 + k, house, {"building": "house"}))
    relation: Relation = (20, [("way", 10, "outer"), ("way", 99, "outer"), ("way", 98, "inner")],
                          {"type": "multipolygon", "natural": "water", "water": "lake", "name": "Test Lake"})
    found = area(city(tmp_path, {TILE: osm(nodes, ways, [relation])}))
    lakes = [w for w in items(found, "water") if w.get("n") == "Test Lake"]
    assert len(lakes) == 1 and lakes[0]["k"] == "lake"
    east, west = (380.0, 0.0), (-100.0, 0.0)
    assert watery(found, west if not houses_west else east)
    assert not watery(found, east if not houses_west else west)
    assert stats(found)["buildingsInWater"] == 0


def test_area_is_named_after_its_most_notable_central_place(tmp_path: Path) -> None:
    places = [node(1, 50, 50, {"place": "neighbourhood", "name": "Residential Complex Golden"}),
              node(2, 300, 300, {"place": "neighbourhood", "name": "Kitay-gorod", "wikidata": "Q1137535"}),
              node(3, 900, 900, {"place": "suburb", "name": "Far Suburb", "wikidata": "Q1"})]
    assert area(city(tmp_path / "a", {TILE: osm(places)}))["name"] == "Kitay-gorod"
    landmark = [node(4, 100, 100, {"tourism": "attraction", "name": "Golden Gate Bridge", "wikidata": "Q44440"})]
    assert area(city(tmp_path / "b", {TILE: osm(landmark)}))["name"] == "Golden Gate Bridge"


def test_partial_river_polygon_inherits_the_centreline_name(tmp_path: Path) -> None:
    bank = [node(1, -800, 40), node(2, 0, 45), node(3, 800, 40), node(4, 800, -40), node(5, 0, -45), node(6, -800, -40)]
    centre = [node(7, -800, 0), node(8, 0, 0), node(9, 800, 0)]
    houses: list[Node] = []
    ways: list[Way] = [(10, [1, 2, 3], {}), (11, [4, 5, 6], {}),
                       (12, [7, 8, 9], {"waterway": "river", "name": "Test River"})]
    for k in range(4):
        made, house = square(100 + 10 * k, -300 + 150 * k, 200 if k % 2 else -200, 8)
        houses += made
        ways.append((50 + k, house, {"building": "yes"}))
    relation: Relation = (20, [("way", 10, "outer"), ("way", 11, "outer")],
                          {"type": "multipolygon", "natural": "water", "water": "river"})
    found = area(city(tmp_path, {TILE: osm(bank + centre + houses, ways, [relation])}))
    [river] = [w for w in items(found, "water") if w["k"] == "river"]
    assert river["n"] == "Test River"
    assert watery(found, (0.0, 0.0)) and not watery(found, (0.0, 200.0)) and not watery(found, (0.0, -200.0))
    assert [w["n"] for w in items(found, "waterways")] == ["Test River"]


def test_elevated_rail_is_flagged_and_tunnels_are_not(tmp_path: Path) -> None:
    track = [node(1, -300, 10), node(2, 300, 10), node(3, -300, -10), node(4, 300, -10)]
    text = osm(track, [(10, [1, 2], {"railway": "subway", "bridge": "yes", "layer": "2", "name": "Loop Elevated"}),
                       (11, [3, 4], {"railway": "subway", "tunnel": "yes", "layer": "-2"}),
                       (12, [3, 1], {"railway": "abandoned"})],
               [])
    found = area(city(tmp_path, {TILE: text}))
    rail = {r["id"]: r for r in items(found, "rail")}
    assert set(rail) == {"w10", "w11"}
    assert (rail["w10"]["e"], rail["w10"]["b"], rail["w10"]["y"], rail["w10"]["c"]) == (1, 1, 10, "subway")
    assert "e" not in rail["w11"] and rail["w11"]["t"] == 1 and rail["w11"]["y"] == -10
    assert stats(found)["railTrackKm"] == pytest.approx(1.2, abs=0.01)


def test_restaurants_and_addressed_buildings_become_order_places(tmp_path: Path) -> None:
    office_nodes, office = square(100, 100, 100, 20)
    nodes = office_nodes + [node(1, -50, -60, {"amenity": "restaurant", "name": "Lou's"}),
                            node(2, 500, 500, {"amenity": "cafe", "name": "Outside"})]
    text = osm(nodes, [(10, office, {"building": "office", "addr:housenumber": "233",
                                     "addr:street": "South Wacker Drive"})])
    found = area(city(tmp_path, {TILE: text}))
    places = {p["id"]: p for p in items(found, "places")}
    assert set(places) == {"n1", "w10"}
    assert (places["n1"]["c"], places["n1"]["n"]) == ("restaurant", "Lou's")
    position = places["n1"]["p"]
    assert isinstance(position, list) and position == pytest.approx([-50, 60], abs=0.2)
    assert (places["w10"]["c"], places["w10"]["a"]) == ("address", "233 South Wacker Drive")


def test_rewriting_a_city_gives_identical_bytes(tmp_path: Path) -> None:
    house_nodes, house = square(100, 0, 0, 10)
    text = osm(house_nodes, [(10, house, {"building": "house", "addr:housenumber": "1", "addr:street": "Main"})])
    out = tmp_path / "cities"
    first = write_city(city(tmp_path / "a", {TILE: text}), out)
    layer, index = (out / "testville.json.gz").read_bytes(), (out / "index.json").read_bytes()
    second = write_city(city(tmp_path / "a", {TILE: text}), out)
    assert first == second and (out / "testville.json.gz").read_bytes() == layer
    assert (out / "index.json").read_bytes() == index
    assert sorted(p.name for p in out.iterdir()) == ["index.json", "testville.json.gz"]


def test_layer_carries_the_schema_and_credit(tmp_path: Path) -> None:
    made = city(tmp_path, {TILE: osm([node(1, 0, 0)])})
    assert made.layer["schema"] == SCHEMA and made.layer["type"] == "city"
    assert made.layer["credit"] == {"copyright": "© OpenStreetMap contributors", "license": "ODbL 1.0",
                                    "licenseUrl": "https://www.openstreetmap.org/copyright"}


def test_dtds_entities_and_broken_tiles_are_refused_without_crashing(tmp_path: Path) -> None:
    folder = tmp_path / "maps" / "testville"
    folder.mkdir(parents=True)
    bomb = ('<?xml version="1.0"?><!DOCTYPE osm [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;">]>'
            '<osm version="0.6"><node id="1" lat="41.885" lon="-87.635"><tag k="name" v="&b;"/></node></osm>')
    (folder / f"{EAST_TILE}.osm").write_text(bomb)
    with pytest.raises(TileError):
        read_tile(folder / f"{EAST_TILE}.osm")
    for broken in ('<osm version="0.6"><node id="1" lat="41.885" lon="-87.635">', "<osm><node id='x' lat='1' lon='2'/></osm>",
                   "<osm><node id='1' lat='191' lon='2'/></osm>", "<notosm/>", "<osm>&unknown;</osm>", "\x00\x01garbage"):
        path = folder / "broken.osm"
        path.write_text(broken)
        with pytest.raises(TileError):
            read_tile(path)
    path.unlink()
    (folder / f"{TILE}.osm.gz").write_bytes(gzip.compress(osm([node(1, 0, 0)]).encode())[:-12])
    (folder / f"{TILE}.osm").write_text(osm([node(1, 0, 0, {"amenity": "cafe", "name": "Ok"})]))
    made = build_city(folder)
    assert made.failed == [EAST_TILE]
    assert [p["n"] for p in items(area(made), "places")] == ["Ok"]


@pytest.fixture
def served(tmp_path: Path) -> Iterator[tuple[int, Path]]:
    made = city(tmp_path, {TILE: osm([node(1, 0, 0, {"amenity": "cafe", "name": "Cafe"})])})
    out = tmp_path / "cities"
    write_city(made, out)
    state = Lab(THREE.read_bytes(), Library(tmp_path / "models"), reports=tmp_path / "reports", frames=tmp_path,
                cities=out)
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler(state))
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield server.server_port, out
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


def fetch(port: int, path: str, headers: dict[str, str] | None = None) -> tuple[int, dict[str, str], bytes]:
    connection = HTTPConnection("127.0.0.1", port, timeout=20)
    try:
        connection.request("GET", path, headers={"Host": f"127.0.0.1:{port}", **(headers or {})})
        response = connection.getresponse()
        return response.status, {k.lower(): v for k, v in response.getheaders()}, response.read()
    finally:
        connection.close()


def test_cities_route_serves_the_index(served: tuple[int, Path]) -> None:
    port, out = served
    status, headers, body = fetch(port, "/cities.json")
    assert status == 200 and headers["content-type"] == "application/json"
    index = json.loads(body)
    assert index["schema"] == SCHEMA and index["type"] == "index" and index["credit"]["license"] == "ODbL 1.0"
    [entry] = index["cities"]
    assert entry["slug"] == "testville" and entry["sha256"] == sha256((out / "testville.json.gz").read_bytes()).hexdigest()


def test_city_route_sends_the_layer_gzip_encoded_with_the_same_headers(served: tuple[int, Path]) -> None:
    port, out = served
    status, headers, body = fetch(port, "/city/testville.json", {"Accept-Encoding": "gzip, deflate"})
    assert status == 200 and body == (out / "testville.json.gz").read_bytes()
    layer = json.loads(gzip.decompress(body))
    assert layer["schema"] == SCHEMA and layer["slug"] == "testville"
    _, reference, _ = fetch(port, "/places.json")
    volatile = ("content-length", "date")
    assert {k: v for k, v in headers.items() if k not in volatile} == {
        **{k: v for k, v in reference.items() if k not in volatile}, "content-encoding": "gzip"}
    status, plain_headers, plain = fetch(port, "/city/testville.json")
    assert status == 200 and "content-encoding" not in plain_headers and json.loads(plain) == layer
    assert fetch(port, "/city/testville.json", {"Accept-Encoding": "gzip;q=0"})[1].get("content-encoding") is None


def test_city_route_validates_slug_query_and_hash(served: tuple[int, Path]) -> None:
    port, out = served
    for path in ("/city/unknown.json", "/city/../index.json", "/city/Testville.json", "/city/testville.json?x=1",
                 "/city/testville.json.gz", "/city/index.json", "/city/.json", "/cities.json?x=1"):
        assert fetch(port, path)[0] == 404, path
    assert fetch(port, "/city/testville.json", {"Host": "evil.example"})[0] == 403
    assert fetch(port, "/cities.json", {"Origin": "http://evil.example"})[0] == 403
    assert fetch(port, "/city/testville.json", {"Sec-Fetch-Site": "cross-site"})[0] == 403
    layer = out / "testville.json.gz"
    layer.write_bytes(layer.read_bytes() + b"\x00")
    assert fetch(port, "/city/testville.json")[0] == 404
    (out / "index.json").write_text("[]")
    assert fetch(port, "/cities.json")[0] == 404


def test_reindexed_and_new_cities_are_served_without_a_restart(served: tuple[int, Path], tmp_path: Path) -> None:
    port, out = served
    before = fetch(port, "/city/testville.json", {"Accept-Encoding": "gzip"})[2]
    assert fetch(port, "/city/newtown.json")[0] == 404
    cafes = [node(1, 0, 0, {"amenity": "cafe", "name": "Cafe"}), node(2, 50, 0, {"amenity": "cafe", "name": "Second"})]
    write_city(city(tmp_path / "again", {TILE: osm(cafes)}), out)
    write_city(city(tmp_path / "again", {TILE: osm(cafes)}, name="newtown"), out)
    after = fetch(port, "/city/testville.json", {"Accept-Encoding": "gzip"})[2]
    assert after != before and after == (out / "testville.json.gz").read_bytes()
    assert sorted(c["slug"] for c in json.loads(fetch(port, "/cities.json")[2])["cities"]) == ["newtown", "testville"]
    status, _, body = fetch(port, "/city/newtown.json")
    assert status == 200 and json.loads(body)["slug"] == "newtown"


def chicago() -> Json:
    path = OUTPUT / "chicago-downtown.json.gz"
    assert path.is_file(), "run python3 -I scripts/index_city.py --city chicago-downtown"
    layer = json.loads(gzip.decompress(path.read_bytes()))
    assert isinstance(layer, dict)
    return layer


def chicago_area() -> tuple[Json, tuple[float, float]]:
    layer = chicago()
    areas = layer["areas"]
    assert isinstance(areas, list) and len(areas) == 1 and isinstance(areas[0], dict)
    centre = areas[0]["center"]
    assert isinstance(centre, list)
    return areas[0], (float(centre[0]), float(centre[1]))


def local(centre: tuple[float, float], lat: float, lon: float) -> Point:
    frame = frame_at(*centre)
    east, north = frame.xy(lat, lon)
    return east, -north


def test_chicago_index_entry_matches_the_layer() -> None:
    index = json.loads((OUTPUT / "index.json").read_text())
    [entry] = [e for e in index["cities"] if e["slug"] == "chicago-downtown"]
    assert entry["name"] == "Chicago" and entry["sha256"] == sha256((OUTPUT / entry["file"]).read_bytes()).hexdigest()
    assert entry["bytes"] < 1_000_000


def test_chicago_has_willis_tower_at_442_metres() -> None:
    found, _ = chicago_area()
    willis = [b for b in items(found, "buildings") if b.get("n") == "Willis Tower"]
    assert len(willis) == 1 and willis[0]["h"] == pytest.approx(442, abs=1) and willis[0]["hs"] == "tag"
    towers = [lm for lm in items(found, "landmarks") if lm["n"] == "Willis Tower"]
    assert towers and towers[0]["b"] == willis[0]["id"] and towers[0]["wd"] == "Q29294"


def test_chicago_has_cloud_gate_as_a_landmark() -> None:
    found, centre = chicago_area()
    [bean] = [lm for lm in items(found, "landmarks") if lm["n"] == "Cloud Gate"]
    assert bean["k"] == "artwork" and bean["wd"] == "Q589099" and bean["h"] == 10
    position = bean["p"]
    assert isinstance(position, list)
    assert math.dist(position, local(centre, 41.88265, -87.62335)) < 30


def test_chicago_has_the_river_and_lake_michigan_on_the_right_sides() -> None:
    found, centre = chicago_area()
    names = {(w.get("n"), w["k"]) for w in items(found, "water")}
    assert ("Lake Michigan", "lake") in names and ("Chicago River", "river") in names
    lake = [w for w in items(found, "water") if w.get("n") == "Lake Michigan"]
    assert any(contains(rings(w), local(centre, 41.8800, -87.6050)) for w in lake)
    assert not any(contains(rings(w), local(centre, 41.8800, -87.6250)) for w in lake)
    river = [w for w in items(found, "water") if w.get("n") == "Chicago River"]
    assert any(contains(rings(w), local(centre, 41.88754, -87.62935)) for w in river)
    assert not any(contains(rings(w), local(centre, 41.88675, -87.62935)) for w in river)
    assert not watery(found, local(centre, 41.87889, -87.63589))
    share = stats(found)["buildingsInWater"]
    assert isinstance(share, (int, float)) and share < 0.01


def test_chicago_has_the_elevated_loop() -> None:
    found, centre = chicago_area()
    west, north = local(centre, 41.8857, -87.6336)
    east, south = local(centre, 41.8765, -87.6262)
    elevated = [r for r in items(found, "rail") if r.get("e") == 1]
    in_loop = [r for r in elevated if any(west <= x <= east and north <= z <= south for x, z in line(r))]
    assert len(in_loop) >= 8 and {r["c"] for r in in_loop} >= {"subway"}


def test_chicago_has_restaurants_to_order_from() -> None:
    found, _ = chicago_area()
    categories = [p["c"] for p in items(found, "places")]
    assert categories.count("restaurant") >= 100 and categories.count("address") >= 100
    assert {"cafe", "fast_food", "hotel", "shop", "pharmacy"} <= set(categories)
