from __future__ import annotations

import math

import numpy as np

from .few_heads import stratified_interval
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


AT_60 = (3000, 3592)
BEFORE_SWITCH = (1500, 1800)
REFERENCE = (1200, 1800)
FIVE = [(300 * k, 300 * (k + 1)) for k in range(12)]
TEN = [(600 * k, 600 * (k + 1)) for k in range(6)]
SWITCH_AT = 1800
MAIN_LEVEL, SECONDARY_LEVEL = 0.95, 0.994
OPPONENTS = {"q1_vs_constant_velocity": "constant_velocity", "q1_vs_untrained_frozen": "untrained_frozen", "q4_vs_raw": "raw"}


def pooled(values: np.ndarray, groups: list[str]) -> float:
    names = sorted(set(groups))
    labels = np.array(groups)
    return float(np.mean([np.nanmean(values[labels == g]) for g in names]))


def compared(candidate: np.ndarray, opponent: np.ndarray, groups: list[str], level: float, draws: int, seed: int) -> dict[str, object]:
    labels = np.array(groups)
    diffs = {}
    for g in sorted(set(groups)):
        pick = (labels == g) & ~np.isnan(candidate) & ~np.isnan(opponent)
        diffs[g] = opponent[pick] - candidate[pick]
    found = stratified_interval(diffs, draws, seed, level)
    return {"mean": found.mean, "low": found.low, "high": found.high, "earns": found.low > 0, "worse": found.high < 0, "level": level}


def errors_in(forecasts: np.ndarray, truths: np.ndarray, scored: np.ndarray, window: tuple[int, int], measure: int) -> np.ndarray:
    return window_errors(forecasts, truths, scored, window[0], window[1], measure)


def recovery_of(forecasts: np.ndarray, truths: np.ndarray, scored: np.ndarray, plain: int, partner: list[int]) -> list[int | None]:
    found = []
    for k, other in enumerate(partner):
        s = plain + k
        reference = window_errors(forecasts[other: other + 1], truths[other: other + 1], scored[other: other + 1], REFERENCE[0], REFERENCE[1], 0)[0]
        found.append(recovery_minutes(errors_of(forecasts[s], truths[s], 0), scored[s], SWITCH_AT, float(reference)))
    return found


def median_interval(minutes: list[int | None], groups: list[str], draws: int, seed: int, limit: int = 30) -> dict[str, object]:
    values = np.array([limit + 1 if m is None else m for m in minutes], dtype=float)
    labels = np.array(groups)
    rng = np.random.default_rng(seed)
    parts = [values[labels == g] for g in sorted(set(groups))]
    drawn = [float(np.median(np.concatenate([p[rng.integers(0, len(p), len(p))] for p in parts]))) for _ in range(draws)]

    def shown(v: float) -> float | str:
        return "not back" if v > limit else v

    return {"median": shown(float(np.median(values))), "low": shown(float(np.quantile(drawn, 0.025))), "high": shown(float(np.quantile(drawn, 0.975))),
            "not_back": float(np.mean(values > limit))}


def stage_one_report(forecasts: dict[str, np.ndarray], truths: np.ndarray, scored: np.ndarray, cities: list[str], pairs: list[str], partner: list[int],
                     draws: int, seed: int) -> dict[str, object]:
    plain = len(cities)
    head = {name: f[:plain] for name, f in forecasts.items()}
    tail = {name: f[plain:] for name, f in forecasts.items()}
    truths_head, scored_head, truths_tail, scored_tail = truths[:plain], scored[:plain], truths[plain:], scored[plain:]
    at_60 = {name: errors_in(f, truths_head, scored_head, AT_60, 0) for name, f in head.items()}
    questions = {q: compared(at_60["cold"], at_60[o], cities, MAIN_LEVEL, draws, seed) for q, o in OPPONENTS.items()}
    measures = {o: {str(m): compared(errors_in(head["cold"], truths_head, scored_head, AT_60, m), errors_in(head[o], truths_head, scored_head, AT_60, m), cities,
                                     SECONDARY_LEVEL, draws, seed) for m in range(1, 6)} for o in OPPONENTS.values()}
    ten = {o: [compared(errors_in(head["cold"], truths_head, scored_head, w, 0), errors_in(head[o], truths_head, scored_head, w, 0), cities, SECONDARY_LEVEL,
                        draws, seed) for w in TEN] for o in OPPONENTS.values()}
    secondary: dict[str, object] = {"ii_vs_i_at_60": compared(at_60["cold"], at_60["cold_i"], cities, SECONDARY_LEVEL, draws, seed), "measures": measures,
                                    "ten_minute": ten}
    curve = {name: [pooled(errors_in(f, truths_head, scored_head, w, 0), cities) for w in FIVE] for name, f in head.items()}
    absolute = {name: {str(m): pooled(errors_in(f, truths_head, scored_head, AT_60, m), cities) for m in range(6)} for name, f in head.items()}
    switched_60 = {name: errors_in(f, truths_tail, scored_tail, AT_60, 0) for name, f in tail.items()}
    switched = {"at_60": {q: compared(switched_60["cold"], switched_60[o], pairs, MAIN_LEVEL, draws, seed) for q, o in OPPONENTS.items()},
                "recovery": {name: median_interval(recovery_of(forecasts[name], truths, scored, plain, partner), pairs, draws, seed)
                             for name in forecasts if name != "plain_rate"},
                "before_switch": {name: pooled(errors_in(f, truths_tail, scored_tail, BEFORE_SWITCH, 0), pairs) for name, f in tail.items()},
                "curve": {name: [pooled(errors_in(f, truths_tail, scored_tail, w, 0), pairs) for w in FIVE] for name, f in tail.items()}}
    return {"questions": questions, "secondary": secondary, "curve": curve, "absolute_at_60": absolute,
            "lasting_window_vs_constant_velocity": first_lasting_window(np.array(curve["cold"]), np.array(curve["constant_velocity"])), "switched": switched}


def waits_in(scored: np.ndarray, window: tuple[int, int]) -> np.ndarray:
    inside = scored[:, window[0]: window[1]]
    starts = inside[:, 1:] & ~inside[:, :-1]
    out: np.ndarray = starts.sum(axis=(1, 2)) + inside[:, 0].sum(axis=1)
    return out


def best_rate(cells: dict[float, np.ndarray], keep: np.ndarray) -> float:
    means = {rate: float(np.nanmean(errors[keep])) for rate, errors in cells.items()}
    return min(means, key=lambda rate: means[rate])


def readback_r2(fit_x: np.ndarray, fit_y: np.ndarray, test_x: np.ndarray, test_y: np.ndarray, ridge: float = 1.0) -> np.ndarray:
    design = np.c_[fit_x, np.ones(len(fit_x))]
    weights = np.linalg.solve(design.T @ design + ridge * np.eye(design.shape[1]), design.T @ fit_y)
    predicted = np.c_[test_x, np.ones(len(test_x))] @ weights
    total = ((test_y - test_y.mean(axis=0)) ** 2).sum(axis=0)
    with np.errstate(invalid="ignore", divide="ignore"):
        out: np.ndarray = np.where(total > 1e-12, 1 - ((predicted - test_y) ** 2).sum(axis=0) / np.where(total > 1e-12, total, 1.0), np.nan)
    return out
