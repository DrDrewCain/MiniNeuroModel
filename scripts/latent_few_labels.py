from __future__ import annotations

import argparse
import copy
import json
import math
import time
from dataclasses import asdict, dataclass, replace
from pathlib import Path

import numpy as np
import torch
from torch import nn

from scripts.collapse_experiment import SURROUNDINGS
from scripts.readouts_experiment import HELD, TEST_EVERY, city_of, limit_threads
from src.world.heads import fit_ridge
from src.world.jepa import Encoder, Predictor, effective_rank, sigreg, unit_directions
from src.world.latent_health import (FIRST_SETTINGS, FRAME, Health, Setting, chosen_setting, fact_r2, fit_pca, last_setting, mean_r2, rounded_rows,
                                     second_settings)
from src.world.live_stream import Moments, sequence_moments
from src.world.motion import input_columns, load_motion
from src.world.readouts import CONTEXT, HORIZONS, target_index
from src.world.trips import Matrix

PATIENCE = 6
CHECK_ROWS = 20000
PROBE_ROWS = 20000
PCA_ROWS = 50000
DIRECTIONS = 256
LAST_LABEL_SEED = 25


@dataclass(frozen=True)
class TrainSet:
    frames: np.ndarray
    seeds: np.ndarray
    pace_column: int
    mean: Matrix
    scale: Matrix


class Watcher(nn.Module):
    def __init__(self, setting: Setting):
        super().__init__()
        self.encoder = Encoder(setting.context * FRAME, setting.latent, setting.width)
        self.predictor = Predictor(setting.latent, actions=1, width=setting.width)


@dataclass
class WatchRun:
    setting: Setting
    model: Watcher
    optimizer: torch.optim.Optimizer
    step: int
    best: float
    since: int
    best_state: dict[str, torch.Tensor]
    picker: np.random.Generator
    generator: torch.Generator
    done: bool
    history: list[dict[str, float]]


def training_paths(cache: Path) -> list[Path]:
    return [p for p in sorted(cache.glob("rover-*.npz")) if city_of(p) not in HELD]


def rows_in(path: Path) -> int:
    with np.load(path) as z:
        return int(z["targets"].shape[0])


def build_frames(cache: Path, out: Path, budget: float) -> dict[str, object]:
    began, paths = time.monotonic(), training_paths(cache)
    sizes = [rows_in(p) for p in paths]
    out.mkdir(parents=True, exist_ok=True)
    temporary = out / "train-frames.tmp.npy"
    frames = np.lib.format.open_memmap(temporary, mode="w+", dtype=np.float16, shape=(sum(sizes), 12, FRAME))
    seeds, total, squares, at, pace_column = [], np.zeros(FRAME), np.zeros(FRAME), 0, 0
    for path, size in zip(paths, sizes, strict=True):
        if time.monotonic() - began > budget:
            raise TimeoutError(f"Stopped at {path.name}; run the frames step again with a larger budget")
        with np.load(path) as z:
            frames[at: at + size] = z["frames"]
            now = z["frames"][:, CONTEXT - 1].astype(np.float64)
            seeds.append(np.full(size, int(z["seed"])))
            pace_column = int(z["pace_column"])
        total, squares, at = total + now.sum(0), squares + (now ** 2).sum(0), at + size
    frames.flush()
    del frames
    mean = total / max(at, 1)
    spread = np.sqrt(np.maximum(squares / max(at, 1) - mean ** 2, 0.0))
    np.savez(out / "train-meta.npz", seeds=np.concatenate(seeds), pace_column=np.array(pace_column), mean=mean, scale=np.where(spread > 1e-9, spread, 1.0))
    temporary.replace(out / "train-frames.npy")
    return {"episodes": len(paths), "rows": at, "seconds": round(time.monotonic() - began, 1)}


def load_train_set(out: Path) -> TrainSet:
    with np.load(out / "train-meta.npz") as meta:
        return TrainSet(frames=np.load(out / "train-frames.npy", mmap_mode="r"), seeds=meta["seeds"], pace_column=int(meta["pace_column"]), mean=meta["mean"],
                        scale=meta["scale"])


def split_rows(seeds: np.ndarray, check_size: int) -> tuple[np.ndarray, np.ndarray]:
    held = seeds % 7 == 3
    back = np.where(held)[0]
    check = np.sort(np.random.default_rng(0).choice(back, size=min(check_size, len(back)), replace=False))
    return np.where(~held)[0], check


def scaled_frames(data: TrainSet, rows: np.ndarray) -> tuple[torch.Tensor, torch.Tensor]:
    raw = np.asarray(data.frames[rows], dtype=np.float32)
    pace = torch.tensor(raw[:, CONTEXT - 1, data.pace_column: data.pace_column + 1])
    return torch.tensor((raw - data.mean.astype(np.float32)) / data.scale.astype(np.float32)), pace


def encoder_input(frames: torch.Tensor, context: int, offset: int) -> torch.Tensor:
    return frames[:, CONTEXT - context + offset: CONTEXT + offset].reshape(len(frames), -1)


def watch_loss(model: Watcher, frames: torch.Tensor, pace: torch.Tensor, setting: Setting, directions: torch.Tensor) -> torch.Tensor:
    z = model.encoder(encoder_input(frames, setting.context, 0))
    rolled, kept = z, []
    for step in range(1, max(HORIZONS) + 1):
        rolled = model.predictor(rolled, pace)
        if step in HORIZONS:
            kept.append(rolled)
    goals = torch.stack([model.encoder(encoder_input(frames, setting.context, k)) for k in HORIZONS])
    prediction = ((torch.stack(kept) - goals) ** 2).mean()
    out: torch.Tensor = (1 - setting.weight) * prediction + setting.weight * sigreg(z, directions)
    return out


def fresh_watch(setting: Setting, seed: int) -> WatchRun:
    torch.manual_seed(seed)
    model = Watcher(setting)
    return WatchRun(setting=setting, model=model, optimizer=torch.optim.AdamW(model.parameters(), lr=1e-3, weight_decay=1e-4), step=0, best=math.inf, since=0,
                    best_state=copy.deepcopy(model.state_dict()), picker=np.random.default_rng(seed), generator=torch.Generator().manual_seed(seed), done=False,
                    history=[])


def save_watch(run: WatchRun, path: Path) -> None:
    state = {"model": run.model.state_dict(), "optimizer": run.optimizer.state_dict(), "step": run.step, "best": run.best, "since": run.since,
             "best_state": run.best_state, "picker": json.dumps(run.picker.bit_generator.state), "generator": run.generator.get_state(), "done": run.done,
             "history": json.dumps(run.history)}
    torch.save(state, path.with_suffix(".tmp"))
    path.with_suffix(".tmp").replace(path)


def load_watch(setting: Setting, seed: int, checkpoint: Path) -> WatchRun:
    run = fresh_watch(setting, seed)
    if not checkpoint.exists():
        return run
    state = torch.load(checkpoint, weights_only=False)
    run.model.load_state_dict(state["model"])
    run.optimizer.load_state_dict(state["optimizer"])
    run.picker.bit_generator.state = json.loads(state["picker"])
    run.generator.set_state(state["generator"])
    run.step, run.best, run.since, run.done = int(state["step"]), float(state["best"]), int(state["since"]), bool(state["done"])
    run.best_state, run.history = dict(state["best_state"]), list(json.loads(state["history"]))
    return run


def fixed_directions(setting: Setting) -> torch.Tensor:
    return unit_directions(setting.latent, DIRECTIONS, torch.Generator().manual_seed(0))


@torch.no_grad()
def check_score(run: WatchRun, data: TrainSet, check: np.ndarray) -> tuple[float, float]:
    run.model.eval()
    frames, pace = scaled_frames(data, check)
    loss = float(watch_loss(run.model, frames, pace, run.setting, fixed_directions(run.setting)))
    spread = float(run.model.encoder(encoder_input(frames, run.setting.context, 0)).std(0).mean())
    return loss, spread


def watch_step(run: WatchRun, data: TrainSet, train: np.ndarray, batch: int) -> None:
    rows = np.sort(run.picker.choice(train, size=min(batch, len(train)), replace=False))
    frames, pace = scaled_frames(data, rows)
    run.model.train()
    loss = watch_loss(run.model, frames, pace, run.setting, unit_directions(run.setting.latent, DIRECTIONS, run.generator))
    if not torch.isfinite(loss):
        raise FloatingPointError(f"Loss is not finite at step {run.step}")
    run.optimizer.zero_grad()
    loss.backward()
    run.optimizer.step()
    run.step += 1


def record_check(run: WatchRun, data: TrainSet, check: np.ndarray) -> None:
    score, spread = check_score(run, data, check)
    run.history.append({"step": float(run.step), "check": score, "std": spread})
    if score < run.best:
        run.best, run.since, run.best_state = score, 0, copy.deepcopy(run.model.state_dict())
    else:
        run.since += 1


def watch_piece(run: WatchRun, data: TrainSet, train: np.ndarray, check: np.ndarray, budget: float, checkpoint: Path, max_steps: int, batch: int, every: int,
                began: float | None = None) -> bool:
    start = time.monotonic() if began is None else began
    if run.step == 0 and math.isinf(run.best):
        run.best, run.best_state = check_score(run, data, check)[0], copy.deepcopy(run.model.state_dict())
    run.done = run.step >= max_steps or run.since >= PATIENCE
    while not run.done:
        if time.monotonic() - start > budget:
            save_watch(run, checkpoint)
            return False
        watch_step(run, data, train, batch)
        if run.step % every == 0 or run.step >= max_steps:
            record_check(run, data, check)
            run.done = run.step >= max_steps or run.since >= PATIENCE
            save_watch(run, checkpoint)
    run.model.load_state_dict(run.best_state)
    save_watch(run, checkpoint)
    return True


@torch.no_grad()
def latents(encoder: nn.Module, data: TrainSet, rows: np.ndarray, context: int) -> Matrix:
    encoder.eval()
    parts = [encoder(encoder_input(scaled_frames(data, rows[i: i + 4096])[0], context, 0)).double().numpy() for i in range(0, len(rows), 4096)]
    out: Matrix = np.concatenate(parts)
    return out


def check_moments(episode: str, cached_rows: int, moment_rows: int) -> None:
    if cached_rows != moment_rows:
        raise ValueError(f"{episode}: {moment_rows} moments for {cached_rows} cached rows")


def setting_name(setting: Setting) -> str:
    return f"c{setting.context}-w{setting.width}-l{setting.latent}-r{setting.weight:g}"


def frame_fields(data_folder: Path) -> tuple[tuple[str, ...], tuple[str, ...]]:
    motion = load_motion(sorted(data_folder.glob("rover-*.json.gz"))[:1])
    return motion.fields, motion.privileged


def fact_columns(fields: tuple[str, ...], privileged: tuple[str, ...]) -> list[int]:
    columns = input_columns(fields, privileged)
    return [columns.index(fields.index(name)) for name in SURROUNDINGS]


def raw_rows(data: TrainSet, rows: np.ndarray) -> Matrix:
    frames = np.asarray(data.frames[rows, :CONTEXT], dtype=np.float64)
    pace = frames[:, CONTEXT - 1, data.pace_column: data.pace_column + 1]
    out: Matrix = np.concatenate([frames.reshape(len(rows), -1), np.repeat(pace, 8, axis=1)], axis=1)
    return out


@dataclass(frozen=True)
class Probe:
    fit_rows: np.ndarray
    check_rows: np.ndarray
    fit_facts: Matrix
    check_facts: Matrix
    groups: list[int]

    def present(self, fit: Matrix, check: Matrix) -> float:
        return mean_r2(fit_ridge(fit, self.fit_facts, self.groups).predict(check), self.check_facts)

    def by_fact(self, fit: Matrix, check: Matrix) -> dict[str, float | None]:
        found = fact_r2(fit_ridge(fit, self.fit_facts, self.groups).predict(check), self.check_facts)
        return dict(zip(SURROUNDINGS, found, strict=True))


def probe_for(data: TrainSet, columns: list[int]) -> Probe:
    train, check = split_rows(data.seeds, CHECK_ROWS)
    fit = np.sort(np.random.default_rng(2).choice(train, size=min(PROBE_ROWS, len(train)), replace=False))
    facts = [np.asarray(data.frames[rows, CONTEXT][:, columns], dtype=np.float64) for rows in (fit, check)]
    return Probe(fit_rows=fit, check_rows=check, fit_facts=facts[0], check_facts=facts[1], groups=[int(s) for s in data.seeds[fit]])


def encoder_health(encoder: nn.Module, data: TrainSet, probe: Probe, context: int) -> dict[str, object]:
    fit, check = latents(encoder, data, probe.fit_rows, context), latents(encoder, data, probe.check_rows, context)
    return {"rank": effective_rank(torch.tensor(check)), "present": probe.present(fit, check), "std": float(check.std(0).mean()), "by_fact": probe.by_fact(fit, check)}


def rounded_encoder(encoder: nn.Module) -> nn.Module:
    twin = copy.deepcopy(encoder)
    with torch.no_grad():
        for layer in twin.modules():
            if isinstance(layer, nn.Linear):
                layer.weight.copy_(rounded_rows(layer.weight))
    return twin


@torch.no_grad()
def rollout_beats_copy(run: WatchRun, data: TrainSet, rows: np.ndarray) -> bool:
    frames, pace = scaled_frames(data, rows)
    now = run.model.encoder(encoder_input(frames, run.setting.context, 0))
    goal = run.model.encoder(encoder_input(frames, run.setting.context, 1))
    rolled = run.model.predictor(now, pace)
    return float(((rolled - goal) ** 2).sum(1).mean()) < float(((now - goal) ** 2).sum(1).mean())


def pca_health(data: TrainSet, probe: Probe, width: int) -> dict[str, float]:
    train, _ = split_rows(data.seeds, CHECK_ROWS)
    sample = np.sort(np.random.default_rng(3).choice(train, size=min(PCA_ROWS, len(train)), replace=False))
    rows = raw_rows(data, sample)
    mean, spread = rows.mean(0), rows.std(0)
    scale = np.where(spread > 1e-9, spread, 1.0)
    pca = fit_pca((rows - mean) / scale, width)
    fit, check = (pca.apply((raw_rows(data, r) - mean) / scale) for r in (probe.fit_rows, probe.check_rows))
    return {"rank": effective_rank(torch.tensor(check)), "present": probe.present(fit, check)}


@dataclass(frozen=True)
class Ceiling:
    rank: float
    present: float
    by_fact: dict[str, float | None]


def anchor_health(data: TrainSet, probe: Probe) -> Ceiling:
    fit, check = (np.asarray(data.frames[rows, CONTEXT - 1], dtype=np.float64) for rows in (probe.fit_rows, probe.check_rows))
    return Ceiling(rank=effective_rank(torch.tensor(check)), present=probe.present(fit, check), by_fact=probe.by_fact(fit, check))


@torch.no_grad()
def prediction_loss(run: WatchRun, data: TrainSet, check: np.ndarray) -> float:
    run.model.eval()
    frames, pace = scaled_frames(data, check)
    alone = replace(run.setting, weight=0.0)
    return float(watch_loss(run.model, frames, pace, alone, fixed_directions(run.setting)))


BEST = Setting(context=1, width=256, latent=128, weight=0.5)


@torch.no_grad()
def against_copy(run: WatchRun, data: TrainSet, rows: np.ndarray) -> dict[str, float]:
    model = run.model.eval()
    frames, pace = scaled_frames(data, rows)
    z = model.encoder(encoder_input(frames, run.setting.context, 0))
    rolled, kept = z, []
    for step in range(1, max(HORIZONS) + 1):
        rolled = model.predictor(rolled, pace)
        if step in HORIZONS:
            kept.append(rolled)
    goals = torch.stack([model.encoder(encoder_input(frames, run.setting.context, k)) for k in HORIZONS])
    predicted, copied = float(((torch.stack(kept) - goals) ** 2).mean()), float(((z.unsqueeze(0) - goals) ** 2).mean())
    spread = float(goals.var(dim=1).mean())
    return {"prediction": predicted, "copy": copied, "against_copy": predicted / copied if copied > 0 else math.inf, "share_of_variance": predicted / spread if spread > 0 else math.inf}


def ceilings(data: TrainSet, columns: list[int], trained: WatchRun, untrained: WatchRun) -> dict[str, object]:
    probe = probe_for(data, columns)
    rows = probe.check_rows[:4096]
    return {"raw_present": probe.present(raw_rows(data, probe.fit_rows), raw_rows(data, probe.check_rows)),
            "pca": {str(width): pca_health(data, probe, width) for width in (64, 128, 256)}, "anchor_frame": asdict(anchor_health(data, probe)),
            "prediction_loss": {"trained": prediction_loss(trained, data, rows), "untrained": prediction_loss(untrained, data, rows)},
            "against_copy": {"trained": against_copy(trained, data, rows), "untrained": against_copy(untrained, data, rows)}}


def ceilings_step(out: Path, data_folder: Path) -> dict[str, object]:
    data = load_train_set(out)
    trained = load_watch(BEST, 1, out / "encoders" / f"{setting_name(BEST)}-s1.pt")
    result = ceilings(data, fact_columns(*frame_fields(data_folder)), trained, fresh_watch(BEST, 1))
    (out / "health" / "ceilings.json").write_text(json.dumps(result, indent=1) + "\n")
    return result


def health_step(out: Path, data_folder: Path, setting: Setting, seed: int, controls: bool) -> dict[str, object]:
    data = load_train_set(out)
    probe = probe_for(data, fact_columns(*frame_fields(data_folder)))
    checkpoint = out / "encoders" / f"{setting_name(setting)}-s{seed}.pt"
    if not checkpoint.exists():
        raise FileNotFoundError(f"{checkpoint} was never trained")
    run = load_watch(setting, seed, checkpoint)
    stds = [h["std"] for h in run.history]
    result: dict[str, object] = {"setting": asdict(setting), "seed": seed, "steps": run.step, "ended": "patience" if run.since >= PATIENCE else "cap",
                                 "raw_present": probe.present(raw_rows(data, probe.fit_rows), raw_rows(data, probe.check_rows)),
                                 "raw_by_fact": probe.by_fact(raw_rows(data, probe.fit_rows), raw_rows(data, probe.check_rows)),
                                 "trained": encoder_health(run.model.encoder, data, probe, setting.context),
                                 "untrained": encoder_health(fresh_watch(setting, seed).model.encoder, data, probe, setting.context),
                                 "std_last_over_peak": stds[-1] / max(stds) if stds and max(stds) > 0 else 0.0,
                                 "rollout_beats_copy_1s": rollout_beats_copy(run, data, probe.check_rows[:4096]), "facts": list(SURROUNDINGS),
                                 "probe_rows": len(probe.fit_rows), "check_rows": len(probe.check_rows)}
    if controls:
        result["rounded"] = encoder_health(rounded_encoder(run.model.encoder), data, probe, setting.context)
        result["pca"] = pca_health(data, probe, setting.latent)
    (out / "health").mkdir(parents=True, exist_ok=True)
    (out / "health" / f"{setting_name(setting)}-s{seed}.json").write_text(json.dumps(result, indent=1) + "\n")
    return result


def encoder_step(out: Path, setting: Setting, seed: int, budget: float, began: float, steps: int) -> dict[str, object]:
    data = load_train_set(out)
    train, check = split_rows(data.seeds, CHECK_ROWS)
    (out / "encoders").mkdir(parents=True, exist_ok=True)
    checkpoint = out / "encoders" / f"{setting_name(setting)}-s{seed}.pt"
    run = load_watch(setting, seed, checkpoint)
    finished = watch_piece(run, data, train, check, budget, checkpoint, max_steps=steps, batch=512, every=250, began=began)
    return {"setting": setting_name(setting), "seed": seed, "step": run.step, "best": run.best, "since": run.since, "finished": finished}


def health_records(out: Path, seed: int) -> list[Health]:
    found = []
    for path in sorted((out / "health").glob(f"*-s{seed}.json")):
        r = json.loads(path.read_text())
        trained = r["trained"]
        found.append(Health(setting=Setting(**r["setting"]), rank=float(trained["rank"]), present=float(trained["present"]), raw_present=float(r["raw_present"])))
    return found


def next_settings(results: list[Health]) -> list[Setting]:
    done = {r.setting for r in results}
    first = [s for s in FIRST_SETTINGS if s not in done]
    if first:
        return first
    second = [s for s in second_settings(results) if s not in done]
    if second:
        return second
    last = last_setting(results)
    return [] if last in done else [last]


def plan_step(out: Path) -> dict[str, object]:
    results = health_records(out, 1)
    upcoming = next_settings(results)
    chosen = None if upcoming else chosen_setting(results)
    lines = [f"{s.context} {s.width} {s.latent} {s.weight:g}" for s in upcoming] if upcoming else ([] if chosen is None else [f"chosen {chosen.context} {chosen.width} {chosen.latent} {chosen.weight:g}"])
    (out / "next.txt").write_text("".join(line + "\n" for line in lines) or "none\n")
    return {"tried": [setting_name(r.setting) for r in results], "next": [asdict(s) for s in upcoming], "chosen": asdict(chosen) if chosen else None,
            "settings_left_after_this": max(0, 8 - len(results) - len(upcoming))}


def episode_moments(path: Path) -> tuple[Moments, str, int]:
    motion = load_motion([path])
    parts = [sequence_moments(seq.rows, motion.fields, TEST_EVERY, k) for k, seq in enumerate(motion.sequences)]
    joined = Moments(machine=np.concatenate([p.machine for p in parts]), second=np.concatenate([p.second for p in parts]),
                     trip=np.concatenate([p.trip for p in parts]), delivered=np.concatenate([p.delivered for p in parts]), deliveries=sum(p.deliveries for p in parts))
    return joined, motion.sequences[0].place, motion.sequences[0].seed


def moments_step(data_folder: Path, cache: Path, out: Path, budget: float) -> dict[str, object]:
    began, folder = time.monotonic(), out / "moments"
    folder.mkdir(parents=True, exist_ok=True)
    for path in sorted(data_folder.glob("rover-*.json.gz")):
        stem = path.name.removesuffix(".json.gz")
        target, cached = folder / f"{stem}.npz", cache / f"{stem}.npz"
        if target.exists() or city_of(cached) not in HELD:
            continue
        if time.monotonic() - began > budget:
            return {"finished": False}
        moments, place, seed = episode_moments(path)
        check_moments(stem, rows_in(cached), len(moments.second))
        np.savez(target.with_suffix(".tmp.npz"), machine=moments.machine, second=moments.second, trip=moments.trip, delivered=moments.delivered,
                 deliveries=np.array(moments.deliveries), city=np.array(place), seed=np.array(seed))
        target.with_suffix(".tmp.npz").replace(target)
    return {"finished": True, **delivery_count(folder, cache)}


def delivery_count(folder: Path, cache: Path) -> dict[str, object]:
    counts: dict[str, int] = {}
    unknown_arrival = 0
    for path in sorted(folder.glob("rover-*.npz")):
        with np.load(path) as m, np.load(cache / path.name) as c:
            if int(m["seed"]) <= LAST_LABEL_SEED:
                counts[str(m["city"])] = counts.get(str(m["city"]), 0) + int(m["deliveries"])
            unknown_arrival += int((~np.isfinite(c["targets"][m["trip"] >= 0, target_index("arrive")])).sum())
    return {"deliveries_in_episodes_1_to_25": counts, "trip_moments_without_arrival": unknown_arrival}


def setting_from(args: argparse.Namespace) -> Setting:
    return Setting(context=args.context, width=args.width, latent=args.latent, weight=args.weight)


def parser() -> argparse.ArgumentParser:
    cli = argparse.ArgumentParser(description="An encoder trained only by watching, and its health, for the test with few labels")
    cli.add_argument("--data", type=Path, default=Path("data/motion-02"))
    cli.add_argument("--cache", type=Path, default=Path("data/readouts-01/cache"))
    cli.add_argument("--out", type=Path, default=Path("data/latent-01"))
    cli.add_argument("--step", choices=("moments", "frames", "encoder", "health", "plan", "ceilings"), required=True)
    cli.add_argument("--context", type=int, default=4)
    cli.add_argument("--width", type=int, default=256)
    cli.add_argument("--latent", type=int, default=64)
    cli.add_argument("--weight", type=float, default=0.05)
    cli.add_argument("--seed", type=int, default=1)
    cli.add_argument("--budget", type=float, default=200.0)
    cli.add_argument("--steps", type=int, default=4000)
    cli.add_argument("--controls", action="store_true")
    return cli


def main() -> None:
    limit_threads()
    args = parser().parse_args()
    began = time.monotonic()
    if args.step == "moments":
        result: dict[str, object] = moments_step(args.data, args.cache, args.out, args.budget)
    elif args.step == "frames":
        result = build_frames(args.cache, args.out, args.budget)
    elif args.step == "encoder":
        result = encoder_step(args.out, setting_from(args), args.seed, args.budget, began, args.steps)
    elif args.step == "health":
        result = health_step(args.out, args.data, setting_from(args), args.seed, args.controls)
    elif args.step == "ceilings":
        result = ceilings_step(args.out, args.data)
    else:
        result = plan_step(args.out)
    print(json.dumps(result, indent=1), flush=True)


if __name__ == "__main__":
    main()
