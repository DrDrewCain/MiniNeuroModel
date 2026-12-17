from __future__ import annotations

import math

import numpy as np

from .readouts import AHEAD

CHANCES = (0, 1, 4, 5)


def errors_of(forecasts: np.ndarray, truths: np.ndarray, measure: int) -> np.ndarray:
    if measure in CHANCES:
        out: np.ndarray = (np.clip(forecasts[..., measure], 0.0, 1.0) - truths[..., measure]) ** 2
        return out
    found: np.ndarray = np.abs(forecasts[..., measure] - truths[..., measure])
    return found


def window_errors(forecasts: np.ndarray, truths: np.ndarray, scored: np.ndarray, first: int, last: int, measure: int) -> np.ndarray:
    inside = scored.copy()
    inside[:, :first] = False
    inside[:, last:] = False
    errors = np.where(inside, errors_of(forecasts, truths, measure), 0.0)
    counts = inside.sum(axis=(1, 2))
    with np.errstate(invalid="ignore", divide="ignore"):
        out: np.ndarray = np.where(counts > 0, errors.sum(axis=(1, 2)) / np.maximum(counts, 1), np.nan)
    return out


def plain_rate(truths: np.ndarray, scored: np.ndarray) -> np.ndarray:
    values = np.where(scored[..., None], truths, 0.0).sum(axis=2)
    counts = scored.sum(axis=2)
    total, seen = np.cumsum(values, axis=1), np.cumsum(counts, axis=1)
    out = np.full(truths.shape, np.nan)
    seconds = truths.shape[1]
    for t in range(AHEAD, seconds):
        known = seen[:, t - AHEAD] > 0
        mean = total[known, t - AHEAD] / seen[known, t - AHEAD][:, None]
        out[known, t] = mean[:, None, :]
    return out


def first_lasting_window(learner: np.ndarray, other: np.ndarray) -> int | None:
    better = learner < other
    for index in range(len(better)):
        if better[index:].all():
            return index
    return None


def recovery_minutes(errors: np.ndarray, scored: np.ndarray, switch: int, reference: float, limit: int = 30, span: int = 300) -> int | None:
    for minute in range(1, limit + 1):
        last = switch + 60 * minute
        first = max(switch, last - span)
        inside = scored[first:last]
        if inside.any() and float(errors[first:last][inside].mean()) <= reference:
            return minute
    return None


def first_low_rank(health: list[dict[str, object]], starts: int, mark: float) -> list[int | None]:
    found: list[int | None] = [None] * starts
    for record in health:
        ranks = record["rank"]
        minute = record["minute"]
        if not isinstance(ranks, list) or not isinstance(minute, int):
            raise ValueError("a health record is malformed")
        for s, rank in enumerate(ranks):
            if found[s] is None and isinstance(rank, float) and not math.isnan(rank) and rank < mark:
                found[s] = minute
    return found
