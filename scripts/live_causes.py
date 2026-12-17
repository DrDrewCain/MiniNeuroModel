from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import torch

from scripts.live_stage_one import DRAWS, TUNING_CITIES, TUNING_EPISODE, TUNING_WINDOW, Start, read_stream, scored_of
from src.world.few_heads import fit_head
from src.world.latent_health import fact_r2
from src.world.live_learner import Config, initial, layer_sizes, layers, mlp
from src.world.live_scores import compared, window_errors
from src.world.live_streams import Stream, running_scale
from src.world.motion import NEIGHBOUR_KINDS, STAGES, input_columns, load_motion

WATCHED = ("free_0", "people_near", "n0_f", "n0_s")
GROUPS = ["tuning"] * len(TUNING_CITIES)
FIT_END, TEST = 3000, (3000, 3592)


def frame_names(recordings: Path) -> list[str]:
    motion = load_motion([recordings / f"rover-{TUNING_CITIES[0]}-{TUNING_EPISODE}.json.gz"])
    plain = [motion.fields[k] for k in input_columns(motion.fields, motion.privileged)]
    slots = [name[: -len("_kind")] for name in motion.fields if name.endswith("_kind")]
    return plain + [f"stage_{k}" for k in range(STAGES)] + [f"{slot}_{kind}" for slot in slots for kind in ("person", "car", "machine")[:NEIGHBOUR_KINDS]]


def run_state(folder: Path, name: str) -> tuple[dict[str, object], list[Start]]:
    place = folder / "runs" / name
    state = torch.load(place / "state.pt", weights_only=False)
    setup = json.loads((place / "setup.json").read_text())
    return state, [Start(**s) for s in setup["starts"]]


def errors_by_rate(folder: Path, name: str, truths: np.ndarray, scored: np.ndarray) -> dict[str, np.ndarray]:
    _, starts = run_state(folder, name)
    forecasts = np.load(folder / "runs" / name / "forecasts.npy").astype(np.float64)
    out: dict[str, list[float]] = {}
    for k, start in enumerate(starts):
        error = window_errors(forecasts[k: k + 1], truths[k % len(TUNING_CITIES): k % len(TUNING_CITIES) + 1], scored[k % len(TUNING_CITIES): k % len(TUNING_CITIES) + 1],
                              *TUNING_WINDOW, 0)[0]
        out.setdefault(f"r{start.rate:g}-m{start.decode:g}", []).append(float(error))
    return {key: np.array(v) for key, v in out.items()}


def encoder_of(state: dict[str, object], index: int) -> list[tuple[torch.Tensor, torch.Tensor]]:
    params = state["params"]
    if not isinstance(params, dict):
        raise ValueError("a run state has no parameters")
    return [(w[index: index + 1].float(), b[index: index + 1].float()) for w, b in layers(params, "encoder")]


def untrained_encoder(config: Config, seed: int) -> list[tuple[torch.Tensor, torch.Tensor]]:
    weights = initial(layer_sizes(config, False), [seed], torch.float32, torch.device("cpu"))
    return layers(weights, "encoder")


def scaled_moments(stream: Stream, state: dict[str, object], index: int) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    total, squares, seen = state["total"], state["squares"], state["seen"]
    if not isinstance(total, np.ndarray) or not isinstance(squares, np.ndarray) or not isinstance(seen, int):
        raise ValueError("a run state has no scaling")
    mean, spread = running_scale(total[index], squares[index], seen)
    seconds, machines = np.nonzero(stream.valid)
    return (stream.frames[seconds, machines].astype(np.float64) - mean) / spread, seconds, machines


def latent(encoder: list[tuple[torch.Tensor, torch.Tensor]], scaled: np.ndarray) -> np.ndarray:
    with torch.no_grad():
        out: np.ndarray = mlp(encoder, torch.tensor(scaled, dtype=torch.float32)[None])[0].double().numpy()
    return out


def standard(x: np.ndarray, fit: np.ndarray) -> np.ndarray:
    spread = x[fit].std(0)
    out: np.ndarray = (x - x[fit].mean(0)) / np.where(spread > 1e-9, spread, 1.0)
    return out


def readback(z: np.ndarray, targets: np.ndarray, fit: np.ndarray, test: np.ndarray) -> list[float | None]:
    xs = standard(z, fit)
    folds = (np.arange(fit.sum()) * 5) // fit.sum()
    return fact_r2(fit_head(xs[fit], targets[fit], folds).predict(xs[test]), targets[test])


BLOCKS = 5


def crossed(z: np.ndarray, targets: np.ndarray, keep: np.ndarray) -> np.ndarray:
    rows = np.where(keep)[0]
    block = (np.arange(len(rows)) * BLOCKS) // max(len(rows), 1)
    out = np.full((len(rows), targets.shape[1]), np.nan)
    for b in range(BLOCKS):
        fit, test = rows[block != b], rows[block == b]
        if len(fit) < 10 or len(test) == 0:
            continue
        xs = standard(z, np.isin(np.arange(len(z)), fit))
        inner = (np.arange(len(fit)) * (BLOCKS - 1)) // len(fit)
        out[block == b] = fit_head(xs[fit], targets[fit], inner).predict(xs[test])
    return out


def crossed_r2(z: np.ndarray, targets: np.ndarray) -> list[float | None]:
    keep = np.ones(len(z), dtype=bool)
    return fact_r2(crossed(z, targets, keep), targets)


def crossed_probe(z: np.ndarray, truth: np.ndarray, moving: np.ndarray) -> float:
    predicted = np.clip(crossed(z, truth[:, None], moving)[:, 0], 0.0, 1.0)
    found = truth[moving]
    known = ~np.isnan(predicted)
    return float(np.mean((predicted[known] - found[known]) ** 2))


def blocked_probe(z: np.ndarray, truth: np.ndarray, fit: np.ndarray, test: np.ndarray) -> float:
    xs = standard(z, fit)
    folds = (np.arange(fit.sum()) * 5) // fit.sum()
    predicted = np.clip(fit_head(xs[fit], truth[fit][:, None], folds).predict(xs[test])[:, 0], 0.0, 1.0)
    return float(np.mean((predicted - truth[test]) ** 2))


def latents_for(folder: Path, name: str, rate: float, decode: float, streams: list[Stream]) -> tuple[list[np.ndarray], list[np.ndarray], dict[str, object], list[int]]:
    state, starts = run_state(folder, name)
    config = state["config"]
    if not isinstance(config, dict):
        raise ValueError("a run state has no config")
    picked = [k for k, s in enumerate(starts) if s.rate == rate and s.decode == decode]
    learned, untrained = [], []
    for stream, k in zip(streams, picked, strict=True):
        scaled, _, _ = scaled_moments(stream, state, k)
        learned.append(latent(encoder_of(state, k), scaled))
        untrained.append(latent(untrained_encoder(Config(**config), starts[k].seed), scaled))
    return learned, untrained, state, picked


def path_check(streams: list[Stream], states: dict[str, list[np.ndarray]], names: list[str], cold_state: dict[str, object], cold_index: list[int]) -> dict[str, object]:
    r2: dict[str, list[list[float | None]]] = {k: [] for k in states}
    probes: dict[str, list[float]] = {k: [] for k in [*states, "raw"]}
    crossed_probes: dict[str, list[float]] = {k: [] for k in [*states, "raw"]}
    for s, stream in enumerate(streams):
        scaled, seconds, machines = scaled_moments(stream, cold_state, cold_index[s])
        fit, test = seconds < FIT_END, (seconds >= TEST[0]) & (seconds < TEST[1])
        moving = scored_of(stream.stage, stream.valid)[seconds, machines]
        truth = stream.truths[seconds, machines, 0]
        for key, found in states.items():
            r2[key].append(crossed_r2(found[s], scaled))
            probes[key].append(blocked_probe(found[s], truth, fit & moving, test & moving) if (test & moving).any() else float("nan"))
            crossed_probes[key].append(crossed_probe(found[s], truth, moving))
        probes["raw"].append(blocked_probe(scaled, truth, fit & moving, test & moving) if (test & moving).any() else float("nan"))
        crossed_probes["raw"].append(crossed_probe(scaled, truth, moving))
    mean_r2 = {k: [float(np.mean([v for v in col if v is not None])) if any(v is not None for v in col) else None for col in zip(*rows, strict=True)]
               for k, rows in r2.items()}
    return {"names": names, "r2": mean_r2, "r2_each": r2, "blocked_probe": {k: float(np.nanmean(v)) for k, v in probes.items()},
            "blocked_probe_each": {k: v for k, v in probes.items()}, "blocked_probe_crossed": {k: float(np.mean(v)) for k, v in crossed_probes.items()},
            "blocked_probe_crossed_each": {k: v for k, v in crossed_probes.items()}}


def main() -> None:
    cli = argparse.ArgumentParser(description="The three cause checks on the tuning streams")
    cli.add_argument("--folder", type=Path, default=Path("data/live-01"))
    cli.add_argument("--recordings", type=Path, default=Path("data/motion-02"))
    args = cli.parse_args()
    folder = args.folder
    streams = [read_stream(folder, c, TUNING_EPISODE) for c in TUNING_CITIES]
    truths = np.stack([s.truths for s in streams])
    scored = np.stack([scored_of(s.stage, s.valid) for s in streams])
    errors = {name: errors_by_rate(folder, name, truths, scored) for name in ("tune3-raw", "tune2", "cause-labels", "cause-both", "cause-sigreg256", "cause-latent32")}
    best = {name: min(found, key=lambda key: float(found[key].mean())) for name, found in errors.items()}
    pick = {name: errors[name][best[name]] for name in errors}
    cold = errors["tune2"]["r0.001-m0.5"]
    check1 = {"labels_vs_raw": compared(pick["cause-labels"], pick["tune3-raw"], GROUPS, 0.95, DRAWS, 0),
              "both_vs_labels": compared(pick["cause-both"], pick["cause-labels"], GROUPS, 0.95, DRAWS, 0),
              "both_vs_raw": compared(pick["cause-both"], pick["tune3-raw"], GROUPS, 0.95, DRAWS, 0),
              "labels_vs_cold": compared(pick["cause-labels"], cold, GROUPS, 0.95, DRAWS, 0)}
    check3 = {"sigreg256_vs_cold": compared(pick["cause-sigreg256"], cold, GROUPS, 0.95, DRAWS, 0),
              "latent32_vs_cold": compared(pick["cause-latent32"], cold, GROUPS, 0.95, DRAWS, 0)}
    names = frame_names(args.recordings)
    cold_learned, untrained, cold_state, cold_index = latents_for(folder, "tune2", 1e-3, 0.5, streams)
    labels_rate = float(best["cause-labels"].split("-")[0][1:])
    labels_learned, _, _, _ = latents_for(folder, "cause-labels", labels_rate, 0.0, streams)
    sig_learned, _, sig_state, _ = latents_for(folder, "cause-sigreg256", 1e-3, 0.5, streams)
    narrow_learned, _, narrow_state, _ = latents_for(folder, "cause-latent32", 1e-3, 0.5, streams)
    path = path_check(streams, {"untrained": untrained, "cold": cold_learned, "labels": labels_learned, "sigreg256": sig_learned, "latent32": narrow_learned},
                      names, cold_state, cold_index)
    ranks = {}
    for name, state, index in (("cold", cold_state, cold_index), ("sigreg256", sig_state, list(range(12))), ("latent32", narrow_state, list(range(12)))):
        health = json.loads(str(state["health"]))
        last = health[-1]["rank"]
        ranks[name] = float(np.median([last[k] for k in index]))
    result = {"best_rates": best, "mean_errors": {n: {k: float(v.mean()) for k, v in found.items()} for n, found in errors.items()}, "check1": check1,
              "check3": check3, "rank_at_60": ranks, "path": path}
    (folder / "causes.json").write_text(json.dumps(result, indent=1) + "\n")
    print(json.dumps({k: v for k, v in result.items() if k != "path"}, indent=1))


if __name__ == "__main__":
    main()
