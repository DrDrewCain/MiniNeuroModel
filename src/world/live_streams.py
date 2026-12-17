from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

import numpy as np

from .motion import MOVING_STAGES, frame_inputs
from .readouts import AHEAD, CONTEXT, HORIZONS, baseline_columns, readout_targets, target_index
from .trips import Matrix

MEASURES = ("stop_3", "stop_5", "progress_3", "progress_5", "close_3", "close_5")
EVENTS = ("stop_8", "opens_5")
SECONDS = 3600
SWITCH = 1800
FIRST = CONTEXT - 1
OPENS_WITHIN = 5
CROSSING_REACH_M = 30.0
LEFT_M = 2.0
NO_CROSSING_M = 99.0
CLOSED_CAP = 32


@dataclass(frozen=True)
class Stream:
    frames: np.ndarray
    truths: np.ndarray
    baselines: np.ndarray
    stage: np.ndarray
    pace: np.ndarray
    valid: np.ndarray


def machine_columns(rows: Matrix, fields: Sequence[str], privileged: Sequence[str]) -> tuple[Matrix, Matrix, Matrix]:
    frames = frame_inputs(rows, fields, privileged)
    targets = readout_targets(rows, fields)
    base = baseline_columns(rows, fields)
    speed = rows[:, fields.index("speed")]
    truths = targets[:, [target_index(name) for name in MEASURES]]
    close = [1 + HORIZONS.index(k) for k in (3, 5)]
    baselines = np.stack([base[:, 0], base[:, 0], 3 * speed, 5 * speed, base[:, close[0]], base[:, close[1]]], axis=1)
    return frames, truths, baselines


def episode_stream(rows: list[Matrix], fields: Sequence[str], privileged: Sequence[str], seconds: int = SECONDS) -> Stream:
    cut = [table[:seconds] for table in rows]
    if any(len(table) < seconds for table in cut):
        raise ValueError(f"an episode is shorter than {seconds} seconds")
    columns = [machine_columns(table, fields, privileged) for table in cut]
    second = np.arange(seconds)
    valid = np.repeat(((second >= FIRST) & (second + AHEAD <= seconds - 1))[:, None], len(cut), axis=1)
    return Stream(frames=np.stack([c[0] for c in columns], axis=1).astype(np.float32), truths=np.stack([c[1] for c in columns], axis=1),
                  baselines=np.stack([c[2] for c in columns], axis=1), stage=np.stack([t[:, fields.index("stage")] for t in cut], axis=1).astype(int),
                  pace=np.stack([t[:, fields.index("pace")] for t in cut], axis=1), valid=valid)


def crossing_answer(distance: np.ndarray, opened: np.ndarray) -> float:
    for j in range(1, len(distance)):
        if distance[j] > distance[j - 1] + LEFT_M:
            return 1.0 if distance[j - 1] < LEFT_M else float("nan")
        if opened[j]:
            return 1.0
    return 0.0


def crossing_opens(rows: Matrix, fields: Sequence[str], within: int = OPENS_WITHIN, reach: float = CROSSING_REACH_M) -> np.ndarray:
    distance, opened = rows[:, fields.index("crossing_m")], rows[:, fields.index("crossing_open")] > 0.5
    asked = (distance >= 0) & (distance < reach) & ~opened & (np.arange(len(rows)) + within <= len(rows) - 1)
    out = np.full(len(rows), np.nan)
    for t in np.nonzero(asked)[0]:
        out[t] = crossing_answer(distance[t: t + within + 1], opened[t: t + within + 1])
    return out


def seconds_closed(rows: Matrix, fields: Sequence[str], cap: int = CLOSED_CAP) -> np.ndarray:
    distance, opened = rows[:, fields.index("crossing_m")], rows[:, fields.index("crossing_open")] > 0.5
    closed = (distance < NO_CROSSING_M) & ~opened
    out = np.zeros(len(rows))
    for t in np.nonzero(closed)[0]:
        same = t > 0 and closed[t - 1] and distance[t] <= distance[t - 1] + LEFT_M
        out[t] = min(out[t - 1] + 1, cap) if same else 1
    return out


def episode_closed(rows: list[Matrix], fields: Sequence[str], seconds: int = SECONDS) -> np.ndarray:
    cut = [table[:seconds] for table in rows]
    if any(len(table) < seconds for table in cut):
        raise ValueError(f"an episode is shorter than {seconds} seconds")
    return np.stack([seconds_closed(table, fields) for table in cut], axis=1)


def episode_events(rows: list[Matrix], fields: Sequence[str], seconds: int = SECONDS) -> np.ndarray:
    cut = [table[:seconds] for table in rows]
    if any(len(table) < seconds for table in cut):
        raise ValueError(f"an episode is shorter than {seconds} seconds")
    found = [np.stack([readout_targets(table, fields)[:, target_index(EVENTS[0])], crossing_opens(table, fields)], axis=1) for table in cut]
    return np.stack(found, axis=1)


def switched_stream(first: Stream, second: Stream, at: int = SWITCH) -> Stream:
    seconds = np.arange(len(first.valid))[:, None]
    valid = np.where(seconds < at, first.valid & (seconds + AHEAD < at), second.valid & (seconds - FIRST >= at))

    def joined(a: np.ndarray, b: np.ndarray) -> np.ndarray:
        return np.concatenate([a[:at], b[at:]])

    return Stream(frames=joined(first.frames, second.frames), truths=joined(first.truths, second.truths), baselines=joined(first.baselines, second.baselines),
                  stage=joined(first.stage, second.stage), pace=joined(first.pace, second.pace), valid=valid)


def pool_counts(valid: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    seconds, machines = np.nonzero(valid)
    order = np.stack([seconds, machines], axis=1)
    counts = np.concatenate([[0], np.cumsum(valid.sum(axis=1))])
    return order, counts


def batch_moments(order: np.ndarray, counts: np.ndarray, valid: np.ndarray, second: int, uniforms: np.ndarray) -> np.ndarray | None:
    newest = second - AHEAD
    if newest < 0 or counts[newest + 1] == 0:
        return None
    size = counts[newest] if counts[newest] > 0 else counts[newest + 1]
    picked: np.ndarray = order[np.minimum((uniforms * size).astype(np.int64), size - 1)].copy()
    machines = valid.shape[1]
    fresh = valid[newest]
    picked[:machines][fresh] = np.stack([np.full(machines, newest), np.arange(machines)], axis=1)[fresh]
    return picked


def running_scale(total: np.ndarray, squares: np.ndarray, seen: int) -> tuple[np.ndarray, np.ndarray]:
    mean = total / max(seen, 1)
    spread = np.sqrt(np.maximum(squares / max(seen, 1) - mean ** 2, 0.0))
    return mean, np.where(spread > 1e-6, spread, 1.0)


def progress_stats(stream: Stream, columns: tuple[int, ...] = (2, 3)) -> tuple[np.ndarray, np.ndarray]:
    pool = stream.valid & np.isin(stream.stage, MOVING_STAGES)
    values = np.where(pool[:, :, None], stream.truths[:, :, list(columns)], 0.0)
    count = np.cumsum(pool.sum(axis=1))
    total, squares = np.cumsum(values.sum(axis=1), axis=0), np.cumsum((values ** 2).sum(axis=1), axis=0)
    seconds = len(pool)
    mean, spread = np.zeros((seconds, len(columns))), np.ones((seconds, len(columns)))
    for t in range(AHEAD, seconds):
        n = count[t - AHEAD]
        if n == 0:
            continue
        mean[t] = total[t - AHEAD] / n
        if n > 1:
            found = np.sqrt(np.maximum(squares[t - AHEAD] / n - mean[t] ** 2, 0.0))
            spread[t] = np.where(found > 1e-6, found, 1.0)
    return mean, spread
