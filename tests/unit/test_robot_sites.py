import dataclasses
import json
import math
import os
import subprocess
import sys
from collections import deque
from collections.abc import Callable
from functools import lru_cache
from pathlib import Path
from random import Random

import pytest

from src.continual import robot_sites
from src.continual.robot_sites import (ACTIONS, DOCK_RADIUS, KINDS, MAX_OPEN, MIN_PASSAGE, RADIUS, SIZES, STEP,
                                       TAGS, TURN, Change, Site, Zone, boxes_at, build, canonical, changes, linked)

ROOT = Path(__file__).resolve().parents[2]
SEEDS = {"x4": 40, "x9": 24, "x25": 12, "x60": 6, "x144": 3}
TOP = ("racking", "workshop", "offices", "yard")
GOAL_CLEARANCE = .9
PINNED = ("racking", 1, "x9")


@lru_cache(maxsize=None)
def site(kind: str, seed: int, size: str) -> Site:
    return build(kind, seed, size)


def cell_for(s: Site) -> float:
    return .15 if (s.extent[1] - s.extent[0]) * (s.extent[3] - s.extent[2]) <= 30 * 24 else .25


def blocked(s: Site, cell: float, margin: float) -> tuple[list[bytearray], int, int]:
    x0, x1, z0, z1 = s.extent
    nx, nz = math.ceil((x1 - x0) / cell - 1e-9), math.ceil((z1 - z0) / cell - 1e-9)
    rows = [bytearray(nx) for _ in range(nz)]
    for x, z, w, d, _ in s.boxes:
        low = max(0, math.floor((z - d / 2 - margin - z0) / cell - .5))
        high = min(nz - 1, math.ceil((z + d / 2 + margin - z0) / cell - .5))
        for i in range(low, high + 1):
            dz = max(0., abs(z0 + (i + .5) * cell - z) - d / 2)
            if dz > margin:
                continue
            half = w / 2 + math.sqrt(margin * margin - dz * dz)
            a = max(0, math.ceil((x - half - x0) / cell - .5))
            b = min(nx - 1, math.floor((x + half - x0) / cell - .5))
            if a <= b:
                rows[i][a:b + 1] = b"\x01" * (b - a + 1)
    return rows, nx, nz


def cell_of(s: Site, point: tuple[float, float], cell: float) -> tuple[int, int]:
    return int((point[1] - s.extent[2]) / cell), int((point[0] - s.extent[0]) / cell)


def flood(rows: list[bytearray], nx: int, start: tuple[int, int]) -> dict[int, int]:
    parent = {start[0] * nx + start[1]: -1}
    pending = deque([start])
    while pending:
        i, j = pending.popleft()
        for a, b in ((i + 1, j), (i - 1, j), (i, j + 1), (i, j - 1)):
            if 0 <= a < len(rows) and 0 <= b < nx and not rows[a][b] and a * nx + b not in parent:
                parent[a * nx + b] = i * nx + j
                pending.append((a, b))
    return parent


def distance_to_boxes(s: Site, x: float, z: float) -> float:
    return min(math.hypot(max(0., abs(x - bx) - w / 2), max(0., abs(z - bz) - d / 2)) for bx, bz, w, d, _ in s.boxes)


def reachability_problems(s: Site) -> list[str]:
    cell = cell_for(s)
    rows, nx, _ = blocked(s, cell, RADIUS + cell / 2)
    start = cell_of(s, s.start[:2], cell)
    if rows[start[0]][start[1]]:
        return ["start cell is blocked"]
    parent = flood(rows, nx, start)
    free = sum(len(row) - sum(row) for row in rows)
    problems = [] if len(parent) == free else [f"{free - len(parent)} free cells unreachable from start"]
    for goal in s.goals:
        i, j = cell_of(s, goal, cell)
        if i * nx + j not in parent:
            problems.append(f"goal {goal} unreachable")
    return problems


def dock_route(s: Site) -> tuple[float, int]:
    cell = cell_for(s)
    rows, nx, _ = blocked(s, cell, RADIUS + cell / 2)
    parent = flood(rows, nx, cell_of(s, s.start[:2], cell))
    i, j = cell_of(s, s.goals[0], cell)
    k, steps, owners = i * nx + j, 0, []
    tops = [z.rect for z in s.zones if z.kind in TOP]
    while k >= 0:
        x, z = s.extent[0] + (k % nx + .5) * cell, s.extent[2] + (k // nx + .5) * cell
        owner = next((n for n, r in enumerate(tops) if r[0] <= x <= r[1] and r[2] <= z <= r[3]), -1)
        if owner >= 0 and owner not in owners:
            owners.append(owner)
        k = parent[k]
        steps += 1
    return steps * cell, len(owners)


def zone_hops(s: Site) -> dict[int, int]:
    tops = [z.rect for z in s.zones if z.kind in TOP]

    def owner(p: tuple[float, float]) -> int:
        return next((n for n, r in enumerate(tops) if r[0] <= p[0] <= r[1] and r[2] <= p[1] <= r[3]), -1)

    links: set[tuple[int, int]] = set()
    for x, z, _, axis in s.doors:
        a, b = owner((x, z - 1) if axis == "x" else (x - 1, z)), owner((x, z + 1) if axis == "x" else (x + 1, z))
        if a >= 0 and b >= 0 and a != b:
            links |= {(a, b), (b, a)}
    first = owner(s.start[:2])
    hops, pending = {first: 0}, deque([first])
    while pending:
        n = pending.popleft()
        for a, b in sorted(links):
            if a == n and b not in hops:
                hops[b] = hops[n] + 1
                pending.append(b)
    return hops


def overlapping(a: tuple[float, ...], b: tuple[float, ...]) -> bool:
    return (abs(a[0] - b[0]) < (a[2] + b[2]) / 2 - 1e-9) and (abs(a[1] - b[1]) < (a[3] + b[3]) / 2 - 1e-9)


def gap(a: tuple[float, ...], b: tuple[float, ...]) -> float:
    return math.hypot(max(0., abs(a[0] - b[0]) - (a[2] + b[2]) / 2), max(0., abs(a[1] - b[1]) - (a[3] + b[3]) / 2))


def pairs(boxes: tuple[tuple[float, ...], ...], reach: float) -> list[tuple[int, int]]:
    buckets: dict[tuple[int, int], list[int]] = {}
    for k, (x, z, w, d, _) in enumerate(boxes):
        for i in range(math.floor((x - w / 2 - reach) / 4), math.floor((x + w / 2 + reach) / 4) + 1):
            for j in range(math.floor((z - d / 2 - reach) / 4), math.floor((z + d / 2 + reach) / 4) + 1):
                buckets.setdefault((i, j), []).append(k)
    return sorted({(a, b) for group in buckets.values() for a in group for b in group if a < b})


def spacing_problems(s: Site) -> list[str]:
    problems = []
    for a, b in pairs(s.boxes, MIN_PASSAGE):
        if overlapping(s.boxes[a], s.boxes[b]):
            problems.append(f"boxes {a} and {b} overlap")
        elif 1e-9 < gap(s.boxes[a], s.boxes[b]) < MIN_PASSAGE - 1e-9:
            problems.append(f"boxes {a} and {b} leave a {gap(s.boxes[a], s.boxes[b]):.3f} m passage")
    return problems


def placement_problems(s: Site) -> list[str]:
    x0, x1, z0, z1 = s.extent
    problems = [f"box {k} outside the extent" for k, (x, z, w, d, _) in enumerate(s.boxes)
                if x - w / 2 < x0 - 1e-9 or x + w / 2 > x1 + 1e-9 or z - d / 2 < z0 - 1e-9 or z + d / 2 > z1 + 1e-9]
    if distance_to_boxes(s, *s.start[:2]) < GOAL_CLEARANCE - 1e-9:
        problems.append("a box crowds the start")
    problems += [f"a box crowds goal {g}" for g in s.goals if distance_to_boxes(s, *g) < GOAL_CLEARANCE - 1e-9]
    for k, (x, z, width, axis) in enumerate(s.doors):
        opening = (x, z, width, .2) if axis == "x" else (x, z, .2, width)
        if width < MIN_PASSAGE - 1e-9:
            problems.append(f"door {k} is {width} m wide")
        problems += [f"box {n} blocks door {k}" for n, b in enumerate(s.boxes) if overlapping(opening, b)]
    edges = {"south": (0, lambda b: b[1] - b[3] / 2 - z0), "north": (0, lambda b: b[1] + b[3] / 2 - z1),
             "west": (1, lambda b: b[0] - b[2] / 2 - x0), "east": (1, lambda b: b[0] + b[2] / 2 - x1)}
    for side, (along, offset) in edges.items():
        spans = sorted((b[along] - b[2 + along] / 2, b[along] + b[2 + along] / 2) for b in s.boxes
                       if abs(offset(b)) < 1e-9)
        reach, end = (x0, x1) if along == 0 else (z0, z1)
        for a, b in spans:
            if a <= reach + 1e-9:
                reach = max(reach, b)
        if reach < end - 1e-9:
            problems.append(f"the {side} edge is not walled")
    return problems


def openness_problems(s: Site, limit: float = MAX_OPEN) -> list[str]:
    cell = .2
    rows, nx, _ = blocked(s, cell, limit - cell / math.sqrt(2))
    solid, _, _ = blocked(s, cell, 0.)
    lonely = sum(1 for row, inside in zip(rows, solid) for a, b in zip(row, inside) if not a and not b)
    return [f"{lonely} floor cells farther than {limit} m from anything solid"] if lonely else []


def segment_distance(a: tuple[float, float], b: tuple[float, float], c: tuple[float, float],
                     d: tuple[float, float]) -> float:
    def point(p: tuple[float, float], q: tuple[float, float], r: tuple[float, float]) -> float:
        dx, dz = r[0] - q[0], r[1] - q[1]
        t = 0. if dx == dz == 0 else max(0., min(1., ((p[0] - q[0]) * dx + (p[1] - q[1]) * dz) / (dx * dx + dz * dz)))
        return math.hypot(p[0] - q[0] - t * dx, p[1] - q[1] - t * dz)

    def side(p: tuple[float, float], q: tuple[float, float], r: tuple[float, float]) -> float:
        return (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])

    if side(a, b, c) * side(a, b, d) < 0 and side(c, d, a) * side(c, d, b) < 0:
        return 0.
    return min(point(a, c, d), point(b, c, d), point(c, a, b), point(d, a, b))


def segment_box(a: tuple[float, float], b: tuple[float, float], box: tuple[float, ...]) -> float:
    x, z, w, d = box[:4]
    if abs(a[0] - x) <= w / 2 and abs(a[1] - z) <= d / 2:
        return 0.
    corners = [(x - w / 2, z - d / 2), (x + w / 2, z - d / 2), (x + w / 2, z + d / 2), (x - w / 2, z + d / 2)]
    return min(segment_distance(a, b, corners[k], corners[(k + 1) % 4]) for k in range(4))


def graph_problems(s: Site) -> list[str]:
    problems = []
    for a, b in s.edges:
        p, q = s.waypoints[a], s.waypoints[b]
        if math.dist(p, q) > robot_sites.EDGE_MAX + 1e-9:
            problems.append(f"edge {a}-{b} is {math.dist(p, q):.2f} m long")
        span = (min(p[0], q[0]) - 1, max(p[0], q[0]) + 1, min(p[1], q[1]) - 1, max(p[1], q[1]) + 1)
        for k, box in enumerate(s.boxes):
            x, z, w, d, _ = box
            if x + w / 2 < span[0] or x - w / 2 > span[1] or z + d / 2 < span[2] or z - d / 2 > span[3]:
                continue
            if segment_box(p, q, box) <= RADIUS:
                problems.append(f"edge {a}-{b} hits box {k}")
    adjacent: dict[int, list[int]] = {k: [] for k in range(len(s.waypoints))}
    for a, b in s.edges:
        adjacent[a].append(b)
        adjacent[b].append(a)
    seen, pending = {0}, [0]
    while pending:
        for m in adjacent[pending.pop()]:
            if m not in seen:
                seen.add(m)
                pending.append(m)
    if len(seen) != len(s.waypoints):
        problems.append(f"{len(s.waypoints) - len(seen)} waypoints are cut off from the graph")
    problems += [f"{p} is not a waypoint" for p in [s.start[:2], *s.goals] if p not in s.waypoints]
    return problems


def beams(s: Site, x: float, z: float, yaw: float) -> list[float]:
    values = []
    for beam in range(24):
        angle = yaw + beam * math.tau / 24
        dx, dz = math.cos(angle), math.sin(angle)
        dx = dx if abs(dx) > 1e-10 else 1e-10
        dz = dz if abs(dz) > 1e-10 else 1e-10
        distance = robot_sites.SONAR_RANGE
        for bx, bz, w, d, _ in s.boxes:
            if abs(bx - x) - w / 2 > distance or abs(bz - z) - d / 2 > distance:
                continue
            a, b = sorted(((bx - w / 2 - x) / dx, (bx + w / 2 - x) / dx))
            c, e = sorted(((bz - d / 2 - z) / dz, (bz + d / 2 - z) / dz))
            if 0 <= max(a, c) <= min(b, e):
                distance = min(distance, max(a, c))
        values.append(distance)
    return values


def all_clear_share(s: Site, samples: int, seed: int) -> float:
    rng = Random(seed)
    found = clear = 0
    while found < samples:
        x, z = rng.uniform(s.extent[0], s.extent[1]), rng.uniform(s.extent[2], s.extent[3])
        if distance_to_boxes(s, x, z) <= RADIUS:
            continue
        found += 1
        clear += min(beams(s, x, z, rng.uniform(0, math.tau))) >= robot_sites.SONAR_RANGE
    return clear / samples


@pytest.mark.parametrize("size", list(SIZES))
@pytest.mark.parametrize("kind", KINDS)
def test_every_seed_meets_every_guarantee(kind: str, size: str) -> None:
    for seed in range(SEEDS[size]):
        s = site(kind, seed, size)
        problems = (reachability_problems(s) + spacing_problems(s) + placement_problems(s) + openness_problems(s)
                    + graph_problems(s))
        assert not problems, (kind, seed, size, problems[:5])
        length, zones = dock_route(s)
        assert length >= .5 * max(s.extent[1] - s.extent[0], s.extent[3] - s.extent[2]), (kind, seed, size, length)
        if kind == "site":
            reach = zone_hops(s)
            assert zones >= min(3, 1 + max(reach.values())), (seed, size, zones, reach)


def test_robot_constants_match_the_simulator() -> None:
    from src.continual import robot_world

    assert (RADIUS, DOCK_RADIUS, STEP, TURN) == (robot_world.RADIUS, robot_world.DOCK_RADIUS, robot_world.STEP,
                                                 robot_world.TURN)
    assert max(robot_world.scan(robot_world.Pose(0., 0., 0.), [])) <= robot_sites.SONAR_RANGE
    sharpest = STEP / (2 * TURN)
    assert MIN_PASSAGE >= 2 * (sharpest + RADIUS) + .3


def test_generator_does_not_touch_the_old_scenarios() -> None:
    source = (ROOT / "src/continual/robot_sites.py").read_text()
    assert "robot_scenarios" not in source and "robot_world" not in source
    assert not set(KINDS) & {"maze", "gates", "cargo", "aisles", "warehouse"}


def test_sizes_cover_four_to_sixty_times_todays_floor() -> None:
    areas = sorted(w * d / 80 for w, d in SIZES.values())
    for wanted in (4, 9, 25, 60):
        assert any(abs(a - wanted) / wanted < .05 for a in areas)
    custom = build("racking", 3, "64x48")
    assert custom.extent == (-32., 32., -24., 24.) and custom.size == "64x48"
    assert build("site", 3, "36.5x22").extent == (-18.25, 18.25, -11., 11.)


@pytest.mark.parametrize("args", [("maze", 1, "x4"), ("warehouse", 1, "x4"), ("racking", -1, "x4"),
                                  ("racking", 2**31, "x4"), ("racking", 1.0, "x4"), ("racking", True, "x4"),
                                  ("racking", 1, "x5"), ("racking", 1, "10x8"), ("racking", 1, "300x20"),
                                  ("racking", 1, "201x170"), ("racking", 1, 20)])
def test_invalid_arguments_are_rejected(args: tuple[object, object, object]) -> None:
    loose: Callable[..., Site] = build
    with pytest.raises(ValueError):
        loose(*args)


def test_json_is_canonical_and_self_verifying() -> None:
    s = site("site", 5, "x25")
    body = s.to_json()
    digest = body.pop("sha256")
    assert digest == __import__("hashlib").sha256(canonical(body)).hexdigest()
    assert json.loads(json.dumps(s.to_json())) == s.to_json()
    assert body["schema"] == "minimac.site.v1" and body["boxes"] == [list(b) for b in s.boxes]
    assert body["tags"] == list(s.tags) and len(s.tags) == len(s.boxes)
    assert all(len(b) == 5 for b in s.boxes) and all(t in TAGS and t != "door_frame" for t in s.tags)
    assert all(isinstance(z, Zone) and z.kind for z in s.zones)
    assert all(abs(v * 1000 - round(v * 1000)) < 1e-6 for b in s.boxes for v in b)


def test_output_is_identical_across_processes_and_hash_seeds() -> None:
    code = "from src.continual.robot_sites import build; print(build('site', 11, 'x25').to_json()['sha256'])"
    digests = {subprocess.run([sys.executable, "-c", code], cwd=ROOT, capture_output=True, text=True, check=True,
                              env={**os.environ, "PYTHONHASHSEED": value}).stdout.strip() for value in ("0", "4242")}
    assert digests == {build("site", 11, "x25").to_json()["sha256"]}
    assert site(*PINNED).to_json() == build(*PINNED).to_json()
    assert build(*PINNED).to_json()["sha256"] == PINNED_SHA


PINNED_SHA = "d77c710cba55ccba5e0e2d1415369ba4e03fe26f2d9ec95e9af5739459e3e53f"


def test_seeds_give_visibly_different_sites() -> None:
    for kind in KINDS:
        sites = [site(kind, seed, "x25") for seed in range(8)]
        assert len({s.to_json()["sha256"] for s in sites}) == 8
        assert len({dict(s.params)["clutter"] for s in sites}) >= 5
        assert len({tuple(z.rect for z in s.zones if z.kind in TOP) for s in sites}) >= 6
        assert len({s.doors for s in sites}) >= 6
        boxes = [set(s.boxes) for s in sites]
        assert all(len(a & b) < .5 * min(len(a), len(b)) for n, a in enumerate(boxes) for b in boxes[n + 1:])
    racks = [site("racking", seed, "x60") for seed in range(6)]
    directions = {(b[2] > b[3]) for s in racks for b, t in zip(s.boxes, s.tags) if t == "rack" and max(b[2], b[3]) > 6}
    assert directions == {True, False}


def test_sonar_rarely_reads_all_clear() -> None:
    for kind in KINDS:
        for size in ("x25", "x60"):
            assert all_clear_share(site(kind, 2, size), 200, 9) <= ALL_CLEAR_LIMIT, (kind, size)


ALL_CLEAR_LIMIT = .02


@pytest.mark.parametrize("kind", KINDS)
def test_timed_changes_never_cut_off_the_dock(kind: str) -> None:
    for size, seed, change_seeds in (("x9", 4, (0, 1)), ("x25", 1, (0, 1)), ("x60", 2, (0,))):
        s = site(kind, seed, size)
        before = s.to_json()
        for change_seed in change_seeds:
            timeline = changes(s, change_seed)
            assert timeline == changes(s, change_seed) and s.to_json() == before
            assert timeline and all(c.action in ACTIONS for c in timeline)
            assert [c.step for c in timeline] == sorted(c.step for c in timeline)
            closed: set[str] = set()
            for c in timeline:
                if c.action == "close":
                    assert c.ref.startswith("door:") and int(c.ref[5:]) < len(s.doors) and c.ref not in closed
                    closed.add(c.ref)
                if c.action == "open":
                    assert c.ref in closed
                    closed.discard(c.ref)
            for step in sorted({c.step for c in timeline}):
                boxes, tags = boxes_at(s, timeline, step)
                state = dataclasses.replace(s, boxes=boxes, tags=tags)
                cell = cell_for(s)
                rows, nx, _ = blocked(state, cell, RADIUS + cell / 2)
                parent = flood(rows, nx, cell_of(s, s.start[:2], cell))
                for goal in s.goals:
                    i, j = cell_of(s, goal, cell)
                    assert i * nx + j in parent, (kind, size, change_seed, step, goal)
                assert not any(overlapping(boxes[a], boxes[b]) for a, b in pairs(boxes, 0.)), (kind, size, step)
                moved = [c.box for c in timeline if c.step == step and c.action in ("appear", "move")]
                assert all(distance_to_boxes(dataclasses.replace(s, boxes=(b,)), *p) >= GOAL_CLEARANCE - 1e-9
                           for b in moved for p in [s.start[:2], *s.goals])


def manual(boxes: list[tuple[float, float, float, float, float]], waypoints: tuple[tuple[float, float], ...] = (),
           edges: tuple[tuple[int, int], ...] = ()) -> Site:
    walls = [(0., -7.9, 20., .2, 3.), (0., 7.9, 20., .2, 3.), (-9.9, 0., .2, 15.6, 3.), (9.9, 0., .2, 15.6, 3.)]
    every = walls + boxes
    points = waypoints or ((-8., 0.), (8., 0.))
    return Site(kind="racking", seed=0, size="x4", extent=(-10., 10., -8., 8.), start=(*points[0], 0.),
                goals=(points[-1],), boxes=tuple(every), tags=tuple("wall" for _ in every), zones=(), doors=(),
                waypoints=points, edges=edges)


def test_checkers_reject_hand_made_faults() -> None:
    split = manual([(0., 0., .2, 15.6, 3.)])
    assert reachability_problems(split)
    narrow = manual([(-3., 0., 1., 1., 1.), (-1.5, 0., 1., 1., 1.)])
    assert spacing_problems(narrow)
    assert openness_problems(manual([]))
    through = manual([(0., 0., 1., 1., 1.)], ((-8., 0.), (-3., 0.), (3., 0.), (8., 0.)), ((0, 1), (1, 2), (2, 3)))
    assert graph_problems(through)
    door = dataclasses.replace(split, boxes=split.boxes[:4] + ((0., -4.9, .2, 5.8, 3.), (0., 4.9, .2, 5.8, 3.)),
                               tags=("wall",) * 6, doors=((0., 0., 4., "z"),))
    assert not reachability_problems(door)
    shut = (Change(5, "close", "door:0", robot_sites.panel(door.doors[0]), "door_frame"),)
    assert linked(door, boxes_at(door, (), 0)[0], [door.start[:2], door.goals[0]])
    assert not linked(door, boxes_at(door, shut, 5)[0], [door.start[:2], door.goals[0]])
    crowded = dataclasses.replace(door, boxes=door.boxes + ((0., 0., 1., 1., 1.),), tags=door.tags + ("crate",))
    assert placement_problems(crowded)
