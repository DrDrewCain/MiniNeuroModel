from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import torch

from scripts.live_events import closed_path, event_stream, kept_cities
from scripts.live_stage_one import Start
from src.world.live_scores import readback_r2
from src.world.live_streams import EVENTS, running_scale
from src.world.live_tuning import TUNING_WINDOW, scored_of
from src.world.motion import MOVING_STAGES

SPLIT = 2700
BACK = (0, 5, 10, 20)


def scaled_frames(frames: np.ndarray) -> np.ndarray:
    seconds, machines, features = frames.shape
    now = frames.astype(np.float64)
    total, squares = np.cumsum(now.sum(axis=1), axis=0), np.cumsum((now ** 2).sum(axis=1), axis=0)
    out = np.empty_like(now)
    for t in range(seconds):
        mean, spread = running_scale(total[t], squares[t], machines * (t + 1))
        out[t] = (now[t] - mean) / spread
    return out


def median_r2(fit_x: np.ndarray, fit_y: np.ndarray, test_x: np.ndarray, test_y: np.ndarray) -> float:
    return float(np.nanmedian(readback_r2(fit_x, fit_y, test_x, test_y, 1.0)))


def horizon(memory: np.ndarray, numbers: np.ndarray, second: np.ndarray, machine: np.ndarray, closed: np.ndarray, asked: np.ndarray) -> dict[str, dict[str, float]]:
    fit, test = second < SPLIT, second >= SPLIT
    m, x = memory[second + 1, machine], numbers[second, machine]
    both = np.c_[x, m]
    out: dict[str, dict[str, float]] = {}
    for k in BACK:
        past = numbers[second - k, machine]
        out[f"numbers_{k}s_ago"] = {"memory": median_r2(m[fit], past[fit], m[test], past[test]),
                                   "numbers_now": median_r2(x[fit], past[fit], x[test], past[test]) if k else 1.0,
                                   "both": median_r2(both[fit], past[fit], both[test], past[test])}
    target = closed[second, machine][:, None]
    on, fa, te = asked[second, machine], fit & asked[second, machine], test & asked[second, machine]
    if fa.sum() > 20 and te.sum() > 20 and on.any():
        out["seconds_closed"] = {"memory": median_r2(m[fa], target[fa], m[te], target[te]), "numbers_now": median_r2(x[fa], target[fa], x[te], target[te]),
                                 "both": median_r2(both[fa], target[fa], both[te], target[te])}
    return out


def city_checks(folder: Path, old: Path, city: str, memory: np.ndarray, readouts: dict[float, torch.Tensor]) -> dict[str, object]:
    stream = event_stream(folder, old, city, EVENTS[1])
    numbers = scaled_frames(stream.frames)
    window = np.zeros(stream.valid.shape, dtype=bool)
    window[TUNING_WINDOW[0]: TUNING_WINDOW[1]] = True
    moving = window & stream.valid & np.isin(stream.stage, MOVING_STAGES) & (np.arange(len(window))[:, None] >= 31)
    asked = scored_of(stream) & window
    second, machine = np.nonzero(moving)
    now, before = memory[second + 1, machine], memory[second, machine]
    change = np.linalg.norm(now - before, axis=1) / np.maximum(np.linalg.norm(now, axis=1), 1e-12)
    spread = now.std(axis=0)
    sa, ma = np.nonzero(asked)
    x, m = numbers[sa, ma], memory[sa + 1, ma]
    scale = {}
    for rate, weight in readouts.items():
        w = weight.double().numpy()
        from_numbers, from_memory = np.linalg.norm(x @ w[: x.shape[1]], axis=1), np.linalg.norm(m @ w[x.shape[1]:], axis=1)
        scale[f"{rate:g}"] = {"from_numbers": float(from_numbers.mean()), "from_memory": float(from_memory.mean()),
                              "weight_numbers": float(np.linalg.norm(w[: x.shape[1]]) / np.sqrt(x.shape[1])),
                              "weight_memory": float(np.linalg.norm(w[x.shape[1]:]) / np.sqrt(m.shape[1]))}
    return {"relative_change_median": float(np.median(change)), "memory_rms": float(np.sqrt((now ** 2).mean())), "numbers_rms": float(np.sqrt((x ** 2).mean())),
            "dims_still": int((spread < 1e-3).sum()), "dim_spread_median": float(np.median(spread)),
            "horizon": horizon(memory, numbers, second, machine, np.load(closed_path(folder, city)), asked), "readout_scale": scale}


def checks(folder: Path, old: Path, run: str) -> dict[str, object]:
    state = torch.load(folder / "runs" / run / "state.pt", weights_only=False)
    starts = [Start(**s) for s in json.loads((folder / "runs" / run / "setup.json").read_text())["starts"]]
    states = state["states"].double().numpy()
    same = {}
    out = {}
    for city in kept_cities(folder):
        index = [k for k, s in enumerate(starts) if s.city == city]
        same[city] = float(max(np.abs(states[k] - states[index[0]]).max() for k in index))
        readouts = {starts[k].rate: state["params"]["readout.0.w"][k] for k in index}
        out[city] = city_checks(folder, old, city, states[index[0]], readouts)
    return {"largest_state_gap_across_rates": max(same.values()), "cities": out}


def main() -> None:
    cli = argparse.ArgumentParser(description="Is the untrained memory alive: change, horizon and scale at the readout")
    cli.add_argument("--folder", type=Path, default=Path("data/live-02"))
    cli.add_argument("--old", type=Path, default=Path("data/live-01"))
    cli.add_argument("--run", default=f"{EVENTS[1]}-memory-untrained")
    args = cli.parse_args()
    result = checks(args.folder, args.old, args.run)
    (args.folder / f"checks-{args.run}.json").write_text(json.dumps(result, indent=1) + "\n")
    print(json.dumps({k: v for k, v in result.items() if k != "cities"}))


if __name__ == "__main__":
    main()
