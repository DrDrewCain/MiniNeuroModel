from __future__ import annotations

import argparse
import copy
import hashlib
import json
import math
import os
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import TypedDict

import numpy as np
import torch
from torch import nn

from src.world.heads import PENALTIES, Scaler, ridge_weights
from src.world.jepa import Encoder, Predictor, sigreg, unit_directions
from src.world.motion import input_columns, load_motion
from src.world.readouts import AHEAD, BINARY, CONTEXT, HORIZONS, TARGETS, Table, brier, episode_block, judge, nearest_at_anchor, rank_score, target_index
from src.world.trips import Matrix

HELD = ("boston", "kyiv", "mexico-city", "sydney")
TRAIN_EVERY, TEST_EVERY = 10, 5
SHARES = {"tenth": 0.1, "third": 1 / 3, "all": 1.0}
LAMBDA = 0.05
LATENT = 64
REGULAR = len(TARGETS) - 1
ARRIVE = target_index("arrive")
SENSE_RADIUS_M = 20.0


@dataclass(frozen=True)
class Data:
    frames: np.ndarray
    paces: Matrix
    targets: Matrix
    baselines: Matrix
    cities: np.ndarray
    seeds: np.ndarray
    episodes: np.ndarray
    speed_column: int
    pace_column: int

    def inputs(self, rows: np.ndarray) -> Matrix:
        out: Matrix = np.concatenate([self.frames[rows, :CONTEXT].reshape(len(rows), -1).astype(np.float64), self.paces[rows]], axis=1)
        return out

    def later(self, rows: np.ndarray, k: int) -> Matrix:
        out: Matrix = self.frames[rows, k: k + CONTEXT].reshape(len(rows), -1).astype(np.float64)
        return out


@dataclass(frozen=True)
class Fitted:
    weights: Matrix
    inputs: Scaler
    targets: Scaler
    penalty: float


def validation(data: Data, rows: np.ndarray) -> np.ndarray:
    held: np.ndarray = data.seeds[rows] % 7 == 3
    return held


def chunks(rows: np.ndarray, size: int) -> list[np.ndarray]:
    return [rows[i: i + size] for i in range(0, len(rows), size)]


def chunked_scaler(values: list[Matrix]) -> Scaler:
    count = sum(np.isfinite(v).sum(0) for v in values)
    total = sum(np.nansum(v, 0) for v in values)
    mean = total / np.maximum(count, 1)
    spread = np.sqrt(sum(np.nansum((v - mean) ** 2, 0) for v in values) / np.maximum(count, 1))
    return Scaler(mean=mean, scale=np.where(spread > 1e-9, spread, 1.0))


def normal_equations(data: Data, rows: np.ndarray, inputs: Scaler, targets: Scaler, chunk: int) -> tuple[Matrix, Matrix, Matrix, Matrix]:
    width = len(inputs.mean)
    xtx, xty = np.zeros((width, width)), np.zeros((width, REGULAR))
    atx, aty = np.zeros((width, width)), np.zeros((width, 1))
    for part in chunks(rows, chunk):
        sx, sy = inputs.apply(data.inputs(part)), targets.apply(data.targets[part])
        xtx += sx.T @ sx
        xty += sx.T @ sy[:, :REGULAR]
        known = np.isfinite(sy[:, ARRIVE])
        atx += sx[known].T @ sx[known]
        aty += sx[known].T @ sy[known][:, [ARRIVE]]
    return xtx, xty, atx, aty


def solve(xtx: Matrix, xty: Matrix, penalty: float) -> Matrix:
    out: Matrix = np.linalg.solve(xtx + penalty * np.eye(len(xtx)), xty)
    return out


def validation_error(data: Data, rows: np.ndarray, inputs: Scaler, targets: Scaler, weights: Matrix, chunk: int) -> float:
    total, count = 0.0, 0
    for part in chunks(rows, chunk):
        sy = targets.apply(data.targets[part])
        error = np.abs(inputs.apply(data.inputs(part)) @ weights - sy)
        total += float(np.nansum(error))
        count += int(np.isfinite(error).sum())
    return total / max(count, 1)


def fit_chunked_ridge(data: Data, rows: np.ndarray, chunk: int = 20000) -> Fitted:
    held = validation(data, rows)
    train, check = rows[~held], rows[held]
    inputs = chunked_scaler([data.inputs(part) for part in chunks(train, chunk)])
    targets = chunked_scaler([data.targets[part] for part in chunks(train, chunk)])
    xtx, xty, atx, aty = normal_equations(data, train, inputs, targets, chunk)
    best: tuple[float, float, Matrix] | None = None
    for penalty in PENALTIES:
        weights = np.concatenate([solve(xtx, xty, penalty), solve(atx, aty, penalty)], axis=1)
        error = validation_error(data, check, inputs, targets, weights, chunk) if len(check) else 0.0
        if best is None or error < best[0]:
            best = (error, penalty, weights)
    if best is None:
        raise ValueError("No penalty tried")
    return Fitted(weights=best[2], inputs=inputs, targets=targets, penalty=best[1])


def ridge_predictions(fitted: Fitted, data: Data, rows: np.ndarray, chunk: int = 20000) -> Matrix:
    parts = [fitted.targets.invert(fitted.inputs.apply(data.inputs(part)) @ fitted.weights) for part in chunks(rows, chunk)]
    out: Matrix = np.concatenate(parts) if parts else np.zeros((0, len(TARGETS)))
    return out


def cv_predictions(data: Data, rows: np.ndarray, top_speed: float) -> Matrix:
    rate = data.baselines[rows, 0]
    out: Matrix = np.full((len(rows), len(TARGETS)), np.nan)
    for i, k in enumerate(HORIZONS):
        out[:, target_index(f"blocked_{k}")] = rate * k
        out[:, target_index(f"stop_{k}")] = 1 - (1 - rate) ** k
        out[:, target_index(f"progress_{k}")] = top_speed * data.paces[rows, :k].sum(1)
        out[:, target_index(f"close_{k}")] = data.baselines[rows, 1 + i]
    return out


def top_speed(data: Data, rows: np.ndarray) -> float:
    return float(np.quantile(data.frames[rows, CONTEXT - 1, data.speed_column].astype(np.float64), 0.99))


Scores = dict[str, dict[str, float]]


def readout_scores(predicted: Matrix, truth: Matrix) -> Scores:
    out: Scores = {}
    for k in HORIZONS:
        stop, close = target_index(f"stop_{k}"), target_index(f"close_{k}")
        blocked, progress = target_index(f"blocked_{k}"), target_index(f"progress_{k}")
        stopped = truth[:, blocked] > 0
        out[f"stop_{k}"] = {"brier": brier(predicted[:, stop], truth[:, stop]), "rank": rank_score(predicted[:, stop], truth[:, stop]), "base_rate": float(truth[:, stop].mean())}
        out[f"blocked_{k}"] = {"mae_when_stopped": float(np.abs(predicted[stopped, blocked] - truth[stopped, blocked]).mean()) if stopped.any() else float("nan"),
                               "stopped_rows": float(stopped.sum())}
        out[f"progress_{k}"] = {"mae": float(np.abs(predicted[:, progress] - truth[:, progress]).mean())}
        out[f"close_{k}"] = {"brier": brier(predicted[:, close], truth[:, close]), "rank": rank_score(predicted[:, close], truth[:, close]), "base_rate": float(truth[:, close].mean())}
    known = np.isfinite(truth[:, ARRIVE]) & np.isfinite(predicted[:, ARRIVE])
    error = np.abs(predicted[known, ARRIVE] - truth[known, ARRIVE])
    out["arrive"] = {"mae": float(error.mean()) if known.any() else float("nan"), "median": float(np.median(error)) if known.any() else float("nan"), "rows": float(known.sum())}
    return out


class Measured(TypedDict):
    pooled: Scores
    by_city: dict[str, Scores]


def measure(predicted: Matrix, data: Data, rows: np.ndarray) -> Measured:
    truth, cities = data.targets[rows], data.cities[rows]
    return {"pooled": readout_scores(predicted, truth),
            "by_city": {str(city): readout_scores(predicted[cities == city], truth[cities == city]) for city in sorted(set(cities.tolist()))}}


class Part(TypedDict):
    rows: int
    arms: dict[str, list[Scores]]


def by_surroundings(predicted: dict[str, list[Matrix]], data: Data, rows: np.ndarray, nearest: np.ndarray) -> dict[str, Part]:
    crowded = nearest[rows] <= SENSE_RADIUS_M
    return {part: Part(rows=int(mask.sum()), arms={arm: [measure(p[mask], data, rows[mask])["pooled"] for p in runs] for arm, runs in predicted.items()})
            for part, mask in (("crowded", crowded), ("clear", ~crowded))}


def chosen_episodes(names: list[str], share: float) -> list[str]:
    ordered = sorted(set(names), key=lambda name: hashlib.sha256(name.encode()).hexdigest())
    return sorted(ordered[: max(1, round(share * len(ordered)))])


class Readout(nn.Module):
    def __init__(self, inputs: int, context: int, weights: Matrix, latent: bool):
        super().__init__()
        self.context, self.latent = context, latent
        self.linear = nn.Linear(inputs, len(TARGETS))
        with torch.no_grad():
            self.linear.weight.copy_(torch.tensor(weights.T, dtype=torch.float32))
            self.linear.bias.zero_()
        extra = LATENT * (1 + len(HORIZONS)) if latent else 0
        self.encoder = Encoder(context, LATENT) if latent else None
        self.predictor = Predictor(LATENT, actions=1) if latent else None
        self.mlp = nn.Sequential(nn.Linear(inputs + extra, 256), nn.GELU(), nn.Linear(256, 256), nn.GELU(), nn.Linear(256, len(TARGETS)))
        last = self.mlp[-1]
        if isinstance(last, nn.Linear):
            with torch.no_grad():
                last.weight.zero_()
                last.bias.zero_()

    def rollout(self, x: torch.Tensor, paces: torch.Tensor) -> tuple[torch.Tensor, list[torch.Tensor]]:
        if self.encoder is None or self.predictor is None:
            raise ValueError("This readout has no latent")
        z = self.encoder(x[:, : self.context])
        rolled, kept = z, []
        for step in range(1, max(HORIZONS) + 1):
            rolled = self.predictor(rolled, paces[:, step - 1: step])
            if step in HORIZONS:
                kept.append(rolled)
        return z, kept

    def head(self, x: torch.Tensor, z: torch.Tensor, kept: list[torch.Tensor]) -> torch.Tensor:
        out: torch.Tensor = self.linear(x) + self.mlp(torch.cat([x, z, *kept], dim=1))
        return out

    def forward(self, x: torch.Tensor, paces: torch.Tensor) -> torch.Tensor:
        if not self.latent:
            out: torch.Tensor = self.linear(x) + self.mlp(x)
            return out
        z, kept = self.rollout(x, paces)
        return self.head(x, z, kept)


@dataclass
class Run:
    arm: str
    model: Readout
    optimizer: torch.optim.Optimizer
    inputs: Scaler
    targets: Scaler
    step: int
    best: float
    since: int
    best_state: dict[str, torch.Tensor]
    picker: np.random.Generator
    generator: torch.Generator
    done: bool


def fresh(arm: str, data: Data, ridge: Fitted, seed: int) -> Run:
    torch.manual_seed(seed)
    width = len(ridge.inputs.mean)
    model = Readout(width, CONTEXT * data.frames.shape[2], ridge.weights, latent=arm == "R2")
    trained = model.linear.parameters() if arm == "R0abs" else model.parameters()
    optimizer = torch.optim.AdamW(trained, lr=1e-3, weight_decay=1e-4)
    return Run(arm=arm, model=model, optimizer=optimizer, inputs=ridge.inputs, targets=ridge.targets, step=0, best=float("inf"), since=0,
               best_state=copy.deepcopy(model.state_dict()), picker=np.random.default_rng(seed), generator=torch.Generator().manual_seed(seed), done=False)


def save(run: Run, path: Path) -> None:
    state = {"model": run.model.state_dict(), "optimizer": run.optimizer.state_dict(), "step": run.step, "best": run.best, "since": run.since,
             "best_state": run.best_state, "picker": json.dumps(run.picker.bit_generator.state), "generator": run.generator.get_state(), "done": run.done}
    torch.save(state, path.with_suffix(".tmp"))
    path.with_suffix(".tmp").replace(path)


def load_or_fresh(arm: str, data: Data, rows: np.ndarray, ridge: Fitted, seed: int, checkpoint: Path) -> Run:
    run = fresh(arm, data, ridge, seed)
    if not checkpoint.exists():
        return run
    state = torch.load(checkpoint, weights_only=False)
    run.model.load_state_dict(state["model"])
    run.optimizer.load_state_dict(state["optimizer"])
    run.picker.bit_generator.state = json.loads(state["picker"])
    run.generator.set_state(state["generator"])
    run.step, run.best, run.since, run.done = int(state["step"]), float(state["best"]), int(state["since"]), bool(state["done"])
    run.best_state = dict(state["best_state"])
    return run


def tensor(values: Matrix) -> torch.Tensor:
    return torch.tensor(values, dtype=torch.float32)


def batch_tensors(run: Run, data: Data, rows: np.ndarray) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor]:
    x = tensor(run.inputs.apply(data.inputs(rows)))
    y = tensor(run.targets.apply(data.targets[rows]))
    return x, tensor(data.paces[rows]), y


BINARY_COLUMNS = torch.tensor([name in BINARY for name in TARGETS])


def readout_loss(predicted: torch.Tensor, truth: torch.Tensor) -> torch.Tensor:
    known = torch.isfinite(truth)
    filled = torch.where(known, truth, predicted.detach())
    error = torch.where(BINARY_COLUMNS, (predicted - filled) ** 2, (predicted - filled).abs())
    per_column = (error * known).sum(0) / known.sum(0).clamp(min=1)
    out: torch.Tensor = per_column.mean()
    return out


def latent_loss(run: Run, data: Data, rows: np.ndarray, z: torch.Tensor, kept: list[torch.Tensor]) -> torch.Tensor:
    if run.model.encoder is None:
        return z.new_zeros(())
    width = run.model.context
    later = np.concatenate([data.later(rows, k) for k in HORIZONS])
    scaled = (later - run.inputs.mean[:width]) / run.inputs.scale[:width]
    goals = run.model.encoder(tensor(scaled)).reshape(len(HORIZONS), len(rows), -1)
    prediction = ((torch.stack(kept) - goals) ** 2).mean()
    regular = sigreg(z, unit_directions(z.size(1), 256, run.generator))
    out: torch.Tensor = (1 - LAMBDA) * prediction + LAMBDA * regular
    return out


def step_once(run: Run, data: Data, train: np.ndarray, batch: int) -> None:
    rows = run.picker.choice(train, size=min(batch, len(train)), replace=False)
    x, paces, y = batch_tensors(run, data, rows)
    run.model.train()
    if run.model.latent:
        z, kept = run.model.rollout(x, paces)
        loss = readout_loss(run.model.head(x, z, kept), y) + latent_loss(run, data, rows, z, kept)
    else:
        loss = readout_loss(run.model(x, paces), y)
    run.optimizer.zero_grad()
    loss.backward()
    run.optimizer.step()
    run.step += 1


@torch.no_grad()
def check_score(run: Run, data: Data, check: np.ndarray) -> float:
    run.model.eval()
    total = 0.0
    for part in chunks(check, 4096):
        x, paces, y = batch_tensors(run, data, part)
        total += float(readout_loss(run.model(x, paces), y)) * len(part)
    return total / max(len(check), 1)


PATIENCE = 6
CHECK_ROWS = 20000


def check_rows(data: Data, rows: np.ndarray, size: int = CHECK_ROWS) -> np.ndarray:
    held: np.ndarray = rows[validation(data, rows)]
    if len(held) <= size:
        return held
    picked: np.ndarray = np.sort(np.random.default_rng(0).choice(held, size=size, replace=False))
    return picked


def train_piece(run: Run, data: Data, rows: np.ndarray, budget: float, checkpoint: Path, max_steps: int = 30000, batch: int = 512, every: int = 250,
                began: float | None = None) -> bool:
    start = time.monotonic() if began is None else began
    train, check = rows[~validation(data, rows)], check_rows(data, rows)
    if len(check) == 0:
        check = train[:2000]
    if run.step == 0 and math.isinf(run.best):
        run.best, run.best_state = check_score(run, data, check), copy.deepcopy(run.model.state_dict())
    run.done = run.step >= max_steps or run.since >= PATIENCE
    while not run.done:
        if time.monotonic() - start > budget:
            save(run, checkpoint)
            return False
        step_once(run, data, train, batch)
        if run.step % every == 0 or run.step >= max_steps:
            score = check_score(run, data, check)
            if score < run.best:
                run.best, run.since, run.best_state = score, 0, copy.deepcopy(run.model.state_dict())
            else:
                run.since += 1
            run.done = run.step >= max_steps or run.since >= PATIENCE
            save(run, checkpoint)
    run.model.load_state_dict(run.best_state)
    save(run, checkpoint)
    return True


@torch.no_grad()
def run_predictions(run: Run, data: Data, rows: np.ndarray) -> Matrix:
    run.model.eval()
    parts = []
    for part in chunks(rows, 4096):
        x, paces, _ = batch_tensors(run, data, part)
        parts.append(run.targets.invert(run.model(x, paces).double().numpy()))
    out: Matrix = np.concatenate(parts)
    return out


def cache_episode(path: Path, out: Path) -> dict[str, object]:
    motion = load_motion([path])
    place = motion.sequences[0].place
    every = TEST_EVERY if place in HELD else TRAIN_EVERY
    blocks = [episode_block(seq.rows, motion.fields, motion.privileged, every) for seq in motion.sequences]
    columns = input_columns(motion.fields, motion.privileged)
    speed_column, pace_column = columns.index(motion.fields.index("speed")), columns.index(motion.fields.index("pace"))
    np.savez_compressed(out.with_suffix(".tmp.npz"), frames=np.concatenate([b.frames for b in blocks]), paces=np.concatenate([b.paces for b in blocks]),
             targets=np.concatenate([b.targets for b in blocks]), baselines=np.concatenate([b.baselines for b in blocks]),
             city=np.array(place), seed=np.array(motion.sequences[0].seed), speed_column=np.array(speed_column), pace_column=np.array(pace_column))
    out.with_suffix(".tmp.npz").replace(out)
    return {"episode": path.name, "anchors": int(sum(len(b.anchors) for b in blocks))}


def cache_all(source: Path, cache: Path, budget: float) -> dict[str, object]:
    began, made = time.monotonic(), 0
    broken: list[str] = []
    cache.mkdir(parents=True, exist_ok=True)
    for path in sorted(source.glob("rover-*.json.gz")):
        out = cache / (path.name.removesuffix(".json.gz") + ".npz")
        if out.exists():
            continue
        if time.monotonic() - began > budget:
            break
        try:
            cache_episode(path, out)
            made += 1
        except (OSError, EOFError, ValueError) as error:
            broken.append(f"{path.name}: {type(error).__name__} {error}")
    left = sum(1 for p in source.glob("rover-*.json.gz") if not (cache / (p.name.removesuffix(".json.gz") + ".npz")).exists())
    return {"made": made, "unreadable": broken, "left": left}


def paces_known_now(frames: np.ndarray, pace_column: int) -> Matrix:
    now: Matrix = np.repeat(frames[:, CONTEXT - 1, pace_column].astype(np.float64)[:, None], AHEAD, axis=1)
    return now


CACHED = ("frames", "paces", "targets", "baselines", "city", "seed", "speed_column", "pace_column")


def city_of(path: Path) -> str:
    with np.load(path) as z:
        return str(z["city"])


def read_cached(path: Path) -> dict[str, np.ndarray]:
    with np.load(path) as z:
        return {name: z[name] for name in CACHED}


def load_data(cache: Path, held: bool, share: float = 1.0, paces: str = "now") -> Data:
    paths = {p.stem: p for p in sorted(cache.glob("rover-*.npz"))}
    wanted = [name for name, path in paths.items() if (city_of(path) in HELD) == held]
    if not held:
        wanted = chosen_episodes(wanted, share)
    parts = [read_cached(paths[name]) for name in wanted]
    sizes = [len(z["targets"]) for z in parts]
    frames, pace_column = np.concatenate([z["frames"] for z in parts]), int(parts[0]["pace_column"])
    return Data(frames=frames, paces=np.concatenate([z["paces"] for z in parts]) if paces == "future" else paces_known_now(frames, pace_column),
                targets=np.concatenate([z["targets"] for z in parts]), baselines=np.concatenate([z["baselines"] for z in parts]),
                cities=np.concatenate([np.full(n, str(z["city"])) for z, n in zip(parts, sizes, strict=True)]),
                seeds=np.concatenate([np.full(n, int(z["seed"])) for z, n in zip(parts, sizes, strict=True)]),
                episodes=np.concatenate([np.full(n, name) for name, n in zip(wanted, sizes, strict=True)]), speed_column=int(parts[0]["speed_column"]),
                pace_column=pace_column)


def write(path: Path, value: object) -> None:
    path.with_suffix(".tmp").write_text(json.dumps(value, indent=1) + "\n")
    path.with_suffix(".tmp").replace(path)


def ridge_step(cache: Path, out: Path, share_name: str, paces: str) -> dict[str, object]:
    train = load_data(cache, held=False, share=SHARES[share_name], paces=paces)
    rows = np.arange(len(train.targets))
    fitted = fit_chunked_ridge(train, rows)
    np.savez(out / f"ridge-{share_name}.npz", weights=fitted.weights, x_mean=fitted.inputs.mean, x_scale=fitted.inputs.scale,
             y_mean=fitted.targets.mean, y_scale=fitted.targets.scale, penalty=np.array(fitted.penalty))
    test = load_data(cache, held=True, paces=paces)
    test_rows = np.arange(len(test.targets))
    result: dict[str, object] = {"arm": "R0", "share": share_name, "paces": paces, "penalty": fitted.penalty, "train_rows": len(rows), "test_rows": len(test_rows),
                                 "train_episodes": len(set(train.episodes.tolist())), **measure(ridge_predictions(fitted, test, test_rows), test, test_rows)}
    write(out / f"R0-{share_name}.json", result)
    if share_name == "all":
        speed = top_speed(train, rows)
        write(out / "CV.json", {"arm": "CV", "paces": paces, "top_speed": speed, **measure(cv_predictions(test, test_rows, speed), test, test_rows)})
    return {"arm": "R0", "share": share_name, "penalty": fitted.penalty, "train_rows": len(rows), "test_rows": len(test_rows)}


def load_ridge(out: Path, share_name: str) -> Fitted:
    with np.load(out / f"ridge-{share_name}.npz") as z:
        return Fitted(weights=z["weights"], inputs=Scaler(mean=z["x_mean"], scale=z["x_scale"]), targets=Scaler(mean=z["y_mean"], scale=z["y_scale"]),
                      penalty=float(z["penalty"]))


def arm_step(cache: Path, out: Path, arm: str, share_name: str, seed: int, budget: float, began: float, steps: int, paces: str) -> dict[str, object]:
    result_path = out / f"{arm}-{share_name}-s{seed}.json"
    if result_path.exists():
        return {"arm": arm, "share": share_name, "seed": seed, "done": True}
    train = load_data(cache, held=False, share=SHARES[share_name], paces=paces)
    rows = np.arange(len(train.targets))
    checkpoint = out / f"{arm}-{share_name}-s{seed}.pt"
    run = load_or_fresh(arm, train, rows, load_ridge(out, share_name), seed, checkpoint)
    if not train_piece(run, train, rows, budget, checkpoint, max_steps=steps, began=began):
        return {"arm": arm, "share": share_name, "seed": seed, "paused_at": run.step, "best": run.best}
    test = load_data(cache, held=True, paces=paces)
    test_rows = np.arange(len(test.targets))
    ended = "patience" if run.since >= PATIENCE else "cap"
    write(result_path, {"arm": arm, "share": share_name, "seed": seed, "paces": paces, "steps": run.step, "ended": ended, "best_check": run.best, **measure(run_predictions(run, test, test_rows), test, test_rows)})
    return {"arm": arm, "share": share_name, "seed": seed, "steps": run.step, "done": True}


def trained_run(arm: str, data: Data, rows: np.ndarray, ridge: Fitted, seed: int, checkpoint: Path) -> Run:
    if not checkpoint.exists():
        raise FileNotFoundError(f"{checkpoint} was never trained")
    return load_or_fresh(arm, data, rows, ridge, seed, checkpoint)


def surroundings_step(cache: Path, out: Path, source: Path, share_name: str) -> dict[str, object]:
    test = load_data(cache, held=True, paces="now")
    rows = np.arange(len(test.targets))
    motion = load_motion(sorted(source.glob("rover-*.json.gz"))[:1])
    nearest = nearest_at_anchor(test.frames, motion.fields, motion.privileged)
    ridge, top_speed = load_ridge(out, share_name), float(json.loads((out / "CV.json").read_text())["top_speed"])
    learned = [run_predictions(trained_run("R1", test, rows, ridge, seed, out / f"R1-{share_name}-s{seed}.pt"), test, rows) for seed in (1, 2, 3)]
    return {"share": share_name, "sense_radius_m": SENSE_RADIUS_M, "parts": by_surroundings({"CV": [cv_predictions(test, rows, top_speed)], "R1": learned}, test, rows, nearest)}


READOUTS = {"blocked": ("stop", "brier"), "progress": ("progress", "mae"), "close": ("close", "brier")}
Result = dict[str, object]


def scores_in(result: Result, scope: str) -> dict[str, object]:
    found = result.get("pooled") if scope == "pooled" else result.get("by_city")
    if scope != "pooled" and isinstance(found, dict):
        found = found.get(scope)
    if not isinstance(found, dict):
        raise ValueError(f"{result.get('arm')} has no scores for {scope}")
    return found


def value_of(result: Result, scope: str, name: str, metric: str) -> float:
    entry = scores_in(result, scope).get(name)
    value = entry.get(metric) if isinstance(entry, dict) else None
    if not isinstance(value, (int, float)):
        raise ValueError(f"{result.get('arm')} has no {metric} for {name}")
    return float(value)


def readout_table(results: list[Result], scope: str, k: int, share: str = "all") -> Table:
    table: Table = {}
    for readout, (name, metric) in READOUTS.items():
        arms: dict[str, list[float]] = {}
        for result in results:
            arm = str(result.get("arm"))
            if arm != "CV" and result.get("share") != share:
                continue
            arms.setdefault(arm, []).append(value_of(result, scope, f"{name}_{k}", metric))
        table[f"{readout}_{k}"] = arms
    return table


def verdicts(results: list[Result], scope: str, share: str = "all") -> dict[str, object]:
    out: dict[str, object] = {}
    arms = {str(r.get("arm")) for r in results if r.get("share") == share or r.get("arm") == "CV"}
    if {"R0", "CV", "R1"} <= arms:
        opponents = tuple(arm for arm in ("R0", "CV", "R0abs") if arm in arms)
        out["R1_earns"] = judge(readout_table(results, scope, 3, share), "R1", opponents, need=2)
    if {"R1", "R2"} <= arms:
        out["latent_earns"] = judge(readout_table(results, scope, 3, share) | readout_table(results, scope, 5, share), "R2", ("R1",), need=1)
    return out


def mean_row(results: list[Result], scope: str) -> dict[str, float]:
    row: dict[str, float] = {}
    for k in (1, 3, 5, 8):
        for name, metric in (("stop", "brier"), ("stop", "rank"), ("stop", "base_rate"), ("progress", "mae"), ("close", "brier"), ("close", "rank"), ("close", "base_rate")):
            row[f"{name}_{k}_{metric}"] = round(float(np.mean([value_of(r, scope, f"{name}_{k}", metric) for r in results])), 4)
    row["arrive_mae"] = round(float(np.mean([value_of(r, scope, "arrive", "mae") for r in results])), 2)
    return row


def city_names(result: Result) -> list[str]:
    found = result.get("by_city")
    return [str(city) for city in found] if isinstance(found, dict) else []


def summary(out: Path) -> dict[str, object]:
    results: list[Result] = [json.loads(p.read_text()) for p in sorted(out.glob("*.json"))]
    cities = sorted({city for r in results for city in city_names(r)})
    groups: dict[str, list[Result]] = {}
    for r in results:
        groups.setdefault(f"{r.get('arm')}-{r.get('share', '')}", []).append(r)
    return {"means": {name: {"runs": [[r.get("seed"), r.get("steps"), r.get("ended")] for r in rs], **mean_row(rs, "pooled")} for name, rs in sorted(groups.items())},
            "means_by_city": {city: {name: mean_row(rs, city) for name, rs in sorted(groups.items())} for city in cities},
            "verdicts": {"pooled": verdicts(results, "pooled")} | {city: verdicts(results, city) for city in cities},
            "curve": {share: verdicts(results, "pooled", share) for share in SHARES}}


THREAD_VARIABLES = ("OMP_NUM_THREADS", "VECLIB_MAXIMUM_THREADS", "OPENBLAS_NUM_THREADS")


def limit_threads() -> None:
    for name in THREAD_VARIABLES:
        value = os.environ.get(name)
        if value is None or not value.isdigit() or int(value) > 3:
            sys.exit(f"Set {name} to 3 or fewer before running; found {value!r}")
    torch.set_num_threads(3)
    torch.set_num_interop_threads(1)


def parser() -> argparse.ArgumentParser:
    cli = argparse.ArgumentParser(description="Readouts-01: supervised readouts of the sensed future, with and without a latent teacher")
    cli.add_argument("--data", type=Path, default=Path("data/motion-02"))
    cli.add_argument("--cache", type=Path, default=Path("data/readouts-01/cache"))
    cli.add_argument("--out", type=Path, default=Path("data/readouts-01"))
    cli.add_argument("--step", choices=("cache", "ridge", "arm", "summary", "surroundings"), required=True)
    cli.add_argument("--arm", choices=("R0abs", "R1", "R2"), default="R1")
    cli.add_argument("--share", choices=tuple(SHARES), default="all")
    cli.add_argument("--seed", type=int, default=1)
    cli.add_argument("--budget", type=float, default=200.0)
    cli.add_argument("--steps", type=int, default=4000)
    cli.add_argument("--paces", choices=("now", "future"), default="now")
    return cli


def main() -> None:
    limit_threads()
    args = parser().parse_args()
    began = time.monotonic()
    args.out.mkdir(parents=True, exist_ok=True)
    if args.step == "cache":
        print(json.dumps(cache_all(args.data, args.cache, args.budget)), flush=True)
        return
    if args.step == "ridge":
        print(json.dumps(ridge_step(args.cache, args.out, args.share, args.paces)), flush=True)
        return
    if args.step == "summary":
        print(json.dumps(summary(args.out), indent=1), flush=True)
        return
    if args.step == "surroundings":
        print(json.dumps(surroundings_step(args.cache, args.out, args.data, args.share), indent=1), flush=True)
        return
    print(json.dumps(arm_step(args.cache, args.out, args.arm, args.share, args.seed, args.budget, began, args.steps, args.paces)), flush=True)


if __name__ == "__main__":
    main()
