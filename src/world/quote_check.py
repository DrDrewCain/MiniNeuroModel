from __future__ import annotations

from collections.abc import Callable, Sequence

import numpy as np

from .trips import Matrix, Trip, matrix

Stats = dict[str, float]
BINS: dict[str, tuple[tuple[str, float, float], ...]] = {
    "wind": (("calm under 4 m/s", -np.inf, 4.0), ("4 to 8 m/s", 4.0, 8.0), ("8 m/s and over", 8.0, np.inf)),
    "temperature": (("below 0 C", -np.inf, 0.0), ("0 to 10 C", 0.0, 10.0), ("10 C and over", 10.0, np.inf)),
    "rain": (("dry", -np.inf, 1e-9), ("raining", 1e-9, np.inf)),
    "charge": (("under 50%", -np.inf, 50.0), ("50% and over", 50.0, np.inf)),
    "people": (("0 to 5 people", -np.inf, 5.5), ("6 to 15 people", 5.5, 15.5), ("over 15 people", 15.5, np.inf)),
}
QUANTITIES = (("seconds", 0, 0), ("energy", 1, 1))


def stats(measured: Matrix, quoted: Matrix) -> Stats:
    if not len(measured):
        return {"n": 0.0}
    error = measured - quoted
    spread = float(((measured - measured.mean()) ** 2).sum())
    return {"n": float(len(measured)), "measured_mean": float(measured.mean()), "quoted_mean": float(quoted.mean()),
            "bias": float(error.mean()), "mae": float(np.abs(error).mean()),
            "mape": float((np.abs(error) / np.maximum(np.abs(measured), 1e-9)).mean()),
            "r2": float(1 - (error ** 2).sum() / spread) if spread > 0 else float("nan")}


def quantity_stats(trips: Sequence[Trip]) -> dict[str, Stats]:
    targets, quotes = matrix(trips, "targets"), matrix(trips, "quote")
    return {name: stats(targets[:, t], quotes[:, q]) for name, t, q in QUANTITIES}


def binned(trips: Sequence[Trip], name: str, low: float, high: float) -> list[Trip]:
    return [t for t in trips if low <= t.conditions[name] < high]


def machine_table(trips: Sequence[Trip], machine: str) -> dict[str, dict[str, Stats]]:
    mine = [t for t in trips if t.machine == machine]
    table = {"all": quantity_stats(mine)}
    for name, bins in BINS.items():
        if name == "people" and machine != "rover":
            continue
        for label, low, high in bins:
            table[f"{name}:{label}"] = quantity_stats(binned(mine, name, low, high))
    return table


def error_table(trips: Sequence[Trip]) -> dict[str, dict[str, dict[str, Stats]]]:
    machines = sorted({t.machine for t in trips})
    return {machine: machine_table(trips, machine) for machine in machines}


def linear_fit(x: Matrix, y: Matrix) -> Callable[[Matrix], Matrix]:
    design = np.stack([x, np.ones_like(x)], axis=1)
    slope, intercept = np.linalg.lstsq(design, y, rcond=None)[0]
    return lambda values: slope * values + intercept


def recalibrated_error(train: Sequence[Trip], test: Sequence[Trip]) -> dict[str, Stats]:
    out: dict[str, Stats] = {}
    a, b = matrix(train, "targets"), matrix(test, "targets")
    qa, qb = matrix(train, "quote"), matrix(test, "quote")
    for name, t, q in QUANTITIES:
        fitted = linear_fit(qa[:, q], a[:, t])
        out[name] = stats(b[:, t], fitted(qb[:, q]))
    return out
