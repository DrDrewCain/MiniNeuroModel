from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field

import numpy as np

WINDOWS = (300, 100, 30)
CAP = 300
RATIOS = (0.01, 1.0, 100.0)
MISSES = 40
LAG = 8
CLOSED_VALUES = 33


@dataclass
class RidgeFit:
    mean: np.ndarray
    scale: np.ndarray
    level: float
    rows: np.ndarray
    alpha: np.ndarray
    chosen: int


@dataclass
class RidgeBank:
    inputs: list[np.ndarray] = field(default_factory=list)
    targets: list[float] = field(default_factory=list)
    fits: list[RidgeFit | None] = field(default_factory=lambda: [None for _ in WINDOWS])
    misses: list[list[float]] = field(default_factory=lambda: [[] for _ in WINDOWS])


def create_bank() -> RidgeBank:
    return RidgeBank()


def standard(x: np.ndarray, mean: np.ndarray, scale: np.ndarray) -> np.ndarray:
    found: np.ndarray = np.where(scale > 0, (x - mean) / np.where(scale > 0, scale, 1.0), 0.0)
    return found


def solved(gram: np.ndarray, centred: np.ndarray, delta: float) -> tuple[np.ndarray, float]:
    inverse = np.linalg.inv(gram + delta * np.eye(len(gram)))
    alpha: np.ndarray = inverse @ centred
    return alpha, float(np.mean((alpha / np.diag(inverse)) ** 2))


def fit_window(inputs: np.ndarray, targets: np.ndarray, ratios: tuple[float, ...] = RATIOS) -> RidgeFit | None:
    if not len(inputs):
        return None
    constant = np.all(inputs == inputs[0], axis=0)
    average = inputs.mean(axis=0)
    mean = np.where(constant, inputs[0], average)
    scale = np.where(constant, 0.0, np.sqrt(((inputs - average) ** 2).mean(axis=0)))
    rows = standard(inputs, mean, scale)
    level = float(targets.mean())
    varying = max(int((scale > 0).sum()), 1)
    found = [solved(rows @ rows.T, targets - level, ratio * varying) for ratio in ratios]
    chosen = min(range(len(found)), key=lambda k: (found[k][1], k))
    return RidgeFit(mean=mean, scale=scale, level=level, rows=rows, alpha=found[chosen][0], chosen=chosen)


def predict_fit(fit: RidgeFit, x: np.ndarray) -> np.ndarray:
    found: np.ndarray = fit.level + (standard(x, fit.mean, fit.scale) @ fit.rows.T) @ fit.alpha
    return found


def combined(misses: list[list[float]], each: list[np.ndarray | None]) -> np.ndarray:
    errors = [float(np.mean(np.square(m))) if m else np.inf for m in misses]
    known = all(np.isfinite(errors))
    weights = [1 / max(e, 1e-12) if known else 1.0 for e in errors]
    present = [(w, p) for w, p in zip(weights, each, strict=True) if p is not None]
    total = np.zeros_like(present[0][1])
    for weight, forecast in present:
        total = total + weight * forecast
    found: np.ndarray = total / sum(w for w, _ in present)
    return found


def predict_bank(bank: RidgeBank, x: np.ndarray) -> np.ndarray | None:
    if not bank.inputs:
        return None
    return combined(bank.misses, [predict_fit(fit, x) if fit is not None else None for fit in bank.fits])


def remember(bank: RidgeBank, each: list[np.ndarray | None], ys: np.ndarray) -> None:
    for kept, found in zip(bank.misses, each, strict=True):
        if found is None:
            continue
        kept.extend((found - ys).tolist())
        del kept[: max(len(kept) - MISSES, 0)]


def learn_lessons(bank: RidgeBank, xs: np.ndarray, ys: np.ndarray) -> None:
    remember(bank, [predict_fit(fit, xs) if fit is not None else None for fit in bank.fits], ys)
    bank.inputs.extend(np.asarray(xs, dtype=np.float64))
    bank.targets.extend(float(y) for y in ys)
    del bank.inputs[: max(len(bank.inputs) - CAP, 0)]
    del bank.targets[: max(len(bank.targets) - CAP, 0)]
    inputs, targets = np.stack(bank.inputs), np.array(bank.targets)
    bank.fits = [fit_window(inputs[-window:], targets[-window:]) for window in WINDOWS]


def count_switches(closed: np.ndarray, signal: np.ndarray) -> np.ndarray:
    found: np.ndarray = np.eye(2 * CLOSED_VALUES)[np.where(signal, CLOSED_VALUES, 0) + np.clip(np.rint(closed), 0, CLOSED_VALUES - 1).astype(np.int64)]
    return found


def ridge_forecasts(features: Callable[[int], np.ndarray], asked: np.ndarray, truths: np.ndarray, first: int, lag: int = LAG) -> np.ndarray:
    out = np.full(asked.shape, np.nan)
    bank = create_bank()
    for second in range(first, asked.shape[0]):
        joining = second - lag
        if joining >= first and asked[joining].any():
            machines = np.nonzero(asked[joining])[0]
            learn_lessons(bank, features(joining)[machines], truths[joining, machines])
        if not asked[second].any():
            continue
        machines = np.nonzero(asked[second])[0]
        found = predict_bank(bank, features(second)[machines])
        if found is not None:
            out[second, machines] = np.clip(found, 0.0, 1.0)
    return out
