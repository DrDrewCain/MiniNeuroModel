"""Building-sized robot sites: zones, walls with doors, racking, clutter and a route graph."""
from __future__ import annotations

import hashlib
import json
import math
import re
from collections import deque
from dataclasses import dataclass
from heapq import heappop, heappush
from random import Random

RADIUS = .32
DOCK_RADIUS = .42
STEP = .32
TURN = math.pi / 8
SONAR_RANGE = 5.
MIN_PASSAGE = 1.8
MAX_OPEN = 4.5
EDGE_MAX = 9.
KINDS = ("racking", "workshop", "offices", "yard", "site")
SIZES: dict[str, tuple[float, float]] = {
    "x4": (20., 16.), "x9": (30., 24.), "x25": (50., 40.), "x60": (80., 60.), "x144": (120., 96.)}
TAGS = ("wall", "column", "rack", "pallet", "crate", "tote_stack", "locker", "bench", "machine", "cabinet",
        "desk", "container", "vehicle", "fence", "barrier", "door_frame")
SCHEMA = "minimac.site.v1"

Rect = tuple[int, int, int, int]
Box = tuple[float, float, float, float, float]
Door = tuple[float, float, float, str]
Spot = tuple[int, int]

_ROBOT = 320
_PASS = 1800
_WALL = 200
_KEEP = 1800
_BUCKET = 4000
_EDGE_CLEAR = 420
_SPOT_CLEAR = 750
_GOAL_CLEAR = 900
_COVER = 4000
_EDGE = 9000
_SPACING = 5000
_MERGE = 600
_FLOOD = 300


@dataclass(frozen=True)
class Zone:
    name: str
    kind: str
    rect: tuple[float, float, float, float]


@dataclass(frozen=True)
class Site:
    kind: str
    seed: int
    size: str
    extent: tuple[float, float, float, float]
    start: tuple[float, float, float]
    goals: tuple[tuple[float, float], ...]
    boxes: tuple[Box, ...]
    tags: tuple[str, ...]
    zones: tuple[Zone, ...]
    doors: tuple[Door, ...]
    waypoints: tuple[tuple[float, float], ...]
    edges: tuple[tuple[int, int], ...]
    params: tuple[tuple[str, float], ...] = ()

    def to_json(self) -> dict[str, object]:
        body: dict[str, object] = dict(
            schema=SCHEMA, kind=self.kind, seed=self.seed, size=self.size, extent=list(self.extent),
            start=list(self.start), goals=[list(g) for g in self.goals], boxes=[list(b) for b in self.boxes],
            tags=list(self.tags), zones=[dict(name=z.name, kind=z.kind, rect=list(z.rect)) for z in self.zones],
            doors=[list(d) for d in self.doors], waypoints=[list(w) for w in self.waypoints],
            edges=[list(e) for e in self.edges], params={name: value for name, value in self.params})
        body["sha256"] = hashlib.sha256(canonical(body)).hexdigest()
        return body


def canonical(body: dict[str, object]) -> bytes:
    return json.dumps(body, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()


def dimensions(size: str) -> tuple[int, int]:
    if not isinstance(size, str):
        raise ValueError("Invalid site size")
    if size in SIZES:
        width, depth = SIZES[size]
        return round(width * 1000), round(depth * 1000)
    found = re.fullmatch(r"(\d{2,3}(?:\.\d)?)x(\d{2,3}(?:\.\d)?)", size)
    if not found:
        raise ValueError("Use a named size or WIDTHxDEPTH in metres, such as 64x48")
    width, depth = (round(float(v) * 10) * 100 for v in found.groups())
    if not 16000 <= width <= 200000 or not 16000 <= depth <= 200000 or width * depth > 200000 * 160000:
        raise ValueError("Sites span 16 to 200 metres a side and at most 200 by 160")
    return width, depth


def _gap2(a: Rect, b: Rect) -> int:
    dx = max(a[0], b[0]) - min(a[1], b[1])
    dz = max(a[2], b[2]) - min(a[3], b[3])
    if dx < 0 and dz < 0:
        return -1
    return max(dx, 0) ** 2 + max(dz, 0) ** 2


def _point2(x: int, z: int, r: Rect) -> int:
    dx = max(r[0] - x, 0, x - r[1])
    dz = max(r[2] - z, 0, z - r[3])
    return dx * dx + dz * dz


def _crosses(ax: int, az: int, bx: int, bz: int, r: Rect) -> bool:
    low, high = 0., 1.
    dx, dz = bx - ax, bz - az
    for p, q in ((-dx, ax - r[0]), (dx, r[1] - ax), (-dz, az - r[2]), (dz, r[3] - az)):
        if p == 0:
            if q < 0:
                return False
            continue
        t = q / p
        if p < 0:
            low = max(low, t)
        else:
            high = min(high, t)
        if low > high:
            return False
    return True


def _segment2(ax: int, az: int, bx: int, bz: int, r: Rect) -> float:
    if _crosses(ax, az, bx, bz, r):
        return 0.
    best = float(min(_point2(ax, az, r), _point2(bx, bz, r)))
    dx, dz = bx - ax, bz - az
    length2 = dx * dx + dz * dz
    if not length2:
        return best
    for cx, cz in ((r[0], r[2]), (r[0], r[3]), (r[1], r[2]), (r[1], r[3])):
        t = ((cx - ax) * dx + (cz - az) * dz) / length2
        if 0 < t < 1:
            px, pz = ax + t * dx - cx, az + t * dz - cz
            best = min(best, px * px + pz * pz)
    return best


class _Index:
    def __init__(self) -> None:
        self.rects: list[Rect] = []
        self.cells: dict[tuple[int, int], list[int]] = {}

    def add(self, r: Rect) -> None:
        for cell in self._cover(r, 0):
            self.cells.setdefault(cell, []).append(len(self.rects))
        self.rects.append(r)

    def _cover(self, r: Rect, pad: int) -> list[tuple[int, int]]:
        return [(i, j) for i in range((r[0] - pad) // _BUCKET, (r[1] + pad) // _BUCKET + 1)
                for j in range((r[2] - pad) // _BUCKET, (r[3] + pad) // _BUCKET + 1)]

    def near(self, r: Rect, pad: int) -> list[Rect]:
        found: set[int] = set()
        for cell in self._cover(r, pad):
            found.update(self.cells.get(cell, ()))
        return [self.rects[k] for k in sorted(found)]


class _Plan:
    def __init__(self, extent: Rect) -> None:
        self.extent = extent
        self.boxes = _Index()
        self.lanes = _Index()
        self.keep = _Index()
        self.heights: list[int] = []
        self.tags: list[str] = []
        self.zones: list[tuple[str, Rect]] = []
        self.doors: list[tuple[int, int, int, str]] = []
        self.spots: list[Spot] = []
        self.paths: list[Rect] = []

    def fits(self, r: Rect, tree: bool, lanes: bool) -> bool:
        e = self.extent
        if r[0] >= r[1] or r[2] >= r[3] or r[0] < e[0] or r[1] > e[1] or r[2] < e[2] or r[3] > e[3]:
            return False
        if any(_gap2(r, k) < 0 for k in self.keep.near(r, 0)):
            return False
        if lanes and any(_gap2(r, k) < 0 for k in self.lanes.near(r, 0)):
            return False
        touches = 0
        for other in self.boxes.near(r, _PASS):
            gap = _gap2(r, other)
            if gap < 0 or 0 < gap < _PASS * _PASS:
                return False
            touches += gap == 0
        return not tree or touches <= 1

    def place(self, r: Rect, height: int, tag: str, *, tree: bool = False, lanes: bool = True) -> bool:
        if not self.fits(r, tree, lanes):
            return False
        self.boxes.add(r)
        self.heights.append(height)
        self.tags.append(tag)
        return True

    def lane(self, r: Rect) -> None:
        if r[0] < r[1] and r[2] < r[3]:
            self.lanes.add(r)
            self.paths.append(r)

    def ring(self, r: Rect, width: int) -> None:
        x0, x1, z0, z1 = r
        for lane in ((x0, x1, z0, z0 + width), (x0, x1, z1 - width, z1),
                     (x0, x0 + width, z0, z1), (x1 - width, x1, z0, z1)):
            self.lane(lane)

    def zone(self, kind: str, r: Rect) -> None:
        self.zones.append((kind, r))

    def clear(self, x: int, z: int, distance: int) -> bool:
        probe = (x, x, z, z)
        return all(_point2(x, z, r) >= distance * distance for r in self.boxes.near(probe, distance))

    def visible(self, a: Spot, b: Spot) -> bool:
        box = (min(a[0], b[0]), max(a[0], b[0]), min(a[1], b[1]), max(a[1], b[1]))
        limit = _EDGE_CLEAR * _EDGE_CLEAR
        return all(_segment2(a[0], a[1], b[0], b[1], r) > limit for r in self.boxes.near(box, _EDGE_CLEAR))


def _ceil(a: int, b: int) -> int:
    return -(-a // b)


def raster(rects: list[Rect], extent: Rect, cell: int, margin: int) -> list[bytearray]:
    columns = _ceil(extent[1] - extent[0], cell)
    rows = [bytearray(columns) for _ in range(_ceil(extent[3] - extent[2], cell))]
    for r in rects:
        stamp(rows, r, extent, cell, margin)
    return rows


def stamp(rows: list[bytearray], r: Rect, extent: Rect, cell: int, margin: int) -> None:
    half = cell // 2
    columns = len(rows[0])
    first = max(0, _ceil(r[2] - margin - extent[2] - half, cell))
    last = min(len(rows) - 1, (r[3] + margin - extent[2] - half) // cell)
    for i in range(first, last + 1):
        zc = extent[2] + i * cell + half
        dz = max(r[2] - zc, 0, zc - r[3])
        if dz > margin:
            continue
        reach = math.isqrt(margin * margin - dz * dz)
        lo = max(0, _ceil(r[0] - reach - extent[0] - half, cell))
        hi = min(columns - 1, (r[1] + reach - extent[0] - half) // cell)
        if lo <= hi:
            rows[i][lo:hi + 1] = b"\x01" * (hi - lo + 1)


def labels(rows: list[bytearray]) -> list[list[tuple[int, int, int]]]:
    parent: list[int] = []

    def root(k: int) -> int:
        while parent[k] != k:
            parent[k] = parent[parent[k]]
            k = parent[k]
        return k

    table: list[list[tuple[int, int, int]]] = []
    previous: list[tuple[int, int, int]] = []
    for row in rows:
        runs: list[tuple[int, int, int]] = []
        j = row.find(0)
        while j >= 0:
            k = row.find(1, j)
            end = len(row) if k < 0 else k
            parent.append(len(parent))
            runs.append((j, end, len(parent) - 1))
            j = row.find(0, end) if k >= 0 else -1
        p = 0
        for start, end, label in runs:
            while p < len(previous) and previous[p][1] <= start:
                p += 1
            q = p
            while q < len(previous) and previous[q][0] < end:
                a, b = root(previous[q][2]), root(label)
                if a != b:
                    parent[max(a, b)] = min(a, b)
                q += 1
        table.append(runs)
        previous = runs
    return [[(start, end, root(label)) for start, end, label in runs] for runs in table]


def regions(rows: list[bytearray]) -> int:
    return len({label for runs in labels(rows) for *_, label in runs})


def region(table: list[list[tuple[int, int, int]]], i: int, j: int) -> int:
    if not 0 <= i < len(table):
        return -1
    return next((label for start, end, label in table[i] if start <= j < end), -1)


def _params(rng: Random) -> dict[str, int]:
    return dict(clutter=rng.randrange(15, 86), aisle=rng.randrange(18, 33) * 100, cross=rng.randrange(24, 37) * 100,
                run=rng.randrange(9, 19) * 1000, ring=rng.randrange(18, 27) * 100, rack=rng.randrange(10, 13) * 100,
                door=rng.randrange(18, 27) * 100, dead=rng.randrange(10, 41), loops=rng.randrange(20, 61),
                lattice=rng.choice((5000, 5400, 5600)), scale=rng.randrange(70, 131), along=rng.randrange(100))


_SHAPE = {"racking": (1400, 14000), "workshop": (600, 10000), "offices": (450, 9000), "yard": (1600, 14000)}


def _partition(r: Rect, kind: str, p: dict[str, int], rng: Random) -> tuple[list[Rect], list[tuple[str, int, int, int]]]:
    area = (r[1] - r[0]) * (r[3] - r[2]) // 1000000
    target, least = _SHAPE.get(kind, (max(70, min(700, area // 5)), 7000 if area < 1000 else 10000))
    target = target * p["scale"] // 100
    leaves: list[Rect] = []
    walls: list[tuple[str, int, int, int]] = []
    pending = [r]
    while pending:
        cur = pending.pop()
        width, depth = cur[1] - cur[0], cur[3] - cur[2]
        if width * depth // 1000000 <= target or max(width, depth) < 2 * least + _WALL:
            leaves.append(cur)
            continue
        across = width >= depth
        lo, hi = (cur[0], cur[1]) if across else (cur[2], cur[3])
        cut = lo + least + rng.randrange((hi - lo - 2 * least - _WALL) // 100 + 1) * 100
        if across:
            walls.append(("z", cut, cur[2], cur[3]))
            pending += [(cur[0], cut, cur[2], cur[3]), (cut + _WALL, cur[1], cur[2], cur[3])]
        else:
            walls.append(("x", cut, cur[0], cur[1]))
            pending += [(cur[0], cur[1], cur[2], cut), (cur[0], cur[1], cut + _WALL, cur[3])]
    return sorted(leaves, key=lambda q: (q[2], q[0])), walls


def _kinds(kind: str, leaves: list[Rect], rng: Random) -> list[str]:
    if kind != "site":
        return [kind] * len(leaves)
    pool = ["racking", "workshop", "offices", "yard"]
    rng.shuffle(pool)
    chosen = pool[:len(leaves)]
    while len(chosen) < len(leaves):
        chosen.append(rng.choice(pool))
    order = list(range(len(leaves)))
    rng.shuffle(order)
    result = [""] * len(leaves)
    for slot, k in zip(order, chosen, strict=True):
        result[slot] = k
    return result


def _walls(plan: _Plan, leaves: list[Rect], kinds: list[str], walls: list[tuple[str, int, int, int]],
           p: dict[str, int], rng: Random) -> bool:
    for axis, cut, lo, hi in walls:
        if axis == "z":
            side_a = [(q[2], q[3], k) for q, k in zip(leaves, kinds, strict=True) if q[1] == cut and lo <= q[2] < hi]
            side_b = [(q[2], q[3], k) for q, k in zip(leaves, kinds, strict=True) if q[0] == cut + _WALL and lo <= q[2] < hi]
        else:
            side_a = [(q[0], q[1], k) for q, k in zip(leaves, kinds, strict=True) if q[3] == cut and lo <= q[0] < hi]
            side_b = [(q[0], q[1], k) for q, k in zip(leaves, kinds, strict=True) if q[2] == cut + _WALL and lo <= q[0] < hi]
        pairs = sorted(((min(a1, b1) - max(a0, b0) - 1200, max(a0, b0) + 600, ka, kb)
                        for a0, a1, ka in side_a for b0, b1, kb in side_b), key=lambda t: (-t[0], t[1]))
        gaps: list[tuple[int, int]] = []
        for k, (usable, start, ka, kb) in enumerate(pairs):
            wide = ka in ("racking", "yard") and kb in ("racking", "yard")
            width = p["door"] + (rng.randrange(6, 15) * 100 if wide else 0)
            if usable < width and k == 0 and usable >= _PASS:
                width = usable // 100 * 100
            if usable < width:
                continue
            count = 2 if usable >= 2 * width + 4 * _PASS and rng.randrange(100) < p["loops"] else 1
            share = usable // count
            for n in range(count):
                offset = rng.randrange((share - width) // 100 + 1) * 100
                gaps.append((start + n * share + offset, width))
        if not gaps:
            return False
        tag = "fence" if all(k == "yard" for *_, k in side_a + side_b) else "wall"
        height = 2000 if tag == "fence" else 3000
        position = lo
        for begin, width in sorted(gaps):
            if begin > position:
                plan.place(_along(axis, cut, position, begin), height, tag, lanes=False)
            centre = begin + width // 2
            if axis == "z":
                plan.doors.append((cut + _WALL // 2, centre, width, "z"))
                plan.keep.add((cut - _KEEP, cut + _WALL + _KEEP, begin, begin + width))
                plan.spots += [(cut - 1000, centre), (cut + _WALL + 1000, centre)]
            else:
                plan.doors.append((centre, cut + _WALL // 2, width, "x"))
                plan.keep.add((begin, begin + width, cut - _KEEP, cut + _WALL + _KEEP))
                plan.spots += [(centre, cut - 1000), (centre, cut + _WALL + 1000)]
            position = begin + width
        if position < hi:
            plan.place(_along(axis, cut, position, hi), height, tag, lanes=False)
    return True


def _along(axis: str, cut: int, a: int, b: int) -> Rect:
    return (cut, cut + _WALL, a, b) if axis == "z" else (a, b, cut, cut + _WALL)


def _orient(along_x: bool, a0: int, a1: int, b0: int, b1: int) -> Rect:
    return (a0, a1, b0, b1) if along_x else (b0, b1, a0, a1)


def _racking(plan: _Plan, rect: Rect, rng: Random, p: dict[str, int], outer: str) -> None:
    ring = p["ring"]
    plan.ring(rect, ring)
    x0, x1, z0, z1 = rect[0] + ring, rect[1] - ring, rect[2] + ring, rect[3] - ring
    if x1 - x0 < 3000 or z1 - z0 < 3000:
        return
    sides = [s for s in "swne" if s in outer and (z1 - z0 if s in "sn" else x1 - x0) >= 16000]
    if sides:
        side = rng.choice(sides)
        depth = rng.randrange(12, 19) * 500
        sep = p["cross"]
        if side == "s":
            stage, gap = (x0, x1, z0, z0 + depth), (x0, x1, z0 + depth, z0 + depth + sep)
            z0 += depth + sep
        elif side == "n":
            stage, gap = (x0, x1, z1 - depth, z1), (x0, x1, z1 - depth - sep, z1 - depth)
            z1 -= depth + sep
        elif side == "w":
            stage, gap = (x0, x0 + depth, z0, z1), (x0 + depth, x0 + depth + sep, z0, z1)
            x0 += depth + sep
        else:
            stage, gap = (x1 - depth, x1, z0, z1), (x1 - depth - sep, x1 - depth, z0, z1)
            x1 -= depth + sep
        plan.lane(gap)
        _staging(plan, stage, side, rng, p, ring)
    along_x = (x1 - x0 >= z1 - z0) == (p["along"] < 70)
    _rack_rows(plan, (x0, x1, z0, z1), along_x, rng, p)


def _rack_rows(plan: _Plan, region: Rect, along_x: bool, rng: Random, p: dict[str, int]) -> None:
    a0, a1, b0, b1 = region if along_x else (region[2], region[3], region[0], region[1])
    depth, aisle, cross = 2 * p["rack"] + 200, p["aisle"], p["cross"]
    rows = (b1 - b0 + aisle) // (depth + aisle)
    if rows < 1 or a1 - a0 < 4000:
        return
    margin = (b1 - b0 - rows * depth - (rows - 1) * aisle) // 200 * 100
    runs = max(1, (a1 - a0 + cross) // (p["run"] + cross))
    length = (a1 - a0 - (runs - 1) * cross) // runs // 100 * 100
    spare = (a1 - a0 - runs * length - (runs - 1) * cross) // 200 * 100
    starts = [a0 + spare + k * (length + cross) for k in range(runs)]
    bands = [b0 + margin + i * (depth + aisle) for i in range(rows)]
    first, last = starts[0], starts[-1] + length
    for b in bands:
        height = rng.choice((3000, 4200, 5400, 6600))
        for s in starts:
            bays = _ceil(length, 12000)
            cuts = [s + length * k // bays // 100 * 100 for k in range(bays)] + [s + length]
            for u, v in zip(cuts, cuts[1:]):
                plan.place(_orient(along_x, u, v, b, b + depth), height, "rack", lanes=False)
    for i in range(rows - 1):
        low, high = bands[i] + depth, bands[i + 1]
        begin, end = first, last
        if rng.randrange(100) < p["dead"]:
            if rng.randrange(2):
                plan.place(_orient(along_x, last - p["rack"], last, low, high), 3000, "rack", lanes=False)
                end = last - p["rack"]
            else:
                plan.place(_orient(along_x, first, first + p["rack"], low, high), 3000, "rack", lanes=False)
                begin = first + p["rack"]
        plan.lane(_orient(along_x, begin, end, low, high))
    for k in range(runs - 1):
        plan.lane(_orient(along_x, starts[k] + length, starts[k + 1], bands[0], bands[-1] + depth))


def _staging(plan: _Plan, stage: Rect, side: str, rng: Random, p: dict[str, int], ring: int) -> None:
    plan.zone("staging", stage)
    across = side in "sn"
    a0, a1 = (stage[0], stage[1]) if across else (stage[2], stage[3])
    c0, c1 = (stage[2], stage[3]) if across else (stage[0], stage[1])
    travel = max(_PASS, p["aisle"])
    position = a0 + travel
    plan.lane(_orient(across, a0, position, c0, c1))
    while position + 1200 + travel <= a1:
        width = rng.choice((1200, 2400))
        if position + width + travel > a1:
            width = 1200
        t = c0
        while t + 1000 <= c1:
            if rng.randrange(100) < p["clutter"]:
                run = min(rng.randrange(1, 5) * 1000, (c1 - t) // 1000 * 1000)
                plan.place(_orient(across, position, position + width, t, t + run),
                           rng.choice((150, 900, 1400, 1800)), "pallet", tree=True)
                t += run
            t += rng.randrange(18, 31) * 100
        plan.lane(_orient(across, position + width, position + width + travel, c0, c1))
        position += width + travel
    for bay in range(a0 + 1000, a1 - 3000, 4500):
        if side == "s":
            plan.zone("loading_bay", (bay, bay + 3000, stage[2] - ring, stage[2]))
        elif side == "n":
            plan.zone("loading_bay", (bay, bay + 3000, stage[3], stage[3] + ring))
        elif side == "w":
            plan.zone("loading_bay", (stage[0] - ring, stage[0], bay, bay + 3000))
        else:
            plan.zone("loading_bay", (stage[1], stage[1] + ring, bay, bay + 3000))


_ITEMS: dict[str, tuple[tuple[int, ...], tuple[int, ...], tuple[int, ...]]] = {
    "machine": ((1600, 2000, 2400, 3000), (1200, 1600, 2000), (1400, 1800, 2400)),
    "bench": ((1800, 2000, 2400), (800,), (900,)),
    "cabinet": ((600, 1000), (500, 600), (1200, 1800)),
    "tote_stack": ((600, 800), (400, 600), (800, 1200, 1600)),
    "locker": ((900, 1200), (500,), (1900,)),
    "crate": ((800, 1000, 1200), (800, 1000), (600, 900, 1200)),
    "desk": ((1400, 1600, 1800), (800,), (750,)),
    "pallet": ((1200,), (1000, 1200), (150, 900, 1400)),
    "fence": ((2000, 2400, 3000), (2000, 2400), (2200,)),
    "barrier": ((3000,), (600,), (800,)),
}
_VEHICLES = ((2600, 9000, 3800), (2600, 12000, 4000), (2000, 5200, 2400), (1200, 2400, 2100))


def _item(tag: str, rng: Random) -> tuple[int, int, int]:
    widths, depths, heights = _ITEMS[tag]
    w, d = rng.choice(widths), rng.choice(depths)
    return (w, d, rng.choice(heights)) if rng.randrange(2) else (d, w, rng.choice(heights))


def _within(r: Rect, area: Rect) -> bool:
    return area[0] <= r[0] and r[1] <= area[1] and area[2] <= r[2] and r[3] <= area[3]


def _pick(rng: Random, low: int, high: int) -> int:
    return low + rng.randrange(max(0, (high - low) // 100) + 1) * 100


def _cluster(plan: _Plan, area: Rect, rng: Random, tags: list[str], count: int, wall: bool) -> int:
    members: list[Rect] = []
    for _ in range(count * 6):
        if len(members) >= count:
            break
        tag = rng.choice(tags)
        w, d, h = _item(tag, rng)
        if area[1] - area[0] < w or area[3] - area[2] < d:
            continue
        if not members:
            x, z = _pick(rng, area[0], area[1] - w), _pick(rng, area[2], area[3] - d)
            if wall:
                side = rng.randrange(4)
                x = area[0] if side == 0 else area[1] - w if side == 1 else x
                z = area[2] if side == 2 else area[3] - d if side == 3 else z
        else:
            m = rng.choice(members)
            side = rng.randrange(4)
            x = m[1] if side == 0 else m[0] - w if side == 1 else _pick(rng, m[0] - w + 100, m[1] - 100)
            z = m[3] if side == 2 else m[2] - d if side == 3 else _pick(rng, m[2] - d + 100, m[3] - 100)
        r = (x, x + w, z, z + d)
        if _within(r, area) and plan.place(r, h, tag, tree=True):
            members.append(r)
    return len(members)


def _wall(plan: _Plan, r: Rect, height: int, tag: str = "wall") -> None:
    horizontal = r[1] - r[0] >= r[3] - r[2]
    pieces = [(r[0], r[1]) if horizontal else (r[2], r[3])]
    for k in plan.keep.near(r, 0):
        if _gap2(r, k) >= 0:
            continue
        low, high = (k[0], k[1]) if horizontal else (k[2], k[3])
        pieces = [q for a, b in pieces for q in ((a, min(b, low)), (max(a, high), b)) if q[0] < q[1]]
    for a, b in pieces:
        plan.place((a, b, r[2], r[3]) if horizontal else (r[0], r[1], a, b), height, tag, lanes=False)


def _door(plan: _Plan, along_x: bool, wall: int, d0: int, width: int, axis_along: bool, depth: int) -> None:
    centre = d0 + width // 2
    x, z = (centre, wall + _WALL // 2) if along_x else (wall + _WALL // 2, centre)
    plan.doors.append((x, z, width, "x" if along_x == axis_along else "z"))
    plan.keep.add(_orient(along_x, d0, d0 + width, wall - depth, wall + _WALL + depth))
    plan.spots += [_spot(along_x, centre, wall - 1000), _spot(along_x, centre, wall + _WALL + 1000)]


def _spot(along_x: bool, u: int, v: int) -> Spot:
    return (u, v) if along_x else (v, u)


def _workshop(plan: _Plan, rect: Rect, rng: Random, p: dict[str, int], outer: str) -> None:
    ring = p["ring"]
    plan.ring(rect, ring)
    x0, x1, z0, z1 = rect[0] + ring, rect[1] - ring, rect[2] + ring, rect[3] - ring
    if x1 - x0 < 3000 or z1 - z0 < 3000:
        return
    along_x = (x1 - x0 >= z1 - z0) == (p["along"] < 70)
    a0, a1, b0, b1 = (x0, x1, z0, z1) if along_x else (z0, z1, x0, x1)
    main = rng.randrange(30, 41) * 100
    bands = [(b0, b1)]
    if b1 - b0 >= main + 6000:
        m0 = _pick(rng, b0 + 3000, b1 - 3000 - main)
        plan.lane(_orient(along_x, a0, a1, m0, m0 + main))
        bands = [(b0, m0), (m0 + main, b1)]
    block, cross = rng.randrange(60, 101) * 100, rng.randrange(18, 25) * 100
    tags = ["machine", "machine", "bench", "bench", "cabinet", "tote_stack", "locker", "crate", "fence"]
    for v0, v1 in bands:
        t = a0
        while a1 - t >= 3000:
            u1 = min(a1, t + block)
            if a1 - u1 < 3000 + cross:
                u1 = a1
            cell = _orient(along_x, t, u1, v0, v1)
            plan.zone("cell", cell)
            if rng.randrange(100) < 85:
                clusters = 1 + ((u1 - t) * (v1 - v0) > 40 * 1000000)
                for _ in range(clusters):
                    _cluster(plan, cell, rng, tags, 2 + p["clutter"] * 7 // 100, False)
            if u1 < a1:
                plan.lane(_orient(along_x, u1, u1 + cross, v0, v1))
            t = u1 + cross


def _offices(plan: _Plan, rect: Rect, rng: Random, p: dict[str, int], outer: str) -> None:
    along_x = rect[1] - rect[0] >= rect[3] - rect[2]
    a0, a1, b0, b1 = rect if along_x else (rect[2], rect[3], rect[0], rect[1])
    width, least, span = rng.randrange(18, 25) * 100, 3600, b1 - b0
    strips: list[tuple[int, int, int]] = []
    if span >= 2 * least + width + 2 * _WALL:
        first = _pick(rng, b0 + least, b1 - least - width - 2 * _WALL)
        corridor = (first + _WALL, first + _WALL + width)
        strips = [(b0, first, first), (corridor[1] + _WALL, b1, corridor[1])]
    elif span >= least + width + _WALL:
        if rng.randrange(2):
            corridor = (b0, b0 + width)
            strips = [(corridor[1] + _WALL, b1, corridor[1])]
        else:
            corridor = (b1 - width, b1)
            strips = [(b0, corridor[0] - _WALL, corridor[0] - _WALL)]
    else:
        middle = (b0 + b1) // 2
        plan.lane(_orient(along_x, a0, a1, middle - _PASS // 2, middle + _PASS // 2))
        for v0, v1 in ((b0, middle - _PASS // 2), (middle + _PASS // 2, b1)):
            _cluster(plan, _orient(along_x, a0, a1, v0, v1), rng, ["desk", "desk", "cabinet"], 3, True)
        return
    plan.lane(_orient(along_x, a0, a1, *corridor))
    plan.zone("corridor", _orient(along_x, a0, a1, *corridor))
    for s0, s1, wall in strips:
        rooms: list[tuple[int, int]] = []
        t = a0
        while a1 - t >= least:
            w = rng.randrange(36, 61) * 100
            if a1 - t - w < least + _WALL:
                w = a1 - t
            rooms.append((t, t + w))
            t += w + _WALL
        middle = (s0 + s1) // 2
        for u0, u1 in rooms:
            dw = rng.randrange(18, 23) * 100
            d0 = _pick(rng, u0, u1 - dw)
            _door(plan, along_x, wall, d0, dw, True, 1200)
            plan.lane(_orient(along_x, d0, d0 + dw, min(wall, middle), max(wall + _WALL, middle)))
            plan.spots.append(_spot(along_x, (u0 + u1) // 2, middle))
            plan.zone("room", _orient(along_x, u0, u1, s0, s1))
        for (_, u), _ in zip(rooms, rooms[1:]):
            roll = rng.randrange(100)
            if roll < 15:
                continue
            if roll < 15 + p["loops"] // 2 and s1 - s0 >= _PASS + 1200:
                g0 = _pick(rng, s0 + 600, s1 - 600 - _PASS)
                _door(plan, not along_x, u, g0, _PASS, False, 1000)
            _wall(plan, _orient(along_x, u, u + _WALL, s0, s1), 3000)
        _wall(plan, _orient(along_x, a0, a1, wall, wall + _WALL), 3000)
        for u0, u1 in rooms:
            _cluster(plan, _orient(along_x, u0, u1, s0, s1), rng, ["desk", "desk", "cabinet", "locker"],
                     1 + p["clutter"] // 30, True)


def _yard(plan: _Plan, rect: Rect, rng: Random, p: dict[str, int], outer: str) -> None:
    ring = max(p["ring"], 3000)
    plan.ring(rect, ring)
    x0, x1, z0, z1 = rect[0] + ring, rect[1] - ring, rect[2] + ring, rect[3] - ring
    if x1 - x0 < 4000 or z1 - z0 < 4000:
        return
    along_x = (x1 - x0 >= z1 - z0) == (p["along"] < 70)
    a0, a1, b0, b1 = (x0, x1, z0, z1) if along_x else (z0, z1, x0, x1)
    road = rng.randrange(40, 61) * 100
    t = b0
    while b1 - t >= 4000:
        end = min(b1, t + rng.randrange(80, 141) * 100)
        if b1 - end < 4000 + road:
            end = b1
        u = a0
        while a1 - u >= 4000:
            stop = min(a1, u + rng.randrange(15, 26) * 1000)
            if a1 - stop < 4000 + road:
                stop = a1
            _yard_block(plan, along_x, (u, stop, t, end), rng, p)
            if stop < a1:
                plan.lane(_orient(along_x, stop, stop + road, t, end))
            u = stop + road
        if end < b1:
            plan.lane(_orient(along_x, a0, a1, end, end + road))
        t = end + road


def _yard_block(plan: _Plan, along_x: bool, block: Rect, rng: Random, p: dict[str, int]) -> None:
    u0, u1, v0, v1 = block
    choice = rng.choice(("containers", "containers", "parking", "compound", "barriers", "open"))
    plan.zone("yard_block" if choice == "open" else choice, _orient(along_x, *block))
    if choice == "containers":
        passage = rng.randrange(18, 31) * 100
        v = v0
        while v + 2400 <= v1:
            u = u0
            while u < u1:
                length = rng.choice((6000, 12000))
                if u + length > u1:
                    length = 6000
                if u + length > u1:
                    break
                if rng.randrange(100) < 40 + p["clutter"] // 2:
                    plan.place(_orient(along_x, u, u + length, v, v + 2400), rng.choice((2600, 5200)), "container")
                    u += length
                else:
                    u += 6000
            v += 2400 + passage
    elif choice == "parking":
        u = u0
        while u + 2600 <= u1:
            width, length, height = rng.choice(_VEHICLES)
            if length <= v1 - v0 and rng.randrange(100) < 30 + p["clutter"] // 2:
                edge = v0 if rng.randrange(2) else v1 - length
                if plan.place(_orient(along_x, u, u + width, edge, edge + length), height, "vehicle", tree=True):
                    u += width
            u += rng.randrange(18, 31) * 100
    elif choice == "compound" and u1 - u0 >= 8000 and v1 - v0 >= 8000:
        c0, c1 = u0 + 1000, u1 - 1000
        d0, d1 = v0 + 1000, v1 - 1000
        gate = _pick(rng, c0 + 600, c1 - 600 - 2400)
        _door(plan, along_x, d0 if rng.randrange(2) else d1 - _WALL, gate, 2400, True, 1200)
        for r in (_orient(along_x, c0, c1, d0, d0 + _WALL), _orient(along_x, c0, c1, d1 - _WALL, d1),
                  _orient(along_x, c0, c0 + _WALL, d0 + _WALL, d1 - _WALL),
                  _orient(along_x, c1 - _WALL, c1, d0 + _WALL, d1 - _WALL)):
            _wall(plan, r, 2000, "fence")
        inside = _orient(along_x, c0 + _WALL, c1 - _WALL, d0 + _WALL, d1 - _WALL)
        plan.spots.append(_spot(along_x, (c0 + c1) // 2, (d0 + d1) // 2))
        _cluster(plan, inside, rng, ["crate", "pallet", "crate", "tote_stack"], 2 + p["clutter"] // 20, True)
    elif choice == "barriers":
        v = v0 if rng.randrange(2) else v1 - 600
        u = u0
        while u + 3000 <= u1:
            count = rng.randrange(1, 5)
            placed = 0
            for _ in range(count):
                if u + 3000 > u1 or not plan.place(_orient(along_x, u, u + 3000, v, v + 600), 800, "barrier",
                                                   tree=True):
                    break
                u += 3000
                placed += 1
            u += rng.randrange(18, 41) * 100
        _cluster(plan, _orient(along_x, u0, u1, v0, v1), rng, ["crate", "pallet"], 1 + p["clutter"] // 25, False)


_FILL = {"racking": _racking, "workshop": _workshop, "offices": _offices, "yard": _yard}


def _cover(plan: _Plan, p: dict[str, int], rng: Random) -> None:
    cell, e, spacing = 500, plan.extent, p["lattice"]
    ox, oz = e[0] + rng.randrange(spacing // 100) * 100, e[2] + rng.randrange(spacing // 100) * 100
    rows = raster(plan.boxes.rects, e, cell, _COVER)
    for i, row in enumerate(rows):
        j = row.find(0)
        while j >= 0:
            x, z = e[0] + j * cell + cell // 2, e[2] + i * cell + cell // 2
            gx, gz = ox + round((x - ox) / spacing) * spacing, oz + round((z - oz) / spacing) * spacing
            options = sorted({(gx + a * spacing, gz + b * spacing) for a in (-1, 0, 1) for b in (-1, 0, 1)},
                             key=lambda q: ((q[0] - x) ** 2 + (q[1] - z) ** 2, q))
            options = [q for q in options if (q[0] - x) ** 2 + (q[1] - z) ** 2 <= _COVER * _COVER] + [(x // 100 * 100, z // 100 * 100)]
            for cx, cz in options:
                column = (cx - 250, cx + 250, cz - 250, cz + 250)
                if plan.place(column, 4500, "column", tree=True, lanes=False):
                    stamp(rows, column, e, cell, _COVER)
                    plan.spots += [(cx - 1250, cz), (cx + 1250, cz), (cx, cz - 1250), (cx, cz + 1250)]
                    break
            j = row.find(0, j + 1)


def _covered(plan: _Plan) -> bool:
    return all(0 not in row for row in raster(plan.boxes.rects, plan.extent, 500, _COVER))


def _candidates(plan: _Plan) -> list[Spot]:
    found: list[Spot] = list(plan.spots)
    for x0, x1, z0, z1 in plan.paths:
        if x1 - x0 >= z1 - z0:
            half, line, a, b = (z1 - z0) // 2, (z0 + z1) // 2, x0, x1
        else:
            half, line, a, b = (x1 - x0) // 2, (x0 + x1) // 2, z0, z1
        a, b = a + half, b - half
        count = max(1, _ceil(b - a, _SPACING))
        for k in range(count + 1):
            t = a + (b - a) * k // count // 10 * 10
            found.append((t, line) if x1 - x0 >= z1 - z0 else (line, t))
    return found


def _graph(plan: _Plan) -> tuple[list[Spot], list[tuple[int, int]]]:
    kept: list[Spot] = []
    grid: dict[tuple[int, int], list[int]] = {}
    e = plan.extent
    for x, z in _candidates(plan):
        if not (e[0] < x < e[1] and e[2] < z < e[3]) or not plan.clear(x, z, _SPOT_CLEAR):
            continue
        cx, cz = x // _MERGE, z // _MERGE
        if any((kept[k][0] - x) ** 2 + (kept[k][1] - z) ** 2 < _MERGE * _MERGE
               for a in (-1, 0, 1) for b in (-1, 0, 1) for k in grid.get((cx + a, cz + b), ())):
            continue
        grid.setdefault((cx, cz), []).append(len(kept))
        kept.append((x, z))
    near: dict[tuple[int, int], list[int]] = {}
    for k, (x, z) in enumerate(kept):
        near.setdefault((x // _EDGE, z // _EDGE), []).append(k)
    links: set[tuple[int, int]] = set()
    for k, (x, z) in enumerate(kept):
        for a in (-1, 0, 1):
            for b in (-1, 0, 1):
                for m in near.get((x // _EDGE + a, z // _EDGE + b), ()):
                    if m > k and (kept[m][0] - x) ** 2 + (kept[m][1] - z) ** 2 <= _EDGE * _EDGE \
                            and plan.visible(kept[k], kept[m]):
                        links.add((k, m))
    return kept, _prune(kept, links)


def _length(a: Spot, b: Spot) -> float:
    return math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2)


def _prune(points: list[Spot], links: set[tuple[int, int]]) -> list[tuple[int, int]]:
    adjacent: dict[int, set[int]] = {}
    for a, b in links:
        adjacent.setdefault(a, set()).add(b)
        adjacent.setdefault(b, set()).add(a)
    kept = []
    for a, b in sorted(links):
        direct = _length(points[a], points[b])
        if not any(_length(points[a], points[k]) + _length(points[k], points[b]) <= 1.1 * direct
                   for k in adjacent[a] & adjacent[b]):
            kept.append((a, b))
    return kept


def _largest(points: list[Spot], links: list[tuple[int, int]]) -> tuple[list[Spot], list[tuple[int, int]]]:
    adjacent: dict[int, list[int]] = {k: [] for k in range(len(points))}
    for a, b in links:
        adjacent[a].append(b)
        adjacent[b].append(a)
    seen: dict[int, int] = {}
    groups: list[list[int]] = []
    for k in range(len(points)):
        if k in seen:
            continue
        group, pending = [k], deque([k])
        seen[k] = len(groups)
        while pending:
            for m in adjacent[pending.popleft()]:
                if m not in seen:
                    seen[m] = len(groups)
                    group.append(m)
                    pending.append(m)
        groups.append(sorted(group))
    if not groups:
        return [], []
    best = max(groups, key=len)
    index = {k: n for n, k in enumerate(best)}
    return [points[k] for k in best], [(index[a], index[b]) for a, b in links if a in index]


def _cell(extent: Rect, point: Spot, width: int) -> int:
    return (point[1] - extent[2]) // _FLOOD * width + (point[0] - extent[0]) // _FLOOD


def _geodesic(rows: list[bytearray], extent: Rect, source: Spot) -> list[int]:
    width = len(rows[0])
    flat = b"".join(rows)
    steps = [-1] * len(flat)
    first = _cell(extent, source, width)
    steps[first] = 0
    pending = deque([first])
    while pending:
        k = pending.popleft()
        column = k % width
        for m in (k - 1 if column else -1, k + 1 if column + 1 < width else -1, k - width, k + width):
            if 0 <= m < len(flat) and not flat[m] and steps[m] < 0:
                steps[m] = steps[k] + 1
                pending.append(m)
    return steps


def _hops(leaves: list[Rect], doors: list[tuple[int, int, int, str]], source: int) -> dict[int, int]:
    adjacent: dict[int, set[int]] = {n: set() for n in range(len(leaves))}
    for x, z, _, axis in doors:
        sides = [(x, z - 1000), (x, z + 1000)] if axis == "x" else [(x - 1000, z), (x + 1000, z)]
        owners = [next((n for n, leaf in enumerate(leaves) if _inside(q, leaf)), -1) for q in sides]
        if -1 not in owners and owners[0] != owners[1]:
            adjacent[owners[0]].add(owners[1])
            adjacent[owners[1]].add(owners[0])
    hops = {source: 0}
    pending = deque([source])
    while pending:
        n = pending.popleft()
        for m in sorted(adjacent.get(n, ())):
            if m not in hops:
                hops[m] = hops[n] + 1
                pending.append(m)
    return hops


def _inside(point: Spot, r: Rect) -> bool:
    return r[0] <= point[0] <= r[1] and r[2] <= point[1] <= r[3]


def _attempt(kind: str, seed: int, size: str, width: int, depth: int, rng: Random) -> Site | None:
    extent = (-width // 2, width // 2, -depth // 2, depth // 2)
    p = _params(rng)
    plan = _Plan(extent)
    edge = "fence" if kind == "yard" else "wall"
    x0, x1, z0, z1 = extent
    for r in ((x0, x1, z0, z0 + _WALL), (x0, x1, z1 - _WALL, z1),
              (x0, x0 + _WALL, z0 + _WALL, z1 - _WALL), (x1 - _WALL, x1, z0 + _WALL, z1 - _WALL)):
        plan.place(r, 2000 if edge == "fence" else 4000, edge, lanes=False)
    interior = (x0 + _WALL, x1 - _WALL, z0 + _WALL, z1 - _WALL)
    leaves, cuts = _partition(interior, kind, p, rng)
    kinds = _kinds(kind, leaves, rng)
    if not _walls(plan, leaves, kinds, cuts, p, rng):
        return None
    for leaf, leaf_kind in zip(leaves, kinds, strict=True):
        plan.zone(leaf_kind, leaf)
        outer = "".join(s for s, flag in (("s", leaf[2] == interior[2]), ("w", leaf[0] == interior[0]),
                                          ("n", leaf[3] == interior[3]), ("e", leaf[1] == interior[1])) if flag)
        _FILL[leaf_kind](plan, leaf, rng, p, outer)
    _cover(plan, p, rng)
    if not _covered(plan):
        return None
    cell = 100 if width * depth <= 2500 * 1000000 else 200
    if regions(raster(plan.boxes.rects, extent, cell, _ROBOT + cell // 2)) != 1:
        return None
    points, links = _largest(*_graph(plan))
    if any(not any(_inside(q, leaf) for q in points) for leaf in leaves):
        return None
    usable = [k for k, (x, z) in enumerate(points) if plan.clear(x, z, _GOAL_CLEAR)]
    if len(usable) < 2:
        return None
    floor = raster(plan.boxes.rects, extent, _FLOOD, _ROBOT + _FLOOD // 2)
    spread = _geodesic(floor, extent, points[rng.choice(usable)])
    rim = sorted(usable, key=lambda k: (-spread[_cell(extent, points[k], len(floor[0]))], k))
    home = rng.choice(rim[:max(1, len(rim) // 4)])
    reach = _geodesic(floor, extent, points[home])
    ranked = sorted((k for k in usable if k != home), key=lambda k: (-reach[_cell(extent, points[k], len(floor[0]))], k))
    top = ranked[:max(1, len(ranked) // 10)]
    if kind == "site":
        owner = [next((n for n, leaf in enumerate(leaves) if _inside(q, leaf)), -1) for q in points]
        hops = _hops(leaves, plan.doors, owner[home])
        wanted = min(2, max(hops.values()))
        top = ([k for k in top if hops.get(owner[k], 0) >= wanted]
               or [k for k in ranked if hops.get(owner[k], 0) >= wanted][:1] or top)
    dock = rng.choice(top)
    goals = [dock]
    taken = {next((n for n, leaf in enumerate(leaves) if _inside(points[k], leaf)), -1) for k in (home, dock)}
    for n, leaf in enumerate(leaves):
        inside = [k for k in usable if _inside(points[k], leaf) and k not in (home, dock)]
        if n not in taken and inside and len(goals) < 8:
            goals.append(rng.choice(inside))
    spare = [k for k in usable if k not in goals and k != home]
    while len(goals) < 4 and spare:
        far = max(spare, key=lambda k: (min(_length(points[k], points[g]) for g in goals + [home]), -k))
        goals.append(far)
        spare.remove(far)
    yaw = rng.randrange(4) * math.pi / 2
    sx, sz = points[home]
    boxes = tuple(((r[0] + r[1]) / 2000, (r[2] + r[3]) / 2000, (r[1] - r[0]) / 1000, (r[3] - r[2]) / 1000, h / 1000)
                  for r, h in zip(plan.boxes.rects, plan.heights, strict=True))
    counts: dict[str, int] = {}
    zones = []
    for zone_kind, r in plan.zones:
        counts[zone_kind] = counts.get(zone_kind, 0) + 1
        zones.append(Zone(f"{zone_kind}-{counts[zone_kind]}", zone_kind, _metres(r)))
    params = tuple((name, value / (100 if name in ("clutter", "dead", "loops", "scale", "along") else 1000))
                   for name, value in sorted(p.items()))
    return Site(kind=kind, seed=seed, size=size, extent=_metres(extent), start=(sx / 1000, sz / 1000, yaw),
                goals=tuple((points[k][0] / 1000, points[k][1] / 1000) for k in goals), boxes=boxes,
                tags=tuple(plan.tags), zones=tuple(zones),
                doors=tuple((x / 1000, z / 1000, w / 1000, axis) for x, z, w, axis in plan.doors),
                waypoints=tuple((x / 1000, z / 1000) for x, z in points), edges=tuple(links), params=params)


def _metres(r: Rect) -> tuple[float, float, float, float]:
    return r[0] / 1000, r[1] / 1000, r[2] / 1000, r[3] / 1000


def build(kind: str, seed: int, size: str) -> Site:
    if kind not in KINDS or type(seed) is not int or not 0 <= seed < 2**31:
        raise ValueError("Invalid site kind or seed")
    width, depth = dimensions(size)
    rng = Random(seed)
    for _ in range(16):
        site = _attempt(kind, seed, size, width, depth, rng)
        if site is not None:
            return site
    raise ValueError("Could not generate a connected site. Try another seed.")


ACTIONS = ("close", "open", "appear", "move", "leave")
_MOVABLE = ("pallet", "crate", "tote_stack", "vehicle", "barrier")
_NEW = (("pallet", 1200, 1000, 900), ("pallet", 1200, 1200, 1400), ("vehicle", 1200, 2400, 2100),
        ("crate", 1000, 1000, 900))


@dataclass(frozen=True)
class Change:
    step: int
    action: str
    ref: str
    box: Box
    tag: str

    def to_json(self) -> dict[str, object]:
        return dict(step=self.step, action=self.action, ref=self.ref, box=list(self.box), tag=self.tag)


def _rect(box: Box) -> Rect:
    x, z, w, d = (round(v * 1000) for v in box[:4])
    return x - w // 2, x + w // 2, z - d // 2, z + d // 2


def _box(r: Rect, height: int) -> Box:
    return (r[0] + r[1]) / 2000, (r[2] + r[3]) / 2000, (r[1] - r[0]) / 1000, (r[3] - r[2]) / 1000, height / 1000


def panel(door: Door) -> Box:
    x, z, width, axis = door
    return (x, z, width, _WALL / 1000, 2.2) if axis == "x" else (x, z, _WALL / 1000, width, 2.2)


def _apply(state: dict[str, tuple[Box, str]], change: Change) -> None:
    if change.action in ("open", "leave"):
        state.pop(change.ref, None)
    else:
        state[change.ref] = (change.box, change.tag)


def boxes_at(site: Site, timeline: tuple[Change, ...], step: int) -> tuple[tuple[Box, ...], tuple[str, ...]]:
    state = {f"box:{i}": (b, t) for i, (b, t) in enumerate(zip(site.boxes, site.tags, strict=True))}
    for change in timeline:
        if change.step <= step:
            _apply(state, change)
    return tuple(b for b, _ in state.values()), tuple(t for _, t in state.values())


def linked(site: Site, boxes: tuple[Box, ...] | list[Box], points: list[tuple[float, float]], cell: int = 200) -> bool:
    extent = _rect(((site.extent[0] + site.extent[1]) / 2, (site.extent[2] + site.extent[3]) / 2,
                    site.extent[1] - site.extent[0], site.extent[3] - site.extent[2], 0.))
    table = labels(raster([_rect(b) for b in boxes], extent, cell, _ROBOT + cell // 2))
    found = {region(table, (round(z * 1000) - extent[2]) // cell, (round(x * 1000) - extent[0]) // cell)
             for x, z in points}
    return len(found) == 1 and -1 not in found


def changes(site: Site, seed: int) -> tuple[Change, ...]:
    if not isinstance(site, Site) or type(seed) is not int or not 0 <= seed < 2**31:
        raise ValueError("Invalid site or seed")
    rng = Random(f"{site.to_json()['sha256']}:{seed}")
    state = {f"box:{i}": (b, t) for i, (b, t) in enumerate(zip(site.boxes, site.tags, strict=True))}
    anchors = [site.start[:2]] + list(site.goals)
    doorways = [_rect(panel(d)) for d in site.doors]
    area = (site.extent[1] - site.extent[0]) * (site.extent[3] - site.extent[2])
    count = min(16, 4 + int(area) // 400)
    queue: list[tuple[int, int, str, str]] = [(step, n, "", "") for n, step in
                                              enumerate(sorted(rng.sample(range(10, 10 + 40 * count), count)))]
    serial = len(queue)
    timeline: list[Change] = []
    closed: set[int] = set()
    created = 0
    while queue:
        step, _, action, ref = heappop(queue)
        if action:
            if ref in state or action == "open":
                change = Change(step, action, ref, state[ref][0] if ref in state else (0., 0., 0., 0., 0.), state[ref][1]
                                if ref in state else "door_frame")
                if action == "open":
                    closed.discard(int(ref.split(":")[1]))
                _apply(state, change)
                timeline.append(change)
            continue
        for _ in range(8):
            proposal = _propose(site, state, closed, created, rng, step)
            if proposal is None or not _allowed(site, state, proposal, anchors, doorways):
                continue
            _apply(state, proposal)
            timeline.append(proposal)
            if proposal.action == "close":
                closed.add(int(proposal.ref.split(":")[1]))
                heappush(queue, (step + rng.randrange(30, 151), serial, "open", proposal.ref))
            elif proposal.action == "appear":
                created += 1
                heappush(queue, (step + rng.randrange(60, 241), serial, "leave", proposal.ref))
            serial += 1
            break
    return tuple(timeline)


def _propose(site: Site, state: dict[str, tuple[Box, str]], closed: set[int], created: int, rng: Random,
             step: int) -> Change | None:
    action = rng.choice(("close", "appear", "appear", "move", "leave"))
    movable = [ref for ref, (_, tag) in state.items() if tag in _MOVABLE]
    if action == "close":
        options = [k for k in range(len(site.doors)) if k not in closed]
        if not options:
            return None
        k = rng.choice(options)
        return Change(step, "close", f"door:{k}", panel(site.doors[k]), "door_frame")
    if action == "appear":
        x, z = rng.choice(site.waypoints)
        tag, w, d, h = rng.choice(_NEW)
        w, d = (w, d) if rng.randrange(2) else (d, w)
        cx, cz = round(x * 10) * 100, round(z * 10) * 100
        return Change(step, "appear", f"new:{created}", _box((cx - w // 2, cx + w // 2, cz - d // 2, cz + d // 2), h), tag)
    if not movable:
        return None
    ref = rng.choice(movable)
    box, tag = state[ref]
    if action == "leave":
        return Change(step, "leave", ref, box, tag)
    r = _rect(box)
    shift = rng.randrange(20, 61) * 100 * rng.choice((-1, 1))
    moved = (r[0] + shift, r[1] + shift, r[2], r[3]) if rng.randrange(2) else (r[0], r[1], r[2] + shift, r[3] + shift)
    return Change(step, "move", ref, _box(moved, round(box[4] * 1000)), tag)


def _allowed(site: Site, state: dict[str, tuple[Box, str]], change: Change, anchors: list[tuple[float, float]],
             doorways: list[Rect]) -> bool:
    if change.action == "leave":
        return True
    r = _rect(change.box)
    extent = _rect(((site.extent[0] + site.extent[1]) / 2, (site.extent[2] + site.extent[3]) / 2,
                    site.extent[1] - site.extent[0], site.extent[3] - site.extent[2], 0.))
    if r[0] < extent[0] or r[1] > extent[1] or r[2] < extent[2] or r[3] > extent[3]:
        return False
    others = [b for ref, (b, _) in state.items() if ref != change.ref]
    if any(_gap2(r, _rect(b)) < 0 for b in others):
        return False
    limit = _GOAL_CLEAR
    if any(_point2(round(x * 1000), round(z * 1000), r) < limit * limit for x, z in anchors):
        return False
    if change.action != "close" and any(_gap2(r, (d[0] - 500, d[1] + 500, d[2] - 500, d[3] + 500)) < 0
                                        for d in doorways):
        return False
    return linked(site, others + [change.box], anchors)
