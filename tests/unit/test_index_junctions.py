import math
from pathlib import Path

from tests.unit.test_index_city import TILE, Point, area, city, items, line, node, osm


def touches(points: list[Point], at: Point, reach: float = 0.15) -> bool:
    return any(math.dist(p, at) <= reach for p in points)


def roads_by_id(tmp_path: Path, text: str) -> dict[str, list[Point]]:
    return {str(item["id"]): line(item) for item in items(area(city(tmp_path, {TILE: text})), "roads")}


def test_a_crossing_node_inside_the_simplify_tolerance_survives_on_both_roads(tmp_path: Path) -> None:
    nodes = [node(1, -150, 0), node(2, 0, 0.1), node(3, 150, 0), node(4, 0.1, -150), node(5, 0, 150)]
    ways = [(10, [1, 2, 3], {"highway": "residential"}), (11, [4, 2, 5], {"highway": "residential"})]
    roads = roads_by_id(tmp_path, osm(nodes, ways))
    crossing = (0.0, -0.1)
    assert touches(roads["w10"], crossing), roads["w10"]
    assert touches(roads["w11"], crossing), roads["w11"]


def test_a_side_road_ending_on_a_straight_road_keeps_its_junction_on_the_through_road(tmp_path: Path) -> None:
    nodes = [node(1, -150, 0), node(2, -40, 0.05), node(3, 60, 0), node(4, 150, 0), node(5, -40, 120)]
    ways = [(20, [1, 2, 3, 4], {"highway": "primary"}), (21, [5, 2], {"highway": "service"})]
    roads = roads_by_id(tmp_path, osm(nodes, ways))
    junction = roads["w21"][-1]
    assert touches(roads["w20"], junction), (junction, roads["w20"])
    assert len(roads["w20"]) == 3


def test_a_footway_joining_a_road_pins_the_road_vertex(tmp_path: Path) -> None:
    nodes = [node(1, -150, 0), node(2, 30, 0.08), node(3, 150, 0), node(4, 30, -60)]
    ways = [(30, [1, 2, 3], {"highway": "secondary"}), (31, [2, 4], {"highway": "footway"})]
    found = area(city(tmp_path, {TILE: osm(nodes, ways)}))
    [road] = items(found, "roads")
    [path] = items(found, "paths")
    assert touches(line(road), line(path)[0]), (line(road), line(path))


def test_lone_roads_still_simplify(tmp_path: Path) -> None:
    nodes = [node(1, -150, 0), node(2, -50, 0.05), node(3, 50, -0.05), node(4, 150, 0)]
    roads = roads_by_id(tmp_path, osm(nodes, [(40, [1, 2, 3, 4], {"highway": "residential"})]))
    assert len(roads["w40"]) == 2
