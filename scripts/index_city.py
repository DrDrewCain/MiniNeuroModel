from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import math
import re
import sys
import time
import zlib
from bisect import bisect_right
from collections import Counter, defaultdict
from collections.abc import Callable, Iterable, Iterator, Sequence, Set as AbstractSet
from dataclasses import dataclass, field
from pathlib import Path
from statistics import median
from xml.parsers import expat

import numpy as np
import numpy.typing as npt

ROOT = Path(__file__).resolve().parents[1]
MAPS = ROOT / "data" / "maps"
OUTPUT = ROOT / "assets" / "cities"
INDEX = "index.json"
SCHEMA = "minimac.city.v1"
PIECE_LIMIT = 900_000
MAX_PIECES = 32
PIECE_FILE = re.compile(r"-piece-[1-9][0-9]*\.json\.gz$")
PIECE_KEYS = ("buildings", "parts", "roads", "paths", "rail", "stations", "water", "waterways", "green", "surfaces",
              "land", "trees", "rows", "landmarks", "places")
ROW_TALLEST = {"trees": 80.0, "hedge": 8.0}
CREDIT = {
    "copyright": "© OpenStreetMap contributors",
    "license": "ODbL 1.0",
    "licenseUrl": "https://www.openstreetmap.org/copyright",
}
COORD = r"(-?[0-9]{1,3}\.[0-9]{1,7})"
TILE = re.compile(rf"tile_{COORD}_{COORD}_{COORD}_{COORD}\.osm(\.gz)?")
SLUG = re.compile(r"[a-z][a-z0-9-]{0,47}")
INTEGER = re.compile(r"-?[0-9]{1,19}")
DECIMAL = re.compile(r"-?[0-9]{1,3}(\.[0-9]{1,12})?")
STAMP = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z")
NUMBER = r"([0-9]+(?:\.[0-9]+)?)"
METRES = re.compile(rf"{NUMBER} ?(?:m|metres?|meters?)?")
FEET = re.compile(rf"{NUMBER} ?(?:ft|feet|foot|')")
FEET_INCHES = re.compile(rf"{NUMBER} ?' ?{NUMBER} ?(?:\"|'')")
THOUSANDS = re.compile(r"^[0-9]{1,3}(?:,[0-9]{3})+(?![0-9])")
LEVELS = re.compile(NUMBER)
CONTROL = re.compile(r"[\x00-\x1f\x7f]")
MAX_TILE_BYTES = 512 << 20
MAX_TAGS = 1000
MAX_REFS = 100_000
MAX_TEXT = 1024
SHIFT = 3e-8
TOLERANCE = 0.25
LEVEL = 3.0
LAYER = 5.0
LANE = 3.3
EVIDENCE = 3000
GRID = 64.0
TALL = 150.0
NEAR = 300.0
SPAN = 3000.0
PART_COVER = 0.5

NAMES = {
    "amsterdam": "Amsterdam", "bangkok": "Bangkok", "barcelona": "Barcelona", "beijing": "Beijing",
    "berlin": "Berlin", "boston": "Boston", "cairo": "Cairo", "chicago-downtown": "Chicago", "dubai": "Dubai",
    "hong-kong": "Hong Kong", "istanbul": "Istanbul", "kyiv": "Kyiv", "las-vegas": "Las Vegas", "london": "London",
    "los-angeles": "Los Angeles", "mexico-city": "Mexico City", "miami": "Miami", "moscow": "Moscow",
    "mumbai": "Mumbai", "munich": "Munich", "new-york": "New York", "paris": "Paris", "rome": "Rome",
    "san-diego": "San Diego", "san-francisco": "San Francisco", "san-jose": "San Jose", "sao-paulo": "São Paulo",
    "seattle": "Seattle", "seoul": "Seoul", "shanghai": "Shanghai", "singapore": "Singapore", "sydney": "Sydney",
    "tokyo": "Tokyo", "toronto": "Toronto", "vancouver": "Vancouver", "washington": "Washington, D.C.",
}
ALIASES = {
    "chicago-downtown": ["Chicago Loop", "The Loop"], "new-york": ["New York City", "NYC", "Manhattan"],
    "washington": ["Washington", "Washington DC", "DC"], "los-angeles": ["LA"], "san-francisco": ["SF"],
    "sao-paulo": ["Sao Paulo"], "mexico-city": ["Ciudad de México", "CDMX"], "kyiv": ["Kiev"],
    "munich": ["München"], "rome": ["Roma"], "moscow": ["Moskva"],
}
ROAD_WIDTH = {
    "motorway": 14.0, "motorway_link": 7.0, "trunk": 12.0, "trunk_link": 7.0, "primary": 11.0,
    "primary_link": 6.5, "secondary": 9.5, "secondary_link": 6.0, "tertiary": 8.0, "tertiary_link": 5.5,
    "unclassified": 6.0, "residential": 6.5, "living_street": 5.0, "service": 4.0, "pedestrian": 6.0,
    "track": 3.0, "road": 6.0, "busway": 7.0, "raceway": 10.0,
}
PATH_WIDTH = {"footway": 2.0, "sidewalk": 2.0, "crossing": 3.0, "path": 1.5, "steps": 2.0, "cycleway": 2.5,
              "bridleway": 2.0, "pier": 4.0}
WATERWAY_WIDTH = {"river": 25.0, "canal": 12.0, "stream": 3.0, "drain": 2.0, "ditch": 1.5}
RAIL = ("rail", "light_rail", "subway", "tram", "monorail", "narrow_gauge", "funicular")
GREEN = (
    ("leisure", "park", "park"), ("leisure", "garden", "garden"), ("leisure", "pitch", "pitch"),
    ("leisure", "playground", "playground"), ("leisure", "golf_course", "golf"), ("leisure", "dog_park", "park"),
    ("leisure", "common", "park"), ("leisure", "nature_reserve", "park"), ("landuse", "grass", "grass"),
    ("landuse", "meadow", "grass"), ("landuse", "village_green", "grass"), ("landuse", "recreation_ground", "grass"),
    ("landuse", "forest", "wood"), ("natural", "wood", "wood"), ("natural", "scrub", "scrub"),
    ("natural", "grassland", "grass"), ("natural", "heath", "scrub"), ("landuse", "cemetery", "cemetery"),
    ("landuse", "flowerbed", "garden"), ("landuse", "allotments", "garden"), ("landuse", "plant_nursery", "garden"),
    ("landuse", "farmland", "farmland"), ("landuse", "orchard", "orchard"), ("landuse", "vineyard", "vineyard"),
    ("natural", "wetland", "wetland"),
)
LAND_USE = {"residential": "residential", "commercial": "commercial", "retail": "commercial", "industrial": "industrial",
            "construction": "construction", "brownfield": "construction", "greenfield": "construction",
            "railway": "railway", "farmyard": "farmyard"}
LOOSE_SURFACE = {"gravel": "gravel", "fine_gravel": "gravel", "compacted": "gravel", "pebblestone": "gravel",
                 "dirt": "dirt", "ground": "dirt", "earth": "dirt", "mud": "dirt", "unpaved": "dirt", "woodchips": "dirt",
                 "sand": "sand", "grass": "grass", "grass_paver": "grass"}
ORDER_AMENITIES = ("restaurant", "cafe", "fast_food", "pharmacy", "hospital", "fire_station", "school")
HOTELS = ("hotel", "hostel", "motel", "guest_house")
PLACE_WEIGHT = {"suburb": 0.6, "quarter": 0.8, "neighbourhood": 1.0}
SMALL_KINDS = {"garage": 3.0, "garages": 3.0, "shed": 2.5, "hut": 2.5, "carport": 3.0, "kiosk": 3.0, "roof": 4.0,
               "service": 3.5, "toilets": 3.0, "cabin": 3.5, "bunker": 3.0, "container": 2.6}
KIND_LEVELS = {"house": 2, "detached": 2, "semidetached_house": 2, "terrace": 3, "bungalow": 1, "residential": 4,
               "apartments": 6, "dormitory": 5, "hotel": 10, "commercial": 5, "office": 8, "retail": 2,
               "supermarket": 2, "industrial": 3, "warehouse": 3, "church": 6, "cathedral": 10, "mosque": 5,
               "temple": 4, "school": 3, "university": 5, "college": 4, "hospital": 6, "train_station": 4,
               "transportation": 3, "parking": 4, "public": 4, "civic": 4, "government": 5, "stadium": 8,
               "construction": 3}

Point = tuple[float, float]
Ring = list[Point]
Polygon = list[Ring]
Tags = dict[str, str]
Member = tuple[str, int, str]
Json = dict[str, object]
Box = tuple[float, float, float, float]
Points = npt.NDArray[np.float64]
Mask = npt.NDArray[np.bool_]


class TileError(ValueError):
    pass


@dataclass
class Store:
    nodes: dict[int, tuple[float, float, int]] = field(default_factory=dict)
    node_tags: dict[int, Tags] = field(default_factory=dict)
    ways: dict[int, tuple[int, list[int], Tags]] = field(default_factory=dict)
    relations: dict[int, tuple[int, list[Member], Tags]] = field(default_factory=dict)
    stamp: str = ""


def integer(text: str) -> int:
    if not INTEGER.fullmatch(text):
        raise TileError(f"bad identifier {text[:32]!r}")
    return int(text)


def degrees(text: str, limit: float) -> float:
    if not DECIMAL.fullmatch(text) or abs(float(text)) > limit:
        raise TileError(f"bad coordinate {text[:32]!r}")
    return float(text)


class Reader:
    def __init__(self) -> None:
        self.store = Store()
        self.depth = 0
        self.closed = False
        self.kind = ""
        self.ident = 0
        self.version = 0
        self.lat = 0.0
        self.lon = 0.0
        self.tags: Tags = {}
        self.refs: list[int] = []
        self.members: list[Member] = []

    def start(self, name: str, attrs: dict[str, str]) -> None:
        self.depth += 1
        if self.depth == 1:
            if name != "osm":
                raise TileError("not an OSM document")
            return
        if self.depth == 2:
            self.begin(name, attrs)
            return
        if self.depth == 3:
            self.child(name, attrs)
            return
        raise TileError("unexpected nesting")

    def end(self, name: str) -> None:
        if self.depth == 2 and self.kind:
            self.commit()
        if self.depth == 2:
            self.kind = ""
        if self.depth == 1:
            self.closed = True
        self.depth -= 1

    def begin(self, name: str, attrs: dict[str, str]) -> None:
        self.kind = ""
        if name not in ("node", "way", "relation") or attrs.get("visible") == "false":
            return
        self.ident = integer(attrs.get("id", ""))
        self.version = integer(attrs.get("version", "0"))
        self.tags, self.refs, self.members = {}, [], []
        stamp = attrs.get("timestamp", "")
        if STAMP.fullmatch(stamp) and stamp > self.store.stamp:
            self.store.stamp = stamp
        if name == "node":
            self.lat = degrees(attrs.get("lat", ""), 90.0)
            self.lon = degrees(attrs.get("lon", ""), 180.0)
        self.kind = name

    def child(self, name: str, attrs: dict[str, str]) -> None:
        if name == "tag" and self.kind:
            self.tag(attrs)
        elif name == "nd" and self.kind == "way":
            self.ref(attrs)
        elif name == "member" and self.kind == "relation":
            self.member(attrs)

    def tag(self, attrs: dict[str, str]) -> None:
        key, value = attrs.get("k", ""), attrs.get("v", "")
        if not key or len(key) > MAX_TEXT or len(value) > MAX_TEXT or len(self.tags) >= MAX_TAGS:
            raise TileError("tag out of bounds")
        self.tags[key] = value

    def ref(self, attrs: dict[str, str]) -> None:
        if len(self.refs) >= MAX_REFS:
            raise TileError("way is too long")
        self.refs.append(integer(attrs.get("ref", "")))

    def member(self, attrs: dict[str, str]) -> None:
        kind, role = attrs.get("type", ""), attrs.get("role", "")
        if kind not in ("node", "way", "relation") or len(role) > MAX_TEXT or len(self.members) >= MAX_REFS:
            raise TileError("member out of bounds")
        self.members.append((kind, integer(attrs.get("ref", "")), role))

    def commit(self) -> None:
        if self.kind == "node":
            self.store.nodes[self.ident] = (self.lat, self.lon, self.version)
            if self.tags:
                self.store.node_tags[self.ident] = self.tags
        elif self.kind == "way":
            self.store.ways[self.ident] = (self.version, self.refs, self.tags)
        else:
            self.store.relations[self.ident] = (self.version, self.members, self.tags)


def refuse(*parts: object) -> None:
    raise TileError("DTDs and entity declarations are refused")


def parser_for(reader: Reader) -> expat.XMLParserType:
    parser = expat.ParserCreate()
    parser.SetParamEntityParsing(expat.XML_PARAM_ENTITY_PARSING_NEVER)
    parser.StartDoctypeDeclHandler = refuse
    parser.EntityDeclHandler = refuse
    parser.StartElementHandler = reader.start
    parser.EndElementHandler = reader.end
    return parser


def chunks(path: Path) -> Iterator[bytes]:
    total = 0
    with gzip.open(path, "rb") if path.name.endswith(".gz") else path.open("rb") as stream:
        while chunk := stream.read(1 << 20):
            total += len(chunk)
            if total > MAX_TILE_BYTES:
                raise TileError("tile is larger than the limit")
            yield chunk


def read_tile(path: Path) -> Store:
    reader = Reader()
    parser = parser_for(reader)
    try:
        for chunk in chunks(path):
            parser.Parse(chunk, False)
        parser.Parse(b"", True)
    except (expat.ExpatError, EOFError, OSError, zlib.error, UnicodeError) as error:
        raise TileError(f"{path.name}: {error}") from error
    if not reader.closed:
        raise TileError(f"{path.name}: document is incomplete")
    return reader.store


def merge(target: Store, source: Store) -> None:
    for ident, item in source.nodes.items():
        old = target.nodes.get(ident)
        if old is not None and old[2] >= item[2]:
            continue
        target.nodes[ident] = item
        target.node_tags.pop(ident, None)
        if ident in source.node_tags:
            target.node_tags[ident] = source.node_tags[ident]
    for ident, way in source.ways.items():
        if ident not in target.ways or target.ways[ident][0] < way[0]:
            target.ways[ident] = way
    for ident, relation in source.relations.items():
        if ident not in target.relations or target.relations[ident][0] < relation[0]:
            target.relations[ident] = relation
    target.stamp = max(target.stamp, source.stamp)


@dataclass(frozen=True)
class Tile:
    stem: str
    box: Box
    paths: tuple[Path, ...]


def tile_box(match: re.Match[str]) -> Box | None:
    west, south, east, north = (float(match[k]) for k in range(1, 5))
    if not (-180 <= west < east <= 180 and -85 <= south < north <= 85):
        return None
    if east - west > 0.5 or north - south > 0.5:
        return None
    return west, south, east, north


def list_tiles(folder: Path) -> list[Tile]:
    paths: dict[str, list[Path]] = defaultdict(list)
    boxes: dict[str, Box] = {}
    for path in sorted(folder.iterdir()):
        match = TILE.fullmatch(path.name)
        if match is None or path.is_symlink() or not path.is_file():
            continue
        box = tile_box(match)
        if box is None:
            continue
        stem = path.name[:path.name.index(".osm")]
        paths[stem].append(path)
        boxes[stem] = box
    return [Tile(stem, boxes[stem], tuple(sorted(found, key=lambda p: not p.name.endswith(".gz"))))
            for stem, found in sorted(paths.items())]


def first_readable(tile: Tile) -> Store | str:
    errors = []
    for path in tile.paths:
        try:
            return read_tile(path)
        except TileError as error:
            errors.append(str(error))
    return "; ".join(errors)


def fingerprint(tiles: Sequence[Tile]) -> str:
    lines = []
    for tile in tiles:
        for path in tile.paths:
            try:
                lines.append(f"{path.name}:{path.stat().st_size}")
            except OSError:
                lines.append(f"{path.name}:missing")
    return hashlib.sha256("\n".join(lines).encode()).hexdigest()


def touching(a: Box, b: Box) -> bool:
    wide = min(a[2], b[2]) - max(a[0], b[0])
    tall = min(a[3], b[3]) - max(a[1], b[1])
    return wide >= -1e-9 and tall >= -1e-9 and (wide > 1e-9 or tall > 1e-9)


def root(parent: list[int], k: int) -> int:
    while parent[k] != k:
        parent[k] = parent[parent[k]]
        k = parent[k]
    return k


def groups(boxes: Sequence[Box]) -> list[list[Box]]:
    parent = list(range(len(boxes)))
    for i in range(len(boxes)):
        for j in range(i):
            if touching(boxes[i], boxes[j]):
                parent[root(parent, i)] = root(parent, j)
    grouped: dict[int, list[Box]] = defaultdict(list)
    for k, box in enumerate(boxes):
        grouped[root(parent, k)].append(box)
    return sorted(grouped.values(), key=lambda g: (-len(g), min(b[0] for b in g), min(b[1] for b in g)))


def in_box(point: Point, box: Box) -> bool:
    return box[0] < point[0] < box[2] and box[1] < point[1] < box[3]


def cell_edges(boxes: Sequence[Box]) -> dict[Point, list[Point]]:
    xs = sorted({v for b in boxes for v in (b[0], b[2])})
    ys = sorted({v for b in boxes for v in (b[1], b[3])})
    covered = {(i, j) for i in range(len(xs) - 1) for j in range(len(ys) - 1)
               if any(in_box(((xs[i] + xs[i + 1]) / 2, (ys[j] + ys[j + 1]) / 2), b) for b in boxes)}
    edges: dict[Point, list[Point]] = defaultdict(list)
    for i, j in sorted(covered):
        x0, x1, y0, y1 = xs[i], xs[i + 1], ys[j], ys[j + 1]
        if (i, j + 1) not in covered:
            edges[(x0, y1)].append((x1, y1))
        if (i + 1, j) not in covered:
            edges[(x1, y1)].append((x1, y0))
        if (i, j - 1) not in covered:
            edges[(x1, y0)].append((x0, y0))
        if (i - 1, j) not in covered:
            edges[(x0, y0)].append((x0, y1))
    return edges


def straighten(ring: Ring) -> Ring:
    kept = []
    for k, point in enumerate(ring):
        before, after = ring[k - 1], ring[(k + 1) % len(ring)]
        if (before[0] == point[0] == after[0]) or (before[1] == point[1] == after[1]):
            continue
        kept.append(point)
    return kept


def outline(boxes: Sequence[Box]) -> Ring:
    edges = cell_edges(boxes)
    rings: list[Ring] = []
    while edges:
        start = next(iter(edges))
        ring = [start]
        current = edges[start].pop()
        while current != start:
            ring.append(current)
            current = edges[current].pop()
        for key in [k for k, v in edges.items() if not v]:
            del edges[key]
        rings.append(ring)
    shell = straighten(min(rings, key=signed_area))
    return [(x + SHIFT, y + SHIFT) for x, y in shell]


@dataclass(frozen=True)
class Frame:
    lat: float
    lon: float
    kx: float
    ky: float

    def xy(self, lat: float, lon: float) -> Point:
        return (lon - self.lon) * self.kx, (lat - self.lat) * self.ky


def frame_at(lat: float, lon: float) -> Frame:
    phi = math.radians(lat)
    ky = 111132.954 - 559.822 * math.cos(2 * phi) + 1.175 * math.cos(4 * phi)
    kx = 111412.84 * math.cos(phi) - 93.5 * math.cos(3 * phi) + 0.118 * math.cos(5 * phi)
    return Frame(lat, lon, kx, ky)


def signed_area(ring: Sequence[Point]) -> float:
    return sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(ring, [*ring[1:], ring[0]])) / 2


def polygon_area(polygon: Polygon) -> float:
    return abs(signed_area(polygon[0])) - sum(abs(signed_area(r)) for r in polygon[1:])


def bounds(points: Iterable[Point]) -> Box:
    xs, ys = zip(*points)
    return min(xs), min(ys), max(xs), max(ys)


def overlaps(a: Box, b: Box) -> bool:
    return a[0] <= b[2] and b[0] <= a[2] and a[1] <= b[3] and b[1] <= a[3]


def point_in_ring(point: Point, ring: Sequence[Point]) -> bool:
    x, y = point
    inside = False
    for (ax, ay), (bx, by) in zip(ring, [*ring[1:], ring[0]]):
        if (ay > y) != (by > y) and x < (bx - ax) * (y - ay) / (by - ay) + ax:
            inside = not inside
    return inside


def point_in_polygon(point: Point, polygon: Polygon) -> bool:
    return sum(point_in_ring(point, ring) for ring in polygon) % 2 == 1


def segment_distance(p: Point, a: Point, b: Point) -> float:
    dx, dy = b[0] - a[0], b[1] - a[1]
    length = dx * dx + dy * dy
    if length == 0:
        return math.dist(p, a)
    t = max(0.0, min(1.0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length))
    return math.dist(p, (a[0] + t * dx, a[1] + t * dy))


def centroid(ring: Ring) -> Point:
    area = cx = cy = 0.0
    for (ax, ay), (bx, by) in zip(ring, [*ring[1:], ring[0]]):
        weight = ax * by - bx * ay
        area += weight
        cx += (ax + bx) * weight
        cy += (ay + by) * weight
    if abs(area) < 1e-9:
        return sum(p[0] for p in ring) / len(ring), sum(p[1] for p in ring) / len(ring)
    return cx / (3 * area), cy / (3 * area)


def scanline(polygon: Polygon, y: float) -> Point | None:
    xs = sorted(ax + (y - ay) * (bx - ax) / (by - ay)
                for ring in polygon for (ax, ay), (bx, by) in zip(ring, [*ring[1:], ring[0]]) if (ay > y) != (by > y))
    spans = [(xs[k + 1] - xs[k], (xs[k] + xs[k + 1]) / 2) for k in range(0, len(xs) - 1, 2)]
    return (max(spans)[1], y) if spans else None


def interior(polygon: Polygon) -> Point:
    centre = centroid(polygon[0])
    if point_in_polygon(centre, polygon):
        return centre
    low, high = bounds(polygon[0])[1::2]
    for y in (centre[1] + 1e-6, (low + high) / 2 + 1e-6):
        found = scanline(polygon, y)
        if found is not None:
            return found
    return polygon[0][0]


def midpoint(points: Sequence[Point]) -> Point:
    lengths = [math.dist(a, b) for a, b in zip(points, points[1:])]
    remaining = sum(lengths) / 2
    for (a, b), length in zip(zip(points, points[1:]), lengths):
        if length >= remaining and length > 0:
            t = remaining / length
            return a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])
        remaining -= length
    return points[0]


def length_of(points: Sequence[Point]) -> float:
    return sum(math.dist(a, b) for a, b in zip(points, points[1:]))


def cross(a: Point, b: Point, c: Point, d: Point) -> tuple[float, float, Point] | None:
    if c[0] == d[0]:
        x = c[0]
        if (a[0] < x) == (b[0] < x):
            return None
        s = (x - a[0]) / (b[0] - a[0])
        y = a[1] + s * (b[1] - a[1])
        f = (y - c[1]) / (d[1] - c[1])
        return (s, f, (x, y)) if 0 <= f < 1 else None
    y = c[1]
    if (a[1] < y) == (b[1] < y):
        return None
    s = (y - a[1]) / (b[1] - a[1])
    x = a[0] + s * (b[0] - a[0])
    f = (x - c[0]) / (d[0] - c[0])
    return (s, f, (x, y)) if 0 <= f < 1 else None


@dataclass(frozen=True)
class Region:
    ring: tuple[Point, ...]
    starts: tuple[float, ...]
    perimeter: float
    box: Box

    @staticmethod
    def of(ring: Sequence[Point]) -> Region:
        starts = []
        total = 0.0
        for a, b in zip(ring, [*ring[1:], ring[0]]):
            starts.append(total)
            total += math.dist(a, b)
        return Region(tuple(ring), tuple(starts), total, bounds(ring))

    def contains(self, point: Point) -> bool:
        return in_box(point, self.box) and point_in_ring(point, self.ring)

    def crossings(self, a: Point, b: Point) -> list[tuple[float, float, Point]]:
        box = self.box
        if max(a[0], b[0]) < box[0] or min(a[0], b[0]) > box[2] or max(a[1], b[1]) < box[1] or min(a[1], b[1]) > box[3]:
            return []
        hits = []
        count = len(self.ring)
        for k in range(count):
            start, end = self.ring[k], self.ring[(k + 1) % count]
            hit = cross(a, b, start, end)
            if hit is not None:
                s, f, point = hit
                hits.append((s, self.starts[k] + f * math.dist(start, end), point))
        hits.sort()
        return hits

    def between(self, t0: float, t1: float) -> list[Point]:
        marked = list(zip(self.starts, self.ring))
        if t0 < t1:
            return [p for s, p in marked if t0 < s < t1]
        return [p for s, p in marked if s > t0] + [p for s, p in marked if s < t1]

    def inside_box(self, box: Box) -> bool:
        return len(self.ring) == 4 and self.box[0] < box[0] and box[2] < self.box[2] and self.box[1] < box[1] and box[3] < self.box[3]


@dataclass
class Piece:
    points: list[Point]
    start: float | None
    end: float | None


def clip(points: Sequence[Point], region: Region) -> list[Piece]:
    if len(points) < 2:
        return []
    box = bounds(points)
    if not overlaps(box, region.box):
        return []
    if region.inside_box(box):
        return [Piece(list(points), None, None)]
    pieces: list[Piece] = []
    current = Piece([points[0]], None, None) if region.contains(points[0]) else None
    for a, b in zip(points, points[1:]):
        for _, t, point in region.crossings(a, b):
            if current is None:
                current = Piece([point], t, None)
                continue
            current.points.append(point)
            current.end = t
            pieces.append(current)
            current = None
        if current is not None:
            current.points.append(b)
    if current is not None:
        pieces.append(current)
    return pieces


def clip_ring(ring: Ring, region: Region) -> list[Piece]:
    pieces = clip([*ring, ring[0]], region)
    if len(pieces) > 1 and pieces[0].start is None and pieces[-1].end is None:
        last = pieces.pop()
        pieces[0] = Piece(last.points + pieces[0].points[1:], last.start, pieces[0].end)
    return pieces


@dataclass
class Span:
    points: list[Point]
    start: float
    end: float
    known: bool

    def flipped(self) -> Span:
        return Span(self.points[::-1], self.end, self.start, self.known)


def orient(spans: list[Span], water_first: bool) -> list[Span] | None:
    marks = sorted((t, k, which) for k, span in enumerate(spans) for which, t in enumerate((span.start, span.end)))
    entering: dict[tuple[int, int], bool] = {}
    water = water_first
    for _, k, which in marks:
        entering[(k, which)] = water
        water = not water
    oriented = []
    for k, span in enumerate(spans):
        enters, leaves = entering[(k, 0)], entering[(k, 1)]
        if enters == leaves:
            return None
        if enters:
            oriented.append(span)
        elif span.known:
            return None
        else:
            oriented.append(span.flipped())
    return oriented


def assemble(spans: list[Span], region: Region) -> list[Ring] | None:
    order = sorted(range(len(spans)), key=lambda k: spans[k].start)
    starts = [spans[k].start for k in order]
    used = [False] * len(spans)
    rings: list[Ring] = []
    for first in order:
        if used[first]:
            continue
        ring: Ring = []
        current = first
        while True:
            used[current] = True
            span = spans[current]
            ring.extend(span.points)
            following = order[bisect_right(starts, span.end) % len(order)]
            ring.extend(region.between(span.end, spans[following].start))
            if following == first:
                break
            if used[following]:
                return None
            current = following
        rings.append(ring)
    return rings


def nest(outers: list[Ring], holes: list[Ring]) -> list[Polygon]:
    polygons = [[ring] for ring in outers if len(ring) >= 3]
    areas = [abs(signed_area(p[0])) for p in polygons]
    for hole in holes:
        owners = [k for k, p in enumerate(polygons) if point_in_ring(hole[0], p[0])]
        if owners:
            polygons[min(owners, key=lambda k: areas[k])].append(hole)
    return polygons


def inside(points: Points, rings: Sequence[Ring]) -> Mask:
    result = np.zeros(len(points), dtype=bool)
    if not len(points) or not rings:
        return result
    x, y = points[:, 0:1], points[:, 1:2]
    step = max(1, 2_000_000 // len(points))
    for ring in rings:
        corners = np.asarray(ring, dtype=np.float64)
        ax, ay = corners[:, 0], corners[:, 1]
        bx, by = np.roll(ax, -1), np.roll(ay, -1)
        for k in range(0, len(ax), step):
            cut = slice(k, k + step)
            straddle = (ay[cut] > y) != (by[cut] > y)
            with np.errstate(divide="ignore", invalid="ignore"):
                edge_x = (bx[cut] - ax[cut]) * (y - ay[cut]) / (by[cut] - ay[cut]) + ax[cut]
            result ^= ((straddle & (x < edge_x)).sum(axis=1) % 2).astype(bool)
    return result


def inside_any(points: Points, polygons: Sequence[Polygon]) -> Mask:
    result = np.zeros(len(points), dtype=bool)
    for polygon in polygons:
        result |= inside(points, polygon)
    return result


def as_points(points: Sequence[Point]) -> Points:
    return np.asarray(points, dtype=np.float64).reshape(-1, 2)


def thinned(points: Points, limit: int = EVIDENCE) -> Points:
    if len(points) <= limit:
        return points
    return points[:: math.ceil(len(points) / limit)]


@dataclass
class Evidence:
    land: Points
    water: Points

    def score(self, polygons: list[Polygon]) -> tuple[int, float]:
        rings = [ring for polygon in polygons for ring in polygon]
        wet = int(inside(self.land, rings).sum())
        dry = int((~inside(self.water, rings)).sum())
        return wet + dry, sum(polygon_area(p) for p in polygons)


@dataclass
class Shape:
    closed: list[Ring]
    chains: list[list[Point]]
    known: bool


@dataclass
class Cutting:
    spans: list[Span] = field(default_factory=list)
    outers: list[Ring] = field(default_factory=list)
    holes: list[Ring] = field(default_factory=list)
    covered: bool = False
    hidden: bool = False


def cut_closed(ring: Ring, region: Region, cutting: Cutting) -> None:
    if len(ring) < 3 or not overlaps(bounds(ring), region.box):
        return
    pieces = clip_ring(ring, region)
    clockwise = signed_area(ring) < 0
    if not pieces:
        if point_in_ring(region.ring[0], ring):
            cutting.covered |= clockwise
            cutting.hidden |= not clockwise
        return
    if len(pieces) == 1 and pieces[0].start is None:
        (cutting.outers if clockwise else cutting.holes).append(ring)
        return
    cutting.spans += [Span(p.points, p.start, p.end, True) for p in pieces if p.start is not None and p.end is not None]


def cut_shape(shape: Shape, region: Region, evidence: Evidence, default: bool = False) -> list[Polygon] | None:
    cutting = Cutting()
    for ring in shape.closed:
        cut_closed(ring, region, cutting)
    for chain in shape.chains:
        cutting.spans += [Span(p.points, p.start, p.end, shape.known) for p in clip(chain, region)
                          if p.start is not None and p.end is not None]
    if not cutting.spans:
        whole = (cutting.covered or default) and not cutting.hidden
        return nest(cutting.outers + ([list(region.ring)] if whole else []), cutting.holes)
    candidates = []
    for water_first in (False, True):
        oriented = orient(cutting.spans, water_first)
        rings = assemble(oriented, region) if oriented is not None else None
        if rings is not None:
            candidates.append(nest(rings + cutting.outers, cutting.holes))
    if not candidates:
        return None
    return min(candidates, key=evidence.score)


def join(ways: Sequence[list[int]], directed: bool) -> tuple[list[list[int]], list[list[int]]]:
    chains = [list(w) for w in ways if len(w) >= 2]
    closed: list[list[int]] = []
    opened: list[list[int]] = []
    while chains:
        chain = chains.pop()
        grown = True
        while chain[0] != chain[-1] and grown:
            grown = False
            for k, other in enumerate(chains):
                if other[0] == chain[-1]:
                    chain = chain + other[1:]
                elif other[-1] == chain[0]:
                    chain = other + chain[1:]
                elif not directed and other[-1] == chain[-1]:
                    chain = chain + other[-2::-1]
                elif not directed and other[0] == chain[0]:
                    chain = other[::-1] + chain[1:]
                else:
                    continue
                chains.pop(k)
                grown = True
                break
        (closed if chain[0] == chain[-1] and len(chain) >= 4 else opened).append(chain)
    return closed, opened


def oriented_ring(points: list[Point], hole: bool) -> Ring:
    ring = points[:-1] if points[0] == points[-1] else points
    return ring[::-1] if (signed_area(ring) > 0) != hole else ring


def num(value: float) -> float | int:
    rounded = round(value, 1)
    return int(rounded) if rounded == int(rounded) else rounded


def where(point: Point) -> list[float | int]:
    return [num(point[0]), num(-point[1])]


def clean(text: str, limit: int = 120) -> str:
    return CONTROL.sub("", text).strip()[:limit]


def simplify_pinned(points: Sequence[Point], pinned: AbstractSet[Point]) -> list[Point]:
    cuts = [0, *(k for k in range(1, len(points) - 1) if points[k] in pinned), len(points) - 1]
    out: list[Point] = [points[0]]
    for low, high in zip(cuts, cuts[1:]):
        out += simplify(points[low:high + 1])[1:]
    return out


def simplify(points: Sequence[Point], tolerance: float = TOLERANCE) -> list[Point]:
    if len(points) < 3:
        return list(points)
    keep = [False] * len(points)
    keep[0] = keep[-1] = True
    stack = [(0, len(points) - 1)]
    while stack:
        low, high = stack.pop()
        best, index = 0.0, -1
        for k in range(low + 1, high):
            distance = segment_distance(points[k], points[low], points[high])
            if distance > best:
                best, index = distance, k
        if best > tolerance:
            keep[index] = True
            stack += [(low, index), (index, high)]
    return [p for p, kept in zip(points, keep) if kept]


def simplify_ring(ring: Ring) -> Ring:
    simpler = simplify([*ring, ring[0]])[:-1]
    return simpler if len(simpler) >= 3 else ring


def encode(points: Sequence[Point], closed: bool = False) -> list[int]:
    cells: list[tuple[int, int]] = []
    for x, n in points:
        cell = (round(x * 10), round(-n * 10))
        if not cells or cell != cells[-1]:
            cells.append(cell)
    if closed and len(cells) > 1 and cells[0] == cells[-1]:
        cells.pop()
    out: list[int] = []
    px = pz = 0
    for qx, qz in cells:
        out += (qx - px, qz - pz)
        px, pz = qx, qz
    return out


def decode(values: Sequence[object]) -> list[Point]:
    numbers = [v for v in values if isinstance(v, int)]
    points: list[Point] = []
    x = z = 0
    for k in range(0, len(numbers) - 1, 2):
        x += numbers[k]
        z += numbers[k + 1]
        points.append((x / 10, z / 10))
    return points


def encode_polygon(polygon: Polygon) -> list[list[int]] | None:
    rings = []
    for k, ring in enumerate(polygon):
        simpler = simplify_ring(ring)
        if (signed_area(simpler) > 0) != (k == 0):
            simpler = simpler[::-1]
        coded = encode(simpler, closed=True)
        if len(coded) >= 6:
            rings.append(coded)
        elif k == 0:
            return None
    return rings


def encode_line(points: Sequence[Point], pinned: AbstractSet[Point] = frozenset()) -> list[int] | None:
    coded = encode(simplify_pinned(points, pinned))
    return coded if len(coded) >= 4 else None


def parse_length(text: str | None) -> float | None:
    if not text:
        return None
    value = text.strip().lower()
    if len(value) > 32:
        return None
    value = THOUSANDS.sub(lambda m: m.group(0).replace(",", ""), value).replace(",", ".")
    metres: float | None = None
    if match := FEET_INCHES.fullmatch(value):
        metres = float(match[1]) * 0.3048 + float(match[2]) * 0.0254
    elif match := FEET.fullmatch(value):
        metres = float(match[1]) * 0.3048
    elif match := METRES.fullmatch(value):
        metres = float(match[1])
    if metres is None or not 0 < metres <= 1000:
        return None
    return metres


def parse_count(text: str | None, limit: float) -> float | None:
    match = LEVELS.match(text.strip()) if text else None
    if match is None:
        return None
    value = float(match[1])
    return value if 0 <= value <= limit else None


def layer_of(tags: Tags) -> int:
    value = tags.get("layer", "")
    return max(-5, min(5, int(value))) if re.fullmatch(r"-?[0-9]{1,2}", value) else 0


def flagged(tags: Tags, key: str) -> bool:
    return tags.get(key, "no") not in ("no", "false", "0")


def tunnelled(tags: Tags) -> bool:
    return flagged(tags, "tunnel") and tags.get("tunnel") != "building_passage"


def deck(tags: Tags, lifted: bool) -> float:
    layer = layer_of(tags)
    if flagged(tags, "bridge"):
        return LAYER * max(1, layer)
    if tunnelled(tags):
        return -LAYER * max(1, -layer)
    if lifted and layer > 0:
        return LAYER * layer
    return 0.0


def names(tags: Tags, item: Json, key: str = "name") -> None:
    name = clean(tags.get(key, ""))
    if name:
        item["n"] = name
    english = clean(tags.get("name:en", ""))
    if english and english != name and key == "name":
        item["ne"] = english


def own_height(tags: Tags) -> tuple[float, str] | None:
    height = parse_length(tags.get("height")) or parse_length(tags.get("building:height"))
    if height is not None:
        return height, "tag"
    levels = parse_count(tags.get("building:levels"), 200)
    if not levels:
        return None
    roof = parse_count(tags.get("roof:levels"), 20) or 0.0
    return (levels + roof) * LEVEL, "levels"


def base_height(tags: Tags) -> float:
    height = parse_length(tags.get("min_height"))
    if height is not None:
        return height
    return (parse_count(tags.get("building:min_level"), 200) or 0.0) * LEVEL


def water_kind(tags: Tags) -> str | None:
    if flagged(tags, "covered") or flagged(tags, "tunnel") or tags.get("location") == "underground":
        return None
    if tags.get("natural") == "water":
        return clean(tags.get("water") or "water", 24)
    if tags.get("waterway") == "riverbank":
        return "river"
    if tags.get("waterway") == "dock":
        return "dock"
    if tags.get("landuse") in ("basin", "reservoir"):
        return tags["landuse"]
    return None


def green_kind(tags: Tags) -> str | None:
    return next((kind for key, value, kind in GREEN if tags.get(key) == value), None)


def surface_kind(tags: Tags, relation: bool) -> str | None:
    if tags.get("man_made") in ("pier", "bridge"):
        return tags["man_made"]
    if tags.get("highway") == "pedestrian" and (relation or tags.get("area") == "yes"):
        return "plaza"
    if tags.get("place") == "square":
        return "plaza"
    return None


def land_kind(tags: Tags, relation: bool) -> str | None:
    return LAND_USE.get(tags.get("landuse", ""))


def loose_surface(tags: Tags, kind: str) -> str | None:
    surface = tags.get("surface")
    if surface is None and kind == "track":
        return "dirt"
    return LOOSE_SURFACE.get(surface or "")


def road_class(tags: Tags) -> str | None:
    highway = tags.get("highway", "")
    return highway if highway in ROAD_WIDTH and tags.get("area") != "yes" else None


def path_class(tags: Tags) -> str | None:
    if tags.get("area") == "yes" or tags.get("indoor") == "yes":
        return None
    highway = tags.get("highway")
    if highway == "footway":
        sub = tags.get("footway", "")
        return sub if sub in ("sidewalk", "crossing") else "footway"
    if highway in ("path", "steps", "cycleway", "bridleway"):
        return highway
    return "pier" if tags.get("man_made") == "pier" else None


def rail_class(tags: Tags) -> str | None:
    railway = tags.get("railway", "")
    return railway if railway in RAIL else None


def station_kind(tags: Tags) -> str | None:
    railway = tags.get("railway")
    if railway not in ("station", "halt", "tram_stop") and tags.get("public_transport") != "station":
        return None
    if railway == "tram_stop":
        return "tram"
    station = tags.get("station", "")
    if station in ("subway", "light_rail", "monorail", "funicular"):
        return station
    if tags.get("subway") == "yes":
        return "subway"
    if tags.get("light_rail") == "yes":
        return "light_rail"
    if tags.get("bus") == "yes" and tags.get("train") != "yes" and railway is None:
        return None
    return "train"


def place_category(tags: Tags) -> tuple[str, str] | None:
    amenity = tags.get("amenity", "")
    if amenity in ORDER_AMENITIES:
        return amenity, amenity
    if tags.get("healthcare") == "pharmacy":
        return "pharmacy", "pharmacy"
    if tags.get("tourism") in HOTELS:
        return "hotel", tags["tourism"]
    for key in ("shop", "office"):
        if tags.get(key, "no") not in ("no", "vacant"):
            return key, clean(tags[key], 32)
    if tags.get("leisure") == "park":
        return "park", "park"
    if tags.get("place") == "square":
        return "square", "square"
    return None


def landmark_kind(tags: Tags) -> str | None:
    tourism = tags.get("tourism", "")
    if tourism in ("attraction", "artwork", "museum"):
        return tourism
    if tags.get("leisure") == "stadium" or tags.get("building") == "stadium":
        return "stadium"
    if tags.get("man_made") == "bridge":
        return "bridge"
    if tags.get("amenity") == "fountain" or tags.get("water") == "fountain":
        return "fountain"
    if tags.get("natural") == "water" and "fountain" in tags.get("name", "").lower():
        return "fountain"
    return None


def address(tags: Tags) -> str:
    number, street = clean(tags.get("addr:housenumber", ""), 16), clean(tags.get("addr:street", ""), 80)
    return f"{number} {street}" if number and street else ""


@dataclass
class Building:
    ident: str
    tags: Tags
    polygon: Polygon
    point: Point
    area: float
    part: bool
    height: float = 0.0
    base: float = 0.0
    source: str = ""
    parent: str = ""
    parts: int = 0
    skip: bool = False


@dataclass
class Feature:
    ident: str
    tags: Tags
    point: Point
    polygon: Polygon | None


class Grid:
    def __init__(self, buildings: Sequence[Building]) -> None:
        self.buildings = list(buildings)
        self.cells: dict[tuple[int, int], list[int]] = defaultdict(list)
        for k, building in enumerate(self.buildings):
            x0, y0, x1, y1 = bounds(building.polygon[0])
            for gx in range(math.floor(x0 / GRID), math.floor(x1 / GRID) + 1):
                for gy in range(math.floor(y0 / GRID), math.floor(y1 / GRID) + 1):
                    self.cells[(gx, gy)].append(k)

    def at(self, point: Point, exclude: str = "") -> Building | None:
        cell = (math.floor(point[0] / GRID), math.floor(point[1] / GRID))
        found = [self.buildings[k] for k in self.cells.get(cell, ())
                 if self.buildings[k].ident != exclude and point_in_polygon(point, self.buildings[k].polygon)]
        return min(found, key=lambda b: b.area) if found else None


class Area:
    def __init__(self, store: Store, boxes: Sequence[Box], index: int) -> None:
        west, south = min(b[0] for b in boxes), min(b[1] for b in boxes)
        east, north = max(b[2] for b in boxes), max(b[3] for b in boxes)
        self.store = store
        self.index = index
        self.boxes = list(boxes)
        self.bounds = (south, west, north, east)
        self.frame = frame_at(round((south + north) / 2, 7), round((west + east) / 2, 7))
        self.region = Region.of([self.frame.xy(lat, lon) for lon, lat in outline(boxes)])
        self.xy = {ident: self.frame.xy(lat, lon) for ident, (lat, lon, _) in store.nodes.items()}
        self.notes: Counter[str] = Counter()

    def points(self, refs: Sequence[int]) -> list[Point] | None:
        try:
            return [self.xy[r] for r in refs]
        except KeyError:
            return None

    def way_refs(self, ident: int) -> list[int]:
        way = self.store.ways.get(ident)
        return way[1] if way is not None else []

    def way_shape(self, refs: list[int]) -> Shape | None:
        points = self.points(refs)
        if points is None or len(points) < 4 or refs[0] != refs[-1]:
            return None
        return Shape([oriented_ring(points, False)], [], False)

    def relation_shape(self, members: Sequence[Member]) -> Shape:
        shape = Shape([], [], False)
        for hole in (False, True):
            ways = [self.way_refs(ref) for kind, ref, role in members
                    if kind == "way" and (role == "inner") == hole and role in ("outer", "inner", "")]
            closed, opened = join([w for w in ways if w], directed=False)
            for refs in closed:
                points = self.points(refs)
                if points is not None:
                    shape.closed.append(oriented_ring(points, hole))
            for refs in opened:
                points = self.points(refs)
                if points is not None:
                    shape.chains.append(points)
        return shape

    def multipolygons(self) -> Iterator[tuple[int, Tags, Shape]]:
        for ident, (_, members, tags) in sorted(self.store.relations.items()):
            if tags.get("type") == "multipolygon":
                yield ident, tags, self.relation_shape(members)

    def closed_ways(self) -> Iterator[tuple[int, Tags, Shape]]:
        for ident, (_, refs, tags) in sorted(self.store.ways.items()):
            if tags and len(refs) >= 4 and refs[0] == refs[-1]:
                shape = self.way_shape(refs)
                if shape is not None:
                    yield ident, tags, shape

    def features(self, wanted: Callable[[Tags], bool]) -> Iterator[Feature]:
        for ident, tags in sorted(self.store.node_tags.items()):
            if wanted(tags) and ident in self.xy:
                yield Feature(f"n{ident}", tags, self.xy[ident], None)
        for ident, (_, refs, tags) in sorted(self.store.ways.items()):
            if not tags or not wanted(tags):
                continue
            points = self.points(refs)
            if points is None or len(points) < 2:
                continue
            if refs[0] == refs[-1] and len(points) >= 4:
                polygon = [oriented_ring(points, False)]
                yield Feature(f"w{ident}", tags, interior(polygon), polygon)
            else:
                yield Feature(f"w{ident}", tags, midpoint(points), None)
        for ident, (_, members, tags) in sorted(self.store.relations.items()):
            if tags.get("type") != "multipolygon" or not wanted(tags):
                continue
            polygons = nest(*split(self.relation_shape(members).closed))
            if polygons:
                biggest = max(polygons, key=polygon_area)
                yield Feature(f"r{ident}", tags, interior(biggest), biggest)


def split(rings: list[Ring]) -> tuple[list[Ring], list[Ring]]:
    return [r for r in rings if signed_area(r) < 0], [r for r in rings if signed_area(r) > 0]


def underground(tags: Tags) -> bool:
    if tags.get("location") == "underground" or tags.get("parking") == "underground":
        return True
    buried = layer_of(tags) < 0 and tags.get("level", "").startswith("-")
    return buried and not (tags.get("height") or tags.get("building:levels"))


def building_tags(tags: Tags) -> bool:
    if underground(tags):
        return False
    return tags.get("building", "no") not in ("no", "entrance") or tags.get("building:part", "no") != "no"


def collect_buildings(area: Area) -> list[Building]:
    found: list[Building] = []
    claimed: set[int] = set()
    for ident, tags, shape in area.multipolygons():
        if not building_tags(tags):
            continue
        claimed |= {ref for kind, ref, role in area.store.relations[ident][1] if kind == "way" and role != "inner"}
        if shape.chains:
            area.notes["openBuildingRelations"] += 1
        found += make_buildings(f"r{ident}", tags, shape, area)
    for ident, tags, shape in area.closed_ways():
        if building_tags(tags) and not (ident in claimed and "building" in tags):
            found += make_buildings(f"w{ident}", tags, shape, area)
    return found


def make_buildings(ident: str, tags: Tags, shape: Shape, area: Area) -> list[Building]:
    made = []
    for polygon in nest(*split(shape.closed)):
        point = interior(polygon)
        if not area.region.contains(point):
            continue
        part = tags.get("building:part", "no") != "no"
        made.append(Building(ident, tags, polygon, point, polygon_area(polygon), part))
    return made


def part_links(area: Area) -> dict[str, str]:
    links: dict[str, str] = {}
    for _, (_, members, tags) in sorted(area.store.relations.items()):
        if tags.get("type") != "building":
            continue
        outlines = [f"{kind[0]}{ref}" for kind, ref, role in members if role == "outline" and kind in ("way", "relation")]
        if len(outlines) != 1:
            continue
        for kind, ref, role in members:
            if role == "part" and kind in ("way", "relation"):
                links[f"{kind[0]}{ref}"] = outlines[0]
    return links


def link_parts(outlines: list[Building], parts: list[Building], area: Area) -> dict[str, list[Building]]:
    grid = Grid(outlines)
    by_id = {b.ident: b for b in outlines}
    explicit = part_links(area)
    children: dict[str, list[Building]] = defaultdict(list)
    for part in parts:
        owner = by_id.get(explicit.get(part.ident, "")) or grid.at(part.point, part.ident)
        if owner is None:
            continue
        part.parent = owner.ident
        children[owner.ident].append(part)
    return children


def coverage(outline_building: Building, parts: Sequence[Building]) -> float:
    x0, y0, x1, y1 = bounds(outline_building.polygon[0])
    step = max(math.sqrt(outline_building.area / 400), 0.25)
    xs, ys = np.arange(x0 + step / 2, x1, step), np.arange(y0 + step / 2, y1, step)
    grid = np.stack(np.meshgrid(xs, ys), axis=-1).reshape(-1, 2).astype(np.float64)
    within = inside(grid, outline_building.polygon)
    if not within.any():
        return 0.0
    covered = inside_any(grid, [p.polygon for p in parts])
    return float((covered & within).sum()) / float(within.sum())


def jitter(ident: str) -> float:
    digest = hashlib.sha256(ident.encode()).digest()
    return 0.85 + 0.3 * int.from_bytes(digest[:4], "big") / 2**32


def estimator(known: Sequence[Building]) -> Callable[[Building], float]:
    buckets: dict[int, list[float]] = defaultdict(list)
    for building in known:
        buckets[int(math.log2(max(building.area, 1.0)))].append(building.height)
    medians = {k: median(v) for k, v in buckets.items() if len(v) >= 12}

    def estimate(building: Building) -> float:
        kind = building.tags.get("building:part" if building.part else "building", "yes")
        if kind in SMALL_KINDS:
            return SMALL_KINDS[kind]
        bucket = int(math.log2(max(building.area, 1.0)))
        if kind in KIND_LEVELS and bucket not in medians:
            guess = KIND_LEVELS[kind] * LEVEL
        elif bucket in medians:
            guess = medians[bucket]
        else:
            guess = 1.2 * LEVEL * max(1.0, min(8.0, math.log2(max(building.area, 2.0)) - 4))
        return max(2.5, min(TALL - 1, guess * jitter(building.ident)))

    return estimate


def settle_heights(outlines: list[Building], parts: list[Building], children: dict[str, list[Building]]) -> None:
    everyone = outlines + parts
    for building in everyone:
        own = own_height(building.tags)
        building.base = base_height(building.tags)
        if own is not None:
            building.height, building.source = own
    for building in outlines:
        group = children.get(building.ident, [])
        building.parts = len(group)
        tops = [p.height for p in group if p.source]
        if not building.source and tops:
            building.height, building.source = max(tops), "parts"
        for part in group:
            if not part.source and building.source in ("tag", "levels"):
                part.height, part.source = building.height, "outline"
    estimate = estimator([b for b in outlines if b.source in ("tag", "levels")])
    for building in everyone:
        if not building.source:
            building.height, building.source = estimate(building), "estimate"
        if building.height <= building.base:
            building.base = 0.0 if building.base >= building.height + LEVEL else building.base
            building.height = max(building.height, building.base + LEVEL)


def buildings_layer(area: Area) -> tuple[list[Building], list[Building]]:
    everything = collect_buildings(area)
    outlines = [b for b in everything if not b.part]
    parts = [b for b in everything if b.part]
    children = link_parts(outlines, parts, area)
    settle_heights(outlines, parts, children)
    for building in outlines:
        group = children.get(building.ident, [])
        building.skip = bool(group) and coverage(building, group) >= PART_COVER
    return outlines, parts


def building_json(building: Building) -> Json | None:
    geometry = encode_polygon(building.polygon)
    if geometry is None:
        return None
    tags = building.tags
    item: Json = {"id": building.ident, "g": geometry, "h": num(building.height), "hs": building.source}
    if building.base > 0:
        item["mh"] = num(building.base)
    item["k"] = clean(tags.get("building:part" if building.part else "building", "yes"), 32)
    names(tags, item)
    levels = parse_count(tags.get("building:levels"), 200)
    if levels:
        item["lv"] = num(levels)
    for key, tag in (("c", "building:colour"), ("m", "building:material"), ("rs", "roof:shape"),
                     ("rc", "roof:colour"), ("rm", "roof:material")):
        if tags.get(tag):
            item[key] = clean(tags[tag], 32)
    if "c" not in item and tags.get("colour"):
        item["c"] = clean(tags["colour"], 32)
    roof = parse_length(tags.get("roof:height"))
    if roof is not None:
        item["rh"] = num(roof)
    if building.part and building.parent:
        item["of"] = building.parent
    if building.parts:
        item["parts"] = building.parts
    if building.skip:
        item["skip"] = 1
    return item


def evidence_for(area: Area, outlines: Sequence[Building], green: bool = False) -> Evidence:
    land = [b.point for b in outlines]
    water: list[Point] = []
    for _, refs, tags in area.store.ways.values():
        if road_class(tags) and not flagged(tags, "bridge") and not tunnelled(tags) and layer_of(tags) == 0:
            land += [area.xy[r] for r in refs if r in area.xy]
        elif not green and tags.get("waterway") in WATERWAY_WIDTH and not tunnelled(tags):
            water += [area.xy[r] for r in refs if r in area.xy]
    region = [list(area.region.ring)]
    land_points, water_points = as_points(land), as_points(water)
    return Evidence(thinned(land_points[inside(land_points, region)]),
                    thinned(water_points[inside(water_points, region)]))


def coastline(area: Area) -> Shape:
    ways = [refs for _, refs, tags in area.store.ways.values() if tags.get("natural") == "coastline"]
    closed, opened = join(sorted(ways), directed=True)
    shape = Shape([], [], True)
    for refs in closed:
        points = area.points(refs)
        if points is not None:
            shape.closed.append(points[:-1])
    for refs in opened:
        points = area.points(refs)
        if points is not None:
            shape.chains.append(points)
    return shape


def sea_default(shape: Shape, region: Region) -> bool:
    if any(region.contains(ring[0]) and signed_area(ring) > 0 for ring in shape.closed):
        return True
    centre = ((region.box[0] + region.box[2]) / 2, (region.box[1] + region.box[3]) / 2)
    best: tuple[float, Point, Point] | None = None
    for chain in shape.chains + [[*ring, ring[0]] for ring in shape.closed]:
        for a, b in zip(chain, chain[1:]):
            distance = segment_distance(centre, a, b)
            if best is None or distance < best[0]:
                best = (distance, a, b)
    if best is None:
        return False
    _, a, b = best
    return (b[0] - a[0]) * (centre[1] - a[1]) - (b[1] - a[1]) * (centre[0] - a[0]) < 0


def polygon_items(ident: str, kind: str, tags: Tags, polygons: list[Polygon], key: str = "k") -> list[Json]:
    made = []
    for polygon in polygons:
        geometry = encode_polygon(polygon)
        if geometry is None or polygon_area(polygon) < 1.0:
            continue
        item: Json = {"id": ident, key: kind}
        names(tags, item)
        layer = layer_of(tags)
        if layer:
            item["l"] = layer
        item["g"] = geometry
        made.append(item)
    return made


@dataclass
class Cut:
    ident: str
    kind: str
    tags: Tags
    polygons: list[Polygon]


def area_shapes(area: Area, classify: Callable[[Tags, bool], str | None]) -> Iterator[tuple[str, str, Tags, Shape]]:
    for ident, tags, shape in area.multipolygons():
        kind = classify(tags, True)
        if kind:
            yield f"r{ident}", kind, tags, shape
    for ident, tags, shape in area.closed_ways():
        kind = classify(tags, False)
        if kind:
            yield f"w{ident}", kind, tags, shape


def cut_all(area: Area, classify: Callable[[Tags, bool], str | None], evidence: Evidence) -> list[Cut]:
    cuts = []
    for ident, kind, tags, shape in area_shapes(area, classify):
        polygons = cut_shape(shape, area.region, evidence)
        if polygons is None:
            area.notes[f"unassembled:{ident}"] += 1
            continue
        if polygons:
            cuts.append(Cut(ident, kind, tags, polygons))
    return cuts


def centrelines(area: Area) -> list[tuple[Tags, Points]]:
    found = []
    for _, refs, tags in area.store.ways.values():
        if tags.get("waterway") in WATERWAY_WIDTH and tags.get("name"):
            points = area.points(refs)
            if points:
                found.append((tags, as_points(points)))
    return found


def river_names(area: Area, cuts: list[Cut]) -> None:
    lines = centrelines(area)
    for cut in cuts:
        if cut.tags.get("name") or cut.kind not in ("river", "canal", "water", "stream"):
            continue
        votes: Counter[str] = Counter()
        english: dict[str, str] = {}
        for tags, vertices in lines:
            hits = int(inside_any(vertices, cut.polygons).sum())
            if hits:
                votes[tags["name"]] += hits
                english.setdefault(tags["name"], tags.get("name:en", ""))
        if votes:
            name = votes.most_common(1)[0][0]
            cut.tags = {**cut.tags, "name": name, **({"name:en": english[name]} if english[name] else {})}


def sea_name(area: Area, polygons: list[Polygon]) -> Tags:
    candidates = [f for f in area.features(lambda t: t.get("natural") in ("bay", "strait") or t.get("place") == "sea")
                  if f.tags.get("name")]
    inside_sea = [f for f in candidates if any(point_in_polygon(f.point, p) for p in polygons)]
    if not inside_sea:
        return {"name": "Sea"} if not candidates else {}
    best = min(inside_sea, key=lambda f: math.hypot(*f.point))
    return {k: v for k, v in best.tags.items() if k in ("name", "name:en")}


def water_layer(area: Area, evidence: Evidence) -> list[Cut]:
    cuts = cut_all(area, lambda tags, relation: water_kind(tags), evidence)
    river_names(area, cuts)
    shore = coastline(area)
    if shore.closed or shore.chains:
        polygons = cut_shape(shore, area.region, evidence, sea_default(shore, area.region))
        if polygons is None:
            area.notes["unassembled:coastline"] += 1
        elif polygons:
            cuts.append(Cut("coastline", "sea", sea_name(area, polygons), polygons))
    return cuts


def line_items(area: Area, refs: Sequence[int], base: Json,
               pinned: AbstractSet[Point] = frozenset()) -> tuple[list[Json], float]:
    points = area.points(refs)
    if points is None:
        return [], 0.0
    made, total = [], 0.0
    for piece in clip(points, area.region):
        geometry = encode_line(piece.points, pinned)
        if geometry is None:
            continue
        total += length_of(piece.points)
        made.append({**base, "g": geometry})
    return made, total


def oneway(tags: Tags, kind: str) -> int:
    value = tags.get("oneway", "")
    if value in ("yes", "1", "true", "-1"):
        return -1 if value == "-1" else 1
    if value == "no":
        return 0
    return 1 if tags.get("junction") in ("roundabout", "circular") or kind in ("motorway", "motorway_link") else 0


def road_width(tags: Tags, kind: str) -> float:
    width = parse_length(tags.get("width"))
    lanes = parse_count(tags.get("lanes"), 20)
    widest = 2 * lanes * LANE if lanes else 80
    if width is not None and 1 <= width <= widest:
        return width
    return lanes * LANE if lanes else ROAD_WIDTH[kind]


def grade(tags: Tags, item: Json, lifted: bool) -> None:
    if flagged(tags, "bridge"):
        item["b"] = 1
    if tunnelled(tags):
        item["t"] = 1
    layer = layer_of(tags)
    if layer:
        item["l"] = layer
    height = deck(tags, lifted)
    if height:
        item["y"] = num(height)


def road_base(ident: int, tags: Tags, kind: str) -> tuple[Json, bool]:
    item: Json = {"id": f"w{ident}", "c": kind}
    names(tags, item)
    item["w"] = num(road_width(tags, kind))
    loose = loose_surface(tags, kind)
    if loose:
        item["s"] = loose
    direction = oneway(tags, kind)
    if direction:
        item["o"] = 1
    grade(tags, item, False)
    return item, direction < 0


def path_base(ident: int, tags: Tags, kind: str) -> Json:
    item: Json = {"id": f"w{ident}", "c": kind}
    names(tags, item)
    width = parse_length(tags.get("width"))
    item["w"] = num(width if width is not None and 0.5 <= width <= 30 else PATH_WIDTH[kind])
    loose = loose_surface(tags, kind)
    if loose:
        item["s"] = loose
    grade(tags, item, False)
    return item


def rail_base(ident: int, tags: Tags, kind: str) -> Json:
    item: Json = {"id": f"w{ident}", "c": kind}
    names(tags, item)
    if flagged(tags, "bridge") or (layer_of(tags) > 0 and not tunnelled(tags)):
        item["e"] = 1
    grade(tags, item, True)
    service = tags.get("service")
    if service:
        item["s"] = clean(service, 24)
    return item


def waterway_base(ident: int, tags: Tags, kind: str) -> Json:
    item: Json = {"id": f"w{ident}", "k": kind}
    names(tags, item)
    width = parse_length(tags.get("width"))
    item["w"] = num(width if width is not None and 0.5 <= width <= 500 else WATERWAY_WIDTH[kind])
    if tunnelled(tags) or tags.get("tunnel") == "culvert":
        item["t"] = 1
    return item


@dataclass
class Lines:
    roads: list[Json] = field(default_factory=list)
    paths: list[Json] = field(default_factory=list)
    rail: list[Json] = field(default_factory=list)
    waterways: list[Json] = field(default_factory=list)
    rows: list[Json] = field(default_factory=list)
    rail_metres: float = 0.0


def street_junctions(area: Area) -> set[Point]:
    uses: Counter[int] = Counter()
    for _, refs, tags in area.store.ways.values():
        if tags and len(refs) > 1 and (road_class(tags) or path_class(tags)):
            uses.update(set(refs))
    return {area.xy[ref] for ref, count in uses.items() if count > 1 and ref in area.xy}


def lines_layer(area: Area) -> Lines:
    out = Lines()
    junctions = street_junctions(area)
    for ident, (_, refs, tags) in sorted(area.store.ways.items()):
        if not tags or len(refs) < 2:
            continue
        road, path, rail = road_class(tags), path_class(tags), rail_class(tags)
        waterway = tags.get("waterway", "")
        if road:
            base, backwards = road_base(ident, tags, road)
            out.roads += line_items(area, refs[::-1] if backwards else refs, base, junctions)[0]
        elif path and not (path == "pier" and refs[0] == refs[-1]):
            out.paths += line_items(area, refs, path_base(ident, tags, path), junctions)[0]
        elif rail:
            made, metres = line_items(area, refs, rail_base(ident, tags, rail))
            out.rail += made
            out.rail_metres += metres
        elif waterway in WATERWAY_WIDTH:
            out.waterways += line_items(area, refs, waterway_base(ident, tags, waterway))[0]
        elif row_kind(tags):
            out.rows += line_items(area, refs, row_base(ident, tags, row_kind(tags)))[0]
    return out


def row_kind(tags: Tags) -> str | None:
    if tags.get("natural") == "tree_row":
        return "trees"
    if tags.get("barrier") == "hedge":
        return "hedge"
    return None


def row_base(ident: int, tags: Tags, kind: str) -> Json:
    item: Json = {"id": f"w{ident}", "k": kind}
    height = parse_length(tags.get("height"))
    if height is not None and 0 < height <= ROW_TALLEST[kind]:
        item["h"] = num(height)
    return item


def deduped(found: list[tuple[int, Json, Point]], key: Callable[[Json], str]) -> list[Json]:
    kept: list[tuple[int, Json, Point]] = []
    for rank, item, point in sorted(found, key=lambda f: f[0]):
        reach = SPAN if item.get("k") == "bridge" else NEAR
        twin = next((k for k in kept if key(k[1]) == key(item) and math.dist(k[2], point) < reach), None)
        if twin is None:
            kept.append((rank, item, point))
            continue
        for extra in ("wd", "h", "b", "ne"):
            if extra in item and extra not in twin[1]:
                twin[1][extra] = item[extra]
    return [item for _, item, _ in sorted(kept, key=lambda k: str(k[1]["id"]))]


def stations_layer(area: Area) -> list[Json]:
    found = []
    for feature in area.features(lambda t: station_kind(t) is not None and bool(t.get("name"))):
        kind = station_kind(feature.tags)
        if kind is None or not area.region.contains(feature.point):
            continue
        item: Json = {"id": feature.ident, "k": kind}
        names(feature.tags, item)
        item["p"] = where(feature.point)
        rank = 0 if feature.ident[0] == "n" else 1
        found.append((rank, item, feature.point))
    return deduped(found, lambda i: f"{i.get('n')}|{i['k']}")


def trees_layer(area: Area) -> list[list[float | int]]:
    trees = []
    for ident, tags in sorted(area.store.node_tags.items()):
        if tags.get("natural") != "tree" or ident not in area.xy or not area.region.contains(area.xy[ident]):
            continue
        height = parse_length(tags.get("height"))
        trees.append([*where(area.xy[ident]), num(height if height is not None and height < 80 else 0)])
    return trees


def landmark_item(feature: Feature, kind: str, owner: Building | None) -> Json:
    item: Json = {"id": feature.ident, "k": kind}
    names(feature.tags, item)
    item["p"] = where(feature.point)
    height = parse_length(feature.tags.get("height"))
    if height is not None:
        item["h"] = num(height)
    elif owner is not None and owner.source != "estimate":
        item["h"] = num(owner.height)
    if owner is not None:
        item["b"] = owner.ident
    if re.fullmatch(r"Q[0-9]{1,12}", feature.tags.get("wikidata", "")):
        item["wd"] = feature.tags["wikidata"]
    return item


def landmarks_layer(area: Area, outlines: list[Building], parts: list[Building]) -> list[Json]:
    grid = Grid(outlines)
    by_id = {b.ident: b for b in outlines}
    by_id.update({p.ident: by_id.get(p.parent, p) for p in parts})
    found: list[tuple[int, Json, Point]] = []
    for feature in area.features(lambda t: bool(t.get("name")) and landmark_kind(t) is not None):
        kind = landmark_kind(feature.tags)
        if kind is None or not area.region.contains(feature.point):
            continue
        owner = by_id.get(feature.ident) or grid.at(feature.point)
        item = landmark_item(feature, kind, owner)
        found.append((0 if "b" in item else 1 if "wd" in item else 2, item, feature.point))
    for building in outlines:
        if building.tags.get("name") and building.height >= TALL and building.source != "estimate":
            item = landmark_item(Feature(building.ident, building.tags, building.point, building.polygon), "tower", building)
            found.append((0, item, building.point))
    for ident, (_, refs, tags) in sorted(area.store.ways.items()):
        if tags.get("bridge:name") and flagged(tags, "bridge"):
            points = area.points(refs)
            if points and area.region.contains(midpoint(points)):
                item = {"id": f"w{ident}", "k": "bridge", "n": clean(tags["bridge:name"]), "p": where(midpoint(points))}
                found.append((3, item, midpoint(points)))
    return deduped(found, lambda i: str(i.get("n", "")).lower())


def places_layer(area: Area, outlines: list[Building]) -> list[Json]:
    places: list[Json] = []
    seen: set[str] = set()
    for feature in area.features(lambda t: place_category(t) is not None):
        found = place_category(feature.tags)
        if found is None or not area.region.contains(feature.point):
            continue
        category, subtype = found
        label = clean(feature.tags.get("name", "")) or address(feature.tags)
        if not label:
            continue
        item: Json = {"id": feature.ident, "c": category}
        if subtype != category:
            item["t"] = subtype
        item["n"] = label
        if address(feature.tags):
            item["a"] = address(feature.tags)
        item["p"] = where(feature.point)
        places.append(item)
        seen.add(feature.ident)
    for building in outlines:
        text = address(building.tags)
        if text and building.ident not in seen:
            seen.add(building.ident)
            places.append({"id": building.ident, "c": "address", "n": clean(building.tags.get("name", "")) or text,
                           "a": text, "p": where(building.point)})
    return places


def area_name(area: Area, landmarks: Sequence[Json]) -> str:
    found = [f for f in area.features(lambda t: t.get("place") in PLACE_WEIGHT and bool(t.get("name")))
             if area.region.contains(f.point)]
    if not found:
        return landmark_name(landmarks) or f"Area {area.index + 1}"
    best = min(found, key=lambda f: ("wikidata" not in f.tags, PLACE_WEIGHT[f.tags["place"]] * math.hypot(*f.point)))
    return clean(best.tags.get("name:en") or best.tags["name"], 80)


def offset(item: Json) -> float:
    point = item.get("p")
    values = [float(v) for v in point if isinstance(v, (int, float))] if isinstance(point, list) else []
    return math.hypot(*values) if len(values) == 2 else math.inf


def landmark_name(landmarks: Sequence[Json]) -> str:
    nearest = min((lm for lm in landmarks if "wd" in lm), key=offset, default=None)
    return str(nearest.get("ne") or nearest.get("n") or "") if nearest is not None else ""


def wet_share(outlines: Sequence[Building], water: Sequence[Cut]) -> float:
    points = as_points([b.point for b in outlines if not b.skip or b.parts])
    if not len(points):
        return 0.0
    wet = inside_any(points, [p for cut in water for p in cut.polygons])
    return round(float(wet.sum()) / len(points), 4)


def area_box(area: Area, box: Box) -> list[float | int]:
    x0, n0 = area.frame.xy(box[1], box[0])
    x1, n1 = area.frame.xy(box[3], box[2])
    return [num(x0), num(-n1), num(x1), num(-n0)]


def build_area(store: Store, boxes: Sequence[Box], index: int) -> Json:
    area = Area(store, boxes, index)
    outlines, parts = buildings_layer(area)
    evidence = evidence_for(area, outlines)
    water = water_layer(area, evidence)
    green = cut_all(area, lambda tags, relation: green_kind(tags), evidence_for(area, outlines, True))
    surfaces = cut_all(area, surface_kind, evidence)
    land = cut_all(area, land_kind, evidence)
    lines = lines_layer(area)
    buildings = [j for j in (building_json(b) for b in outlines) if j is not None]
    part_items = [j for j in (building_json(p) for p in parts) if j is not None]
    landmarks = landmarks_layer(area, outlines, parts)
    places = places_layer(area, outlines)
    stations = stations_layer(area)
    trees = trees_layer(area)
    water_items = [i for cut in water for i in polygon_items(cut.ident, cut.kind, cut.tags, cut.polygons)]
    green_items = [i for cut in green for i in polygon_items(cut.ident, cut.kind, cut.tags, cut.polygons)]
    surface_items = [i for cut in surfaces for i in polygon_items(cut.ident, cut.kind, cut.tags, cut.polygons)]
    land_items = [i for cut in land for i in polygon_items(cut.ident, cut.kind, cut.tags, cut.polygons)]
    sources = Counter(b.source for b in outlines)
    south, west, north, east = area.bounds
    return {
        "name": area_name(area, landmarks),
        "center": [area.frame.lat, area.frame.lon],
        "bounds": [south, west, north, east],
        "box": area_box(area, (west, south, east, north)),
        "coverage": [area_box(area, b) for b in sorted(boxes)],
        "outline": encode(area.region.ring, closed=True),
        "buildings": buildings,
        "parts": part_items,
        "roads": lines.roads,
        "paths": lines.paths,
        "rail": lines.rail,
        "stations": stations,
        "water": water_items,
        "waterways": lines.waterways,
        "green": green_items,
        "surfaces": surface_items,
        "land": land_items,
        "trees": trees,
        "rows": lines.rows,
        "landmarks": landmarks,
        "places": places,
        "stats": {
            "buildings": len(buildings), "parts": len(part_items), "heightTagged": sources["tag"],
            "heightLevels": sources["levels"], "heightFromParts": sources["parts"],
            "heightEstimated": sources["estimate"], "roads": len(lines.roads), "paths": len(lines.paths),
            "rail": len(lines.rail), "railTrackKm": round(lines.rail_metres / 1000, 3), "stations": len(stations),
            "water": len(water_items), "waterways": len(lines.waterways), "green": len(green_items),
            "surfaces": len(surface_items), "land": len(land_items), "trees": len(trees), "rows": len(lines.rows), "landmarks": len(landmarks), "places": len(places),
            "placeCategories": dict(sorted(Counter(str(p["c"]) for p in places).items())),
            "buildingsInWater": wet_share(outlines, water), "notes": dict(sorted(area.notes.items())),
        },
    }


@dataclass
class City:
    slug: str
    layer: Json
    failed: list[str]
    errors: list[str]
    fingerprint: str


def load(tiles: Sequence[Tile]) -> tuple[Store, list[Tile], list[str], list[str]]:
    store = Store()
    good: list[Tile] = []
    failed: list[str] = []
    errors: list[str] = []
    for tile in tiles:
        found = first_readable(tile)
        if isinstance(found, str):
            failed.append(tile.stem)
            errors.append(found)
            continue
        merge(store, found)
        good.append(tile)
    return store, good, failed, errors


def build_city(folder: Path) -> City:
    slug = folder.name
    if not SLUG.fullmatch(slug):
        raise ValueError(f"bad city folder name {slug!r}")
    tiles = list_tiles(folder)
    store, good, failed, errors = load(tiles)
    areas = [build_area(store, boxes, k) for k, boxes in enumerate(groups([t.box for t in good]))]
    layer: Json = {
        "schema": SCHEMA,
        "type": "city",
        "slug": slug,
        "name": NAMES.get(slug, slug.replace("-", " ").title()),
        "credit": dict(CREDIT),
        "source": {"tiles": [t.stem for t in good], "osmTimestamp": store.stamp, "generator": "scripts/index_city.py"},
        "encoding": {"unit": 0.1, "geometry": "delta", "axes": "x east, z south"},
        "areas": areas,
    }
    return City(slug, layer, failed, errors, fingerprint(tiles))


def totals(layer: Json) -> Json:
    counts: Counter[str] = Counter()
    rail = 0.0
    for found in layer["areas"] if isinstance(layer["areas"], list) else []:
        stats = found["stats"] if isinstance(found, dict) else {}
        for key, value in stats.items() if isinstance(stats, dict) else []:
            if isinstance(value, int) and not isinstance(value, bool):
                counts[key] += value
            elif key == "railTrackKm" and isinstance(value, float):
                rail += value
    known = counts["heightTagged"] + counts["heightLevels"] + counts["heightFromParts"]
    return {"counts": {**dict(sorted(counts.items())), "railTrackKm": round(rail, 3)},
            "heightShare": {"real": round(known / max(1, counts["buildings"]), 4),
                            "tagged": round(counts["heightTagged"] / max(1, counts["buildings"]), 4)}}


def area_summary(found: object) -> Json:
    if not isinstance(found, dict):
        return {}
    return {k: found[k] for k in ("name", "center", "bounds", "box", "coverage")}


def read_index(out: Path) -> list[Json]:
    try:
        data = json.loads((out / INDEX).read_text())
    except (OSError, ValueError):
        return []
    cities = data.get("cities") if isinstance(data, dict) else None
    return [c for c in cities if isinstance(c, dict)] if isinstance(cities, list) else []


def atomic_write(path: Path, data: bytes) -> None:
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_bytes(data)
    temporary.replace(path)


def pack(data: Json) -> tuple[Json, bytes, bytes]:
    raw = json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode()
    return data, raw, gzip.compress(raw, compresslevel=9, mtime=0)


def piece_slug(slug: str, number: int) -> str:
    return f"{slug}-piece-{number}"


def share(items: object, part: int, count: int) -> list[object]:
    if not isinstance(items, list):
        return []
    size = len(items)
    return items[size * part // count:size * (part + 1) // count]


def area_list(layer: Json) -> list[Json]:
    areas = layer.get("areas")
    return [a for a in areas if isinstance(a, dict)] if isinstance(areas, list) else []


def piece_area(found: Json, part: int, count: int) -> Json:
    taken = {key: share(found.get(key), part, count) for key in PIECE_KEYS}
    return {key: items for key, items in taken.items() if items}


def split_layer(layer: Json, slug: str, count: int) -> list[Json]:
    names = [piece_slug(slug, number) for number in range(1, count)]
    kept = [{**found, **{key: share(found[key], 0, count) for key in PIECE_KEYS if key in found}}
            for found in area_list(layer)]
    pieces: list[Json] = [{"schema": SCHEMA, "type": "piece", "city": slug, "slug": name,
                           "areas": [piece_area(found, number, count) for found in area_list(layer)]}
                          for number, name in enumerate(names, start=1)]
    return [{**layer, "areas": kept, "pieces": names}, *pieces]


def merge_pieces(base: Json, pieces: Sequence[Json]) -> Json:
    areas = [dict(found) for found in area_list(base)]
    for piece in pieces:
        for found, extra in zip(areas, area_list(piece)):
            for key, items in extra.items():
                held = found.get(key)
                found[key] = [*(held if isinstance(held, list) else []), *(items if isinstance(items, list) else [])]
    return {**{k: v for k, v in base.items() if k != "pieces"}, "areas": areas}


def layer_parts(layer: Json, slug: str, limit: int) -> list[tuple[Json, bytes, bytes]]:
    whole = pack(layer)
    if len(whole[2]) <= limit:
        return [whole]
    for count in range(2, MAX_PIECES + 1):
        parts = [pack(part) for part in split_layer(layer, slug, count)]
        if all(len(packed) <= limit for _, _, packed in parts):
            return parts
    raise ValueError(f"{slug} does not fit in {MAX_PIECES} pieces of {limit} bytes")


def write_piece(out: Path, piece: Json, packed: bytes) -> Json:
    name = f"{piece['slug']}.json.gz"
    atomic_write(out / name, packed)
    return {"slug": piece["slug"], "file": name, "bytes": len(packed), "sha256": hashlib.sha256(packed).hexdigest()}


def drop_stale_pieces(out: Path, slug: str, keep: AbstractSet[str]) -> None:
    for path in out.glob(f"{slug}-piece-*.json.gz"):
        if PIECE_FILE.fullmatch(path.name.removeprefix(slug)) and path.name not in keep:
            path.unlink()


def layer_slugs(folder: Path) -> list[str]:
    return sorted(p.name.removesuffix(".json.gz") for p in folder.glob("*.json.gz") if not PIECE_FILE.search(p.name))


def read_layer(folder: Path, slug: str) -> Json:
    base = json.loads(gzip.decompress((folder / f"{slug}.json.gz").read_bytes()))
    names = base.get("pieces") if isinstance(base, dict) else None
    if not isinstance(names, list):
        return base if isinstance(base, dict) else {}
    pieces = [json.loads(gzip.decompress((folder / f"{name}.json.gz").read_bytes())) for name in names]
    return merge_pieces(base, [p for p in pieces if isinstance(p, dict)])


def write_city(city: City, out: Path, limit: int = PIECE_LIMIT) -> Json:
    out.mkdir(parents=True, exist_ok=True)
    (_, raw, packed), *rest = layer_parts(city.layer, city.slug, limit)
    name = f"{city.slug}.json.gz"
    atomic_write(out / name, packed)
    pieces = [write_piece(out, piece, piece_bytes) for piece, _, piece_bytes in rest]
    drop_stale_pieces(out, city.slug, {str(p["file"]) for p in pieces})
    areas = city.layer["areas"]
    first = areas[0] if isinstance(areas, list) and areas else {}
    entry: Json = {
        "slug": city.slug,
        "name": city.layer["name"],
        "aliases": ALIASES.get(city.slug, []),
        "center": first.get("center") if isinstance(first, dict) else None,
        "areas": [area_summary(a) for a in areas] if isinstance(areas, list) else [],
        **totals(city.layer),
        "file": name,
        "bytes": len(packed),
        "rawBytes": len(raw),
        "sha256": hashlib.sha256(packed).hexdigest(),
        **({"pieces": pieces} if pieces else {}),
        "fingerprint": city.fingerprint,
    }
    entries = [e for e in read_index(out) if e.get("slug") != city.slug] + [entry]
    index = {"schema": SCHEMA, "type": "index", "credit": dict(CREDIT),
             "cities": sorted(entries, key=lambda e: str(e.get("slug")))}
    atomic_write(out / INDEX, (json.dumps(index, ensure_ascii=False, indent=1, allow_nan=False) + "\n").encode())
    return entry


def settled(tiles: Sequence[Tile], seconds: float) -> bool:
    now = time.time()
    try:
        return all(now - path.stat().st_mtime >= seconds for tile in tiles for path in tile.paths)
    except OSError:
        return False


def report(entry: Json, city: City) -> str:
    counts = entry.get("counts")
    counts = counts if isinstance(counts, dict) else {}
    areas = entry.get("areas")
    return (f"{city.slug}: {len(areas) if isinstance(areas, list) else 0} areas, {counts.get('buildings')} buildings, "
            f"{counts.get('parts')} parts, {counts.get('roads')} roads, {counts.get('railTrackKm')} rail km, "
            f"{counts.get('water')} water, {counts.get('landmarks')} landmarks, {counts.get('places')} places, "
            f"{entry.get('bytes')} bytes")


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Index downloaded OpenStreetMap tiles into minimac.city.v1 layers")
    parser.add_argument("--maps", type=Path, default=MAPS)
    parser.add_argument("--out", type=Path, default=OUTPUT)
    parser.add_argument("--city", action="append", default=[])
    parser.add_argument("--changed", action="store_true", help="Skip cities whose tiles match the index")
    parser.add_argument("--settle", type=float, default=120.0, help="Seconds a tile must be untouched")
    parser.add_argument("--allow-partial", action="store_true", help="Write a city even if some tiles fail")
    args = parser.parse_args(argv)
    known = {str(e.get("slug")): e.get("fingerprint") for e in read_index(args.out)}
    folders = sorted(p for p in args.maps.iterdir() if p.is_dir() and SLUG.fullmatch(p.name))
    deferred = []
    for folder in folders:
        if args.city and folder.name not in args.city:
            continue
        tiles = list_tiles(folder)
        if not tiles or not settled(tiles, args.settle):
            deferred.append(f"{folder.name}: still arriving")
            continue
        if args.changed and known.get(folder.name) == fingerprint(tiles):
            continue
        started = time.time()
        city = build_city(folder)
        if city.failed and not args.allow_partial:
            deferred.append(f"{folder.name}: {'; '.join(city.errors)}")
            continue
        entry = write_city(city, args.out)
        print(f"{report(entry, city)} in {time.time() - started:.0f}s", flush=True)
    for line in deferred:
        print(f"deferred {line}", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
