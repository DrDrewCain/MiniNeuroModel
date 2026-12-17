from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

import numpy as np

from .readouts import STUCK, anchor_rows, runs
from .trips import Matrix

TO_PICKUP, AT_PICKUP, TO_DROP, AT_DROP = 1, 2, 3, 4
Run = tuple[int, int, int]


@dataclass(frozen=True)
class Moments:
    machine: np.ndarray
    second: np.ndarray
    trip: np.ndarray
    delivered: np.ndarray
    deliveries: int


def stretch(listed: list[Run], index: int, stages: tuple[int, ...]) -> tuple[list[Run], int]:
    found: list[Run] = []
    while index >= 0 and listed[index][0] in stages:
        found.append(listed[index])
        index -= 1
    return found, index


def trip_runs(listed: list[Run], at_drop: int) -> list[Run]:
    drop, index = stretch(listed, at_drop - 1, (TO_DROP, STUCK))
    if not any(stage == TO_DROP for stage, _, _ in drop):
        return []
    pickup: list[Run] = []
    if index >= 0 and listed[index][0] == AT_PICKUP:
        pickup, _ = stretch(listed, index - 1, (TO_PICKUP, STUCK))
    return [run for run in drop + pickup if run[0] in (TO_PICKUP, TO_DROP)]


def delivered_trips(stage: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    listed = runs(stage)
    trip = np.full(len(stage), -1, dtype=np.int64)
    delivered = np.full(len(stage), -1, dtype=np.int64)
    count = 0
    for index, (value, start, _) in enumerate(listed):
        members = trip_runs(listed, index) if value == AT_DROP else []
        for _, a, b in members:
            trip[a:b], delivered[a:b] = count, start
        count += 1 if members else 0
    return trip, delivered


def sequence_moments(rows: Matrix, fields: Sequence[str], every: int, machine: int) -> Moments:
    anchors = anchor_rows(rows, fields, every)
    trip, delivered_row = delivered_trips(rows[:, fields.index("stage")])
    t = rows[:, fields.index("t")].astype(np.float64)
    delivered = np.where(delivered_row >= 0, t[np.maximum(delivered_row, 0)], np.nan)
    return Moments(machine=np.full(len(anchors), machine, dtype=np.int64), second=t[anchors], trip=trip[anchors], delivered=delivered[anchors],
                   deliveries=int(trip.max() + 1) if len(trip) else 0)


def labelled_moments(seeds: np.ndarray, seconds: np.ndarray, machines: np.ndarray, start: int, count: int, last: int) -> np.ndarray:
    order = np.lexsort((machines, seconds, seeds))
    inside = order[(seeds[order] >= start) & (seeds[order] <= last)]
    out: np.ndarray = inside[:count]
    return out


def labelled_deliveries(seeds: np.ndarray, machines: np.ndarray, trips: np.ndarray, delivered: np.ndarray, start: int, count: int, last: int) -> np.ndarray:
    keep = np.where((trips >= 0) & (seeds >= start) & (seeds <= last))[0]
    keys = np.stack([seeds[keep], machines[keep], trips[keep]], axis=1)
    unique, first = np.unique(keys, axis=0, return_index=True)
    order = np.lexsort((unique[:, 1], delivered[keep][first], unique[:, 0]))
    chosen = unique[order[:count]]
    member = (keys[:, None, :] == chosen[None, :, :]).all(axis=2).any(axis=1)
    out: np.ndarray = np.sort(keep[member])
    return out


def evaluation_rows(seeds: np.ndarray, seconds: np.ndarray, machines: np.ndarray, first: int, last: int, wanted: int) -> np.ndarray:
    order = np.lexsort((machines, seconds, seeds))
    inside = order[(seeds[order] >= first) & (seeds[order] <= last)]
    step = max(1, -(-len(inside) // max(wanted, 1)))
    out: np.ndarray = inside[::step]
    return out


def thinned_trips(rows: np.ndarray, keys: np.ndarray, seconds: np.ndarray, every: int) -> np.ndarray:
    order = np.lexsort((seconds, keys[:, 2], keys[:, 1], keys[:, 0]))
    ordered = keys[order]
    starts = np.concatenate([[True], np.any(ordered[1:] != ordered[:-1], axis=1)])
    first = np.maximum.accumulate(np.where(starts, np.arange(len(order)), 0))
    kept = order[(np.arange(len(order)) - first) % every == 0]
    out: np.ndarray = np.sort(rows[kept])
    return out
