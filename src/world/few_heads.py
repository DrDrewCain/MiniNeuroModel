from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from .trips import Matrix

PENALTY_GRID = 10.0 ** np.arange(-3, 7)


@dataclass(frozen=True)
class Interval:
    mean: float
    low: float
    high: float


@dataclass(frozen=True)
class Head:
    weights: Matrix
    offset: Matrix
    chosen: list[int]

    def predict(self, x: Matrix) -> Matrix:
        out: Matrix = x @ self.weights + self.offset
        return out


BLOCKS = 4
DELIVERY_FOLDS = 5
FALLBACK = 3


def machine_folds(machines: np.ndarray) -> np.ndarray:
    if len(np.unique(machines)) >= 2:
        return machines.copy()
    out: np.ndarray = (np.arange(len(machines)) * BLOCKS) // max(len(machines), 1)
    return out


def delivery_folds(keys: np.ndarray, order: np.ndarray) -> np.ndarray:
    ranks = np.unique(order)
    position = np.searchsorted(ranks, order)
    out: np.ndarray = (position * DELIVERY_FOLDS) // len(ranks)
    return out


def shrunk(s: Matrix, uty: Matrix, penalties: Matrix) -> Matrix:
    out: Matrix = (s / (s ** 2 + penalties))[:, None] * uty if penalties.ndim == 0 else (s[:, None] / (s[:, None] ** 2 + penalties[None, :])) * uty
    return out


def fold_errors(x: Matrix, y: Matrix, folds: np.ndarray) -> Matrix | None:
    errors, used = np.zeros((len(PENALTY_GRID), y.shape[1])), False
    for fold in np.unique(folds):
        train, test = folds != fold, folds == fold
        if train.sum() < 2 or not test.any():
            continue
        mx, my = x[train].mean(0), y[train].mean(0)
        u, s, vt = np.linalg.svd(x[train] - mx, full_matrices=False)
        uty, projected = u.T @ (y[train] - my), (x[test] - mx) @ vt.T
        for i, penalty in enumerate(PENALTY_GRID):
            errors[i] += (((projected @ shrunk(s, uty, np.asarray(penalty))) + my - y[test]) ** 2).sum(0)
        used = True
    return errors if used else None


def fit_group(x: Matrix, y: Matrix, folds: np.ndarray) -> tuple[Matrix, Matrix, list[int]]:
    errors = fold_errors(x, y, folds)
    chosen = errors.argmin(axis=0) if errors is not None else np.full(y.shape[1], FALLBACK)
    mx, my = x.mean(0), y.mean(0)
    u, s, vt = np.linalg.svd(x - mx, full_matrices=False)
    weights = vt.T @ shrunk(s, u.T @ (y - my), PENALTY_GRID[chosen])
    return weights, my - mx @ weights, [int(c) for c in chosen]


def fit_head(x: Matrix, y: Matrix, folds: np.ndarray) -> Head:
    known = np.isfinite(y)
    weights, offset, chosen = np.zeros((x.shape[1], y.shape[1])), np.zeros(y.shape[1]), [-1] * y.shape[1]
    for mask in np.unique(known, axis=1).T:
        columns = [c for c in range(y.shape[1]) if np.array_equal(known[:, c], mask)]
        labels = y[mask][:, columns]
        varied = [c for c, k in zip(columns, range(len(columns)), strict=True) if mask.sum() >= 2 and labels[:, k].std() > 1e-12]
        for c, k in zip(columns, range(len(columns)), strict=True):
            offset[c] = float(labels[:, k].mean()) if mask.any() else 0.0
        if varied:
            w, b, picked = fit_group(x[mask], y[mask][:, varied], folds[mask])
            weights[:, varied], offset[varied] = w, b
            for c, pick in zip(varied, picked, strict=True):
                chosen[c] = pick
    return Head(weights=weights, offset=offset, chosen=chosen)


def bounds(values: Matrix, mean: float, level: float) -> Interval:
    tail = (1 - level) / 2
    return Interval(mean=mean, low=float(np.quantile(values, tail)), high=float(np.quantile(values, 1 - tail)))


def stratified_interval(diffs: dict[str, np.ndarray], draws: int, seed: int, level: float = 0.95) -> Interval:
    rng = np.random.default_rng(seed)
    cities = sorted(diffs)
    drawn = np.mean([diffs[c][rng.integers(0, len(diffs[c]), size=(draws, len(diffs[c])))].mean(axis=1) for c in cities], axis=0)
    return bounds(drawn, float(np.mean([diffs[c].mean() for c in cities])), level)


def two_way_draw(matrix: Matrix, rng: np.random.Generator) -> float:
    rows, columns = rng.integers(0, matrix.shape[0], matrix.shape[0]), rng.integers(0, matrix.shape[1], matrix.shape[1])
    return float(matrix[rows][:, columns].mean())


def two_way_interval(diffs: dict[str, np.ndarray], draws: int, seed: int, level: float = 0.95) -> Interval:
    rng = np.random.default_rng(seed)
    cities = sorted(diffs)
    drawn = np.array([np.mean([two_way_draw(diffs[c], rng) for c in cities]) for _ in range(draws)])
    return bounds(drawn, float(np.mean([diffs[c].mean() for c in cities])), level)


def main_verdict(main: Interval, measures: dict[str, Interval]) -> dict[str, object]:
    worse = [name for name, found in measures.items() if found.high < 0]
    return {"earns": main.low > 0 and not worse, "worse": worse, "main": {"mean": main.mean, "low": main.low, "high": main.high}}
