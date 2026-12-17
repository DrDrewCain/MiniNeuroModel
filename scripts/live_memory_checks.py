from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import torch

from scripts.live_events import LONGEST, closed_path, event_stream, full_name, kept_cities
from scripts.live_stage_one import Start
from src.world.live_learner import layers, mlp
from src.world.live_memory import update_gate
from src.world.live_scores import readback_r2
from src.world.live_streams import EVENTS, SECONDS, running_scale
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


def stored_states(state: dict[str, torch.Tensor], history_from: int) -> np.ndarray:
    if "states" in state:
        found: np.ndarray = state["states"].double().numpy()
        return found
    history = state["history"].double().numpy()
    out = np.zeros((history.shape[0], history_from + 1 + history.shape[1]) + history.shape[2:])
    out[:, history_from + 1:] = history
    return out


def readback_of(folder: Path, old: Path, run: str, rate: float) -> dict[str, float]:
    state = torch.load(folder / "runs" / run / "state.pt", weights_only=False)
    setup = json.loads((folder / "runs" / run / "setup.json").read_text())
    starts = [Start(**s) for s in setup["starts"]]
    history_from = int(setup["config"].get("history_from", 0))
    states = stored_states(state, history_from)
    weights = {k: v.double() for k, v in {**state["fixed"], **state["params"]}.items()}
    kept: list[float] = []
    overall: list[float] = []
    long: list[float] = []
    for k, start in enumerate(starts):
        if start.rate != rate or start.city not in kept_cities(folder):
            continue
        stream = event_stream(folder, old, start.city, EVENTS[1])
        numbers = scaled_frames(stream.frames)
        asked = scored_of(stream)
        asked[: max(TUNING_WINDOW[0], history_from + 1)] = False
        asked[TUNING_WINDOW[1]:] = False
        second, machine = np.nonzero(asked)
        before, now = states[k, second, machine], states[k, second + 1, machine]
        mine = {name: w[k: k + 1] for name, w in weights.items() if name.startswith("memory")}
        update = update_gate(mine, torch.tensor(before)[None], torch.tensor(numbers[second, machine])[None])
        kept.append(float(1 - update.mean()))
        closed = np.load(closed_path(folder, start.city))[second, machine]
        for chosen, into in ((np.ones(len(second), dtype=bool), overall), (closed >= 10, long)):
            fit, test = chosen & (second < SPLIT), chosen & (second >= SPLIT)
            if fit.sum() > 20 and test.sum() > 20:
                into.append(float(readback_r2(now[fit], closed[fit][:, None], now[test], closed[test][:, None], 1.0)[0]))
    return {"kept_per_second": float(np.mean(kept)), "seconds_closed_r2": float(np.nanmedian(overall)), "seconds_closed_r2_when_10_or_more": float(np.nanmedian(long)),
            "streams": len(kept)}


def final_scale(frames: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    now = frames[:SECONDS].astype(np.float64)
    return running_scale(now.sum(axis=(0, 1)), (now ** 2).sum(axis=(0, 1)), now.shape[0] * now.shape[1])


def windows_at(frames: np.ndarray, second: np.ndarray, machine: np.ndarray, scale: tuple[np.ndarray, np.ndarray], context: int) -> np.ndarray:
    window = frames[second[:, None] + np.arange(-context + 1, 1), machine[:, None]].astype(np.float64)
    out: np.ndarray = ((window - scale[0]) / scale[1]).reshape(len(second), -1)
    return out


def split_r2(x: np.ndarray, y: np.ndarray, second: np.ndarray) -> float:
    fit, test = second < SPLIT, second >= SPLIT
    return float(readback_r2(x[fit], y[fit][:, None], x[test], y[test][:, None], 1.0)[0])


def start_readback(folder: Path, old: Path, start: Start, encoder: dict[str, torch.Tensor]) -> dict[str, float]:
    stream = event_stream(folder, old, start.city, EVENTS[1])
    asked = scored_of(stream)
    asked[: TUNING_WINDOW[0]] = False
    asked[TUNING_WINDOW[1]:] = False
    second, machine = np.nonzero(asked)
    flat = windows_at(stream.frames, second, machine, final_scale(stream.frames), LONGEST)
    latent = mlp(layers(encoder, "encoder"), torch.tensor(flat)[None])[0].numpy()
    closed = np.load(closed_path(folder, start.city))[second, machine].astype(np.float64)
    pace = stream.pace[second, machine].astype(np.float64)
    return {"seconds_closed_from_latent": split_r2(latent, closed, second), "seconds_closed_from_window": split_r2(flat, closed, second),
            "pace_from_latent": split_r2(latent, pace, second), "moments": int(len(second))}


def latent_readback(folder: Path, old: Path, variant: str) -> dict[str, dict[str, float]]:
    out = {}
    for group in sorted((folder / "runs" / full_name(variant)).glob("group-*")):
        if not (group / "weights.pt").exists():
            continue
        setup = json.loads((group / "setup.json").read_text())
        starts = {s["name"]: Start(**s) for s in setup["starts"]}
        weights = torch.load(group / "weights.pt", weights_only=False)
        for k, name in enumerate(setup["weights_for"]):
            encoder = {key: value[k: k + 1].double() for key, value in weights.items() if key.startswith("encoder")}
            out[name] = start_readback(folder, old, starts[name], encoder)
    return out


def main() -> None:
    cli = argparse.ArgumentParser(description="Is the untrained memory alive: change, horizon and scale at the readout")
    cli.add_argument("--folder", type=Path, default=Path("data/live-02"))
    cli.add_argument("--old", type=Path, default=Path("data/live-01"))
    cli.add_argument("--run", default=f"{EVENTS[1]}-memory-untrained")
    cli.add_argument("--readback", nargs="*", default=[])
    cli.add_argument("--latent", nargs="*", default=[])
    args = cli.parse_args()
    if args.latent:
        latent = {variant: latent_readback(args.folder, args.old, variant) for variant in args.latent}
        (args.folder / "latent-readback.json").write_text(json.dumps(latent, indent=1) + "\n")
        print(json.dumps(latent))
        return
    if args.readback:
        found = {item: readback_of(args.folder, args.old, item.split("=")[0], float(item.split("=")[1])) for item in args.readback}
        (args.folder / "readback.json").write_text(json.dumps(found, indent=1) + "\n")
        print(json.dumps(found))
        return
    result = checks(args.folder, args.old, args.run)
    (args.folder / f"checks-{args.run}.json").write_text(json.dumps(result, indent=1) + "\n")
    print(json.dumps({k: v for k, v in result.items() if k != "cities"}))


if __name__ == "__main__":
    main()
