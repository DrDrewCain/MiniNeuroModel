"""A small egocentric steering pilot that learns online, one step at a time, from a route search."""
from __future__ import annotations

import json
import math
from collections import Counter, deque
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from hashlib import sha256
from random import Random
from typing import NamedTuple

from src.continual.robot_scenarios import CELLS, SCENARIOS, SPACING, generate, neighbors, reachable
from src.continual.robot_world import (ALIGN, ARC, DOCK_RADIUS, MAX_ROUTE, RADIUS, STEP, TURN, Box, Pose, advance,
                                       along, key, landing, scan)

MOVES = (0, ARC, ARC - 1, ARC - 2, ARC - 3, 1, 2, 3)
PIVOTS = frozenset((1, 2, 3))
TURNS = {0: 0., ARC: -TURN, ARC - 1: TURN, ARC - 2: -2 * TURN, ARC - 3: 2 * TURN, 1: -TURN, 2: TURN, 3: 2 * TURN}
TRACE = {0: "F", ARC: "l", ARC - 1: "r", ARC - 2: "L", ARC - 3: "R", 1: "p", 2: "q", 3: "Q"}
SCHEMA = "minimac.steering.v1"
SCHOOL = "minimac.steering.school.v1"
AUDIT = "minimac.steering.audit.v1"
SECTORS = 16
NEAR, FAR, RANGE, FAR_DOCK = .3, 1.5, 5., 6.
BOUND = 8.
MEMORY_LIMIT = 4
HIDDEN_LIMIT = 64
ROUTE_LIMIT = 1_000_000
CLEAR = .9
SWEPT = tuple(tuple(along(Pose(0., 0., 0.), STEP, TURNS[code], fraction)[:2] for fraction in (.5, 1.))
              for code in MOVES if code not in PIVOTS)
BEAMS = tuple((math.cos(i * math.tau / 24), math.sin(i * math.tau / 24)) for i in range(24))
TRAIN_SEEDS = 100000
VALIDATION_SEEDS = range(1000, 1016)
TEST_SEEDS = range(16)
STATE_KEYS = frozenset(("schema", "hidden", "memory", "sweep", "seed", "rate", "revision", "inner", "outer"))
CONFIG_KEYS = frozenset(("schema", "routes", "seed", "hidden", "memory", "sweep", "init_seed", "rate", "variety",
                         "window", "warmup", "takeover", "checkpoints", "files"))
AUDIT_KEYS = frozenset(("schema", "config", "genesis", "initial", "final", "records", "head", "checkpoints", "totals"))
Goal = tuple[float, float]
Cell = tuple[int, int]
Teacher = Callable[[Pose, Goal, list[Box]], list[int]]


class Observation(NamedTuple):
    ranges: tuple[float, ...]
    bearing: float
    distance: float
    recent: tuple[int, ...]


Chooser = Callable[[Observation], list[int]]


class Decision(NamedTuple):
    features: list[float]
    hidden: list[float]
    probabilities: list[float]


def nonzero(values: Sequence[float]) -> list[tuple[int, float]]:
    return [(i, x) for i, x in enumerate(values) if x]


def sparse_dot(row: Sequence[float], active: Sequence[tuple[int, float]]) -> float:
    return sum(row[i] * x for i, x in active)


def sense(pose: Pose, goal: Goal, boxes: list[Box], recent: tuple[int, ...]) -> Observation:
    dx, dz = goal[0] - pose.x, goal[1] - pose.z
    return Observation(scan(pose, boxes), math.remainder(math.atan2(dz, dx) - pose.yaw, math.tau),
                       math.hypot(dx, dz), recent[-MEMORY_LIMIT:])


def width(memory: int, sweep: bool) -> int:
    return 1 + 48 + SECTORS + 2 + len(MOVES) * memory + len(SWEPT) * sweep


def clearance(ranges: Sequence[float]) -> list[float]:
    hits = [(r * c, r * s) for r, (c, s) in zip(ranges, BEAMS) if r < RANGE]
    result = []
    for samples in SWEPT:
        gap = min((math.hypot(px - hx, pz - hz) for px, pz in samples for hx, hz in hits), default=RANGE)
        result.append(min(1., max(0., (CLEAR - gap) / (CLEAR - RADIUS))))
    return result


def validate(observation: Observation) -> None:
    ranges, bearing, distance, recent = observation
    if (len(ranges) != 24 or any(type(r) not in (int, float) or not 0 <= r <= RANGE for r in ranges)
            or type(bearing) not in (int, float) or not -math.pi <= bearing <= math.pi
            or type(distance) not in (int, float) or not 0 <= distance < 100
            or len(recent) > MEMORY_LIMIT or any(type(code) is not int or code not in MOVES for code in recent)):
        raise ValueError("Invalid observation")


def encode(observation: Observation, memory: int, sweep: bool) -> list[float]:
    validate(observation)
    ranges = observation.ranges
    features = [1.]
    features.extend(min(1., max(0., (FAR - r) / (FAR - NEAR))) for r in ranges)
    features.extend(min(r, RANGE) / RANGE for r in ranges)
    sector = observation.bearing * SECTORS / math.tau
    features.extend(max(0., 1. - abs(math.remainder(sector - k, SECTORS))) for k in range(SECTORS))
    features.extend((min(observation.distance, FAR_DOCK) / FAR_DOCK, 1. / (1. + observation.distance)))
    latest = observation.recent[::-1]
    for slot in range(memory):
        code = latest[slot] if slot < len(latest) else None
        features.extend(float(code == move) for move in MOVES)
    if sweep:
        features.extend(clearance(ranges))
    return features


class Pilot:
    def __init__(self, hidden: int = 0, memory: int = 2, seed: int = 0, rate: float = .5, sweep: bool = True):
        if (type(hidden) is not int or not 0 <= hidden <= HIDDEN_LIMIT
                or type(memory) is not int or not 0 <= memory <= MEMORY_LIMIT
                or type(seed) is not int or not 0 <= seed < 2**31
                or type(rate) not in (int, float) or not 0 < rate <= 2 or type(sweep) is not bool):
            raise ValueError("Invalid pilot shape")
        self.units, self.memory, self.seed, self.rate, self.sweep = hidden, memory, seed, float(rate), sweep
        inputs = width(memory, sweep)
        generator = Random(seed)
        scale = 2 / math.sqrt(inputs)
        self.inner = [[generator.uniform(-scale, scale) for _ in range(inputs)] for _ in range(hidden)]
        self.outer = [[0.] * (hidden + 1 if hidden else inputs) for _ in MOVES]
        self.revision = 0

    def encode(self, observation: Observation) -> list[float]:
        return encode(observation, self.memory, self.sweep)

    def parameters(self) -> int:
        return sum(len(row) for row in self.inner + self.outer)

    def decide(self, observation: Observation) -> Decision:
        features = encode(observation, self.memory, self.sweep)
        active = nonzero(features)
        hidden = [math.tanh(sparse_dot(row, active)) for row in self.inner]
        if hidden:
            hidden.append(1.)
        basis = nonzero(hidden) if hidden else active
        logits = [sparse_dot(row, basis) for row in self.outer]
        peak = max(logits)
        mass = [math.exp(v - peak) for v in logits]
        total = sum(mass)
        return Decision(features, hidden, [v / total for v in mass])

    @staticmethod
    def ranked(probabilities: Sequence[float]) -> list[int]:
        return [MOVES[k] for k in sorted(range(len(MOVES)), key=lambda k: (-probabilities[k], k))]

    def chooser(self) -> Chooser:
        return lambda observation: self.ranked(self.decide(observation).probabilities)

    def learn(self, decision: Decision, label: int) -> float:
        if type(label) is not int or label not in MOVES:
            raise ValueError("A label must be one of the teacher's move codes")
        target = MOVES.index(label)
        errors = [float(k == target) - p for k, p in enumerate(decision.probabilities)]
        change = 0.
        if self.inner:
            back = [max(-1., min(1., (1 - h * h) * sum(e * row[j] for e, row in zip(errors, self.outer))))
                    for j, h in enumerate(decision.hidden[:-1])]
            change += self.shift(self.inner, back, decision.features)
        change += self.shift(self.outer, errors, decision.hidden or decision.features)
        self.revision += 1
        return math.sqrt(change)

    def shift(self, rows: list[list[float]], errors: Sequence[float], inputs: Sequence[float]) -> float:
        active = nonzero(inputs)
        rate = self.rate / (1 + sum(x * x for _, x in active))
        change = 0.
        for row, error in zip(rows, errors, strict=True):
            step = rate * error
            if not step:
                continue
            for i, x in active:
                old = row[i]
                new = old + step * x
                new = BOUND if new > BOUND else -BOUND if new < -BOUND else new
                change += (new - old) ** 2
                row[i] = new
        return change

    def state(self) -> dict:
        return {"schema": SCHEMA, "hidden": self.units, "memory": self.memory, "sweep": self.sweep, "seed": self.seed,
                "rate": self.rate,
                "revision": self.revision, "inner": [row.copy() for row in self.inner],
                "outer": [row.copy() for row in self.outer]}

    @classmethod
    def restore(cls, state: object) -> Pilot:
        if not isinstance(state, dict) or set(state) != STATE_KEYS or state["schema"] != SCHEMA:
            raise ValueError("Invalid pilot state")
        revision = state["revision"]
        if type(revision) is not int or not 0 <= revision < 2**53:
            raise ValueError("Invalid pilot revision")
        pilot = cls(state["hidden"], state["memory"], state["seed"], state["rate"], state["sweep"])
        for rows, target in ((state["inner"], pilot.inner), (state["outer"], pilot.outer)):
            if not isinstance(rows, list) or len(rows) != len(target):
                raise ValueError("Invalid pilot weights")
            for row, data in zip(target, rows):
                if (not isinstance(data, list) or len(data) != len(row)
                        or any(type(v) not in (int, float) or not -BOUND <= v <= BOUND for v in data)):
                    raise ValueError("Invalid pilot weights")
                row[:] = [float(v) for v in data]
        pilot.revision = revision
        return pilot


@dataclass(frozen=True)
class Layout:
    scenario: str
    seed: int
    start: Pose
    goal: Goal
    boxes: tuple[Box, ...]
    variant: str = ""


@dataclass(frozen=True)
class Episode:
    outcome: str
    exact: bool
    aligned: bool
    vetoes: int
    start_pivots: int
    route_pivots: int
    codes: tuple[int, ...]
    poses: tuple[Pose, ...]

    @property
    def reached(self) -> bool:
        return self.outcome == "reached"


def safe_move(pose: Pose, ranked: Sequence[int], goal: Goal, boxes: list[Box]) -> tuple[int, Pose, bool] | None:
    for code in ranked:
        if type(code) is not int or code not in MOVES:
            raise ValueError("Only pilot moves may be executed")
        _, after = advance(pose, code, goal, boxes)
        if after is not None:
            return code, after, code != ranked[0]
    return None


def final_approach(pose: Pose, goal: Goal, boxes: list[Box]) -> tuple[bool, bool]:
    ending = landing(pose, goal, boxes, True)
    if ending is None:
        return False, False
    aligned = ALIGN in ending[0]
    for code in ending[0]:
        _, after = advance(pose, code, goal, boxes)
        if after is None:
            return False, aligned
        pose = after
    return pose[:2] == tuple(goal), aligned


def drive(chooser: Chooser, start: Pose, goal: Goal, boxes: list[Box], cap: int = MAX_ROUTE) -> Episode:
    pose, moved = start, False
    recent: tuple[int, ...] = ()
    codes: list[int] = []
    poses = [start]
    vetoes = start_pivots = route_pivots = 0
    outcome = "timeout"
    while len(codes) < cap and math.dist(pose[:2], goal) > DOCK_RADIUS:
        step = safe_move(pose, chooser(sense(pose, goal, boxes, recent)), goal, boxes)
        if step is None:
            outcome = "stuck"
            break
        code, pose, vetoed = step
        vetoes += vetoed
        if code in PIVOTS:
            route_pivots += moved
            start_pivots += not moved
        moved = moved or code not in PIVOTS
        codes.append(code)
        poses.append(pose)
        recent = (recent + (code,))[-MEMORY_LIMIT:]
    if math.dist(pose[:2], goal) <= DOCK_RADIUS:
        outcome = "reached"
    exact, aligned = final_approach(pose, goal, boxes) if outcome == "reached" else (False, False)
    return Episode(outcome, exact, aligned, vetoes, start_pivots, route_pivots, tuple(codes), tuple(poses))


def reactive(observation: Observation) -> list[int]:
    def mismatch(code: int) -> tuple[float, int]:
        return abs(observation.bearing - TURNS[code]), MOVES.index(code)

    moving = sorted((code for code in MOVES if code not in PIVOTS), key=mismatch)
    turning = sorted(PIVOTS, key=mismatch)
    return turning + moving if abs(observation.bearing) > math.pi / 2 else moving + turning


def replay_route(codes: Sequence[int], layout: Layout) -> Episode:
    pending = deque(codes)

    def chooser(_: Observation) -> list[int]:
        return [pending.popleft()] if pending and pending[0] in MOVES else []

    return drive(chooser, layout.start, layout.goal, list(layout.boxes))


def floor_cells(boxes: Sequence[Box]) -> set[Cell]:
    return set(CELLS) - {(round(box[0] / SPACING), round(box[1] / SPACING)) for box in boxes}


def cell_of(x: float, z: float) -> Cell:
    return round(x / SPACING), round(z / SPACING)


def evaluation_layouts(seeds: Sequence[int]) -> list[Layout]:
    layouts = []
    for scenario in SCENARIOS:
        for seed in seeds:
            start, goal, boxes = generate(scenario, seed)
            layouts.append(Layout(scenario, seed, Pose(*start), goal, tuple(boxes)))
    return layouts


def failure_cause(layout: Layout, episode: Episode) -> str:
    if episode.reached:
        return ""
    floor = floor_cells(layout.boxes)
    goal_cell = cell_of(*layout.goal)
    dead_ends = {c for c in floor if c != goal_cell and sum(n in floor for n in neighbors(c)) == 1}
    if all(cell_of(pose.x, pose.z) in dead_ends for pose in episode.poses[-40:]):
        return "dead end"
    if max(Counter(key(pose) for pose in episode.poses).values()) >= 3:
        return "loop"
    return episode.outcome


def describe(layout: Layout, episode: Episode) -> dict:
    floor = floor_cells(layout.boxes)
    remaining = reachable(cell_of(*layout.goal), floor) if cell_of(*layout.goal) in floor else {}
    end = episode.poses[-1]
    return dict(scenario=layout.scenario, seed=layout.seed, reached=episode.reached, exact=episode.exact,
                aligned=episode.aligned, outcome=episode.outcome, cause=failure_cause(layout, episode),
                steps=len(episode.codes), vetoes=episode.vetoes, start_pivots=episode.start_pivots,
                route_pivots=episode.route_pivots,
                closest=round(min(math.dist(pose[:2], layout.goal) for pose in episode.poses), 3),
                cells_left=remaining.get(cell_of(end.x, end.z)), trace="".join(TRACE[c] for c in episode.codes))


def evaluate(chooser: Chooser, layouts: Sequence[Layout]) -> list[dict]:
    return [describe(layout, drive(chooser, layout.start, layout.goal, list(layout.boxes))) for layout in layouts]


def aggregate(rows: Sequence[dict], reference: dict[tuple[str, int], dict]) -> dict:
    count = len(rows)
    reached = [row for row in rows if row["reached"]]
    paired = [(row["steps"], reference[row["scenario"], row["seed"]]["steps"]) for row in reached
              if (row["scenario"], row["seed"]) in reference and reference[row["scenario"], row["seed"]]["reached"]]
    return dict(routes=count, reached=len(reached), reach_rate=round(len(reached) / count, 4),
                exact=sum(row["exact"] for row in rows), exact_rate=round(sum(row["exact"] for row in rows) / count, 4),
                timeouts=sum(row["outcome"] == "timeout" for row in rows),
                vetoes_per_route=round(sum(row["vetoes"] for row in rows) / count, 3),
                route_pivots=sum(row["route_pivots"] for row in rows),
                route_pivots_per_route=round(sum(row["route_pivots"] for row in rows) / count, 3),
                start_pivots=sum(row["start_pivots"] for row in rows),
                aligned_at_dock=sum(row["aligned"] for row in rows),
                mean_steps_reached=round(sum(row["steps"] for row in reached) / len(reached), 2) if reached else None,
                steps_vs_teacher=round(sum(a for a, _ in paired) / sum(b for _, b in paired), 3) if paired else None,
                paired_with_teacher=len(paired))


def summarize(rows: Sequence[dict], reference: Sequence[dict] = ()) -> dict:
    lookup = {(row["scenario"], row["seed"]): row for row in reference}
    groups = {scenario: [row for row in rows if row["scenario"] == scenario] for scenario in SCENARIOS}
    summary = {name: aggregate(group, lookup) for name, group in groups.items() if group}
    summary["overall"] = aggregate(rows, lookup)
    return summary


def mirrored(layout: Layout, flip_x: bool, flip_z: bool) -> Layout:
    sx, sz = (-1. if flip_x else 1.), (-1. if flip_z else 1.)
    yaw = layout.start.yaw
    yaw = math.pi - yaw if flip_x else yaw
    yaw = -yaw if flip_z else yaw
    boxes = tuple((sx * x, sz * z, w, d, h) for x, z, w, d, h in layout.boxes)
    start = Pose(sx * layout.start.x, sz * layout.start.z, math.remainder(yaw, math.tau))
    return Layout(layout.scenario, layout.seed, start, (sx * layout.goal[0], sz * layout.goal[1]), boxes,
                  layout.variant)


def training_layout(index: int, seed: int, variety: bool) -> Layout:
    scenario = SCENARIOS[index % len(SCENARIOS)]
    layout_seed = TRAIN_SEEDS + index
    start, goal, boxes = generate(scenario, layout_seed)
    layout = Layout(scenario, layout_seed, Pose(*start), goal, tuple(boxes))
    if not variety:
        return layout
    rng = Random(f"steering-layout-{seed}-{index}")
    tags = []
    relocate = rng.random() < .5
    floor = floor_cells(boxes)
    origin = rng.choice(sorted(floor))
    options = sorted(cell for cell, steps in reachable(origin, floor).items() if steps >= 4)
    target = rng.choice(options) if options else origin
    heading = rng.randrange(SECTORS)
    flip_x, flip_z = rng.random() < .5, rng.random() < .5
    pose, goal = layout.start, layout.goal
    if relocate and options:
        pose = Pose(origin[0] * SPACING, origin[1] * SPACING, 0.)
        goal = (target[0] * SPACING, target[1] * SPACING)
        tags.append("relocated")
    tags.append(f"heading-{heading}")
    tags.extend(name for name, flag in (("mirror-x", flip_x), ("mirror-z", flip_z)) if flag)
    turned = Layout(scenario, layout_seed, Pose(pose.x, pose.z, math.remainder(heading * TURN, math.tau)), goal,
                    layout.boxes, ",".join(tags))
    return mirrored(turned, flip_x, flip_z)


def default_checkpoints(routes: int) -> list[int]:
    return sorted({0, routes} | {2**k for k in range(3, 21) if 2**k < routes})


def default_config(**overrides: object) -> dict:
    config: dict = dict(schema=SCHOOL, routes=32, seed=0, hidden=0, memory=2, sweep=True, init_seed=0, rate=.5,
                        variety=True, window=400, warmup=100, takeover=[.3, .8, 1.], checkpoints=None, files={})
    config.update(overrides)
    if config["checkpoints"] is None and type(config["routes"]) is int:
        config["checkpoints"] = default_checkpoints(config["routes"])
    return config


def number(value: object) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def validate_config(config: object) -> dict:
    if not isinstance(config, dict) or set(config) != CONFIG_KEYS or config["schema"] != SCHOOL:
        raise ValueError("Invalid school config")
    for name, low, high in (("routes", 1, min(ROUTE_LIMIT, 2**31 - TRAIN_SEEDS)), ("seed", 0, 2**31 - 1),
                            ("init_seed", 0, 2**31 - 1), ("hidden", 0, HIDDEN_LIMIT), ("memory", 0, MEMORY_LIMIT),
                            ("window", 1, 100000), ("warmup", 0, 100000)):
        value = config[name]
        if type(value) is not int or not low <= value <= high:
            raise ValueError(f"Invalid school config: {name}")
    rate, variety, share, marks, files = (config[name] for name in ("rate", "variety", "takeover", "checkpoints",
                                                                    "files"))
    if not number(rate) or not 0 < rate <= 2 or type(variety) is not bool or type(config["sweep"]) is not bool:
        raise ValueError("Invalid school config: rate or variety")
    if (not isinstance(share, list) or len(share) != 3 or not all(number(v) and -4 <= v <= 4 for v in share)
            or not share[0] < share[1] or not 0 <= share[2] <= 1):
        raise ValueError("Invalid school config: takeover")
    if (not isinstance(marks, list) or any(type(m) is not int or not 0 <= m <= config["routes"] for m in marks)
            or marks != sorted(set(marks))):
        raise ValueError("Invalid school config: checkpoints")
    if not isinstance(files, dict) or any(not isinstance(name, str) or not isinstance(value, str) or len(value) != 64
                                          or any(ch not in "0123456789abcdef" for ch in value)
                                          for name, value in files.items()):
        raise ValueError("Invalid school config: files")
    training = range(TRAIN_SEEDS, TRAIN_SEEDS + config["routes"])
    if any(seed in training for seed in (*VALIDATION_SEEDS, *TEST_SEEDS)):
        raise ValueError("Training seeds overlap evaluation seeds")
    return config


def canonical(data: object) -> str:
    return json.dumps(data, sort_keys=True, separators=(",", ":"), allow_nan=False)


def digest(data: object) -> str:
    return sha256(canonical(data).encode()).hexdigest()


def chain(head: str, record: dict) -> str:
    return sha256((head + canonical(record)).encode()).hexdigest()


def takeover(window: Sequence[int], config: dict) -> float:
    if len(window) < config["warmup"]:
        return 0.
    agreement = sum(window) / len(window) if window else 0.
    floor, ceiling, cap = config["takeover"]
    return float(min(cap, max(0., (agreement - floor) / (ceiling - floor))))


def codes_digest(codes: Sequence[int]) -> str:
    return sha256(",".join(map(str, codes)).encode()).hexdigest()[:32]


@dataclass
class School:
    config: dict
    teacher: Teacher
    pilot: Pilot
    rng: Random
    window: deque[int]
    observer: Callable[[dict], None] | None = None

    def route(self, index: int, layout: Layout) -> dict:
        pilot, boxes, goal = self.pilot, list(layout.boxes), layout.goal
        pose, moved = layout.start, False
        recent: tuple[int, ...] = ()
        plan: deque[int] = deque()
        labels: list[int] = []
        executed: list[int] = []
        agreed = driven = vetoes = plans = moving_pivots = replan_pivots = 0
        origin, outcome = "", "timeout"
        while len(labels) < MAX_ROUTE and math.dist(pose[:2], goal) > DOCK_RADIUS:
            observation = sense(pose, goal, boxes, recent)
            revision = pilot.revision
            before = pilot.state() if self.observer else None
            decision = pilot.decide(observation)
            ranked = pilot.ranked(decision.probabilities)
            choice = ranked[0]
            if not plan or plan[0] not in MOVES:
                origin = "replan" if plans else "fresh"
                plans += 1
                plan = deque(self.teacher(pose, goal, boxes))
            if not plan or plan[0] not in MOVES:
                outcome = "teacher lost"
                break
            label = plan[0]
            share = takeover(self.window, self.config)
            driving = self.rng.random() < share
            step = safe_move(pose, ranked if driving else [label], goal, boxes)
            if step is None:
                outcome = "teacher blocked"
                break
            code, after, vetoed = step
            pilot.learn(decision, label)
            self.window.append(int(choice == label))
            agreed += choice == label
            driven += driving
            vetoes += vetoed
            if moved and label in PIVOTS:
                moving_pivots += 1
                replan_pivots += origin == "replan"
            if code == label:
                plan.popleft()
            else:
                plan.clear()
            labels.append(label)
            executed.append(code)
            if self.observer:
                self.observer(dict(route=index, step=len(labels) - 1, pose=pose, observation=observation,
                                   state_before=before, revision_before=revision, revision_after=pilot.revision,
                                   probabilities=decision.probabilities, choice=choice, label=label, executed=code,
                                   pilot=driving, vetoed=vetoed, agreed=choice == label, takeover=share))
            moved = moved or code not in PIVOTS
            recent = (recent + (code,))[-MEMORY_LIMIT:]
            pose = after
        reached = math.dist(pose[:2], goal) <= DOCK_RADIUS
        exact, aligned = final_approach(pose, goal, boxes) if reached else (False, False)
        return dict(route=index, scenario=layout.scenario, seed=layout.seed, variant=layout.variant,
                    steps=len(labels), agreed=agreed, pilot_steps=driven, vetoes=vetoes, plans=plans,
                    moving_pivot_labels=moving_pivots, replan_pivot_labels=replan_pivots,
                    label_counts=[labels.count(code) for code in MOVES], reached=reached, exact=exact,
                    aligned=aligned, outcome="reached" if reached else outcome, revision=pilot.revision,
                    labels=codes_digest(labels), executed=codes_digest(executed))


TOTALS = ("steps", "agreed", "pilot_steps", "vetoes", "plans", "moving_pivot_labels", "replan_pivot_labels",
          "reached", "exact", "aligned")


def totals(records: Sequence[dict]) -> dict:
    result: dict = {name: sum(int(record[name]) for record in records) for name in TOTALS}
    result.update(routes=len(records), teacher_lost=sum(record["outcome"].startswith("teacher") for record in records),
                  label_counts=[sum(record["label_counts"][k] for record in records) for k in range(len(MOVES))])
    return result


def run_school(config: dict, teacher: Teacher, observer: Callable[[dict], None] | None = None,
               on_route: Callable[[dict, float, Pilot], None] | None = None) -> tuple[dict, dict[int, dict]]:
    validate_config(config)
    pilot = Pilot(config["hidden"], config["memory"], config["init_seed"], config["rate"], config["sweep"])
    initial = pilot.state()
    school = School(config, teacher, pilot, Random(f"steering-takeover-{config['seed']}"),
                    deque(maxlen=config["window"]), observer)
    genesis = digest({"config": config, "initial": initial})
    head = genesis
    records = []
    snapshots = {0: initial} if 0 in config["checkpoints"] else {}
    for index in range(config["routes"]):
        record = school.route(index, training_layout(index, config["seed"], config["variety"]))
        head = chain(head, record)
        records.append(dict(record, hash=head))
        if index + 1 in config["checkpoints"]:
            snapshots[index + 1] = pilot.state()
        if on_route:
            on_route(record, takeover(school.window, config), pilot)
    audit = dict(schema=AUDIT, config=config, genesis=genesis, initial=initial, final=pilot.state(), records=records,
                 head=head, checkpoints={str(k): digest(v) for k, v in snapshots.items()}, totals=totals(records))
    return audit, snapshots


def check_chain(audit: dict) -> None:
    if digest({"config": audit["config"], "initial": audit["initial"]}) != audit["genesis"]:
        raise ValueError("The config or initial pilot does not match the audit's genesis hash")
    if not isinstance(audit["records"], list):
        raise ValueError("Invalid audit records")
    head = audit["genesis"]
    for index, record in enumerate(audit["records"]):
        if not isinstance(record, dict) or "hash" not in record:
            raise ValueError(f"Route record {index} is malformed")
        head = chain(head, {name: value for name, value in record.items() if name != "hash"})
        if record["hash"] != head:
            raise ValueError(f"Route record {index} does not match its hash")
    if head != audit["head"]:
        raise ValueError("The route record chain does not end at the recorded head")


def verify(audit: object, teacher: Teacher) -> dict:
    if not isinstance(audit, dict) or set(audit) != AUDIT_KEYS or audit["schema"] != AUDIT:
        raise ValueError("Invalid steering audit")
    config = validate_config(audit["config"])
    Pilot.restore(audit["initial"])
    Pilot.restore(audit["final"])
    check_chain(audit)
    replay, _ = run_school(config, teacher)
    if replay["initial"] != audit["initial"]:
        raise ValueError("The initial pilot does not reproduce")
    for index, (ours, theirs) in enumerate(zip(replay["records"], audit["records"])):
        if ours != theirs:
            raise ValueError(f"Route record {index} does not reproduce")
    if len(replay["records"]) != len(audit["records"]):
        raise ValueError("The number of route records does not reproduce")
    if replay["final"] != audit["final"]:
        raise ValueError("The final weights do not reproduce")
    for name in ("head", "checkpoints", "totals"):
        if replay[name] != audit[name]:
            raise ValueError(f"The audit {name} does not reproduce")
    return dict(routes=len(audit["records"]), steps=audit["totals"]["steps"], final_revision=audit["final"]["revision"],
                head=audit["head"], final_sha256=digest(audit["final"]))
