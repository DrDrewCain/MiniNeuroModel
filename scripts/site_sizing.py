"""Measure today's route planners on generated sites. The simulator is used read-only and patched only in-process."""
from __future__ import annotations

import argparse
import hashlib
import json
import math
from collections.abc import Callable
from dataclasses import asdict, dataclass, field
from heapq import heappop, heappush
from pathlib import Path
from random import Random
from time import process_time

from scripts.robot_data import ROOT
from scripts.robot_lab import load_model
from src.continual import robot_world as rw
from src.continual.robot_sites import KINDS, SIZES, Site, build
from src.continual.sensor_stream import SensorModel

Box = tuple[float, float, float, float, float]
Point = tuple[float, float]
WORLD = Path(rw.__file__)
LINEAR_OVERLAPS, LINEAR_SCAN, LANDING, GUIDANCE = rw.overlaps, rw.scan, rw.landing, rw.guidance
LIMIT = 3200
LOOKAHEAD = 10.
CELL = 2.
PATCH = (-5., 5., -4., 4.)


@dataclass
class Plan:
    found: bool
    expansions: int
    steps: int
    cpu: float
    reached: bool
    collided: bool
    start_turns: int
    route_turns: int
    dock_turns: int
    legs: int = 1
    failed_leg: int = -1
    codes: list[int] = field(default_factory=list)

    def summary(self) -> dict[str, object]:
        row = asdict(self)
        del row["codes"]
        row["limit_hit"] = self.expansions >= LIMIT
        return row


class Probe:
    def __init__(self) -> None:
        self.landings = 0
        self.scans = 0


PROBE = Probe()


class Grid:
    def __init__(self, boxes: list[Box]) -> None:
        self.boxes = boxes
        self.cells: dict[tuple[int, int], list[int]] = {}
        for k, (x, z, w, d, _) in enumerate(boxes):
            for i in range(math.floor((x - w / 2) / CELL), math.floor((x + w / 2) / CELL) + 1):
                for j in range(math.floor((z - d / 2) / CELL), math.floor((z + d / 2) / CELL) + 1):
                    self.cells.setdefault((i, j), []).append(k)

    def near(self, x0: float, x1: float, z0: float, z1: float) -> list[Box]:
        found: dict[int, None] = {}
        for i in range(math.floor(x0 / CELL), math.floor(x1 / CELL) + 1):
            for j in range(math.floor(z0 / CELL), math.floor(z1 / CELL) + 1):
                found.update(dict.fromkeys(self.cells.get((i, j), ())))
        return [self.boxes[k] for k in found]


GRIDS: dict[int, Grid] = {}


def grid(boxes: list[Box]) -> Grid:
    found = GRIDS.get(id(boxes))
    if found is None or found.boxes is not boxes or len(found.boxes) != len(boxes):
        found = GRIDS[id(boxes)] = Grid(boxes)
    return found


def indexed_overlaps(x: float, z: float, radius: float, boxes: list[Box]) -> bool:
    if abs(x) + radius > rw.WIDTH / 2 or abs(z) + radius > rw.DEPTH / 2:
        return True
    return any(math.hypot(max(0., abs(x - bx) - w / 2), max(0., abs(z - bz) - d / 2)) <= radius
               for bx, bz, w, d, _ in grid(boxes).near(x - radius, x + radius, z - radius, z + radius))


def indexed_scan(pose: rw.Pose, boxes: list[Box]) -> tuple[float, ...]:
    nearby = grid(boxes).near(pose.x - 5., pose.x + 5., pose.z - 5., pose.z + 5.)
    values = []
    for beam in range(24):
        angle = pose.yaw + beam * math.tau / 24
        dx, dz = math.cos(angle), math.sin(angle)
        dx = dx if abs(dx) > 1e-10 else 1e-10
        dz = dz if abs(dz) > 1e-10 else 1e-10
        distance = min(5., (math.copysign(rw.WIDTH / 2, dx) - pose.x) / dx,
                       (math.copysign(rw.DEPTH / 2, dz) - pose.z) / dz)
        for x, z, w, d, _ in nearby:
            a, b = sorted(((x - w / 2 - pose.x) / dx, (x + w / 2 - pose.x) / dx))
            c, e = sorted(((z - d / 2 - pose.z) / dz, (z + d / 2 - pose.z) / dz))
            if 0 <= max(a, c) <= min(b, e):
                distance = min(distance, max(a, c))
        values.append(round(distance, 5))
    return tuple(values)


def use(site: Site, indexed: bool, euclid: bool) -> None:
    rw.WIDTH, rw.DEPTH = site.extent[1] - site.extent[0], site.extent[3] - site.extent[2]
    overlaps = indexed_overlaps if indexed else LINEAR_OVERLAPS
    scanner = indexed_scan if indexed else LINEAR_SCAN

    def counted_scan(pose: rw.Pose, boxes: list[Box]) -> tuple[float, ...]:
        PROBE.scans += 1
        return scanner(pose, boxes)

    def counted_landing(pose: rw.Pose, goal: Point, boxes: list[Box], exact: bool) -> tuple[list[int], float] | None:
        PROBE.landings += 1
        return LANDING(pose, goal, boxes, exact)

    def straight(boxes: list[Box], goal: Point) -> Callable[[float, float], float]:
        return lambda x, z: math.dist((x, z), goal)

    setattr(rw, "overlaps", overlaps)
    setattr(rw, "scan", counted_scan)
    setattr(rw, "landing", counted_landing)
    setattr(rw, "guidance", straight if euclid else GUIDANCE)


def replay(start: rw.Pose, codes: list[int], goal: Point, boxes: list[Box]) -> tuple[rw.Pose, bool, list[int]]:
    pose, moving = start, False
    turns = [0, 0, 0]
    for code in codes:
        _, nxt = rw.advance(pose, code, goal, boxes)
        if nxt is None or LINEAR_OVERLAPS(nxt.x, nxt.z, rw.RADIUS, boxes):
            return pose, True, turns
        if nxt[:2] == pose[:2]:
            turns[2 if code == rw.ALIGN else 1 if moving else 0] += 1
        else:
            moving = True
        pose = nxt
    return pose, False, turns


def timed(planner: Callable[[], list[int]], counter: str) -> tuple[list[int], int, float]:
    PROBE.landings = PROBE.scans = 0
    begin = process_time()
    try:
        codes = planner()
    except ValueError:
        codes = []
    spent = process_time() - begin
    return codes, PROBE.landings if counter == "landing" else PROBE.scans, spent


def direct(model: SensorModel, site: Site, start: rw.Pose, goal: Point, boxes: list[Box], *, indexed: bool,
           euclid: bool, classic: bool = False) -> Plan:
    use(site, indexed, euclid)
    if classic:
        codes, used, spent = timed(lambda: rw.navigate(model, start, boxes, goal, exact=True), "scan")
    else:
        codes, used, spent = timed(lambda: rw.glide(model, start, boxes, goal, True), "landing")
    use(site, True, euclid)
    end, collided, turns = replay(start, codes, goal, boxes)
    return Plan(bool(codes), used, len(codes), round(spent, 4), not collided and end[:2] == goal, collided, turns[0],
                turns[1], turns[2], codes=codes)


def route(site: Site, a: int, b: int) -> tuple[list[int], float]:
    adjacent: dict[int, list[int]] = {k: [] for k in range(len(site.waypoints))}
    for p, q in site.edges:
        adjacent[p].append(q)
        adjacent[q].append(p)
    best, previous = {a: 0.}, {a: -1}
    frontier = [(0., a)]
    while frontier:
        cost, k = heappop(frontier)
        if k == b:
            break
        if cost > best[k]:
            continue
        for m in adjacent[k]:
            total = cost + math.dist(site.waypoints[k], site.waypoints[m])
            if total < best.get(m, math.inf):
                best[m], previous[m] = total, k
                heappush(frontier, (total, m))
    path, k = [], b
    while k >= 0:
        path.append(k)
        k = previous[k]
    return path[::-1], best[b]


def legs(site: Site, path: list[int], ahead: float) -> list[int]:
    chosen, k = [], 0
    while k < len(path) - 1:
        nxt = k + 1
        along = math.dist(site.waypoints[path[k]], site.waypoints[path[nxt]])
        while nxt < len(path) - 1:
            step = math.dist(site.waypoints[path[nxt]], site.waypoints[path[nxt + 1]])
            if along + step > ahead:
                break
            along += step
            nxt += 1
        chosen.append(path[nxt])
        k = nxt
    return chosen


def hierarchical(model: SensorModel, site: Site, start: rw.Pose, goal_index: int, start_index: int,
                 boxes: list[Box], ahead: float) -> Plan:
    use(site, True, False)
    path, _ = route(site, start_index, goal_index)
    targets = legs(site, path, ahead)
    pose, used, spent = start, 0, 0.
    codes: list[int] = []
    for n, target in enumerate(targets):
        goal = site.waypoints[target]
        last = n == len(targets) - 1
        if not last and math.dist(pose[:2], goal) <= rw.DOCK_RADIUS:
            continue
        leg, count, cost = timed(lambda: rw.glide(model, pose, boxes, goal, last), "landing")
        used, spent = used + count, spent + cost
        end, collided, _ = replay(pose, leg, goal, boxes)
        arrived = end[:2] == goal if last else math.dist(end[:2], goal) <= rw.DOCK_RADIUS
        if not leg or collided or not arrived:
            return Plan(False, used, len(codes), round(spent, 4), False, collided, 0, 0, 0, len(targets), n)
        codes += leg
        pose = end
    end, collided, turns = replay(start, codes, site.waypoints[goal_index], boxes)
    return Plan(not collided and end[:2] == site.waypoints[goal_index], used, len(codes), round(spent, 4),
                end[:2] == site.waypoints[goal_index], collided, turns[0], turns[1], turns[2], legs=len(targets))


def touches_patch(a: Point, b: Point) -> bool:
    inside = [PATCH[0] <= p[0] <= PATCH[1] and PATCH[2] <= p[1] <= PATCH[3] for p in (a, b)]
    if any(inside):
        return True
    return any(PATCH[0] <= a[0] + (b[0] - a[0]) * t / 50 <= PATCH[1] and PATCH[2] <= a[1] + (b[1] - a[1]) * t / 50
               <= PATCH[3] for t in range(51))


def pairs(site: Site, rng: Random) -> list[tuple[str, int, int, float]]:
    home = site.waypoints.index(site.start[:2])
    chosen = [("dock", home, site.waypoints.index(site.goals[0]), site.start[2])]
    if len(site.goals) > 1:
        chosen.append(("goal", home, site.waypoints.index(site.goals[1]), site.start[2]))
    while len(chosen) < 4:
        a = rng.randrange(len(site.waypoints))
        ranked = sorted(range(len(site.waypoints)), key=lambda k: (math.dist(site.waypoints[a], site.waypoints[k]), k))
        label = "near" if len(chosen) == 2 else "far"
        b = ranked[min(len(ranked) - 1, 6)] if label == "near" else ranked[-1 - rng.randrange(max(1, len(ranked) // 8))]
        if b != a:
            chosen.append((label, a, b, rng.randrange(4) * math.pi / 2))
    return chosen


def fingerprint() -> dict[str, object]:
    return dict(mtime=WORLD.stat().st_mtime, sha256=hashlib.sha256(WORLD.read_bytes()).hexdigest())


def finished(out: Path) -> set[tuple[str, str, int]]:
    if not out.exists():
        return set()
    counts: dict[tuple[str, str, int], int] = {}
    for line in out.read_text().splitlines():
        record = json.loads(line)
        if "pair" in record:
            key = (str(record["kind"]), str(record["size"]), int(record["seed"]))
            counts[key] = counts.get(key, 0) + 1
    return {key for key, n in counts.items() if n >= 4}


def measure(model: SensorModel, kind: str, size: str, seed: int, linear: int, out: Path) -> None:
    if (kind, size, seed) in finished(out):
        return
    site = build(kind, seed, size)
    boxes = list(site.boxes)
    rng = Random(f"{kind}:{size}:{seed}")
    for n, (label, a, b, yaw) in enumerate(pairs(site, rng)):
        start = rw.Pose(site.waypoints[a][0], site.waypoints[a][1], yaw)
        goal = site.waypoints[b]
        _, graph = route(site, a, b)
        glide = direct(model, site, start, goal, boxes, indexed=True, euclid=False)
        euclid = direct(model, site, start, goal, boxes, indexed=True, euclid=True)
        classic = None if glide.found else direct(model, site, start, goal, boxes, indexed=True, euclid=False,
                                                  classic=True)
        smooth = glide if classic is None else Plan(**{**asdict(classic), "expansions": glide.expansions
                                                       + classic.expansions, "cpu": round(glide.cpu + classic.cpu, 4)})
        each = hierarchical(model, site, start, b, a, boxes, 0.)
        ahead = hierarchical(model, site, start, b, a, boxes, LOOKAHEAD)
        row: dict[str, object] = dict(
            kind=kind, size=size, seed=seed, pair=label, boxes=len(boxes), straight=round(math.dist(start[:2], goal), 2),
            graph=round(graph, 2), patch=touches_patch(start[:2], goal), glide=glide.summary(),
            glide_euclid=euclid.summary(), navigate=classic.summary() if classic else None, smooth=smooth.summary(),
            each=each.summary(), ahead=ahead.summary())
        if n < linear and seed == 0:
            check = direct(model, site, start, goal, boxes, indexed=False, euclid=False)
            row["linear"] = dict(cpu=check.cpu, same=check.codes == glide.codes and check.expansions == glide.expansions)
        with out.open("a") as handle:
            handle.write(json.dumps(row) + "\n")
        print(kind, size, seed, label, f"graph {graph:.1f} m", "glide", glide.found, glide.expansions, glide.cpu,
              "euclid", euclid.found, euclid.expansions, "each", each.found, each.expansions, each.route_turns,
              "ahead", ahead.found, ahead.expansions, ahead.route_turns, row.get("linear", ""), flush=True)


def micro(kind: str, size: str, out: Path) -> None:
    site = build(kind, 0, size)
    boxes = list(site.boxes)
    use(site, True, False)
    rng = Random(f"micro:{kind}:{size}")
    points: list[rw.Pose] = []
    while len(points) < 1500:
        x, z = rng.uniform(site.extent[0], site.extent[1]), rng.uniform(site.extent[2], site.extent[3])
        points.append(rw.Pose(x, z, rng.uniform(0, math.tau)))
    timings: dict[str, float] = {}
    results: dict[str, list[object]] = {}
    for name, fn in (("overlaps_linear", LINEAR_OVERLAPS), ("overlaps_indexed", indexed_overlaps)):
        begin = process_time()
        results[name] = [fn(p.x, p.z, rw.RADIUS, boxes) for p in points]
        timings[name] = (process_time() - begin) / len(points) * 1e6
    for name, scanner in (("scan_linear", LINEAR_SCAN), ("scan_indexed", indexed_scan)):
        begin = process_time()
        results[name] = [scanner(p, boxes) for p in points[:300]]
        timings[name] = (process_time() - begin) / 300 * 1e6
    row = dict(kind=kind, size=size, boxes=len(boxes), **{f"{k}_us": round(v, 2) for k, v in timings.items()},
               overlaps_same=results["overlaps_linear"] == results["overlaps_indexed"],
               scan_same=results["scan_linear"] == results["scan_indexed"])
    with out.open("a") as handle:
        handle.write(json.dumps(dict(micro=row)) + "\n")
    print(json.dumps(row), flush=True)


def share(rows: list[dict[str, object]], test: Callable[[dict[str, object]], bool]) -> float:
    return round(sum(map(test, rows)) / len(rows), 3) if rows else 0.


def spread(values: list[float]) -> dict[str, float]:
    if not values:
        return {}
    ordered = sorted(values)
    return dict(median=round(ordered[len(ordered) // 2], 4), p95=round(ordered[math.ceil(.95 * len(ordered)) - 1], 4),
                max=round(ordered[-1], 4))


def part(row: dict[str, object], name: str) -> dict[str, object]:
    found = row.get(name)
    return found if isinstance(found, dict) else {}


def number(row: dict[str, object], name: str, key: str) -> float:
    value = part(row, name).get(key, 0)
    return float(value) if isinstance(value, (int, float)) else 0.


def planner(rows: list[dict[str, object]], name: str) -> dict[str, object]:
    found = [r for r in rows if part(r, name).get("found")]
    return dict(found=share(rows, lambda r: bool(part(r, name).get("found"))),
                limit_hit=share(rows, lambda r: bool(part(r, name).get("limit_hit"))),
                expansions=spread([number(r, name, "expansions") for r in rows]),
                cpu_s=spread([number(r, name, "cpu") for r in rows]),
                steps_when_found=spread([number(r, name, "steps") for r in found]),
                routes_with_pivot_after_setting_off=sum(number(r, name, "route_turns") > 0 for r in found),
                pivots_after_setting_off=int(sum(number(r, name, "route_turns") for r in found)))


def group(rows: list[dict[str, object]]) -> dict[str, object]:
    both = [r for r in rows if part(r, "glide").get("found") and part(r, "each").get("found")]
    ahead = [r for r in rows if part(r, "glide").get("found") and part(r, "ahead").get("found")]
    linear = [part(r, "linear") for r in rows if part(r, "linear")]
    return dict(pairs=len(rows), boxes=spread([float(str(r["boxes"])) for r in rows]),
                graph_m=spread([float(str(r["graph"])) for r in rows]),
                beyond_max_route=sum(float(str(r["graph"])) / rw.STEP > rw.MAX_ROUTE for r in rows),
                glide=planner(rows, "glide"), glide_euclid=planner(rows, "glide_euclid"),
                smooth=planner(rows, "smooth"), waypoints_each=planner(rows, "each"),
                waypoints_ahead=planner(rows, "ahead"),
                glide_found_touching_old_patch=share([r for r in rows if r["patch"]],
                                                     lambda r: bool(part(r, "glide").get("found"))),
                glide_found_away_from_old_patch=share([r for r in rows if not r["patch"]],
                                                      lambda r: bool(part(r, "glide").get("found"))),
                each_steps_over_direct=spread([number(r, "each", "steps") / max(1., number(r, "glide", "steps"))
                                               for r in both]),
                ahead_steps_over_direct=spread([number(r, "ahead", "steps") / max(1., number(r, "glide", "steps"))
                                                for r in ahead]),
                linear_checks=len(linear), linear_identical=sum(bool(c.get("same")) for c in linear),
                linear_cpu_s=spread([float(str(c.get("cpu", 0))) for c in linear]),
                indexed_cpu_s_same_pairs=spread([number(r, "glide", "cpu") for r in rows if part(r, "linear")]))


def summarize(paths: list[Path]) -> dict[str, object]:
    rows: list[dict[str, object]] = []
    micros: list[dict[str, object]] = []
    worlds: list[dict[str, object]] = []
    for path in paths:
        for line in path.read_text().splitlines():
            record = json.loads(line)
            if "micro" in record:
                micros.append(record["micro"])
            elif "pair" in record:
                rows.append(record)
            else:
                worlds.append(record)
    unique = {(r["kind"], r["size"], r["seed"], r["pair"]): r for r in rows}
    rows = list(unique.values())
    sizes = [s for s in SIZES if any(r["size"] == s for r in rows)]
    return dict(schema="minimac.site-sizing.v1", limit=LIMIT, max_route=rw.MAX_ROUTE, step=rw.STEP,
                world=worlds, micro=micros,
                sizes={size: dict(area_m2=SIZES[size][0] * SIZES[size][1], times_today=SIZES[size][0] * SIZES[size][1] / 80,
                                  all=group([r for r in rows if r["size"] == size]),
                                  kinds={kind: group([r for r in rows if r["size"] == size and r["kind"] == kind])
                                         for kind in KINDS if any(r["size"] == size and r["kind"] == kind for r in rows)})
                       for size in sizes})


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", type=Path, default=ROOT / "sonar-weights.json")
    parser.add_argument("--kind", choices=KINDS, action="append")
    parser.add_argument("--size", choices=list(SIZES), action="append")
    parser.add_argument("--seeds", type=int, default=3)
    parser.add_argument("--linear", type=int, default=0)
    parser.add_argument("--micro", action="store_true")
    parser.add_argument("--summarize", type=Path, nargs="+")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.summarize:
        args.output.write_text(json.dumps(summarize(args.summarize), indent=1) + "\n")
        return
    model = load_model(args.model)
    before = fingerprint()
    with args.output.open("a") as handle:
        handle.write(json.dumps(dict(world=before, model=model.revision)) + "\n")
    for size in args.size or list(SIZES):
        for kind in args.kind or KINDS:
            if args.micro:
                micro(kind, size, args.output)
                continue
            for seed in range(args.seeds):
                measure(model, kind, size, seed, args.linear, args.output)
    after = fingerprint()
    with args.output.open("a") as handle:
        handle.write(json.dumps(dict(world_after=after, changed=after != before)) + "\n")


if __name__ == "__main__":
    main()
