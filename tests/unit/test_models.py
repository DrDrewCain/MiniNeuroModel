from __future__ import annotations

import gzip
import hashlib
import json
import math
import shutil
import subprocess
from collections.abc import Iterator
from functools import lru_cache
from http.client import HTTPConnection
from pathlib import Path
from threading import Thread
from typing import Tuple

import pytest

from scripts import model_gallery
from scripts.model_select import choose

ROOT = Path(__file__).resolve().parents[2]
MODELS = ROOT / "assets" / "models"
FAMILIES = {"painted_metal", "bare_metal", "galvanised", "rubber", "plastic", "wood", "cardboard", "concrete", "masonry",
            "fabric", "glass", "emissive", "hazard", "label"}
TAGS = {"wall", "column", "rack", "pallet", "crate", "tote_stack", "locker", "bench", "machine", "cabinet", "desk",
        "container", "vehicle", "fence", "barrier", "door_frame"}
PARTS = {"paint", "metal", "galvanised", "wood", "plastic", "rubber", "fabric", "foliage", "cardboard", "concrete",
         "masonry", "hazard", "label", "glass", "clear", "glow", "lamp"}
SIM_BOXES = [(1.06, 1.06, h) for h in (.68, .94, 1.18, 1.46)] + [
    (1.55, 1.35, 1.15), (1.25, 1.4, .92), (1.25, 1.35, .9), (1.4, 1.4, .88), (1.35, 1.55, 1.22), (1.3, 1.15, .85),
    (1.15, 1.2, .75)]
FILL_TOLERANCE = .045
SLICES = (.03, .06, .2, .32, .42)
LIGHT_GAIN = 6.
HULL_FAR = {"barrier_jersey", "barrier_pedestrian", "barrier_water", "bench_steel", "bench_welding", "cabinet_cage",
            "city_brick", "city_copper", "city_glass", "city_limestone", "city_mast", "city_night", "city_silver",
            "city_steam", "city_terrace", "container_10ft", "container_20ft", "container_teal", "crate_double",
            "crate_open", "crate_pallet", "crate_tarp", "crate_wide", "field_aspen", "floor_wrapper_load",
            "golden_fields", "lake_synevyr", "lighthouse", "pallet_drums", "river_valley", "roof_truss_bay",
            "roof_truss_end", "roof_truss_start", "sandstone_basin", "silk_forest", "street_grid", "tote_dolly",
            "tote_open", "tote_stack_tall", "tote_wide", "vehicle_long", "vehicle_truck", "vehicle_van"}

Json = dict[str, object]


def load(path: Path) -> Json:
    raw = path.read_bytes()
    data = json.loads(gzip.decompress(raw) if path.suffix == ".gz" else raw)
    assert isinstance(data, dict)
    return data


def dicts(value: object) -> list[Json]:
    assert isinstance(value, list)
    out = []
    for item in value:
        assert isinstance(item, dict)
        out.append(item)
    return out


def floats(value: object) -> list[float]:
    assert isinstance(value, list)
    out = []
    for item in value:
        assert isinstance(item, (int, float)) and not isinstance(item, bool)
        out.append(float(item))
    return out


def ints(value: object) -> list[int]:
    assert isinstance(value, list)
    out = []
    for item in value:
        assert isinstance(item, int) and not isinstance(item, bool)
        out.append(item)
    return out


def field(data: Json, name: str) -> Json:
    value = data[name]
    assert isinstance(value, dict)
    return value


def text(data: Json, name: str) -> str:
    value = data[name]
    assert isinstance(value, str)
    return value


def num(data: Json, name: str) -> float:
    value = data[name]
    assert isinstance(value, (int, float)) and not isinstance(value, bool)
    return float(value)


MANIFEST = load(MODELS / "manifest.json")
ENTRIES = dicts(MANIFEST["models"])
NAMES = [text(e, "name") for e in ENTRIES]
BY_NAME = {text(e, "name"): e for e in ENTRIES}


def tier(entry: Json, detail: str) -> Json:
    if detail == "room":
        return load(MODELS / text(entry, "file"))
    return load(MODELS / text(field(entry, detail), "file"))


ROOMS = {name: tier(BY_NAME[name], "room") for name in NAMES}


def triangles(data: Json) -> Iterator[tuple[tuple[float, float, float], ...]]:
    p = floats(data["position"])
    index = ints(data["index"])
    for t in range(0, len(index), 3):
        yield tuple((p[3 * i], p[3 * i + 1], p[3 * i + 2]) for i in index[t:t + 3])


def obstacles() -> list[str]:
    return [n for n in NAMES if BY_NAME[n]["category"] == "obstacle"]


def test_manifest_lists_every_tier_with_matching_hashes() -> None:
    assert MANIFEST["format"] == "minimac-model-library" and MANIFEST["version"] == 3
    families = MANIFEST["families"]
    assert isinstance(families, list) and set(families) == FAMILIES
    joined = ""
    for entry in ENTRIES:
        name = text(entry, "name")
        files = [(text(entry, "file"), text(entry, "sha256"))]
        files += [(text(field(entry, d), "file"), text(field(entry, d), "sha256")) for d in ("far", "hero")]
        for file, digest in files:
            assert hashlib.sha256((MODELS / file).read_bytes()).hexdigest() == digest, file
        assert files[0][0] == f"{name}.json" and files[1][0] == f"far/{name}.json" and files[2][0] == f"hero/{name}.json.gz"
        joined += f"{name}:{files[0][1]}:{files[1][1]}:{files[2][1]};"
    assert MANIFEST["library_sha256"] == hashlib.sha256(joined.encode()).hexdigest()
    assert len(set(NAMES)) == len(NAMES)


@pytest.mark.parametrize("name", NAMES)
def test_every_tier_follows_the_format(name: str) -> None:
    entry = BY_NAME[name]
    for detail in ("room", "far", "hero"):
        data = ROOMS[name] if detail == "room" else tier(entry, detail)
        assert data["format"] == "minimac-model" and data["version"] == 3 and data["detail"] == detail
        n = len(floats(data["position"])) // 3
        assert len(floats(data["position"])) == 3 * n == len(ints(data["normal"])) == len(ints(data["color"]))
        index = ints(data["index"])
        assert len(index) % 3 == 0 and min(index) >= 0 and max(index) < n
        assert all(-127 <= v <= 127 for v in ints(data["normal"])) and all(0 <= v <= 255 for v in ints(data["color"]))
        end = 0
        for part in dicts(data["parts"]):
            assert part["start"] == end and num(part, "count") % 3 == 0
            assert part["material"] in FAMILIES and part["name"] in PARTS
            end += int(num(part, "count"))
        assert end == len(index)
        assert data["triangles"] == len(index) // 3


@pytest.mark.parametrize("name", NAMES)
def test_tiers_meet_their_budgets(name: str) -> None:
    entry = BY_NAME[name]
    budgets = field(MANIFEST, "budgets")
    room = ROOMS[name]
    far = field(entry, "far")
    hero = field(entry, "hero")
    assert num(room, "triangles") <= num(budgets, text(entry, "category"))
    assert num(far, "triangles") <= 900
    assert num(far, "triangles") <= num(room, "triangles"), name
    assert num(hero, "triangles") <= num(MANIFEST, "hero_cap")
    if entry["category"] in ("obstacle", "structure", "robot"):
        assert num(hero, "triangles") >= 8 * num(room, "triangles") or num(hero, "triangles") >= 40000, name
        assert num(hero, "triangles") >= 30000, name


def test_far_tiers_fall_back_to_the_hull_only_where_listed() -> None:
    marks = {name: field(BY_NAME[name], "far").get("hull") for name in NAMES}
    assert [name for name, mark in marks.items() if not isinstance(mark, bool)] == []
    assert {name for name, mark in marks.items() if mark} == HULL_FAR


PEOPLE_PARTS = ["arm_l", "arm_r", "body", "foot_l", "foot_r", "shin_l", "shin_r", "thigh_l", "thigh_r"]
PEOPLE_RIGS = {name: field(BY_NAME[name], "source") for name in NAMES
               if BY_NAME[name]["family"] == "people" and BY_NAME[name]["variant"] == "part"}
WALKER = "walker_courier"
WALKER_PARTS = ["body", "cradle", "gate", "shin_fl", "shin_fr", "shin_rl", "shin_rr", "thigh_fl", "thigh_fr", "thigh_rl",
                "thigh_rr"]
COURIER_RIGS = {name: field(BY_NAME[name], "source") for name in NAMES
                if BY_NAME[name]["family"] == "couriers" and BY_NAME[name]["variant"] == "part"}
RIGS = {**PEOPLE_RIGS, **COURIER_RIGS}
PARTS_OF = {WALKER: WALKER_PARTS}


def placed(data: Json, shift: list[float]) -> list[list[float]]:
    p = floats(data["position"])
    return [[v + shift[k] for v in p[k::3]] for k in range(3)]


@pytest.mark.parametrize("whole", sorted({text(s, "part_of") for s in RIGS.values()}))
def test_parts_assemble_into_their_whole(whole: str) -> None:
    mine = sorted(n for n, s in RIGS.items() if s["part_of"] == whole)
    assert [n[len(whole) + 1:] for n in mine] == PARTS_OF.get(whole, PEOPLE_PARTS)
    assert {text(RIGS[n], "parent") for n in mine} <= {whole, *mine}
    for detail in ("room", "far", "hero"):
        axes: list[list[float]] = [[], [], []]
        for n in mine:
            for k, values in enumerate(placed(tier(BY_NAME[n], detail),
                                              [float(v) for v in text(RIGS[n], "pivot").split(",")])):
                axes[k] += values
        target = placed(tier(BY_NAME[whole], detail), [0., 0., 0.])
        assert [len(a) for a in axes] == [len(t) for t in target], (whole, detail)
        for mine_axis, whole_axis in zip(axes, target):
            assert abs(min(mine_axis) - min(whole_axis)) < 1e-3 and abs(max(mine_axis) - max(whole_axis)) < 1e-3
            assert abs(sum(mine_axis) - sum(whole_axis)) / len(whole_axis) < 2e-4, (whole, detail)
        assert sum(num(tier(BY_NAME[n], detail), "triangles") for n in mine) == num(tier(BY_NAME[whole], detail),
                                                                                   "triangles")


PEOPLE_GAIT = {"person_commuter": (20., 62., 16.), "person_student": (22., 64., 18.),
               "person_elder": (15., 55., 12.), "person_shopper": (19., 60., 14.)}
SWING_DEGREES = 160.
LIFT_M = .02
LIFT_START = 10.
LIFT_WIDTH = 80.
GAIT_SAMPLE_DEGREES = 2.5
BOB_LIMIT_PER_5_DEGREES = .01


def bump(degrees: float, start: float, width: float) -> float:
    u = ((degrees - start) % 360.) / width
    return math.sin(math.pi * u) ** 2 if u <= 1. else 0.


def leg_lengths(whole: str) -> tuple[float, float, float]:
    hip, knee, ankle = (point_of(f"{whole}_{part}_l", "pivot")[1] for part in ("thigh", "shin", "foot"))
    return hip, hip - knee, knee - ankle


def sole_of(whole: str) -> tuple[float, float, float]:
    p = floats(tier(BY_NAME[whole + "_foot_l"], "room")["position"])
    return min(p[0::3]), max(p[0::3]), -min(p[1::3])


def gait_bob(whole: str, degrees: float) -> float:
    _, thigh, shin = leg_lengths(whole)
    depth = (thigh + shin) * (1 - math.cos(math.radians(PEOPLE_GAIT[whole][0])))
    return -depth * math.sin(math.radians(degrees)) ** 2 + LIFT_M * bump(degrees % 180., LIFT_START, LIFT_WIDTH)


def toe_roll(whole: str, height: float) -> float:
    _, toe, ankle = sole_of(whole)
    return math.degrees(math.asin(min(1., height / math.hypot(toe, ankle))) - math.atan2(ankle, toe))


def gait_angles(whole: str, degrees: float) -> dict[str, float]:
    a, k, b = PEOPLE_GAIT[whole]
    hip, thigh_length, shin_length = leg_lengths(whole)
    ankle = sole_of(whole)[2]
    bob = gait_bob(whole, degrees)
    angles: dict[str, float] = {}
    for side, own in (("l", degrees), ("r", degrees + 180.)):
        thigh = a * math.sin(math.radians(own))
        shin = -k * bump(own, 270., SWING_DEGREES)
        height = (hip + bob - thigh_length * math.cos(math.radians(thigh))
                  - shin_length * math.cos(math.radians(thigh + shin)))
        trailing = 180. < own % 360. < 270. and height > ankle
        roll = toe_roll(whole, height) if trailing else 0.
        angles |= {f"thigh_{side}": thigh, f"shin_{side}": shin, f"foot_{side}": -roll - thigh - shin,
                   f"arm_{side}": -b * math.sin(math.radians(own))}
    return angles


def posed_part(whole: str, name: str, angles: dict[str, float], bob: float) -> tuple[float, float, float]:
    parent = text(RIGS[name], "parent")
    x, y, _ = point_of(name, "pivot")
    turn = math.radians(angles.get(name[len(whole) + 1:], 0.))
    if parent == whole:
        return x, y + bob, turn
    px, py, spin = posed_part(whole, parent, angles, bob)
    qx, qy, _ = point_of(parent, "pivot")
    c, s = math.cos(spin), math.sin(spin)
    return px + c * (x - qx) - s * (y - qy), py + s * (x - qx) + c * (y - qy), spin + turn


def point_of(name: str, key: str) -> list[float]:
    return [float(v) for v in text(RIGS[name], key).split(",")]


def soles_at(whole: str, angles: dict[str, float], bob: float) -> list[tuple[str, float, float]]:
    heel, toe, ankle = sole_of(whole)
    found = []
    for side in ("l", "r"):
        x, y, spin = posed_part(whole, f"{whole}_foot_{side}", angles, bob)
        c, s = math.cos(spin), math.sin(spin)
        found += [(f"{side}{label}", x + c * px + s * ankle, y + s * px - c * ankle)
                  for label, px in (("heel", heel), ("toe", toe))]
    return found


def lowest_vertex(whole: str, angles: dict[str, float], bob: float) -> float:
    low = math.inf
    for name in (n for n, s in RIGS.items() if s["part_of"] == whole):
        _, y, spin = posed_part(whole, name, angles, bob)
        p = floats(tier(BY_NAME[name], "room")["position"])
        low = min(low, min(y + math.sin(spin) * px + math.cos(spin) * py for px, py in zip(p[0::3], p[1::3])))
    return low


@pytest.mark.parametrize("whole", sorted(PEOPLE_GAIT))
def test_people_gait_keeps_feet_planted_and_bobs_smoothly(whole: str) -> None:
    steps = round(360. / GAIT_SAMPLE_DEGREES)
    bobs, lows, slide, planted = [], [], 0., ("", 0.)
    for step in range(steps):
        degrees = step * GAIT_SAMPLE_DEGREES
        angles, bob = gait_angles(whole, degrees), gait_bob(whole, degrees)
        bobs.append(bob)
        lows.append(lowest_vertex(whole, angles, bob))
        label, x, _ = min(soles_at(whole, angles, bob), key=lambda point: point[2])
        slide += max(0., x - planted[1]) if label == planted[0] else 0.
        planted = (label, x)
    apart = round(5. / GAIT_SAMPLE_DEGREES)
    assert max(abs(bobs[(i + apart) % steps] - bobs[i]) for i in range(steps)) <= BOB_LIMIT_PER_5_DEGREES, whole
    assert min(lows) >= -.001 and max(lows) <= .002, (whole, min(lows), max(lows))
    assert slide <= .001, (whole, slide)


@pytest.mark.parametrize("name", [n for n in NAMES if BY_NAME[n]["family"] == "people"])
def test_people_tint_only_the_top_garment(name: str) -> None:
    legs = name.endswith(("_thigh_l", "_thigh_r", "_shin_l", "_shin_r", "_foot_l", "_foot_r"))
    for detail in ("room", "far", "hero"):
        c = ints(tier(BY_NAME[name], detail)["color"])
        lows = [min(c[i:i + 3]) for i in range(0, len(c), 3)]
        assert not [v for v in lows if 221 < v < 231], (name, detail)
        assert max(lows) <= 221 if legs else max(lows) >= 231, (name, detail)


WALKER_LEGS = ("fl", "fr", "rl", "rr")
WALKER_PAIR = {"fl": 0., "rr": 0., "fr": 180., "rl": 180.}
WALKER_STRIDE_M = .72
WALKER_LIFT_M = .08
WALKER_SIT = (20., .40)
WALKER_TIP = 30.
WALKER_GATE = 90.
WALKER_SLIDE_M = .45
KNEE_SIGN = {"back": 1., "forward": -1.}
PARCELS = {"delivery_carton_small", "delivery_carton_medium", "delivery_carton_large", "delivery_food_bag",
           "delivery_pizza_stack", "delivery_cooler_tote", "delivery_pharmacy_tote"}
RELEASES = {"walker_courier": "slide", "delivery_rover": "lid", "delivery_quad": "winch"}


def pointing_of(dx: float, dy: float) -> float:
    return math.degrees(math.atan2(dx, -dy))


def walker_leg(leg: str) -> tuple[list[float], list[float], list[float], str]:
    hip = point_of(f"{WALKER}_thigh_{leg}", "pivot")
    knee = point_of(f"{WALKER}_shin_{leg}", "pivot")
    foot = point_of(f"{WALKER}_shin_{leg}", "foot")
    return hip, knee, foot, text(RIGS[f"{WALKER}_thigh_{leg}"], "knee")


def body_frame(point: tuple[float, float], pitch: float, lift: float) -> tuple[float, float]:
    bx, by, _ = point_of(f"{WALKER}_body", "pivot")
    dx, dy = point[0] - bx, point[1] - by - lift
    c, s = math.cos(math.radians(-pitch)), math.sin(math.radians(-pitch))
    return bx + c * dx - s * dy, by + s * dx + c * dy


def leg_angles(leg: str, target: tuple[float, float], pitch: float, lift: float,
               knee_sign: dict[str, float]) -> tuple[float, float]:
    hip, knee, foot, bends = walker_leg(leg)
    sign = knee_sign[bends]
    upper_length = math.hypot(knee[0] - hip[0], knee[1] - hip[1])
    lower_length = math.hypot(foot[0] - knee[0], foot[1] - knee[1])
    tx, ty = body_frame(target, pitch, lift)
    reach = math.hypot(tx - hip[0], ty - hip[1])
    bend = math.degrees(math.acos((upper_length ** 2 + reach ** 2 - lower_length ** 2) / (2 * upper_length * reach)))
    upper = pointing_of(tx - hip[0], ty - hip[1]) - sign * bend
    kx = hip[0] + upper_length * math.sin(math.radians(upper))
    ky = hip[1] - upper_length * math.cos(math.radians(upper))
    thigh = upper - pointing_of(knee[0] - hip[0], knee[1] - hip[1])
    return thigh, pointing_of(tx - kx, ty - ky) - pointing_of(foot[0] - knee[0], foot[1] - knee[1]) - thigh


def walker_pose(feet: dict[str, tuple[float, float]], pitch: float, lift: float,
                knee_sign: dict[str, float]) -> dict[str, float]:
    angles = {"body": pitch}
    for leg, target in feet.items():
        angles[f"thigh_{leg}"], angles[f"shin_{leg}"] = leg_angles(leg, target, pitch, lift, knee_sign)
    return angles


def rest_feet() -> dict[str, tuple[float, float]]:
    return {leg: (walker_leg(leg)[2][0], walker_leg(leg)[2][1]) for leg in WALKER_LEGS}


def trot_feet(degrees: float) -> dict[str, tuple[float, float]]:
    sweep = WALKER_STRIDE_M / 2
    feet = {}
    for leg, (fx, fy) in rest_feet().items():
        own = (degrees + WALKER_PAIR[leg]) % 360.
        if own < 180.:
            feet[leg] = (fx + sweep / 2 - sweep * own / 180., fy)
            continue
        u = (own - 180.) / 180.
        x = fx - sweep / 2 + sweep * (1 - math.cos(math.pi * u)) / 2
        feet[leg] = (x, fy + WALKER_LIFT_M * math.sin(math.pi * u) ** 2)
    return feet


def step_feet(travel: float, lifting: tuple[str, ...], start: bool) -> dict[str, tuple[float, float]]:
    half = WALKER_STRIDE_M / 4
    u = travel / half
    feet = {}
    for leg, (fx, fy) in rest_feet().items():
        if leg in lifting:
            x = fx + half * u if start else fx - half * (1 - u)
            feet[leg] = (x, fy + WALKER_LIFT_M * math.sin(math.pi * u) ** 2)
            continue
        feet[leg] = (fx - half * u if start else fx + half * (1 - u), fy)
    return feet


def walker_vertices(angles: dict[str, float], lift: float,
                    skip: tuple[str, ...] = ()) -> Iterator[tuple[float, float, float]]:
    for name in (n for n, s in RIGS.items() if s["part_of"] == WALKER and n[len(WALKER) + 1:] not in skip):
        x, y, spin = posed_part(WALKER, name, angles, lift)
        c, s = math.cos(spin), math.sin(spin)
        p = floats(tier(BY_NAME[name], "room")["position"])
        for px, py, pz in zip(p[0::3], p[1::3], p[2::3]):
            yield x + c * px - s * py, y + s * px + c * py, pz


def inside_ranges(angles: dict[str, float]) -> list[str]:
    out = []
    for joint, value in angles.items():
        name = f"{WALKER}_{joint}"
        if "range" not in RIGS[name]:
            continue
        lo, hi = (float(v) for v in text(RIGS[name], "range").split(","))
        if not lo - 1e-6 <= value <= hi + 1e-6:
            out.append(f"{joint} {value:.1f} outside {lo:g}..{hi:g}")
    return out


def walk_samples() -> Iterator[tuple[float, dict[str, tuple[float, float]], tuple[str, ...]]]:
    half = WALKER_STRIDE_M / 4
    steps = round(360. / GAIT_SAMPLE_DEGREES)
    for k in range(round(half / .005) + 1):
        travel = k * .005
        yield travel, step_feet(travel, ("fl", "rr"), True), ("fr", "rl")
    for k in range(steps + 1):
        degrees = k * GAIT_SAMPLE_DEGREES
        stance = tuple(leg for leg in WALKER_LEGS if (degrees + WALKER_PAIR[leg]) % 360. < 180.)
        yield half + degrees / 360. * WALKER_STRIDE_M, trot_feet(degrees), stance
    for k in range(round(half / .005) + 1):
        travel = k * .005
        yield half + WALKER_STRIDE_M + travel, step_feet(travel, ("fr", "rl"), False), ("fl", "rr")


def test_walker_rig_names_pivots_ranges_and_loads() -> None:
    mine = {n[len(WALKER) + 1:]: s for n, s in RIGS.items() if s["part_of"] == WALKER}
    assert sorted(mine) == WALKER_PARTS
    for part, source in mine.items():
        assert len(point_of(f"{WALKER}_{part}", "pivot")) == 3, part
        if part == "body":
            assert "range" not in source
            continue
        lo, hi = (float(v) for v in text(source, "range").split(","))
        assert lo < hi, part
    for leg in WALKER_LEGS:
        assert text(mine[f"thigh_{leg}"], "knee") == ("back" if leg[0] == "f" else "forward")
        assert len(point_of(f"{WALKER}_shin_{leg}", "foot")) == 3
        assert float(text(mine[f"shin_{leg}"], "foot_radius")) > 0
    assert len(point_of(f"{WALKER}_cradle", "seat")) == 3
    for name, release in RELEASES.items():
        load = field(BY_NAME[name], "source")
        carried = load["carries"]
        assert isinstance(carried, list) and carried and set(carried) <= PARCELS & set(NAMES), name
        assert load["release"] == release, name


def posed_foot(leg: str, angles: dict[str, float], lift: float) -> tuple[float, float]:
    shin = f"{WALKER}_shin_{leg}"
    x, y, spin = posed_part(WALKER, shin, angles, lift)
    px, py, _ = point_of(shin, "pivot")
    fx, fy, _ = point_of(shin, "foot")
    c, s = math.cos(spin), math.sin(spin)
    return x + c * (fx - px) - s * (fy - py), y + s * (fx - px) + c * (fy - py)


def trot_report(knee_sign: dict[str, float]) -> tuple[list[str], float, float, float]:
    lows, slips, bad = [], [], []
    planted: dict[str, tuple[float, float]] = {}
    for travel, feet, stance in walk_samples():
        angles = walker_pose(feet, 0., 0., knee_sign)
        bad += inside_ranges(angles)
        lows.append(min(y for _, y, _ in walker_vertices(angles, 0.)))
        for leg in WALKER_LEGS:
            if leg not in stance:
                planted.pop(leg, None)
                continue
            x, y = posed_foot(leg, angles, 0.)
            first = planted.setdefault(leg, (x + travel, y))
            slips.append(math.hypot(x + travel - first[0], y - first[1]))
    return bad, min(lows), max(lows), max(slips)


def test_walker_trot_keeps_feet_planted_and_joints_in_range() -> None:
    bad, low, high, slip = trot_report(KNEE_SIGN)
    assert not bad, bad[:4]
    assert low >= -.001 and high <= .002, (low, high)
    assert slip <= .001, slip


def test_walker_trot_fails_with_the_knees_reversed() -> None:
    bad, _, _, _ = trot_report({knee: -sign for knee, sign in KNEE_SIGN.items()})
    assert bad


def release_frames() -> Iterator[tuple[dict[str, float], float, float]]:
    pitch, height = WALKER_SIT
    rest = point_of(f"{WALKER}_body", "pivot")[1]
    for k in range(11):
        t = k / 10
        lift = (height - rest) * t
        yield walker_pose(rest_feet(), pitch * t, lift, KNEE_SIGN), lift, 0.
    seated = walker_pose(rest_feet(), pitch, height - rest, KNEE_SIGN)
    for k in range(11):
        yield {**seated, "cradle": WALKER_TIP * k / 10}, height - rest, 0.
    for k in range(11):
        yield {**seated, "cradle": WALKER_TIP, "gate": WALKER_GATE * k / 10}, height - rest, 0.
    for k in range(19):
        yield {**seated, "cradle": WALKER_TIP, "gate": WALKER_GATE}, height - rest, WALKER_SLIDE_M * k / 18


def parcel_box(name: str) -> tuple[list[float], list[float]]:
    lo, hi = (floats(b) for b in dicts_or_lists(ROOMS[name]["bounds"]))
    return lo, hi


def inside_parcel(angles: dict[str, float], lift: float, slide: float, parcel: str, skip: tuple[str, ...]) -> int:
    cradle = f"{WALKER}_cradle"
    x, y, spin = posed_part(WALKER, cradle, angles, lift)
    sx, sy, sz = point_of(cradle, "seat")
    c, s = math.cos(spin), math.sin(spin)
    ox, oy = x + c * (sx - slide) - s * sy, y + s * (sx - slide) + c * sy
    lo, hi = parcel_box(parcel)
    count = 0
    for px, py, pz in walker_vertices(angles, lift, skip):
        local = (c * (px - ox) + s * (py - oy), -s * (px - ox) + c * (py - oy), pz - sz)
        count += all(lo[k] + .005 < local[k] < hi[k] - .005 for k in range(3))
    return count


def test_walker_release_keeps_the_walker_out_of_the_parcel() -> None:
    carried = field(BY_NAME[WALKER], "source")["carries"]
    assert isinstance(carried, list)
    bad, lows, clashes = [], [], 0
    for angles, lift, slide in release_frames():
        bad += inside_ranges(angles)
        lows.append(min(y for _, y, _ in walker_vertices(angles, lift)))
        clashes += sum(inside_parcel(angles, lift, slide, str(parcel), ()) for parcel in carried)
    assert not bad, bad[:4]
    assert min(lows) >= -.001, min(lows)
    assert clashes == 0, clashes


def test_walker_seat_holds_its_parcels_clear_of_the_walls() -> None:
    carried = field(BY_NAME[WALKER], "source")["carries"]
    assert isinstance(carried, list)
    for parcel in carried:
        assert inside_parcel({}, 0., 0., str(parcel), ()) == 0, parcel
    assert inside_parcel({}, 0., 0., "delivery_carton_large", ()) > 0


@pytest.mark.parametrize("name", obstacles())
def test_obstacles_stay_inside_their_box_in_every_tier(name: str) -> None:
    entry = BY_NAME[name]
    w, d, h = floats(entry["box"])
    for detail in ("room", "far", "hero"):
        data = ROOMS[name] if detail == "room" else tier(entry, detail)
        lo, hi = (floats(b) for b in dicts_or_lists(data["bounds"]))
        assert lo[0] >= -w / 2 - 1e-4 and hi[0] <= w / 2 + 1e-4, detail
        assert lo[2] >= -d / 2 - 1e-4 and hi[2] <= d / 2 + 1e-4, detail
        assert lo[1] >= -1e-4 and hi[1] <= h + 1e-4, detail


def dicts_or_lists(value: object) -> list[object]:
    assert isinstance(value, list)
    return value


def slice_segments(data: Json, y: float) -> list[tuple[float, float, float, float]]:
    out = []
    for tri in triangles(data):
        above = [p for p in tri if p[1] > y]
        below = [p for p in tri if p[1] <= y]
        if not above or not below:
            continue
        cuts = []
        for a in above:
            for b in below:
                t = (y - b[1]) / (a[1] - b[1])
                cuts.append((b[0] + (a[0] - b[0]) * t, b[2] + (a[2] - b[2]) * t))
        xs = [c[0] for c in cuts]
        zs = [c[1] for c in cuts]
        out.append((min(xs), max(xs), min(zs), max(zs)))
    return out


def depth_from(side: str, segments: list[tuple[float, float, float, float]], s: float, w: float, d: float) -> float:
    best = math.inf
    for x0, x1, z0, z1 in segments:
        if side in ("front", "back") and x0 - 1e-6 <= s <= x1 + 1e-6:
            best = min(best, z0 + d / 2 if side == "front" else d / 2 - z1)
        if side in ("left", "right") and z0 - 1e-6 <= s <= z1 + 1e-6:
            best = min(best, x0 + w / 2 if side == "left" else w / 2 - x1)
    return best


@pytest.mark.parametrize("name", obstacles())
def test_obstacles_fill_their_box_at_sensor_heights(name: str) -> None:
    entry = BY_NAME[name]
    w, d, h = floats(entry["box"])
    low, high = floats(field(entry, "scale")["h"])
    room = ROOMS[name]
    for world in SLICES:
        for factor in (low, high):
            y = world / factor
            if y >= h - .01:
                continue
            segments = slice_segments(room, y)
            hits = total = 0
            for side, span in (("front", w), ("back", w), ("left", d), ("right", d)):
                samples = [-span / 2 + span * (k + .5) / 24 for k in range(24)]
                good = [depth_from(side, segments, s, w, d) <= FILL_TOLERANCE for s in samples]
                assert any(good), f"{name} has no surface on its {side} at y={y:.3f}"
                hits += sum(good)
                total += len(good)
            assert hits >= .9 * total, f"{name} fills {hits}/{total} at y={y:.3f}"


def margin(rgb: tuple[int, int, int]) -> float:
    def lin(c: float) -> float:
        c /= 255
        return c / 12.92 if c <= .04045 else ((c + .055) / 1.055) ** 2.4

    r, g, b = (lin(c) for c in rgb)
    need = max(lin(201) / max(r, 1e-9), lin(136) / max(b, 1e-9))
    ceiling = min(LIGHT_GAIN, lin(94) / g) if g > 0 else LIGHT_GAIN
    return need / ceiling


@pytest.mark.parametrize("name", NAMES)
def test_no_colour_can_be_lit_into_the_marker_range(name: str) -> None:
    entry = BY_NAME[name]
    for detail in ("room", "far", "hero"):
        data = ROOMS[name] if detail == "room" else tier(entry, detail)
        c = ints(data["color"])
        colours = {(c[i], c[i + 1], c[i + 2]) for i in range(0, len(c), 3)}
        for part in dicts(data["parts"]):
            if isinstance(part["emissive"], str):
                e = text(part, "emissive")
                colours.add((int(e[1:3], 16), int(e[3:5], 16), int(e[5:7], 16)))
        worst = min(margin(rgb) for rgb in colours)
        assert worst >= 2.5, f"{name} {detail} margin {worst:.2f}"


def test_robot_fits_its_radius_and_the_dock_keeps_clear() -> None:
    robot = ROOMS["robot"]
    p = floats(robot["position"])
    assert max(math.hypot(p[i], p[i + 2]) for i in range(0, len(p), 3)) <= .32 + 1e-4
    dock = ROOMS["dock"]
    p = floats(dock["position"])
    for i in range(0, len(p), 3):
        assert math.hypot(p[i], p[i + 2]) <= .42 + 1e-4
        assert p[i + 1] <= .035 + 1e-4 or p[i + 1] >= .95 - 1e-4


@pytest.mark.parametrize("name", NAMES)
def test_collision_boxes_lie_inside_bounds_and_cover_the_mass(name: str) -> None:
    entry = BY_NAME[name]
    collision = field(entry, "collision")
    boxes = [floats(b) for b in dicts_or_lists(collision["boxes"])]
    room = ROOMS[name]
    lo, hi = (floats(b) for b in dicts_or_lists(room["bounds"]))
    for cx, cy, cz, sx, sy, sz in boxes:
        for c, s, a, b in ((cx, sx, lo[0], hi[0]), (cy, sy, lo[1], hi[1]), (cz, sz, lo[2], hi[2])):
            assert c - s / 2 >= a - .02 and c + s / 2 <= b + .02, name
    if entry["category"] not in ("obstacle", "structure", "module", "robot"):
        assert not boxes or entry["category"] == "dock"
        return
    assert boxes, name
    inside = total = 0
    for tri in triangles(room):
        x = sum(p[0] for p in tri) / 3
        y = sum(p[1] for p in tri) / 3
        z = sum(p[2] for p in tri) / 3
        total += 1
        if any(abs(x - b[0]) <= b[3] / 2 + .05 and abs(y - b[1]) <= b[4] / 2 + .05 and abs(z - b[2]) <= b[5] / 2 + .05
               for b in boxes):
            inside += 1
    assert inside >= .97 * total, f"{name}: {inside}/{total} triangles inside collision boxes"


@pytest.mark.parametrize("name", NAMES)
def test_winding_agrees_with_normals(name: str) -> None:
    room = ROOMS[name]
    normals = ints(room["normal"])
    index = ints(room["index"])
    agree = total = 0
    for t, tri in enumerate(triangles(room)):
        a, b, c = tri
        u = [b[k] - a[k] for k in range(3)]
        v = [c[k] - a[k] for k in range(3)]
        n = (u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0])
        if math.hypot(*n) < 1e-10:
            continue
        i = index[3 * t]
        total += 1
        agree += n[0] * normals[3 * i] + n[1] * normals[3 * i + 1] + n[2] * normals[3 * i + 2] > 0
    assert agree >= .995 * total


def test_tags_have_three_variants_with_natural_ranges() -> None:
    tags = {text(e, "tag") for e in ENTRIES if isinstance(e["tag"], str)}
    assert tags <= TAGS
    for entry in ENTRIES:
        scale, size = field(entry, "scale"), field(entry, "range")
        for k, n in zip("wdh", floats(entry["box"])):
            assert floats(size[k]) == pytest.approx([n * v for v in floats(scale[k])], abs=2e-4)
        if entry["category"] == "obstacle" and entry["repeat"] is None:
            assert all(max(floats(scale[k])) <= num(MANIFEST, "max_stretch") + 1e-6 for k in "wdh")
    counts = {tag: sum(1 for e in ENTRIES if e["tag"] == tag) for tag in TAGS}
    missing = {tag: c for tag, c in counts.items() if c < 3}
    assert not missing, f"tags without three variants: {missing}"


def test_repeat_rules_name_real_pieces() -> None:
    for entry in ENTRIES:
        rule = entry["repeat"]
        if rule is None:
            continue
        assert isinstance(rule, dict) and rule["axis"] == "w" and num(rule, "pitch") > 0
        assert floats(entry["box"])[0] == pytest.approx(num(rule, "pitch"), abs=1e-4)
        for end in ("start", "end"):
            if rule.get(end) is not None:
                assert rule[end] in BY_NAME


def profile(data: Json, axis: int, plane: float, lateral: int) -> set[tuple[float, float]]:
    p = floats(data["position"])
    return {(round(abs(p[i + lateral]), 3), round(p[i + 1], 3)) for i in range(0, len(p), 3)
            if abs(p[i + axis] - plane) < 2e-4}


def test_modules_butt_together_at_their_pitch() -> None:
    profiles: dict[str, set[tuple[float, float]]] = {}
    for entry in ENTRIES:
        rule = entry["module"]
        if rule is None:
            continue
        assert isinstance(rule, dict)
        pitch = floats(rule["pitch"])
        room = ROOMS[text(entry, "name")]
        lo, hi = (floats(b) for b in dicts_or_lists(room["bounds"]))
        assert lo[0] == pytest.approx(-pitch[0] / 2, abs=2e-4) and hi[0] == pytest.approx(pitch[0] / 2, abs=2e-4)
        assert lo[2] == pytest.approx(-pitch[1] / 2, abs=2e-4) and hi[2] == pytest.approx(pitch[1] / 2, abs=2e-4)
        for join in rule.get("joins", []):
            assert join in ("-x", "+x", "-z", "+z")
            axis = 0 if join[1] == "x" else 2
            plane = (pitch[0] if axis == 0 else pitch[1]) / 2 * (1 if join[0] == "+" else -1)
            found = profile(room, axis, plane, 2 if axis == 0 else 0)
            name = text(rule, "profile")
            assert found, f"{entry['name']} has no section on {join}"
            assert profiles.setdefault(name, found) == found, f"{entry['name']} {join} differs from profile {name}"


def test_selection_fills_every_simulator_box_and_is_deterministic() -> None:
    for w, d, h in SIM_BOXES:
        box = (0., 0., w, d, h)
        first = choose(MANIFEST, None, box, 7)
        assert first.name is not None, box
        assert first == choose(MANIFEST, None, box, 7)
        entry = BY_NAME[first.name]
        assert field(entry, "collision")["flat_sim_safe"] is True
        assert first.stretch <= math.log(num(MANIFEST, "max_stretch")) + 1e-9
    for tag in ("crate", "tote_stack", "locker"):
        for w, d, h in SIM_BOXES:
            pick = choose(MANIFEST, tag, (0., 0., w, d, h), 11)
            assert pick.name is not None and pick.stretch <= math.log(num(MANIFEST, "max_stretch")) + 1e-9, (tag, w, d, h)
            assert BY_NAME[pick.name]["tag"] == tag
    picked = {choose(MANIFEST, "crate", (x * 1.1, 0., 1.06, 1.06, .94), 3).name for x in range(-4, 5)}
    assert len(picked) >= 2
    assert choose(MANIFEST, "crate", (0., 0., 9., .2, .1), 1).name is None


NODE_SELECT = """
import {readFileSync} from "node:fs";
import {choose} from "%s";
const input = JSON.parse(readFileSync(0, "utf8"));
const out = input.cases.map(([tag, box, seed, flat]) => {
  const c = choose(input.manifest, tag, box, seed, flat);
  return [c.name, c.turn, c.count, c.scale.map(v => Math.round(v * 1e6)),
          c.placements.map(p => [p.name, Math.round(p.x * 1e6), Math.round(p.z * 1e6), p.turn])];
});
process.stdout.write(JSON.stringify(out));
"""


def test_browser_and_python_selection_agree() -> None:
    node = shutil.which("node") or shutil.which("node", path="/opt/homebrew/bin")
    if node is None:
        pytest.skip("node is not installed")
        return
    boxes = [(0., 0., w, d, h) for w, d, h in SIM_BOXES] + [
        (1.1, -2.2, 1.06, 1.06, 1.18), (2., 3., 12., 1.1, 4.5), (0., 0., 9., .2, .1), (0., 0., .6, 2.4, 1.),
        (4.4, -1.1, 8., .25, 4.), (-7.7, 3.3, 2.2, 1.3, .9)]
    tags = [None, "crate", "tote_stack", "locker", "wall", "rack", "fence", "pallet", "bench"]
    cases = [(tag, box, seed, flat) for box in boxes for tag in tags for seed in (0, 7, 2147483647)
             for flat in (True, False)]
    script = NODE_SELECT % (ROOT / "scripts" / "model_select.js").as_uri()
    run = subprocess.run([node, "--input-type=module", "-e", script], input=json.dumps(
        {"manifest": MANIFEST, "cases": cases}), capture_output=True, text=True, timeout=120, check=True)
    browser = json.loads(run.stdout)
    for case, theirs in zip(cases, browser):
        c = choose(MANIFEST, case[0], case[1], case[2], case[3])
        mine = [c.name, c.turn, c.count, [round(v * 1e6) for v in c.scale],
                [[p.name, round(p.x * 1e6), round(p.z * 1e6), p.turn] for p in c.placements]]
        assert mine == theirs, case
    assert len(browser) == len(cases)


def test_gallery_whitelists_manifest_files_and_refuses_foreign_hosts() -> None:
    three = (ROOT / "data" / "robots-10" / "three.module.min.js").read_bytes()
    table = model_gallery.live(three)
    server = model_gallery.serve(table, 0)
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    port = server.server_port
    try:
        def get(path: str, host: str = f"127.0.0.1:{port}") -> tuple[int, dict[str, str], bytes]:
            conn = HTTPConnection("127.0.0.1", port, timeout=10)
            conn.request("GET", path, headers={"Host": host})
            r = conn.getresponse()
            body = r.read()
            conn.close()
            return r.status, {k.lower(): v for k, v in r.getheaders()}, body

        before = text(load(MODELS / "manifest.json"), "library_sha256")
        status, _, body = get("/models/manifest.json")
        served = json.loads(body)
        assert isinstance(served, dict) and status == 200
        assert text(served, "library_sha256") in (before, text(load(MODELS / "manifest.json"), "library_sha256"))
        entry = dicts(served["models"])[0]
        name = text(entry, "name")
        status, headers, body = get(f"/models/hero/{name}.json.gz")
        assert status == 200 and headers["content-encoding"] == "gzip"
        assert hashlib.sha256(body).hexdigest() == text(field(entry, "hero"), "sha256")
        assert get(f"/models/far/{name}.json")[0] == 200
        assert get("/model_select.js")[0] == 200 and get("/model_loader.js")[0] == 200
        assert get("/models/../manifest.json")[0] == 404
        assert get("/assets/models/manifest.json")[0] == 404
        assert get("/models/manifest.json", "localhost")[0] == 403
        assert get("/layout.json?scenario=cargo&seed=7")[0] == 200
        assert get("/layout.json?scenario=nope&seed=7")[0] == 400
    finally:
        server.shutdown()
        server.server_close()


STAIR = "chicago_l_stair_head"
RISER_MAX = .178
RISER_MIN = .102
GOING_MIN = .279
STEP_SPREAD = .0095
HEADROOM_M = 2.03
CELL_M = .5
UP = (0., 1., 0.)
DOWN = (0., -1., 0.)
BODY_HEIGHTS = (.3, 1., 1.8)
Point = Tuple[float, float, float]
Cell = Tuple[int, int, int]
Triangle = Tuple[Point, ...]


def stair_source(key: str) -> str:
    return text(field(BY_NAME[STAIR], "source"), key)


def numbers(value: str) -> list[float]:
    return [float(v) for v in value.split(",")]


def as_point(value: str) -> Point:
    x, y, z = numbers(value)
    return x, y, z


def walk_line() -> list[Point]:
    value = field(BY_NAME[STAIR], "source")["walk_line"]
    assert isinstance(value, list)
    return [as_point(str(v)) for v in value]


def flights() -> list[tuple[Point, Point]]:
    line = walk_line()
    return [(a, b) for a, b in zip(line, line[1:]) if b[1] > a[1]]


def stair_tier(detail: str) -> Json:
    return ROOMS[STAIR] if detail == "room" else tier(BY_NAME[STAIR], detail)


def span_of(points: tuple[Point, ...]) -> tuple[Point, Point]:
    lo = (min(p[0] for p in points), min(p[1] for p in points), min(p[2] for p in points))
    hi = (max(p[0] for p in points), max(p[1] for p in points), max(p[2] for p in points))
    return lo, hi


def cells_between(lo: Point, hi: Point) -> Iterator[Cell]:
    xs, ys, zs = (range(math.floor(a / CELL_M), math.floor(b / CELL_M) + 1) for a, b in zip(lo, hi))
    for i in xs:
        for j in ys:
            for k in zs:
                yield i, j, k


@lru_cache(maxsize=None)
def stair_grid(detail: str) -> dict[Cell, list[Triangle]]:
    grid: dict[Cell, list[Triangle]] = {}
    for tri in triangles(stair_tier(detail)):
        for cell in cells_between(*span_of(tri)):
            grid.setdefault(cell, []).append(tri)
    return grid


def minus(a: Point, b: Point) -> Point:
    return a[0] - b[0], a[1] - b[1], a[2] - b[2]


def cross(a: Point, b: Point) -> Point:
    return a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]


def dot(a: Point, b: Point) -> float:
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def ray_hit(origin: Point, direction: Point, tri: Triangle) -> float:
    a, b, c = tri
    e1, e2 = minus(b, a), minus(c, a)
    p = cross(direction, e2)
    det = dot(e1, p)
    if abs(det) < 1e-12:
        return math.inf
    s = minus(origin, a)
    q = cross(s, e1)
    u, v = dot(s, p) / det, dot(direction, q) / det
    if u < -1e-9 or v < -1e-9 or u + v > 1 + 1e-9:
        return math.inf
    t = dot(e2, q) / det
    return t if t > 1e-9 else math.inf


def cast(detail: str, origin: Point, direction: Point, reach: float) -> float:
    end = (origin[0] + direction[0] * reach, origin[1] + direction[1] * reach, origin[2] + direction[2] * reach)
    grid = stair_grid(detail)
    found = {id(tri): tri for cell in cells_between(*span_of((origin, end))) for tri in grid.get(cell, [])}
    return min((t for t in (ray_hit(origin, direction, tri) for tri in found.values()) if t <= reach), default=math.inf)


def floor_under(detail: str, x: float, z: float, top: float) -> float:
    drop = cast(detail, (x, top, z), DOWN, top)
    return top - drop if drop < math.inf else 0.


def headroom(detail: str, x: float, z: float, floor: float) -> float:
    return cast(detail, (x, floor + .01, z), UP, HEADROOM_M + 1.) + .01


def along(a: Point, b: Point, s: float) -> Point:
    f = s / math.hypot(b[0] - a[0], b[2] - a[2])
    return a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f


def samples(a: Point, b: Point, step: float) -> list[Point]:
    run = math.hypot(b[0] - a[0], b[2] - a[2])
    count = max(1, int(run / step))
    return [along(a, b, run * k / count) for k in range(count + 1)]


def tread_floor(detail: str, a: Point, b: Point, s: float) -> float:
    x, y, z = along(a, b, s)
    return floor_under(detail, x, z, y + .5)


def middle(values: list[float]) -> float:
    ordered = sorted(values)
    return ordered[len(ordered) // 2]


def edge_between(detail: str, a: Point, b: Point, lo: float, hi: float, level: float) -> float:
    for _ in range(16):
        mid = (lo + hi) / 2
        if abs(tread_floor(detail, a, b, mid) - level) < .006:
            lo = mid
        else:
            hi = mid
    return (lo + hi) / 2


def tread_levels(detail: str, a: Point, b: Point) -> tuple[list[float], list[float]]:
    step = .02
    marks = [k * step for k in range(int((math.hypot(b[0] - a[0], b[2] - a[2]) + .2) / step) + 1)]
    groups: list[list[float]] = []
    edges: list[float] = []
    last = 0.
    for s in marks:
        floor = tread_floor(detail, a, b, s)
        if floor < along(a, b, s)[1] - .3:
            continue
        if groups and abs(floor - middle(groups[-1])) < .006:
            groups[-1].append(floor)
            last = s
            continue
        if groups:
            edges.append(edge_between(detail, a, b, last, s, middle(groups[-1])))
        groups.append([floor])
        last = s
    return [middle(g) for g in groups], edges


@pytest.mark.parametrize("detail", ["room", "hero"])
def test_stair_treads_keep_to_riser_and_going_limits(detail: str) -> None:
    risers: list[float] = []
    for a, b in flights():
        levels, edges = tread_levels(detail, a, b)
        rises = [levels[0] - a[1]] + [q - p for p, q in zip(levels, levels[1:])]
        goings = [q - p for p, q in zip(edges, edges[1:])]
        assert levels[-1] == pytest.approx(b[1], abs=.006), (a, b)
        assert all(RISER_MIN <= r <= RISER_MAX for r in rises), (a, b, rises)
        assert max(rises) - min(rises) <= STEP_SPREAD, (a, b, rises)
        assert all(g >= GOING_MIN for g in goings) and max(goings) - min(goings) <= STEP_SPREAD, (a, b, goings)
        assert float(stair_source("going")) == pytest.approx(sum(goings) / len(goings), abs=.001)
        risers += rises
    assert len(risers) == int(stair_source("risers"))
    assert float(stair_source("rise")) == pytest.approx(sum(risers) / len(risers), abs=.001)
    assert sum(risers) == pytest.approx(float(stair_source("platform")), abs=.01)


def side_clearance(detail: str, point: Point, floor: float) -> float:
    x, _, z = point
    return min(cast(detail, (x, floor + h, z), (0., 0., side), 1.) for h in BODY_HEIGHTS for side in (-1., 1.))


@pytest.mark.parametrize("detail", ["room", "hero"])
def test_stair_walk_line_climbs_flight_by_flight_in_clear_lanes(detail: str) -> None:
    line = walk_line()
    assert all(b[1] >= a[1] for a, b in zip(line, line[1:]))
    assert line[-1][1] == pytest.approx(float(stair_source("platform")))
    climbs = flights()
    assert len(climbs) == int(stair_source("flights"))
    assert all(a[2] == b[2] and a[0] != b[0] for a, b in climbs)
    headings = [math.copysign(1., b[0] - a[0]) for a, b in climbs]
    assert all(p == -q for p, q in zip(headings, headings[1:]))
    half = float(stair_source("clear_width")) / 2
    for a, b in climbs:
        for point in samples(a, b, .25):
            floor = floor_under(detail, point[0], point[2], point[1] + .5)
            assert side_clearance(detail, point, floor) >= half - .005, (point, floor)


@pytest.mark.parametrize("detail", ["room", "hero"])
def test_stair_headroom_over_the_walk_line(detail: str) -> None:
    line = walk_line()
    low = []
    for a, b in zip(line, line[1:]):
        for x, y, z in samples(a, b, .1):
            floor = floor_under(detail, x, z, y + .5)
            assert abs(floor - y) <= RISER_MAX + .01, (x, y, z, floor)
            room = headroom(detail, x, z, floor)
            if room < HEADROOM_M:
                low.append((x, y, z, round(room, 3)))
    assert not low, low[:6]


def house_box() -> tuple[Point, Point]:
    v = numbers(stair_source("house"))
    return span_of(((v[0], v[1], v[2]), (v[3], v[4], v[5])))


@pytest.mark.parametrize("detail", ["room", "hero"])
def test_stair_hide_point_is_inside_the_station_house(detail: str) -> None:
    x, y, z = hide = as_point(stair_source("hide"))
    lo, hi = house_box()
    assert lo[0] < x < hi[0] and lo[2] < z < hi[2] and y == pytest.approx(lo[1])
    assert floor_under(detail, x, z, y + .5) == pytest.approx(y, abs=.006)
    eye = (x, y + 1., z)
    assert cast(detail, eye, UP, 3.) < 3., hide
    for direction, wall in (((0., 0., 1.), hi[2] - z), ((0., 0., -1.), z - lo[2]), ((1., 0., 0.), hi[0] - x)):
        assert cast(detail, eye, direction, wall + .01) <= wall + .01, (hide, direction)
    assert cast(detail, eye, (-1., 0., 0.), x - lo[0] + .3) == math.inf, hide


@pytest.mark.parametrize("detail", ["room", "far", "hero"])
def test_stair_footprint_holds_every_vertex_at_ground_level(detail: str) -> None:
    x0, z0, x1, z1 = numbers(stair_source("footprint"))
    p = floats(stair_tier(detail)["position"])
    ground = [(p[i], p[i + 2]) for i in range(0, len(p), 3) if p[i + 1] <= 1e-3]
    assert ground
    assert all(x0 - 1e-3 <= x <= x1 + 1e-3 and z0 - 1e-3 <= z <= z1 + 1e-3 for x, z in ground)
    if detail == "far":
        return
    xs, zs = [x for x, _ in ground], [z for _, z in ground]
    assert (min(xs), min(zs), max(xs), max(zs)) == pytest.approx((x0, z0, x1, z1), abs=.02)


def marks_between(lo: float, hi: float, step: float) -> list[float]:
    count = max(1, int((hi - lo) / step))
    return [lo + (hi - lo) * k / count for k in range(count + 1)]


def closed_side_rays(x0: float, z0: float, x1: float, z1: float, o0: float, o1: float) -> Iterator[tuple[Point, Point]]:
    rail = .075
    for x in marks_between(x0 + .02, x1 - .02, .25):
        yield (x, rail, z0 - .5), (0., 0., 1.)
        yield (x, rail, z1 + .5), (0., 0., -1.)
    for z in marks_between(z0 + .02, z1 - .02, .25):
        yield (x1 + .5, rail, z), (-1., 0., 0.)
        if not o0 <= z <= o1:
            yield (x0 - .5, rail, z), (1., 0., 0.)


@pytest.mark.parametrize("detail", ["room", "hero"])
def test_stair_entry_lies_in_the_open_end_and_the_other_sides_are_closed(detail: str) -> None:
    assert stair_source("open_side") == "-x"
    x0, z0, x1, z1 = numbers(stair_source("footprint"))
    o0, o1 = sorted(numbers(stair_source("opening")))
    ex, ey, ez = as_point(stair_source("entry"))
    foot = walk_line()[1]
    assert ey == 0. and abs(ex - x0) <= .3 and z0 < o0 + .25 <= ez <= o1 - .25 < z1
    for z in marks_between(o0 + .02, o1 - .02, .1):
        for h in (.02, .075, .5, 1., 1.5, HEADROOM_M - .03):
            assert cast(detail, (x0 - 1., h, z), (1., 0., 0.), foot[0] - .1 - (x0 - 1.)) == math.inf, (z, h)
    for origin, direction in closed_side_rays(x0, z0, x1, z1, o0, o1):
        assert cast(detail, origin, direction, .85) <= .85, (origin, direction)


PLATFORM = sorted(("chicago_l_platform_rail", "chicago_l_platform_rail_short", "chicago_l_platform_rail_end",
                   "chicago_l_platform_rail_gap", "chicago_l_platform_edge", "chicago_l_platform_canopy",
                   "chicago_l_platform_canopy_start", "chicago_l_platform_canopy_end", "chicago_l_platform_lamp",
                   "chicago_l_platform_bench", "chicago_l_platform_windbreak", "chicago_l_platform_sign",
                   "chicago_l_platform_heater", "chicago_l_stair_post", "chicago_l_stair_newel",
                   "chicago_l_stair_portal", "chicago_l_platform_deck", "chicago_l_platform_stool"))
DETAILS = ("room", "far", "hero")
PORTAL = "chicago_l_stair_portal"
UNDER_THE_DECK = ("chicago_l_platform_deck", "chicago_l_platform_stool")
RAIL_END = "chicago_l_platform_rail_end"
RAIL_GAP = "chicago_l_platform_rail_gap"
EDGE_MODULE = "chicago_l_platform_edge"
SIGN = "chicago_l_platform_sign"
BAYS = ("chicago_l_platform_canopy", "chicago_l_platform_canopy_start", "chicago_l_platform_canopy_end")
LIT_PIECES = sorted(BAYS + ("chicago_l_platform_lamp", SIGN, "chicago_l_platform_heater", PORTAL))
POST_SLACK = .045
BAR_SLACK = .075
SHEET_STAIR = (.183, .28)
EDGE_EPS = 1e-3
ABOVE_PLATES = .02


def piece_tier(name: str, detail: str) -> Json:
    return ROOMS[name] if detail == "room" else tier(BY_NAME[name], detail)


def piece_source(name: str) -> Json:
    return field(BY_NAME[name], "source")


def first_number(name: str, key: str) -> float:
    return float(text(piece_source(name), key).split()[0])


def vertices(data: Json) -> list[Point]:
    p = floats(data["position"])
    return [(p[i], p[i + 1], p[i + 2]) for i in range(0, len(p), 3)]


def extent(data: Json) -> tuple[Point, Point]:
    return span_of(tuple(vertices(data)))


def band_extent(data: Json, low: float, high: float) -> tuple[Point, Point]:
    return span_of(tuple(p for tri in triangles(data)
                         if min(q[1] for q in tri) < high and max(q[1] for q in tri) > low for p in tri))


def three_scales(name: str) -> list[Point]:
    scale = field(BY_NAME[name], "scale")
    w, d, h = floats(scale["w"]), floats(scale["d"]), floats(scale["h"])
    return [(w[k], h[k], d[k]) for k in (0, 1)]


def strings(value: object) -> list[str]:
    assert isinstance(value, list)
    return [str(v) for v in value]


def site_box(value: str) -> tuple[Point, Point]:
    v = numbers(value)
    return span_of(((v[0], v[1], v[2]), (v[3], v[4], v[5])))


def lamp_triangles(data: Json) -> list[Triangle]:
    p = floats(data["position"])
    index = ints(data["index"])
    found: list[Triangle] = []
    for part in dicts(data["parts"]):
        if part["name"] != "lamp":
            continue
        start, count = int(num(part, "start")), int(num(part, "count"))
        for t in range(start, start + count, 3):
            found.append(tuple((p[3 * i], p[3 * i + 1], p[3 * i + 2]) for i in index[t:t + 3]))
    return found


def lit_sites(name: str) -> list[Point]:
    source = piece_source(name)
    found = [as_point(v) for v in strings(source.get("lamps", []))]
    for site in strings(source.get("label_sites", [])):
        a, b = site_box(site)
        found.append(((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2))
    return found


def holds(box: tuple[Point, Point], point: Point, reach: float) -> bool:
    lo, hi = box
    return all(lo[k] - reach <= point[k] <= hi[k] + reach for k in range(3))


def section(data: Json, plane: float) -> set[tuple[float, float]]:
    return profile(data, 0, plane, 2)


def tread_under(x: float, riser: float, going: float) -> float:
    return 0. if x < 0 else (math.floor(x / going) + 1) * riser


def test_l_platform_pieces_are_dressing_with_no_collision() -> None:
    for name in PLATFORM:
        entry = BY_NAME[name]
        assert (entry["family"], entry["category"], entry["theme"]) == ("l_platform", "dressing", "chicago"), name
        assert field(entry, "collision")["boxes"] == [], name


@pytest.mark.parametrize("name", PLATFORM)
def test_l_platform_pieces_keep_to_the_deck_side_of_their_edge_through_the_stretch(name: str) -> None:
    for sx, sy, sz in three_scales(name):
        assert all(1 / num(MANIFEST, "max_stretch") - 1e-9 <= s <= num(MANIFEST, "max_stretch") + 1e-9
                   for s in (sx, sy, sz))
        for detail in DETAILS:
            points = vertices(piece_tier(name, detail))
            if name != PORTAL:
                assert max(z * sz for _, _, z in points) <= EDGE_EPS, (detail, sz)
            if name not in UNDER_THE_DECK:
                assert min(y * sy for _, y, _ in points) >= -EDGE_EPS, (detail, sy)


@pytest.mark.parametrize("name", PLATFORM)
def test_l_platform_lights_are_named_lamp(name: str) -> None:
    for detail in DETAILS:
        for part in dicts(piece_tier(name, detail)["parts"]):
            assert (part["emissive"] is not None) == (part["name"] == "lamp"), (detail, part["name"])


@pytest.mark.parametrize("name", ["chicago_l_platform_rail", "chicago_l_platform_rail_short"])
def test_l_platform_rail_post_and_bars_close_inside_a_newel(name: str) -> None:
    half = first_number(name, "pitch") / 2
    top = first_number(name, "top")
    for detail in DETAILS:
        lo, hi = band_extent(piece_tier(name, detail), ABOVE_PLATES, math.inf)
        body_lo, body_hi = band_extent(piece_tier(RAIL_END, detail), ABOVE_PLATES, top)
        body = min(body_hi[0], -body_lo[0])
        post = -half - lo[0]
        assert hi[0] == pytest.approx(half, abs=1e-4) and 0 < post < .05, detail
        assert post + POST_SLACK <= body + 1e-4 and BAR_SLACK <= body + 1e-4, detail
        assert body_lo[2] <= lo[2] and hi[1] == pytest.approx(top, abs=1e-4), detail
        assert top < extent(piece_tier(RAIL_END, detail))[1][1], detail


def test_l_platform_rail_gap_leaves_its_clear_width() -> None:
    clear = first_number(RAIL_GAP, "clear_width")
    for detail in DETAILS:
        nearest = min(abs(x) for x, y, _ in vertices(piece_tier(RAIL_GAP, detail)) if y > ABOVE_PLATES)
        assert nearest == pytest.approx(clear / 2, abs=1e-4), detail


@pytest.mark.parametrize("detail", DETAILS)
def test_l_platform_canopy_bays_join_on_the_same_section(detail: str) -> None:
    half = first_number(BAYS[0], "pitch") / 2
    post_x, _, _ = as_point(text(piece_source(BAYS[0]), "post"))
    depth = first_number(BAYS[0], "depth")
    assert post_x == pytest.approx(-half)
    for left in BAYS[:2]:
        for right in (BAYS[0], BAYS[2]):
            ends = section(piece_tier(left, detail), half)
            starts = section(piece_tier(right, detail), -half)
            assert len(ends) >= 6 and ends <= starts, (left, right)
            ridge = max(y for _, y in ends)
            assert ridge == pytest.approx(first_number(left, "ridge"), abs=1e-3)
            extra = [(lateral, y) for lateral, y in starts - ends if y >= ridge or not 0 <= lateral <= depth]
            assert not extra, (left, right, extra[:4])


@pytest.mark.parametrize("name", ["chicago_l_stair_post", "chicago_l_stair_newel"])
def test_l_stair_posts_stand_on_their_foot(name: str) -> None:
    top = first_number(name, "top")
    for detail in DETAILS:
        lo, hi = extent(piece_tier(name, detail))
        assert lo[1] == pytest.approx(0., abs=1e-4) and hi[2] == pytest.approx(0., abs=1e-4), detail
        assert lo[0] == pytest.approx(-hi[0], abs=1e-4) and hi[1] == pytest.approx(top, abs=1e-4), detail


@pytest.mark.parametrize("detail", ["room", "hero"])
def test_l_stair_portal_keeps_headroom_over_a_steep_stair(detail: str) -> None:
    data = piece_tier(PORTAL, detail)
    tris = list(triangles(data))
    lo, hi = extent(data)
    clear = first_number(PORTAL, "clear_width")
    rooms = []
    for x in marks_between(lo[0] + .01, hi[0] - .01, .05):
        floor = tread_under(x, *SHEET_STAIR)
        for z in marks_between(-clear / 2 + .05, clear / 2 - .05, .25):
            hit = min((ray_hit((x, floor + .01, z), UP, tri) for tri in tris), default=math.inf)
            rooms.append(hit + .01)
    assert min(rooms) >= HEADROOM_M
    assert min(rooms) == pytest.approx(first_number(PORTAL, "headroom"), abs=.01)


@pytest.mark.parametrize("name", [SIGN, PORTAL])
def test_l_platform_label_sites_cover_the_lit_sign_faces(name: str) -> None:
    data = ROOMS[name]
    bounds = extent(data)
    lit = [p for tri in lamp_triangles(data) for p in tri]
    sites = strings(piece_source(name)["label_sites"])
    assert sites
    for site in sites:
        a, b = site_box(site)
        assert holds(bounds, a, 1e-3) and holds(bounds, b, 1e-3), site
        flat = [k for k in range(3) if b[k] - a[k] < 1e-6]
        assert len(flat) == 1, site
        face = [p for p in lit if abs(p[flat[0]] - a[flat[0]]) < 1e-3]
        assert face, site
        assert all(holds((a, b), p, 1e-3) for p in face), site


@pytest.mark.parametrize("name", LIT_PIECES)
def test_l_platform_far_tiers_keep_every_lamp_and_sign_face_lit(name: str) -> None:
    sites = lit_sites(name)
    assert sites
    for detail in DETAILS:
        boxes = [span_of(tri) for tri in lamp_triangles(piece_tier(name, detail))]
        dark = [site for site in sites if not any(holds(box, site, .02) for box in boxes)]
        assert not dark, (detail, dark)


def test_l_platform_edge_module_matches_the_strip_the_page_draws() -> None:
    source = piece_source(EDGE_MODULE)
    width, top = float(text(source, "strip_width")), float(text(source, "strip_top"))
    for detail in DETAILS:
        lo, hi = extent(piece_tier(EDGE_MODULE, detail))
        assert lo[2] == pytest.approx(-width, abs=1e-4) and hi[2] == pytest.approx(0., abs=1e-4), detail
        assert lo[1] == pytest.approx(0., abs=1e-4), detail
        if detail == "hero":
            assert hi[1] > top + .004
            continue
        assert hi[1] == pytest.approx(top, abs=1e-4), detail
