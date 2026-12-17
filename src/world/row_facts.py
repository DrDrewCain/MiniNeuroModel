from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass

import numpy as np

from .motion import NEIGHBOUR_KINDS, STAGES, input_columns
from .row_text import FACTS, Body, frame_text

SLOTS = 8
BODY_VALUES = ("f", "s", "vf", "vs")
SHORT_NUMBERS = ("speed", "pace", "crossing_m", "crossing_open", "free_0", "people_near", "cars_near")


@dataclass(frozen=True)
class Layout:
    names: tuple[str, ...]

    @property
    def plain(self) -> int:
        return len(self.names)

    @property
    def width(self) -> int:
        return self.plain + STAGES + SLOTS * NEIGHBOUR_KINDS

    def value(self, now: np.ndarray, name: str) -> float:
        return float(now[self.names.index(name)])

    def kind_columns(self, slot: int) -> slice:
        start = self.plain + STAGES + slot * NEIGHBOUR_KINDS
        return slice(start, start + NEIGHBOUR_KINDS)


def layout_of(fields: Sequence[str], privileged: Sequence[str]) -> Layout:
    return Layout(names=tuple(fields[k] for k in input_columns(fields, privileged)))


def stage_of(now: np.ndarray, layout: Layout) -> int:
    return int(np.argmax(now[layout.plain: layout.plain + STAGES]))


def kind_of(now: np.ndarray, layout: Layout, slot: int) -> int:
    kinds = now[layout.kind_columns(slot)]
    return int(np.argmax(kinds)) + 1 if kinds.max() > 0.5 else 0


def bodies_of(now: np.ndarray, layout: Layout) -> list[Body]:
    found = []
    for j in range(SLOTS):
        kind = kind_of(now, layout, j)
        if kind:
            found.append(Body(kind, *(layout.value(now, f"n{j}_{v}") for v in BODY_VALUES)))
    return found


def short_facts(now: np.ndarray, layout: Layout) -> dict[str, float]:
    found = {name: layout.value(now, name) for name in FACTS if name in layout.names}
    return found | {"stage": float(stage_of(now, layout)), "n0_kind": float(kind_of(now, layout, 0))}


def short_raw(now: np.ndarray, layout: Layout) -> np.ndarray:
    stage = np.eye(STAGES)[stage_of(now, layout)]
    numbers = np.array([layout.value(now, name) for name in SHORT_NUMBERS])
    kind = now[layout.kind_columns(0)].astype(np.float64)
    out: np.ndarray = np.concatenate([stage, numbers, kind, [layout.value(now, "n0_f"), layout.value(now, "n0_s")]])
    return out


def earlier_of(window: np.ndarray, layout: Layout) -> list[tuple[float, float]]:
    return [(layout.value(window[k], "speed"), layout.value(window[k], "pace")) for k in range(len(window) - 1)]


def long_text_fitted(window: np.ndarray, layout: Layout, count: Callable[[str], int], limit: int) -> tuple[str, int]:
    now = window[-1]
    values = {name: layout.value(now, name) for name in layout.names}
    bodies = bodies_of(now, layout)
    kept = len(bodies)
    text = frame_text(stage_of(now, layout), values, earlier_of(window, layout), bodies)
    while count(text) > limit and kept > 0:
        kept -= 1
        text = frame_text(stage_of(now, layout), values, earlier_of(window, layout), bodies[:kept])
    return text, kept


def long_raw(window: np.ndarray, layout: Layout, kept: int) -> np.ndarray:
    now = window[-1].astype(np.float64).copy()
    for j in range(kept, SLOTS):
        now[layout.kind_columns(j)] = 0.0
        for v in BODY_VALUES:
            now[layout.names.index(f"n{j}_{v}")] = 0.0
    out: np.ndarray = np.concatenate([now, np.array(earlier_of(window, layout)).reshape(-1)])
    return out
