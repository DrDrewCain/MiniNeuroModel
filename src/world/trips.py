from __future__ import annotations

import gzip
import json
import math
from collections.abc import Collection, Iterable, Iterator, Sequence
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from numpy.typing import NDArray

JsonObject = dict[str, object]
Matrix = NDArray[np.float64]

KINDS = ("drone", "rover")
AIR = ("temperature", "windSpeed", "windGust", "rain", "snow", "visibility", "wet", "snowCover", "daylight")
FEATURES = (
    "drone", "rover",
    "first_length", "second_length", "first_straight", "second_straight", "first_bends", "second_bends",
    "first_climb", "second_climb", "start_height", "pickup_height", "drop_height", "speed_now",
    "charge", "payload", "open_orders", "free_machines", "due_in", "clock",
    "first_crossings", "second_crossings", "road_metres", "bridge_metres", "people", "cars",
    *AIR, "freezing",
)
TARGETS = ("seconds", "energy", "first_seconds", "second_seconds", "first_energy", "second_energy")
FORBIDDEN_INPUTS = ("quote seconds", "quote energy", "quote giveWay", "quote signalSeconds", "bid value")


def as_object(value: object) -> JsonObject:
    if not isinstance(value, dict):
        raise ValueError("Expected a JSON object")
    return {str(key): item for key, item in value.items()}


def as_list(value: object) -> list[object]:
    if not isinstance(value, list):
        raise ValueError("Expected a JSON list")
    return list(value)


def as_number(value: object) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"Expected a number, found {value!r}")
    return float(value)


def number_or(value: object, fallback: float) -> float:
    if value is None:
        return fallback
    return as_number(value)


def field(record: JsonObject, *path: str) -> object:
    value: object = record
    for key in path:
        value = as_object(value).get(key)
    return value


def points(value: object) -> list[tuple[float, float, float]]:
    out = []
    for item in as_list(value):
        x, y, z = (as_number(v) for v in as_list(item))
        out.append((x, y, z))
    return out


@dataclass(frozen=True)
class Trip:
    machine: str
    place: str
    seed: int
    features: tuple[float, ...]
    targets: tuple[float, ...]
    quote: tuple[float, float]
    conditions: dict[str, float]
    row: JsonObject


def read_episode(path: Path) -> JsonObject:
    with gzip.open(path, "rt") as handle:
        return as_object(json.load(handle))


def training_rows(episode: JsonObject) -> Iterator[JsonObject]:
    for item in as_list(episode.get("decisions")):
        row = as_object(item)
        outcome = row.get("outcome")
        order = as_object(row.get("order"))
        if row.get("status") != "delivered" or outcome is None or as_object(outcome).get("delivered") is not True:
            continue
        if order.get("offer") != 1 or order.get("placed") != "auto":
            continue
        yield row


def straight(a: Sequence[float], b: Sequence[float]) -> float:
    return math.hypot(a[0] - b[0], a[-1] - b[-1])


def leg_geometry(route: list[tuple[float, float, float]], start: tuple[float, float, float]) -> tuple[float, float, int]:
    if not route:
        return 0.0, 0.0, 0
    length, at = 0.0, start
    for point in route:
        length += math.dist(at, point)
        at = point
    return length, straight(start, route[-1]), len(route)


def drone_legs(row: JsonObject) -> list[tuple[float, float, float, float]]:
    pose = points([as_list(field(row, "machine", "pose"))[:3]])[0]
    routes = [points(leg) for leg in as_list(field(row, "action", "route"))]
    out, start = [], pose
    for route in routes:
        length, direct, bends = leg_geometry(route, start)
        climb = sum(max(0.0, b[1] - a[1]) for a, b in zip([start, *route], route))
        out.append((length, direct, float(bends), climb))
        start = route[-1] if route else start
    return out


def rover_legs(row: JsonObject) -> list[tuple[float, float, float, float]]:
    order = as_object(row.get("order"))
    pose = as_list(field(row, "machine", "pose"))
    start = (as_number(pose[0]), as_number(pose[2]))
    pickup = tuple(as_number(v) for v in as_list(order.get("from")))
    drop = tuple(as_number(v) for v in as_list(order.get("to")))
    legs = [as_object(leg) for leg in as_list(field(row, "quote", "legs"))]
    route = as_list(field(row, "action", "route"))
    bends = len(as_list(route[0])) if route else 0
    stops = [(start, pickup), (pickup, drop)]
    return [(as_number(leg.get("length")), straight(a, b), float(bends) / 2, 0.0) for leg, (a, b) in zip(legs, stops)]


def fleet_free(row: JsonObject) -> float:
    machines = [as_object(m) for m in as_list(row.get("fleet"))]
    return float(sum(1 for m in machines if m.get("errand") is None and m.get("state") in ("working", "docked", None)))


def heights(row: JsonObject) -> tuple[float, float, float]:
    pose = as_list(field(row, "machine", "pose"))
    routes = [points(leg) for leg in as_list(field(row, "action", "route"))]
    pickup = routes[0][-1][1] if routes and routes[0] else 0.0
    drop = routes[-1][-1][1] if routes and routes[-1] else 0.0
    return as_number(pose[1]), pickup, drop


def rover_facts(row: JsonObject) -> tuple[float, float, float, float, float, float]:
    legs = [as_object(leg) for leg in as_list(field(row, "quote", "legs"))]
    traffic = as_object(row.get("traffic"))
    crossings = [as_number(leg.get("crossings")) for leg in legs] + [0.0, 0.0]
    road = sum(as_number(leg.get("roadMetres")) for leg in legs)
    bridge = sum(as_number(leg.get("bridgeMetres")) for leg in legs)
    return crossings[0], crossings[1], road, bridge, as_number(traffic.get("people")), as_number(traffic.get("cars"))


def air_values(row: JsonObject) -> list[float]:
    air = as_object(row.get("air"))
    return [as_number(air.get(key)) for key in AIR] + [1.0 if air.get("freezing") is True else 0.0]


def speed_now(row: JsonObject) -> float:
    machine_id = field(row, "machine", "id")
    for item in as_list(row.get("fleet")):
        machine = as_object(item)
        velocity = machine.get("velocity")
        if machine.get("id") == machine_id and velocity is not None:
            return math.hypot(*(as_number(v) for v in as_list(velocity)))
    return 0.0


def features_of(row: JsonObject) -> tuple[float, ...]:
    kind = str(field(row, "machine", "kind"))
    legs = drone_legs(row) if kind == "drone" else rover_legs(row)
    first, second = (legs + [(0.0, 0.0, 0.0, 0.0)] * 2)[:2]
    start, pickup, drop = heights(row) if kind == "drone" else (0.0, 0.0, 0.0)
    order = as_object(row.get("order"))
    at = as_number(row.get("at"))
    ground = rover_facts(row) if kind == "rover" else (0.0,) * 6
    values = (
        float(kind == "drone"), float(kind == "rover"),
        first[0], second[0], first[1], second[1], first[2], second[2], first[3], second[3],
        start, pickup, drop, speed_now(row),
        as_number(field(row, "machine", "charge")), as_number(order.get("payload")), as_number(order.get("open")),
        fleet_free(row), number_or(order.get("due"), at) - at, at,
        *ground, *air_values(row),
    )
    if len(values) != len(FEATURES):
        raise ValueError("Feature list and values disagree")
    return tuple(values)


def targets_of(row: JsonObject) -> tuple[float, ...]:
    outcome = as_object(row.get("outcome"))
    legs = [as_object(leg) for leg in as_list(outcome.get("legs"))]
    return (as_number(outcome.get("seconds")), as_number(outcome.get("energy")),
            as_number(legs[0].get("seconds")), as_number(legs[1].get("seconds")),
            as_number(legs[0].get("energy")), as_number(legs[1].get("energy")))


def quote_of(row: JsonObject) -> tuple[float, float]:
    legs = [as_object(leg) for leg in as_list(field(row, "quote", "legs"))]
    return sum(as_number(leg.get("seconds")) for leg in legs), sum(as_number(leg.get("energy")) for leg in legs)


def conditions_of(row: JsonObject) -> dict[str, float]:
    air = as_object(row.get("air"))
    traffic = row.get("traffic")
    people = as_number(as_object(traffic).get("people")) if traffic is not None else 0.0
    return {"wind": as_number(air.get("windSpeed")), "temperature": as_number(air.get("temperature")),
            "rain": as_number(air.get("rain")), "charge": as_number(field(row, "machine", "charge")), "people": people}


def trip_of(row: JsonObject, place: str, seed: int) -> Trip:
    return Trip(machine=str(field(row, "machine", "kind")), place=place, seed=seed, features=features_of(row),
                targets=targets_of(row), quote=quote_of(row), conditions=conditions_of(row), row=row)


MUST_AGREE = ("simulator", "explore", "moves")


def check_agreement(seen: dict[str, object], meta: JsonObject, path: Path) -> None:
    if meta.get("units") != "metres" or not isinstance(meta.get("scale"), (int, float)):
        raise ValueError(f"{path.name} does not say in its header that it is in metres and at what scale; record it again")
    for key in MUST_AGREE:
        value = meta.get(key, 0.0 if key in ("explore", "moves") else None)
        if key in seen and seen[key] != value:
            raise ValueError(f"{path.name} has {key} {value!r} where earlier episodes have {seen[key]!r}; keep shards apart")
        seen[key] = value


def load_trips(paths: Iterable[Path]) -> list[Trip]:
    trips: list[Trip] = []
    seen: dict[str, object] = {}
    for path in sorted(paths):
        episode = read_episode(path)
        meta = as_object(episode.get("meta"))
        check_agreement(seen, meta, path)
        place = str(meta.get("city") or meta.get("kind"))
        seed = int(as_number(meta.get("seed")))
        trips.extend(trip_of(row, place, seed) for row in training_rows(episode))
    return trips


def matrix(trips: Sequence[Trip], part: str) -> Matrix:
    if part == "features":
        return np.array([t.features for t in trips], dtype=np.float64).reshape(len(trips), len(FEATURES))
    if part == "targets":
        return np.array([t.targets for t in trips], dtype=np.float64).reshape(len(trips), len(TARGETS))
    if part == "quote":
        return np.array([t.quote for t in trips], dtype=np.float64).reshape(len(trips), 2)
    raise ValueError(f"Unknown part {part}")


@dataclass(frozen=True)
class Split:
    train: list[Trip]
    seeds: list[Trip]
    place: list[Trip]


def split_trips(trips: Sequence[Trip], held_places: Collection[str], every: int = 5) -> Split:
    place = [t for t in trips if t.place in held_places]
    rest = [t for t in trips if t.place not in held_places]
    return Split(train=[t for t in rest if t.seed % every != 0], seeds=[t for t in rest if t.seed % every == 0], place=place)
