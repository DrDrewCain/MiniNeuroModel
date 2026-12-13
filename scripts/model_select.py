"""Pure, deterministic choice of a library model for a simulator box. Mirrors scripts/model_select.js."""
from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass

SLACK = .06
QUARTER = ((1., 0.), (0., 1.), (-1., 0.), (0., -1.))
SPACE = frozenset(("obstacle", "structure", "module"))


@dataclass(frozen=True)
class Placement:
    name: str
    x: float
    z: float
    turn: int
    scale: tuple[float, float, float]


@dataclass(frozen=True)
class Choice:
    name: str | None
    family: str
    variant: str
    turn: int
    scale: tuple[float, float, float]
    count: int
    stretch: float
    placements: tuple[Placement, ...]


def fnv(text: str) -> int:
    h = 2166136261
    for byte in text.encode():
        h = ((h ^ byte) * 16777619) & 0xFFFFFFFF
    return h


def milli(value: float) -> int:
    return math.floor(value * 1000 + .5)


def key(tag: str | None, box: Sequence[float], seed: int) -> int:
    parts = "|".join(str(milli(float(v))) for v in box)
    return fnv(f"{int(seed)}|{tag or '*'}|{parts}")


def number(value: object) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError("Expected a number")
    return float(value)


def pair(value: object) -> tuple[float, float]:
    if not isinstance(value, Sequence) or len(value) != 2:
        raise ValueError("Expected a pair")
    return number(value[0]), number(value[1])


def within(value: float, bounds: tuple[float, float]) -> bool:
    return bounds[0] - 1e-6 <= value <= bounds[1] + 1e-6


def text(entry: Mapping[str, object], field: str, default: str = "") -> str:
    value = entry.get(field)
    return value if isinstance(value, str) else default


def eligible(entry: Mapping[str, object], tag: str | None, flat: bool) -> bool:
    if entry.get("category") not in SPACE:
        return False
    if tag is not None and entry.get("tag") != tag:
        return False
    collision = entry.get("collision")
    return not flat or (isinstance(collision, Mapping) and collision.get("flat_sim_safe") is True)


def fit(entry: Mapping[str, object], along: float, across: float,
        height: float) -> tuple[float, int, tuple[float, float, float]] | None:
    box = entry.get("box")
    scale = entry.get("scale")
    if not isinstance(box, Sequence) or len(box) != 3 or not isinstance(scale, Mapping):
        return None
    nw, nd, nh = (number(v) for v in box)
    sw, sd, sh = pair(scale.get("w")), pair(scale.get("d")), pair(scale.get("h"))
    repeat = entry.get("repeat")
    count = 1
    if isinstance(repeat, Mapping) and repeat.get("axis") == "w":
        pitch = number(repeat.get("pitch"))
        count = max(1, math.floor(along / pitch + .5))
        nw = pitch
    factors = (along / (nw * count), across / nd, height / nh)
    if not (within(factors[0], sw) and within(factors[1], sd) and within(factors[2], sh)):
        return None
    return max(abs(math.log(f)) for f in factors), count, factors


def place(entry: Mapping[str, object], box: Sequence[float], turn: int, count: int, sx: float, sy: float,
          sz: float) -> tuple[Placement, ...]:
    x, z, w, d, _ = (float(v) for v in box)
    name = text(entry, "name")
    repeat = entry.get("repeat")
    if count == 1 or not isinstance(repeat, Mapping):
        return (Placement(name, x, z, turn, (sx, sy, sz)),)
    pitch = number(repeat.get("pitch")) * sx
    length = pitch * count
    start, end = repeat.get("start"), repeat.get("end")
    cos, sin = QUARTER[turn % 4]
    out = []
    for i in range(count):
        local = -length / 2 + (i + .5) * pitch
        piece = start if i == 0 and isinstance(start, str) else end if i == count - 1 and isinstance(end, str) else name
        out.append(Placement(piece, x + local * cos, z - local * sin, turn, (sx, sy, sz)))
    return tuple(out)


def choose(manifest: Mapping[str, object], tag: str | None, box: Sequence[float], seed: int,
           flat: bool = True) -> Choice:
    models = manifest.get("models")
    if not isinstance(models, Sequence) or len(box) != 5:
        raise ValueError("Expected a manifest with models and a box (x, z, w, d, h)")
    _, _, w, d, h = (number(v) for v in box)
    found: list[tuple[float, str, Mapping[str, object], list[tuple[int, int, float, float, float]]]] = []
    for entry in models:
        if not isinstance(entry, Mapping) or not eligible(entry, tag, flat):
            continue
        options = []
        best = math.inf
        for turned in (False, True):
            along, across = (d, w) if turned else (w, d)
            result = fit(entry, along, across, h)
            if result is None:
                continue
            stretch, count, (sx, sz, sy) = result
            for turn in ((1, 3) if turned else (0, 2)):
                options.append((turn, count, sx, sz, sy))
            best = min(best, stretch)
        if options:
            found.append((best, text(entry, "name"), entry, options))
    if not found:
        return Choice(None, "plain", "crate", 0, (1., 1., 1.), 1, 0., ())
    least = min(f[0] for f in found)
    pool = sorted((f for f in found if f[0] <= least + SLACK), key=lambda f: f[1])
    k = key(tag, box, seed)
    stretch, _, entry, options = pool[k % len(pool)]
    turn, count, sx, sz, sy = options[(k >> 11) % len(options)]
    return Choice(text(entry, "name"), text(entry, "family"), text(entry, "variant"), turn, (sx, sy, sz), count,
                  stretch, place(entry, box, turn, count, sx, sy, sz))
