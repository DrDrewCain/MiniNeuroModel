"""A local mobile-robot environment. All actions terminate inside the simulator."""
from __future__ import annotations

import math
import re
from collections import deque
from heapq import heappop, heappush
from itertools import count
from typing import NamedTuple

from src.continual.sensor_stream import ACTIONS, SONAR, Frame, SensorModel, motion_features
from src.continual.robot_scenarios import generate, guidance

WIDTH, DEPTH, RADIUS = 10., 8., .32
STEP = .32
TURN = math.pi / 8
TICK = .39
DOCK = (4., -.95)
DOCK_RADIUS = .42
MAX_ROUTE = 240
ALIGN, APPROACH = -6, -7
ARRIVE, ARC = -8, -9
CURVES = ((-TURN, 1), (TURN, 2), (-2 * TURN, 1), (2 * TURN, 3))
BEND = 2 * TURN
PIVOT, REST = 8., 2.
PLANS = ((0, 0, 1., 1.), (ARC, 1, 1.05, 1.05), (ARC - 1, 2, 1.05, 1.05), (ARC - 2, 1, 1.3, 1.3), (ARC - 3, 3, 1.3, 1.3),
         (1, 1, PIVOT, REST), (2, 2, PIVOT, REST), (3, 3, 1.5 * PIVOT, 1.5 * REST))
NAMES = ("forward", "left", "right", "sharp right")
# Center X, center Z, width, depth, height. Floor is Y=0.
LAYOUT = ((-3.45, -2.55, 1.55, 1.35, 1.15), (-.4, -2.5, 1.25, 1.4, .92),
          (3.4, -2.6, 1.25, 1.35, .9), (-3.45, .15, 1.4, 1.4, .88),
          (1.45, .4, 1.35, 1.55, 1.22), (3.45, 2.65, 1.3, 1.15, .85),
          (-1.75, 2.55, 1.15, 1.2, .75))


class Pose(NamedTuple):
    x: float = -4.25
    z: float = 2.5
    yaw: float = 0.


Box = tuple[float, float, float, float, float]


def commands(text: str) -> list[int]:
    """Parse the entire input before queuing it. A turn without an angle is 90 degrees."""
    if not isinstance(text, str) or not 0 < len(text) <= 240:
        raise ValueError("Enter a short sequence of movements.")
    parts = re.split(r"\s*(?:,\s*(?:then\s+)?|\b(?:and then|then|and)\b|\n)\s*", text.lower().strip().rstrip("."))
    steps = []
    for part in parts:
        m = re.fullmatch(r"(?:(?:go|drive|move|turn) )?(forward|straight|left|right|sharp right)(?: ([1-9][0-9]?)(?: steps?)?)?", part)
        if not m:
            raise ValueError("Try “forward 4, left, forward 2”. Left and right turn 90°.")
        direction, n = m.groups()
        index = 0 if direction == "straight" else NAMES.index(direction)
        steps.extend([index] * int(n or 1) * (1, 4, 4, 2)[index])
        if len(steps) > 48:
            raise ValueError("Limit a route to 48 motor steps.")
    return steps


def overlaps(x: float, z: float, radius: float, boxes: list[Box]) -> bool:
    if abs(x) + radius > WIDTH / 2 or abs(z) + radius > DEPTH / 2:
        return True
    return any(math.hypot(max(0., abs(x-bx)-w/2), max(0., abs(z-bz)-d/2)) <= radius
               for bx, bz, w, d, _ in boxes)


def scan(pose: Pose, boxes: list[Box], width: float = WIDTH, depth: float = DEPTH) -> tuple[float, ...]:
    """Intersect 24 clockwise horizontal beams at the lidar height with room and crate faces."""
    values = []
    for beam in range(24):
        angle = pose.yaw + beam * math.tau / 24
        dx, dz = math.cos(angle), math.sin(angle)
        dx = dx if abs(dx) > 1e-10 else 1e-10
        dz = dz if abs(dz) > 1e-10 else 1e-10
        distance = min(5., (math.copysign(width/2, dx) - pose.x) / dx,
                       (math.copysign(depth/2, dz) - pose.z) / dz)
        for x, z, w, d, _ in boxes:
            a, b = sorted(((x-w/2-pose.x)/dx, (x+w/2-pose.x)/dx))
            c, e = sorted(((z-d/2-pose.z)/dz, (z+d/2-pose.z)/dz))
            if 0 <= max(a, c) <= min(b, e):
                distance = min(distance, max(a, c))
        values.append(round(distance, 5))
    return tuple(values)


def move(pose: Pose, action: int, boxes: list[Box]) -> Pose | None:
    if action:
        return Pose(pose.x, pose.z, pose.yaw + TURN * (0, -1, 1, 2)[action])
    # Substeps prevent clipping corners during a translation.
    for k in range(1, 9):
        x = pose.x + math.cos(pose.yaw) * STEP * k / 8
        z = pose.z + math.sin(pose.yaw) * STEP * k / 8
        if overlaps(x, z, RADIUS, boxes):
            return None
    return Pose(x, z, pose.yaw)


def approach(pose: Pose, goal: tuple[float, float], boxes: list[Box]) -> tuple[int, Pose | None]:
    """Align with the dock, then travel at most one step along the final segment."""
    dx, dz = goal[0] - pose.x, goal[1] - pose.z
    turn = math.remainder(math.atan2(dz, dx) - pose.yaw, math.tau)
    if abs(turn) > 1e-9:
        amount = max(-2*TURN, min(2*TURN, turn))
        return (1 if amount < 0 else 3 if amount > TURN else 2), Pose(pose.x, pose.z, pose.yaw+amount)
    distance = math.hypot(dx, dz)
    fraction = STEP / distance if distance > STEP else 1.
    for i in range(1, 9):
        x, z = pose.x + dx*fraction*i/8, pose.z + dz*fraction*i/8
        if overlaps(x, z, RADIUS, boxes):
            return 0, None
    if fraction == 1.:
        x, z = goal
    return 0, Pose(x, z, pose.yaw)


def finish(pose: Pose, goal: tuple[float, float], boxes: list[Box]) -> list[int] | None:
    steps: list[int] = []
    while pose[:2] != goal:
        action, nxt = approach(pose, goal, boxes)
        if nxt is None or len(steps) >= 7:
            return None
        steps.append(ALIGN if action else APPROACH)
        pose = nxt
    return steps


def along(pose: Pose, travel: float, turn: float, fraction: float) -> Pose:
    yaw = pose.yaw + turn * fraction
    if abs(turn) < 1e-9:
        return Pose(pose.x + math.cos(pose.yaw) * travel * fraction,
                    pose.z + math.sin(pose.yaw) * travel * fraction, yaw)
    radius = travel / turn
    return Pose(pose.x + radius * (math.sin(yaw) - math.sin(pose.yaw)),
                pose.z + radius * (math.cos(pose.yaw) - math.cos(yaw)), yaw)


def arc(pose: Pose, travel: float, turn: float, boxes: list[Box]) -> Pose | None:
    for k in range(1, 9):
        nxt = along(pose, travel, turn, k / 8)
        if overlaps(nxt.x, nxt.z, RADIUS, boxes):
            return None
    return nxt


def arrive(pose: Pose, goal: tuple[float, float], boxes: list[Box]) -> tuple[int, Pose | None]:
    dx, dz = goal[0] - pose.x, goal[1] - pose.z
    bearing = math.remainder(math.atan2(dz, dx) - pose.yaw, math.tau)
    turn = 2 * bearing
    straight = abs(turn) < 1e-9
    label = 0 if straight else 1 if turn < 0 else 2
    if abs(bearing) >= math.pi / 2:
        return label, None
    distance = math.hypot(dx, dz)
    travel = distance if straight else distance * bearing / math.sin(bearing)
    if abs(turn) * STEP > BEND * travel:
        return label, None
    pieces = max(1, math.ceil(travel / STEP - 1e-9))
    nxt = arc(pose, travel / pieces, turn / pieces, boxes)
    if nxt is None or pieces > 1:
        return label, nxt
    return label, Pose(goal[0], goal[1], nxt.yaw)


def docking(pose: Pose, goal: tuple[float, float], boxes: list[Box]) -> list[int] | None:
    steps: list[int] = []
    while pose[:2] != goal:
        _, nxt = arrive(pose, goal, boxes)
        if nxt is None or len(steps) >= 7:
            return None
        steps.append(ARRIVE)
        pose = nxt
    return steps


def landing(pose: Pose, goal: tuple[float, float], boxes: list[Box], exact: bool) -> tuple[list[int], float] | None:
    if math.dist(pose[:2], goal) > DOCK_RADIUS:
        return None
    if not exact:
        return [], 0.
    steps = docking(pose, goal, boxes)
    if steps is not None:
        return steps, float(len(steps))
    steps = finish(pose, goal, boxes)
    if steps is None:
        return None
    return steps, sum(PIVOT if step == ALIGN else 1. for step in steps)


def advance(pose: Pose, choice: int, goal: tuple[float, float], boxes: list[Box]) -> tuple[int, Pose | None]:
    if choice in (ALIGN, APPROACH):
        return approach(pose, goal, boxes)
    if choice == ARRIVE:
        return arrive(pose, goal, boxes)
    if choice <= ARC:
        turn, label = CURVES[ARC - choice]
        return label, arc(pose, STEP, turn, boxes)
    action = -2 - choice if choice <= -2 else choice
    return action, move(pose, action, boxes)


def bend(before: Pose, after: Pose) -> list[tuple[float, float]]:
    turn = after.yaw - before.yaw
    if abs(turn) < 1e-9:
        return [after[:2]]
    travel = math.dist(before[:2], after[:2]) * (turn / 2) / math.sin(turn / 2)
    return [along(before, travel, turn, .5)[:2], after[:2]]


def key(p: Pose) -> tuple[int, int, int]:
    return round(p.x * 7), round(p.z * 7), round(p.yaw / TURN) % 16


def glide(model: SensorModel, start: Pose, boxes: list[Box], goal: tuple[float, float], exact: bool) -> list[int]:
    obstacle_distance = guidance(boxes, goal) if len(boxes) > len(LAYOUT) else None
    serial = count()
    frontier: list[tuple[float, int, float, Pose, tuple[int, ...], bool]] = [(0., 0, 0., start, (), False)]
    costs = {key(start): 0.}
    visited: set[tuple[int, int, int]] = set()
    best: tuple[float, tuple[int, ...]] | None = None
    while frontier and len(visited) < 3200:
        _, _, cost, pose, path, done = heappop(frontier)
        if done:
            return list(path)
        state = key(pose)
        if state in visited or cost > costs[state]:
            continue
        visited.add(state)
        ending = landing(pose, goal, boxes, exact)
        if ending is not None:
            total, route = cost + ending[1], path + tuple(ending[0])
            heappush(frontier, (total, next(serial), total, pose, route, True))
            best = (total, route) if best is None or total < best[0] else best
        if len(path) >= MAX_ROUTE:
            continue
        scores = model.action(motion_features(scan(pose, boxes)))
        resting = all(1 <= code <= 3 for code in path)
        for code, label, moving, still in PLANS:
            _, nxt = advance(pose, code, goal, boxes)
            if nxt is None or key(nxt) in visited:
                continue
            total = cost + (still if resting else moving) + .48 * (1 - scores[label])
            if total >= costs.get(key(nxt), math.inf):
                continue
            costs[key(nxt)] = total
            distance = obstacle_distance(nxt.x, nxt.z) if obstacle_distance else math.dist(nxt[:2], goal)
            priority = total + 1.65 * max(0., distance - DOCK_RADIUS) / STEP
            heappush(frontier, (priority, next(serial), total, nxt, path + (code,), False))
    return list(best[1]) if best else []


def navigate(model: SensorModel, start: Pose, boxes: list[Box], goal: tuple[float, float],
             *, exact: bool = True, smooth: bool = False) -> list[int]:
    """Weighted A* over feasible robot actions. MiniMac scores the scan at each expanded pose."""
    if smooth:
        return glide(model, start, boxes, goal, exact) or navigate(model, start, boxes, goal, exact=exact)
    obstacle_distance = guidance(boxes, goal) if len(boxes)>len(LAYOUT) else None
    serial = count()
    frontier: list[tuple[float, int, float, Pose, tuple[int, ...]]] = [(0., 0, 0., start, ())]
    costs = {key(start): 0.}
    visited: set[tuple[int, int, int]] = set()
    while frontier and len(visited) < 3200:
        _, _, cost, pose, path = heappop(frontier)
        state = key(pose)
        if state in visited or cost > costs[state]:
            continue
        visited.add(state)
        if math.dist(pose[:2], goal) <= DOCK_RADIUS:
            final = finish(pose, goal, boxes) if exact else []
            if final is not None:
                return list(path) + final
        if len(path) >= MAX_ROUTE:
            continue
        scores = model.action(motion_features(scan(pose, boxes)))
        for action, probability in enumerate(scores):
            nxt = move(pose, action, boxes)
            if nxt is None or key(nxt) in visited:
                continue
            # A confident action costs less, but every turn still has positive cost.
            step_cost = (1.0, .62, .62, .93)[action] + .48 * (1 - probability)
            total = cost + step_cost
            if total >= costs.get(key(nxt), math.inf):
                continue
            costs[key(nxt)] = total
            distance = obstacle_distance(nxt.x,nxt.z) if obstacle_distance else math.dist(nxt[:2], goal)
            remaining = max(0., distance - DOCK_RADIUS)
            priority = total + 1.65 * remaining / STEP
            heappush(frontier, (priority, next(serial), total, nxt, path + (action,)))
    return []


class World:
    """A fork of the trained sonar model with independent feedback and a bounded session log."""

    def __init__(self, model: SensorModel):
        if model.source != SONAR:
            raise ValueError("This simulator needs a sonar checkpoint")
        self.base = SensorModel.restore(model.state())
        self.version = 0
        self.reset()

    def reset(self) -> None:
        self.model = SensorModel.restore(self.base.state())
        self.pose = Pose()
        self.boxes = list(LAYOUT)
        self.teach = True
        self.queue: deque[int] = deque()
        self.history: deque[Frame] = deque(maxlen=3)
        self.trail: deque[tuple[float, float]] = deque([self.pose[:2]], maxlen=128)
        self.log: list[dict] = []
        self.steps = self.labels = self.correct = 0
        self.status = "Ready"
        self.instruction = ""
        self.last: dict | None = None
        self.goal = DOCK
        self.start_distance = math.dist(self.pose[:2], self.goal)
        self.goal_start = 0
        self.legacy_entries = 0
        self.precision_from = 0
        self.smooth_from = 0
        self.spawn = Pose()
        self.scenario = "warehouse"
        self.seed = 0

    def drop(self, scenario: str, seed: int) -> None:
        if scenario == "warehouse":
            self.spawn, self.goal, self.boxes = Pose(), DOCK, list(LAYOUT)
        else:
            initial, self.goal, self.boxes = generate(scenario, seed)
            self.spawn = Pose(*initial)
        self.scenario, self.seed = scenario, seed
        self.pose = self.spawn
        self.start_distance = self.distance()
        self.goal_start = self.steps
        self.history.clear()
        self.trail.clear()
        self.trail.append(self.pose[:2])
        self.last = None
        self.status = "Ready for model drive"
        self.instruction = ""
        self.record(dict(kind="drop", scenario=scenario, seed=seed))

    def docked(self) -> bool:
        return self.distance() <= DOCK_RADIUS if len(self.log) < self.precision_from else self.pose[:2] == self.goal

    def distance(self) -> float:
        return math.dist(self.pose[:2], self.goal)

    def set_goal(self, x: float, z: float) -> None:
        if (type(x) not in (int, float) or type(z) not in (int, float)
                or not -5 <= x <= 5 or not -4 <= z <= 4
                or overlaps(x, z, DOCK_RADIUS, self.boxes)
                or math.dist(self.pose[:2], (x, z)) <= 1e-8):
            raise ValueError("Choose open floor away from the robot, crates and walls.")
        self.goal = (x, z)
        self.goal_start = self.steps
        self.start_distance = self.distance()
        self.status = "Dock placed"
        self.record(dict(kind="goal", x=x, z=z))

    def mission(self) -> dict:
        pose = self.pose
        route = []
        for choice in self.queue:
            if choice > -2:
                break
            _, nxt = advance(pose, choice, self.goal, self.boxes)
            if nxt is None:
                break
            if choice <= ARRIVE:
                route.extend(bend(pose, nxt))
            elif nxt[:2] != pose[:2]:
                route.append(nxt[:2])
            pose = nxt
        return dict(goal=self.goal, radius=DOCK_RADIUS, distance=self.distance(), steps=self.steps-self.goal_start,
                    start_distance=self.start_distance, reached=self.docked(), route=route)

    def record(self, event: dict) -> None:
        self.version += 1
        self.log.append(dict(event, version=self.version))
        if len(self.log) == self.legacy_entries:
            # A restored session starts its first docking task at the last pre-upgrade pose.
            for candidate in (DOCK, (-4., -1.3), (0., 3.2), (3.9, 1.1)):
                if (not overlaps(*candidate, DOCK_RADIUS, self.boxes)
                        and math.dist(self.pose[:2], candidate) > DOCK_RADIUS):
                    self.goal = candidate
                    break
            self.goal_start = self.steps
            self.start_distance = self.distance()
        if len(self.log) >= 4096:
            self.queue.clear()
            self.status = "Session full. Save your run and reset."

    def edit(self, data: dict) -> None:
        i, x, z = data.get("index", -1), data.get("x", 6.), data.get("z", 6.)
        if (type(i) is not int or not 0 <= i < len(self.boxes)
                or any(type(v) not in (int, float) or not -5 <= v <= 5 for v in (x, z))):
            raise ValueError("Select a crate and a point on the floor.")
        _, _, w, d, h = self.boxes[i]
        box = (x, z, w, d, h)
        if (abs(x)+w/2 > WIDTH/2 or abs(z)+d/2 > DEPTH/2 or overlaps(*self.pose[:2], RADIUS, [box])
                or (len(self.log) >= self.legacy_entries and overlaps(*self.goal, DOCK_RADIUS, [box]))
                or any(k != i and abs(x-bx) < (w+bw)/2 and abs(z-bz) < (d+bd)/2
                       for k, (bx, bz, bw, bd, _) in enumerate(self.boxes))):
            raise ValueError("Choose open floor away from the robot, dock and other crates.")
        self.boxes[i] = box
        self.queue.clear()
        self.history.clear()
        self.last = None
        self.status = "Crate moved"
        self.record(dict(kind="crate", index=i, x=x, z=z))

    def command(self, data: dict) -> None:
        if not isinstance(data, dict):
            raise ValueError("Expected a command object")
        kind = data.get("kind")
        if kind == "stop":
            self.queue.clear()
            self.status = "Stopped"
            self.version += 1
            return
        if type(data.get("version")) is not int or self.version != data["version"]:
            raise ValueError("The robot moved. Check the current pose and retry.")
        if kind == "reset":
            self.reset()
            self.version += 1
            return
        if len(self.log) >= 4096:
            raise ValueError(self.status)
        if kind == "crate":
            self.edit(data)
            return
        if kind == "teach" and type(data.get("value")) is bool:
            self.teach = data["value"]
            self.record(dict(kind=kind, value=self.teach))
            return
        if kind == "home":
            if overlaps(*self.spawn[:2], RADIUS, self.boxes):
                raise ValueError("The start is occupied. Move the crate first.")
            self.pose = self.spawn
            self.goal_start = self.steps
            self.start_distance = self.distance()
            self.queue.clear()
            self.history.clear()
            self.trail.clear()
            self.trail.append(self.pose[:2])
            self.last = None
            self.status = "At start"
            self.record(dict(kind=kind))
            return
        if self.queue:
            raise ValueError("Stop the current route first.")
        if kind == "drop":
            seed = data.get("seed",0)
            if type(seed) is not int or not 0 <= seed < 2**31:
                raise ValueError("Invalid seed")
            self.drop(data.get("scenario",""),seed)
            return
        if kind == "goal":
            self.set_goal(data.get("x", math.inf), data.get("z", math.inf))
            return
        legacy = len(self.log) < self.legacy_entries
        if not legacy and self.docked():
            raise ValueError("Dock reached. Set a new goal or reposition the robot.")
        text = data.get("text")
        if not legacy and (kind == "auto" or (kind == "instruction" and isinstance(text, str)
                and text.strip().lower().rstrip(".") in ("dock", "go to dock", "go to the dock", "go to goal"))):
            path = navigate(self.model, self.pose, self.boxes, self.goal, exact=len(self.log) >= self.precision_from,
                            smooth=len(self.log) >= self.smooth_from)
            if not path:
                raise ValueError("No route found within the planning limit. Move a crate or set a new goal.")
            # Negative codes keep planned movements separate from supervised manual labels.
            steps = [-2-action if action >= 0 else action for action in path]
            self.instruction = "Model drive" if kind == "auto" else data["text"]
        elif kind == "instruction":
            steps = commands(data.get("text", ""))
            self.instruction = data["text"]
        elif kind == "auto":
            steps = [-1] * 24
            self.instruction = "Model drive"
        elif kind == "step" and data.get("direction") in NAMES:
            steps = [NAMES.index(data["direction"])]
            self.instruction = data["direction"]
        else:
            raise ValueError("Unknown command")
        self.queue.extend(steps)
        self.record(dict(kind=kind, instruction=self.instruction, steps=steps))
        self.tick()

    def tick(self) -> None:
        if not self.queue:
            return
        choice = self.queue.popleft()
        values = scan(self.pose, self.boxes)
        features = motion_features(values)
        probabilities = self.model.action(features)
        predicted = probabilities.index(max(probabilities))
        if choice == -1:
            action, after = predicted, move(self.pose, predicted, self.boxes)
        else:
            action, after = advance(self.pose, choice, self.goal, self.boxes)
        if after is None:
            self.queue.clear()
            self.status = "Blocked · turn or move a crate"
            self.record(dict(kind="blocked", pose=self.pose, action=ACTIONS[action]))
            return
        self.history.append(Frame(self.steps, values, ACTIONS[action]))
        forecast, basis = self.model.forecast(self.history)
        observed = scan(after, self.boxes)
        manual = choice >= 0
        feedback = Frame(self.steps + 1, observed, ACTIONS[action] if manual else None)
        feedback.validate(SONAR)
        prior = self.model.revision
        delta, policy_delta = (self.model.learn(feedback, forecast, basis, features, probabilities)
                               if self.teach else (0., 0.))
        if manual:
            self.labels += 1
            self.correct += int(predicted == choice)
        self.steps += 1
        self.last = dict(kind="step", step=self.steps, before=self.pose, after=after, sensors=values,
                         action=ACTIONS[action], manual=manual, learning=self.teach,
                         predicted=ACTIONS[predicted], probabilities=probabilities,
                         forecast=forecast, observed=observed, prior_revision=prior,
                         error=sum(abs(a-b) for a, b in zip(observed, forecast, strict=True))/24,
                         hold_error=sum(abs(a-b) for a, b in zip(observed, values, strict=True))/24,
                         revision=self.model.revision, delta=delta, policy_delta=policy_delta)
        self.pose = after
        self.trail.append(after[:2])
        self.status = ("Following instructions" if manual else "Model driving") if self.queue else "Complete"
        if choice in (ALIGN, APPROACH):
            self.status = "Aligning" if action else "Docking"
        if choice == ARRIVE:
            self.status = "Docking"
        if len(self.log) >= self.legacy_entries and self.docked():
            self.queue.clear()
            self.status = "Dock reached"
        self.record(self.last)

    def view(self) -> dict:
        values = scan(self.pose, self.boxes)
        features = motion_features(values)
        return dict(version=self.version, pose=self.pose, boxes=self.boxes.copy(), trail=list(self.trail),
                    mission=self.mission(), scenario=self.scenario, seed=self.seed, spawn=self.spawn,
                    rays=values, scores=self.model.action(features), fixed=self.base.action(features),
                    revision=self.model.revision, start_revision=self.base.revision, steps=self.steps,
                    labels=self.labels, correct=self.correct, remaining=len(self.queue), teach=self.teach,
                    instruction=self.instruction, status=self.status, last=self.last, recent=self.log[-6:],
                    drift=math.dist(self.model.weights(), self.base.weights()))

    def audit(self) -> dict:
        return dict(schema="minimac.world.v4", legacy_entries=self.legacy_entries, precision_from=self.precision_from,
                    smooth_from=self.smooth_from, initial=self.base.state(), layout=LAYOUT, pose=Pose(),
                    events=self.log.copy(), final=self.model.state(), view=self.view())
