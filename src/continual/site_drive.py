"""Model-guided routing on a generated site's graph, with swept-disc clearance."""
from __future__ import annotations

from heapq import heappop, heappush
import math
from typing import NamedTuple

from src.continual.robot_world import Box, Pose, RADIUS, TURN, scan
from src.continual.sensor_stream import SensorModel, motion_features

Point = tuple[float, float]


class Track(NamedTuple):
    points: list[Point]
    length: float
    decisions: int
    revision: int


def swept(a: Point, b: Point, box: Box, radius: float = RADIUS) -> bool:
    """Disc versus rectangle, including the round corners between successive poses."""
    x, z, w, d, _ = box
    left, right, low, high = x-w/2, x+w/2, z-d/2, z+d/2
    if (max(a[0], b[0]) < left-radius or min(a[0], b[0]) > right+radius or
            max(a[1], b[1]) < low-radius or min(a[1], b[1]) > high+radius):
        return False
    dx, dz = b[0]-a[0], b[1]-a[1]
    # The Minkowski sum is two overlapping strips and four corner discs.
    for ex, ez in ((radius, 0.), (0., radius)):
        lo, hi = 0., 1.
        for p, delta, start, end in ((a[0], dx, left-ex, right+ex), (a[1], dz, low-ez, high+ez)):
            if delta == 0:
                if not start <= p <= end:
                    hi = -1.
                continue
            t, u = (start-p)/delta, (end-p)/delta
            lo, hi = max(lo, min(t, u)), min(hi, max(t, u))
        if hi >= lo:
            return True
    length2 = dx*dx + dz*dz
    for cx in (left, right):
        for cz in (low, high):
            t = min(1., max(0., ((cx-a[0])*dx+(cz-a[1])*dz)/length2)) if length2 else 0.
            if math.hypot(a[0]+t*dx-cx, a[1]+t*dz-cz) <= radius:
                return True
    return False


class Floor:
    def __init__(self, site: dict):
        self.bounds = site["extent"]
        self.cells: dict[tuple[int, int], set[Box]] = {}
        for x, z, w, d, h in site["boxes"]:
            for cell in self.grid((x-w/2, z-d/2), (x+w/2, z+d/2), 0.):
                self.cells.setdefault(cell, set()).add((x, z, w, d, h))

    @staticmethod
    def grid(a: Point, b: Point, margin: float) -> list[tuple[int, int]]:
        def span(v: float, w: float) -> range:
            return range(math.floor((min(v, w)-margin)/4), math.floor((max(v, w)+margin)/4)+1)
        return [(x, z) for x in span(a[0], b[0]) for z in span(a[1], b[1])]

    def nearby(self, a: Point, b: Point, margin: float) -> set[Box]:
        return set().union(*(self.cells.get(cell, set()) for cell in self.grid(a, b, margin)))

    def clear(self, a: Point, b: Point) -> bool:
        x0, x1, z0, z1 = self.bounds
        if any(not (x0+RADIUS <= x <= x1-RADIUS and z0+RADIUS <= z <= z1-RADIUS) for x, z in (a, b)):
            return False
        return not any(swept(a, b, box) for box in self.nearby(a, b, RADIUS))


def mix(a: Point, b: Point, t: float) -> Point:
    return a[0]+t*(b[0]-a[0]), a[1]+t*(b[1]-a[1])


def rounded(path: list[Point], floor: Floor) -> list[Point]:
    """Trim long straights and round bends. The client follows these exact certified chords."""
    corners = [path[0]]
    i = 0
    while i < len(path)-1:
        j = min(len(path)-1, i+12)
        while j > i+1 and not floor.clear(path[i], path[j]):
            j -= 1
        corners.append(path[j])
        i = j
    track = [corners[0]]
    for a, b, c in zip(corners, corners[1:], corners[2:]):
        l, r = math.dist(a, b), math.dist(b, c)
        reach = min(1.4, .45*l, .45*r)
        while reach > .001:
            left, right = mix(b, a, reach/l), mix(b, c, reach/r)
            n = max(10, math.ceil(2*reach/.06))
            curve = [mix(mix(left, b, t/n), mix(b, right, t/n), t/n) for t in range(n+1)]
            if all(floor.clear(u, v) for u, v in zip(curve, curve[1:])):
                track.extend(curve)
                break
            reach /= 2
        else:
            track.append(b)
    track.append(corners[-1])
    if not all(floor.clear(u, v) for u, v in zip(track, track[1:])):
        raise ValueError("No clear route")
    return track


def route(site: dict, pose: Pose, goal: Point, model: SensorModel) -> Track:
    floor = Floor(site)
    start = (pose.x, pose.z)
    for p in (start, goal):
        if not floor.clear(p, p):
            raise ValueError("Choose open floor")
    if math.dist(start, goal) < 1e-6:
        raise ValueError("Already at the dock")
    graph: dict[Point, set[Point]] = {}
    pts: list[Point] = [(x, z) for x, z in site["waypoints"]]

    def connect(a: Point, b: Point) -> None:
        if a != b:
            graph.setdefault(a, set()).add(b)
            graph.setdefault(b, set()).add(a)

    for i, j in site["edges"]:
        connect(pts[i], pts[j])
    for p in (start, goal):
        if p in graph:
            continue
        for q in sorted(pts, key=lambda q: math.dist(p, q)):
            if floor.clear(p, q):
                connect(p, q)
                if len(graph.get(p, set())) >= 6:
                    break
    if floor.clear(start, goal):
        connect(start, goal)
    x0, x1, z0, z1 = floor.bounds
    queue = [(0., 0., start, pose.yaw)]
    cost = {start: 0.}
    previous: dict[Point, Point] = {}
    decisions = 0
    while queue:
        _, distance, p, yaw = heappop(queue)
        if distance != cost[p]:
            continue
        if p == goal:
            path = [goal]
            while path[-1] != start:
                path.append(previous[path[-1]])
            track = rounded(path[::-1], floor)
            length = sum(math.dist(u, v) for u, v in zip(track, track[1:]))
            return Track(track, length, decisions, model.revision)
        observations = scan(Pose(*p, yaw), sorted(floor.nearby(p, p, 5.)), x1-x0, z1-z0)
        scores = model.action(motion_features(observations))
        decisions += 1
        for q in sorted(graph.get(p, set())):
            base = distance + math.dist(p, q)
            if base >= cost.get(q, math.inf) or not floor.clear(p, q):
                continue
            heading = math.atan2(q[1]-p[1], q[0]-p[0])
            angle = math.remainder(heading-yaw, math.tau)
            action = 0 if abs(angle) < TURN/2 else 1 if angle < 0 else 3 if angle > TURN else 2
            total = base + .18*abs(angle) + .32*(1-scores[action])
            if total < cost.get(q, math.inf):
                cost[q], previous[q] = total, p
                heappush(queue, (total+math.dist(q, goal), total, q, heading))
    raise ValueError("No clear route to this dock")
