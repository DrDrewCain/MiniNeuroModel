from __future__ import annotations

from typing import TypeVar

import numpy as np

from .live_scores import best_rate, compared, plain_rate, waits_in, window_errors
from .live_streams import Stream
from .motion import MOVING_STAGES

Key = TypeVar("Key", float, tuple[float, float])
TUNING_CITIES = ("amsterdam", "bangkok", "barcelona", "beijing", "berlin", "cairo", "chicago-downtown", "hong-kong", "las-vegas", "los-angeles", "miami", "moscow")
MORE_CITIES = ("munich", "new-york", "rome", "san-diego", "san-francisco", "san-jose", "seattle", "shanghai", "singapore", "toronto", "vancouver", "washington")
CITIES = TUNING_CITIES + MORE_CITIES
LEFT_OUT = {"seoul": "episode 3 has no moving moment in minutes 30 to 60"}
FINAL_CITIES = ("mumbai", "paris", "sao-paulo", "tokyo")
HELD_CITIES = ("boston", "kyiv", "mexico-city", "sydney")
TUNING_WINDOW = (1800, 3592)
FIRST_MOMENT = 31
MIN_WAITS = 10
CROSSING = "opens_5"


def scored_of(stream: Stream, first: int = FIRST_MOMENT) -> np.ndarray:
    after = np.arange(len(stream.valid))[:, None] >= first
    out: np.ndarray = stream.valid & after & np.isin(stream.stage, MOVING_STAGES) & np.isfinite(stream.truths[..., 0])
    return out


def kept_streams(event: str, scored: dict[str, np.ndarray]) -> list[str]:
    kept = []
    for city, found in scored.items():
        waits = int(waits_in(found[None], TUNING_WINDOW)[0])
        inside = bool(found[TUNING_WINDOW[0]: TUNING_WINDOW[1]].any())
        if (waits >= MIN_WAITS) if event == CROSSING else inside:
            kept.append(city)
    return kept


def rate_cells(forecasts: np.ndarray, starts: list[tuple[str, float]], kept: list[str], truths: dict[str, np.ndarray],
               scored: dict[str, np.ndarray]) -> dict[float, np.ndarray]:
    return cells_in(forecasts, starts, kept, truths, scored, TUNING_WINDOW)


def cells_in(forecasts: np.ndarray, starts: list[tuple[str, Key]], kept: list[str], truths: dict[str, np.ndarray], scored: dict[str, np.ndarray],
             window: tuple[int, int]) -> dict[Key, np.ndarray]:
    found: dict[Key, dict[str, float]] = {}
    for k, (city, key) in enumerate(starts):
        if city in kept:
            error = window_errors(forecasts[k: k + 1], truths[city][None], scored[city][None], *window, 0)[0]
            found.setdefault(key, {})[city] = float(error)
    return {key: np.array([errors[c] for c in kept]) for key, errors in found.items()}


def pick_early(cells: dict[Key, np.ndarray]) -> Key:
    scores = {key: float(np.nanmean(errors)) for key, errors in cells.items()}
    lowest = min(scores.values())
    return min(key for key, score in scores.items() if score == lowest)


def plain_cells(kept: list[str], truths: dict[str, np.ndarray], scored: dict[str, np.ndarray]) -> dict[float, np.ndarray]:
    errors = [float(window_errors(plain_rate(truths[c][None], scored[c][None]), truths[c][None], scored[c][None], *TUNING_WINDOW, 0)[0]) for c in kept]
    return {0.0: np.array(errors)}


def against(candidate: dict[float, np.ndarray], opponent: dict[float, np.ndarray], draws: int, seed: int) -> dict[str, object]:
    keep = np.ones(len(next(iter(candidate.values()))), dtype=bool)
    mine, theirs = best_rate(candidate, keep), best_rate(opponent, keep)
    groups = ["streams"] * len(keep)
    return {"best": compared(candidate[mine], opponent[theirs], groups, 0.95, draws, seed), "rates": [mine, theirs],
            "matched": {f"{rate:g}": compared(candidate[rate], opponent[rate], groups, 0.95, draws, seed) for rate in sorted(candidate) if rate in opponent}}


def per_stream(candidate: dict[float, np.ndarray], opponent: dict[float, np.ndarray], kept: list[str]) -> dict[str, float]:
    keep = np.ones(len(kept), dtype=bool)
    mine, theirs = candidate[best_rate(candidate, keep)], opponent[best_rate(opponent, keep)]
    return {city: float(a - b) for city, a, b in zip(kept, mine, theirs, strict=True)}


def stream_groups(kept: list[str], groups: int) -> list[list[str]]:
    parts = min(groups, len(kept))
    size, extra = divmod(len(kept), parts)
    bounds = np.cumsum([0] + [size + int(k < extra) for k in range(parts)])
    return [kept[a:b] for a, b in zip(bounds[:-1], bounds[1:], strict=True)]


def restricted(cells: dict[float, np.ndarray], rates: tuple[float, ...]) -> dict[float, np.ndarray]:
    found = {rate: errors for rate, errors in cells.items() if rate in rates}
    if not found:
        raise ValueError(f"none of the rates {rates} in {sorted(cells)}")
    return found


def covers(starts: list[tuple[str, float]], kept: list[str], rates: tuple[float, ...]) -> bool:
    return sorted(starts) == sorted((city, rate) for city in kept for rate in rates)


def count_table(counts: np.ndarray, signal: np.ndarray, truths: np.ndarray, pooled: np.ndarray, weight: float = 1.0, lag: int = 8,
                cap: int = 32) -> np.ndarray:
    sums, nums = np.zeros((2, cap + 1)), np.zeros((2, cap + 1))
    out = np.full(truths.shape, np.nan)
    keys = signal.astype(np.int64), np.minimum(counts, cap).astype(np.int64)
    for t in range(len(truths)):
        if t >= lag:
            seen = np.flatnonzero(pooled[t - lag])
            np.add.at(sums, (keys[0][t - lag, seen], keys[1][t - lag, seen]), truths[t - lag, seen])
            np.add.at(nums, (keys[0][t - lag, seen], keys[1][t - lag, seen]), 1.0)
        total = nums.sum()
        rate = sums.sum() / total if total else 0.5
        now = np.flatnonzero(pooled[t])
        key = keys[0][t, now], keys[1][t, now]
        out[t, now] = (sums[key] + weight * rate) / (nums[key] + weight)
    return out


def gap_by_count(mine: np.ndarray, table: np.ndarray, kept: list[str], truths: dict[str, np.ndarray], scored: dict[str, np.ndarray], signal: dict[str, np.ndarray],
                 closed: dict[str, np.ndarray], window: tuple[int, int]) -> dict[str, float]:
    parts: dict[str, float] = {}
    for k, city in enumerate(kept):
        rows = np.arange(scored[city].shape[0])[:, None]
        inside = scored[city] & (rows >= window[0]) & (rows < window[1])
        difference = (mine[k] - truths[city]) ** 2 - (table[k] - truths[city]) ** 2
        labels = np.where(signal[city], closed[city].astype(str), "unsignalised")
        for label in np.unique(labels[inside]):
            share = float(difference[inside & (labels == label)].sum() / inside.sum())
            parts[str(label)] = parts.get(str(label), 0.0) + share / len(kept)
    return parts


def last_rise(closed: np.ndarray) -> int:
    rises = np.nonzero(np.diff(np.maximum.accumulate(closed.max(axis=1))) > 0)[0]
    return int(rises[-1] + 1) if len(rises) else 0
