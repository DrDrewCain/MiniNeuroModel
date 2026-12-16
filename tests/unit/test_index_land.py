from pathlib import Path

from tests.unit.test_index_city import TILE, area, city, items, node, osm, square, stats


def test_land_use_greens_and_unpaved_surfaces_are_kept(tmp_path: Path) -> None:
    homes, home_ring = square(100, -150, 150, 60)
    works, work_ring = square(110, 150, 150, 60)
    site, site_ring = square(120, -150, -150, 40)
    crops, crop_ring = square(130, 150, -150, 40)
    marsh, marsh_ring = square(140, 0, -300, 30)
    track = [node(1, -300, 0), node(2, 300, 0), node(3, -300, 20), node(4, 300, 20), node(5, -300, 40), node(6, 300, 40)]
    text = osm(homes + works + site + crops + marsh + track,
               [(20, home_ring, {"landuse": "residential"}), (21, work_ring, {"landuse": "industrial"}),
                (22, site_ring, {"landuse": "construction"}), (23, crop_ring, {"landuse": "farmland"}),
                (24, marsh_ring, {"natural": "wetland"}),
                (30, [1, 2], {"highway": "footway", "surface": "fine_gravel"}),
                (31, [3, 4], {"highway": "track"}),
                (32, [5, 6], {"highway": "footway", "surface": "asphalt"})])
    found = area(city(tmp_path, {TILE: text}))
    land = {f["id"]: f["k"] for f in items(found, "land")}
    assert land == {"w20": "residential", "w21": "industrial", "w22": "construction"}
    green = {f["id"]: f["k"] for f in items(found, "green")}
    assert green == {"w23": "farmland", "w24": "wetland"}
    paths = {p["id"]: p for p in items(found, "paths")}
    roads = {r["id"]: r for r in items(found, "roads")}
    assert paths["w30"]["s"] == "gravel" and "s" not in paths["w32"]
    assert roads["w31"]["s"] == "dirt"
    assert stats(found)["land"] == 3
