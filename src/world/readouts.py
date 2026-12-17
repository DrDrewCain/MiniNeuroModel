from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

import numpy as np

from .motion import MOVING_STAGES, NEIGHBOUR_KINDS, STAGES, frame_inputs, input_columns
from .trips import Matrix

HORIZONS = (1, 2, 3, 5, 8)
CONTEXT = 4
AHEAD = 8
STILL_SPEED = 0.2
CLOSE_M = 1.0
SLOTS = 8
STUCK = 8
ARRIVAL = {1: (2,), 3: (4,), 7: (0, 5)}
KINDS = ("blocked", "stop", "progress", "close")
TARGETS = tuple(f"{kind}_{k}" for k in HORIZONS for kind in KINDS) + ("arrive",)
BINARY = tuple(name for name in TARGETS if name.startswith(("stop", "close")))


def target_index(name: str) -> int:
    return TARGETS.index(name)


def forced_stops(rows: Matrix, fields: Sequence[str]) -> np.ndarray:
    stopped: np.ndarray = (rows[:, fields.index("speed")] < STILL_SPEED) & (rows[:, fields.index("pace")] > 0)
    return stopped


def nearest_body(rows: Matrix, fields: Sequence[str]) -> np.ndarray:
    kinds = rows[:, [fields.index(f"n{j}_kind") for j in range(SLOTS)]]
    f = rows[:, [fields.index(f"n{j}_f") for j in range(SLOTS)]]
    s = rows[:, [fields.index(f"n{j}_s") for j in range(SLOTS)]]
    distance = np.where(kinds > 0, np.hypot(f, s), np.inf)
    out: np.ndarray = distance.min(axis=1)
    return out


def nearest_at_anchor(frames: np.ndarray, fields: Sequence[str], privileged: Sequence[str]) -> np.ndarray:
    columns = input_columns(fields, privileged)
    at = frames[:, CONTEXT - 1].astype(np.float64)
    f = at[:, [columns.index(fields.index(f"n{j}_f")) for j in range(SLOTS)]]
    s = at[:, [columns.index(fields.index(f"n{j}_s")) for j in range(SLOTS)]]
    first = len(columns) + STAGES
    present = np.stack([at[:, first + j * NEIGHBOUR_KINDS: first + (j + 1) * NEIGHBOUR_KINDS].max(axis=1) > 0.5 for j in range(SLOTS)], axis=1)
    out: np.ndarray = np.where(present, np.hypot(f, s), np.inf).min(axis=1)
    return out


def ahead_sum(values: np.ndarray, k: int) -> np.ndarray:
    n = len(values)
    totals = np.full(n, np.nan)
    if n > k:
        running = np.concatenate([[0.0], np.cumsum(values.astype(np.float64))])
        totals[: n - k] = running[k + 1:] - running[1: n - k + 1]
    return totals


def ahead_progress(speed: np.ndarray, k: int) -> np.ndarray:
    pieces = np.concatenate([(speed[:-1] + speed[1:]) / 2, [np.nan]])
    totals = np.full(len(speed), np.nan)
    if len(speed) > k:
        running = np.concatenate([[0.0], np.cumsum(pieces[:-1])])
        totals[: len(speed) - k] = running[k:] - running[: len(speed) - k]
    return totals


def runs(stage: np.ndarray) -> list[tuple[int, int, int]]:
    values = stage.astype(int)
    starts = np.concatenate([[0], np.where(np.diff(values) != 0)[0] + 1])
    ends = np.concatenate([starts[1:], [len(values)]])
    return [(int(values[a]), int(a), int(b)) for a, b in zip(starts, ends, strict=True)]


def arrival_of(listed: list[tuple[int, int, int]], index: int) -> int | None:
    current = listed[index][0]
    for seen, start, _ in listed[index + 1:]:
        if seen in ARRIVAL[current]:
            return start
        if seen not in (current, STUCK):
            return None
    return None


def arrivals(stage: np.ndarray) -> np.ndarray:
    out = np.full(len(stage), np.nan)
    listed = runs(stage)
    for index, (current, start, end) in enumerate(listed):
        if current not in ARRIVAL:
            continue
        reached = arrival_of(listed, index)
        if reached is not None:
            out[start:end] = reached - np.arange(start, end)
    return out


def readout_targets(rows: Matrix, fields: Sequence[str]) -> Matrix:
    forced = forced_stops(rows, fields).astype(np.float64)
    close = (nearest_body(rows, fields) < CLOSE_M).astype(np.float64)
    speed = rows[:, fields.index("speed")]
    columns: list[np.ndarray] = []
    for k in HORIZONS:
        blocked = ahead_sum(forced, k)
        columns.extend([blocked, np.where(np.isnan(blocked), np.nan, (blocked > 0).astype(np.float64)), ahead_progress(speed, k),
                        np.where(np.isnan(blocked), np.nan, (ahead_sum(close, k) > 0).astype(np.float64))])
    columns.append(arrivals(rows[:, fields.index("stage")]))
    out: Matrix = np.stack(columns, axis=1)
    return out


def closest_approach(rows: Matrix, fields: Sequence[str], k: int) -> np.ndarray:
    kinds = rows[:, [fields.index(f"n{j}_kind") for j in range(SLOTS)]]
    f = rows[:, [fields.index(f"n{j}_f") for j in range(SLOTS)]]
    s = rows[:, [fields.index(f"n{j}_s") for j in range(SLOTS)]]
    vf = rows[:, [fields.index(f"n{j}_vf") for j in range(SLOTS)]] - rows[:, [fields.index("speed")]]
    vs = rows[:, [fields.index(f"n{j}_vs") for j in range(SLOTS)]]
    speed2 = vf ** 2 + vs ** 2
    when = np.clip(-(f * vf + s * vs) / np.where(speed2 > 1e-12, speed2, 1.0), 0.0, float(k))
    distance = np.where(kinds > 0, np.hypot(f + vf * when, s + vs * when), np.inf)
    out: np.ndarray = distance.min(axis=1)
    return out


def baseline_columns(rows: Matrix, fields: Sequence[str]) -> Matrix:
    forced = forced_stops(rows, fields).astype(np.float64)
    running = np.concatenate([[0.0], np.cumsum(forced)])
    index = np.arange(len(rows))
    start = np.maximum(0, index - CONTEXT + 1)
    rate = (running[index + 1] - running[start]) / (index + 1 - start)
    close = [(closest_approach(rows, fields, k) < CLOSE_M).astype(np.float64) for k in HORIZONS]
    out: Matrix = np.stack([rate, *close], axis=1)
    return out


def anchor_rows(rows: Matrix, fields: Sequence[str], every: int) -> np.ndarray:
    moving = np.isin(rows[:, fields.index("stage")].astype(int), MOVING_STAGES)
    last = len(rows) - AHEAD - 1
    picked = [t for t in range(CONTEXT - 1, last + 1) if t % every == 0 and moving[t]]
    return np.array(picked, dtype=np.int64)


@dataclass(frozen=True)
class Block:
    anchors: np.ndarray
    frames: np.ndarray
    paces: Matrix
    targets: Matrix
    baselines: Matrix


def episode_block(rows: Matrix, fields: Sequence[str], privileged: Sequence[str], every: int) -> Block:
    picked = anchor_rows(rows, fields, every)
    frames = frame_inputs(rows, fields, privileged)
    steps = np.arange(-CONTEXT + 1, AHEAD + 1)
    window = frames[picked[:, None] + steps[None, :]].astype(np.float16)
    paces: Matrix = rows[picked[:, None] + np.arange(1, AHEAD + 1)[None, :], fields.index("pace")]
    return Block(anchors=picked, frames=window, paces=paces, targets=readout_targets(rows, fields)[picked], baselines=baseline_columns(rows, fields)[picked])


def brier(probability: np.ndarray, truth: np.ndarray) -> float:
    return float(np.mean((np.clip(probability, 0.0, 1.0) - truth) ** 2))


def rank_score(score: np.ndarray, truth: np.ndarray) -> float:
    positive, negative = score[truth > 0.5], score[truth <= 0.5]
    if len(positive) == 0 or len(negative) == 0:
        return float("nan")
    order = np.argsort(np.concatenate([positive, negative]), kind="mergesort")
    values = np.concatenate([positive, negative])[order]
    ranks = np.empty(len(values))
    i = 0
    while i < len(values):
        j = i
        while j + 1 < len(values) and values[j + 1] == values[i]:
            j += 1
        ranks[i: j + 1] = (i + j) / 2 + 1
        i = j + 1
    placed = np.empty(len(values))
    placed[order] = ranks
    total = placed[: len(positive)].sum()
    return float((total - len(positive) * (len(positive) + 1) / 2) / (len(positive) * len(negative)))


Table = dict[str, dict[str, list[float]]]


def judge(table: Table, arm: str, opponents: Sequence[str], need: int = 2) -> dict[str, object]:
    beats: list[str] = []
    worse: list[str] = []
    for readout, arms in table.items():
        mine = np.array(arms[arm])
        wins = []
        for other in opponents:
            theirs = np.array(arms[other])
            spread = max(float(np.ptp(mine)), float(np.ptp(theirs)))
            gap = float(theirs.mean() - mine.mean())
            wins.append(gap > spread)
            if -gap > spread and readout not in worse:
                worse.append(readout)
        if all(wins):
            beats.append(readout)
    return {"beats": beats, "worse": worse, "earns": len(beats) >= need and not worse}
