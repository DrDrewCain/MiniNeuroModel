"""Egocentric facts about one simulated robot moment, quantised once for the state line."""
from __future__ import annotations

import math
from dataclasses import dataclass
from random import Random

from src.continual.robot_scenarios import SCENARIOS, generate
from src.continual.robot_world import (ARC, DEPTH, DOCK_RADIUS, LAYOUT, RADIUS, TURN, WIDTH, Box, Pose, advance, glide,
                                       move, overlaps, scan)
from src.continual.sensor_stream import SensorModel

TRAIN_SEEDS = range(300000, 2**31)
EXAM_SEEDS = range(2000, 3000)
BEAMS = 24
SECTORS = ("ahead", "right", "behind", "left")
SECTOR_BEAMS = {name: tuple((6 * i + offset) % BEAMS for offset in range(-3, 4)) for i, name in enumerate(SECTORS)}
BEARINGS = ("ahead", "ahead right", "right", "behind right", "behind", "behind left", "left", "ahead left")
MOVES = ("forward", "curve left", "curve right", "sharp curve left", "sharp curve right",
         "turn left", "turn right", "sharp turn right")
STATUSES = ("idle", "driving", "docked", "blocked")
MODES = ("stopped", "driving", "blocked")
HALF = 1
CLEAR_FROM = 4
SCAN_LEVEL = 10
PLAN_CODES = (0, ARC, ARC - 1, ARC - 2, ARC - 3, 1, 2, 3)
FAMILIES = ("warehouse", SCENARIOS[0], "warehouse", SCENARIOS[1], "warehouse", SCENARIOS[2], "warehouse", SCENARIOS[3])
SECTOR_ANGLES = (0., math.pi / 2, math.pi, -math.pi / 2)
DRIVE_TEST = 1.
TRAVEL_STEP = .02
EPSILON = 1e-9
Layout = tuple[Pose, tuple[float, float], list[Box]]


@dataclass(frozen=True)
class State:
    ranges: tuple[int, int, int, int]
    dock: int | None
    bearing: str | None
    move: str | None
    status: str

    def range_of(self, sector: str) -> int:
        return self.ranges[SECTORS.index(sector)]


@dataclass(frozen=True)
class Scene:
    scenario: str
    seed: int
    kind: str
    index: int
    pose: Pose
    previous: Pose | None
    mode: str

    @property
    def ident(self) -> str:
        return f"{self.scenario}-{self.seed}-{self.kind}-{self.index}"


@dataclass(frozen=True)
class Checks:
    straight: bool
    drivable: tuple[bool, bool, bool, bool]

    def can_drive(self, sector: str) -> bool:
        return self.drivable[SECTORS.index(sector)]


@dataclass(frozen=True)
class Observation:
    scene: Scene
    state: State
    checks: Checks


def level(distance: float) -> int:
    if not math.isfinite(distance) or distance < 0:
        raise ValueError("Distances must be finite and non-negative")
    return HALF if distance < .75 else 2 * math.floor(distance + .5)


def clear(value: int) -> bool:
    return value >= CLEAR_FROM


def sector_ranges(values: tuple[float, ...]) -> tuple[int, int, int, int]:
    if len(values) != BEAMS:
        raise ValueError("Expected one reading per beam")
    lows = [level(min(values[beam] for beam in SECTOR_BEAMS[name])) for name in SECTORS]
    return lows[0], lows[1], lows[2], lows[3]


def bearing(pose: Pose, goal: tuple[float, float]) -> str:
    angle = math.degrees(math.remainder(math.atan2(goal[1] - pose.z, goal[0] - pose.x) - pose.yaw, math.tau))
    return BEARINGS[math.floor(angle / 45 + .5) % 8]


def classify(before: Pose, after: Pose) -> str:
    travel = math.dist(before[:2], after[:2])
    turn = after.yaw - before.yaw
    if travel < EPSILON:
        if turn < -EPSILON:
            return "turn left"
        if turn > TURN + EPSILON:
            return "sharp turn right"
        if turn > EPSILON:
            return "turn right"
        raise ValueError("No movement between poses")
    if abs(turn) < EPSILON:
        return "forward"
    side = "left" if turn < 0 else "right"
    return f"sharp curve {side}" if abs(turn) > TURN + EPSILON else f"curve {side}"


def straight_clear(pose: Pose, goal: tuple[float, float], boxes: list[Box]) -> bool:
    pieces = max(1, math.ceil(math.dist(pose[:2], goal) / .04))
    return not any(overlaps(pose.x + (goal[0] - pose.x) * i / pieces, pose.z + (goal[1] - pose.z) * i / pieces,
                            RADIUS, boxes) for i in range(1, pieces + 1))


def travel(pose: Pose, angle: float, boxes: list[Box], limit: float = 5.) -> float:
    dx, dz = math.cos(pose.yaw + angle), math.sin(pose.yaw + angle)
    distance = 0.
    while distance < limit and not overlaps(pose.x + dx * (distance + TRAVEL_STEP),
                                            pose.z + dz * (distance + TRAVEL_STEP), RADIUS, boxes):
        distance += TRAVEL_STEP
    return distance


def apart(box: Box, boxes: list[Box]) -> bool:
    x, z, w, d, _ = box
    return not any(abs(x - bx) < (w + bw) / 2 and abs(z - bz) < (d + bd) / 2 for bx, bz, bw, bd, _ in boxes)


def warehouse(seed: int) -> Layout:
    rng = Random(f"warehouse:{seed}")
    for _ in range(64):
        boxes: list[Box] = []
        for _, _, w, d, h in LAYOUT:
            for _ in range(256):
                box = (rng.uniform(-WIDTH / 2 + w / 2, WIDTH / 2 - w / 2), rng.uniform(-DEPTH / 2 + d / 2, DEPTH / 2 - d / 2),
                       w, d, h)
                if apart(box, boxes):
                    boxes.append(box)
                    break
        if len(boxes) < len(LAYOUT):
            continue
        for _ in range(256):
            goal = (rng.uniform(-WIDTH / 2, WIDTH / 2), rng.uniform(-DEPTH / 2, DEPTH / 2))
            if not overlaps(goal[0], goal[1], DOCK_RADIUS, boxes):
                return free_pose(rng, boxes, goal), goal, boxes
    raise RuntimeError(f"Could not arrange warehouse {seed}")


def layout(scenario: str, seed: int) -> Layout:
    if type(seed) is not int or not 0 <= seed < 2**31:
        raise ValueError("Invalid seed")
    if scenario == "warehouse":
        return warehouse(seed)
    start, goal, boxes = generate(scenario, seed)
    return Pose(*start), goal, boxes


def status(scene: Scene, docked: bool, boxes: list[Box]) -> str:
    if scene.mode not in MODES:
        raise ValueError(f"Unknown mode {scene.mode}")
    if docked:
        return "docked"
    if scene.mode == "blocked":
        if move(scene.pose, 0, boxes) is not None:
            raise ValueError(f"{scene.ident} is marked blocked but can drive forward")
        return "blocked"
    return "driving" if scene.mode == "driving" else "idle"


def observe(scene: Scene, world: Layout | None = None) -> Observation:
    _, goal, boxes = world or layout(scene.scenario, scene.seed)
    if overlaps(scene.pose.x, scene.pose.z, RADIUS, boxes):
        raise ValueError(f"{scene.ident} overlaps an obstacle")
    distance = math.dist(scene.pose[:2], goal)
    docked = distance <= DOCK_RADIUS
    state = State(sector_ranges(scan(scene.pose, boxes)), None if docked else level(distance),
                  None if docked else bearing(scene.pose, goal),
                  None if scene.previous is None else classify(scene.previous, scene.pose),
                  status(scene, docked, boxes))
    drivable = tuple(travel(scene.pose, angle, boxes, DRIVE_TEST + TRAVEL_STEP) >= DRIVE_TEST for angle in SECTOR_ANGLES)
    return Observation(scene, state, Checks(straight_clear(scene.pose, goal, boxes),
                                            (drivable[0], drivable[1], drivable[2], drivable[3])))


def scenario_for(seed: int) -> str:
    return FAMILIES[seed % len(FAMILIES)]


def route(model: SensorModel, world: Layout) -> list[Pose]:
    start, goal, boxes = world
    poses = [start]
    for code in glide(model, start, boxes, goal, True):
        _, nxt = advance(poses[-1], code, goal, boxes)
        if nxt is None:
            raise RuntimeError("A planned route collided")
        poses.append(nxt)
    return poses


def free_pose(rng: Random, boxes: list[Box], goal: tuple[float, float]) -> Pose:
    for _ in range(4000):
        x = rng.uniform(-WIDTH / 2 + RADIUS, WIDTH / 2 - RADIUS)
        z = rng.uniform(-DEPTH / 2 + RADIUS, DEPTH / 2 - RADIUS)
        if not overlaps(x, z, RADIUS, boxes) and math.dist((x, z), goal) > DOCK_RADIUS:
            return Pose(x, z, rng.uniform(-math.pi, math.pi))
    raise RuntimeError("No free floor found")


def placed(rng: Random, world: Layout, scenario: str, seed: int, index: int) -> Scene:
    _, goal, boxes = world
    pose = free_pose(rng, boxes, goal)
    if rng.random() < .5:
        return Scene(scenario, seed, "free", index, pose, None, "stopped")
    for code in rng.sample(PLAN_CODES, len(PLAN_CODES)):
        _, nxt = advance(pose, code, goal, boxes)
        if nxt is not None and math.dist(nxt[:2], goal) > DOCK_RADIUS:
            return Scene(scenario, seed, "free", index, nxt, pose, "stopped")
    return Scene(scenario, seed, "free", index, pose, None, "stopped")


def stuck(rng: Random, world: Layout, scenario: str, seed: int, index: int) -> Scene | None:
    _, goal, boxes = world
    pose = free_pose(rng, boxes, goal)
    previous: Pose | None = None
    for _ in range(48):
        nxt = move(pose, 0, boxes)
        if nxt is None:
            break
        previous, pose = pose, nxt
    else:
        return None
    if rng.random() < .3:
        turned = move(pose, rng.choice((1, 2, 3)), boxes)
        if turned is not None and move(turned, 0, boxes) is None:
            previous, pose = pose, turned
    if math.dist(pose[:2], goal) <= DOCK_RADIUS:
        return None
    scene = Scene(scenario, seed, "blocked", index, pose, previous, "blocked")
    return scene if observe(scene, world).state.range_of("ahead") == HALF else None


def scenes_for(model: SensorModel, seed: int, *, on_route: int = 4, free: int = 3, blocked: int = 2) -> list[Scene]:
    scenario = scenario_for(seed)
    world = layout(scenario, seed)
    return scenes_on(world, route(model, world), scenario, seed, on_route=on_route, free=free, blocked=blocked)


def journeys_on(world: Layout, poses: list[Pose], scenario: str, seed: int, count: int = 4) -> list[tuple[Scene, Scene]]:
    _, goal, _ = world
    rng = Random(f"journey:{scenario}:{seed}")
    away = [k for k in range(1, len(poses)) if math.dist(poses[k][:2], goal) > DOCK_RADIUS]
    found: list[tuple[Scene, Scene]] = []
    if away:
        found.append((Scene(scenario, seed, "start", 0, poses[0], None, "stopped"),
                      Scene(scenario, seed, "route", away[0], poses[away[0]], poses[away[0] - 1], "driving")))
    if len(poses) > 2 and math.dist(poses[-1][:2], goal) <= DOCK_RADIUS and len(poses) - 2 in away:
        last = len(poses) - 1
        found.append((Scene(scenario, seed, "route", last - 1, poses[last - 1], poses[last - 2], "driving"),
                      Scene(scenario, seed, "docked", last, poses[last], poses[last - 1], "stopped")))
    for first in sorted(rng.sample(away, min(count, len(away)))):
        later = [k for k in away if first < k <= first + 3]
        if later:
            second = rng.choice(later)
            found.append((Scene(scenario, seed, "route", first, poses[first], poses[first - 1], "driving"),
                          Scene(scenario, seed, "route", second, poses[second], poses[second - 1], "driving")))
    return found


def scenes_and_journeys(model: SensorModel, seed: int) -> tuple[list[Scene], list[tuple[Scene, Scene]]]:
    scenario = scenario_for(seed)
    world = layout(scenario, seed)
    poses = route(model, world)
    return scenes_on(world, poses, scenario, seed), journeys_on(world, poses, scenario, seed)


def scenes_on(world: Layout, poses: list[Pose], scenario: str, seed: int, *, on_route: int = 4, free: int = 3,
              blocked: int = 2) -> list[Scene]:
    rng = Random(f"teach:{scenario}:{seed}")
    _, goal, _ = world
    scenes = [Scene(scenario, seed, "start", 0, poses[0], None, "stopped")]
    middle = [k for k in range(1, len(poses) - 1) if math.dist(poses[k][:2], goal) > DOCK_RADIUS]
    for k in sorted(rng.sample(middle, min(on_route, len(middle)))):
        mode = "driving" if rng.random() < 2 / 3 else "stopped"
        scenes.append(Scene(scenario, seed, "route" if mode == "driving" else "paused", k, poses[k], poses[k - 1], mode))
    if len(poses) > 1 and math.dist(poses[-1][:2], goal) <= DOCK_RADIUS:
        scenes.append(Scene(scenario, seed, "docked", len(poses) - 1, poses[-1], poses[-2], "stopped"))
    scenes.extend(placed(rng, world, scenario, seed, j) for j in range(free))
    attempts = 0
    found = 0
    while found < blocked and attempts < 24:
        candidate = stuck(rng, world, scenario, seed, attempts)
        attempts += 1
        if candidate is not None:
            scenes.append(candidate)
            found += 1
    return scenes


def observations(model: SensorModel, seeds: range | list[int], **counts: int) -> list[Observation]:
    result: list[Observation] = []
    for seed in seeds:
        world = layout(scenario_for(seed), seed)
        result.extend(observe(scene, world) for scene in scenes_for(model, seed, **counts))
    return result
