from __future__ import annotations

import argparse
import json
import os
import sys
import time
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import torch
from torch import nn

from src.world.heads import Scaler, fit_ridge, fit_scaler
from src.world.jepa import Encoder, Predictor, effective_rank, ema_update, frozen_copy, sigreg, unit_directions, visreg
from src.world.motion import Windows, load_motion, windows
from src.world.trips import Matrix

VARIANTS = ("ema", "stopgrad", "none", "sigreg", "visreg", "untrained")
SURROUNDINGS = ("people_near", "cars_near", "n0_f", "n0_s", "free_0", "crossing_open", "crossing_m")
HORIZONS = (1, 2, 3, 5, 8)
LAMBDA = {"sigreg": 0.05, "visreg": 0.6}


@dataclass(frozen=True)
class Prepared:
    w: Windows
    train: np.ndarray
    test: np.ndarray
    inputs: Scaler
    actions: Scaler
    facts: list[int]
    privileged: int


def parser() -> argparse.ArgumentParser:
    cli = argparse.ArgumentParser(description="Compare EMA, stop-gradient, SIGReg and VISReg on rover motion, and measure how far ahead the predictor helps")
    cli.add_argument("--data", type=Path, default=Path("data/motion-smoke-01"))
    cli.add_argument("--held", default="boston,kyiv,mexico-city")
    cli.add_argument("--variant", choices=VARIANTS, required=True)
    cli.add_argument("--steps", type=int, default=600)
    cli.add_argument("--budget", type=float, default=150.0)
    cli.add_argument("--batch", type=int, default=256)
    cli.add_argument("--out", type=Path, default=Path("data/collapse-01"))
    cli.add_argument("--seed", type=int, default=7)
    cli.add_argument("--sample", type=int, default=8000)
    return cli


def prepare(data: Path, held: set[str]) -> Prepared:
    motion = load_motion(data.glob("*.json.gz"))
    w = windows(motion, context=4, ahead=max(HORIZONS), every=2)
    test_mask = np.array([p in held for p in w.places])
    train, test = np.where(~test_mask)[0], np.where(test_mask)[0]
    inputs = fit_scaler(w.stack(w.anchors[train]))
    actions = fit_scaler(w.actions(w.anchors[train])[:, 0])
    facts = [motion.fields.index(name) for name in SURROUNDINGS]
    return Prepared(w=w, train=train, test=test, inputs=inputs, actions=actions, facts=facts, privileged=motion.fields.index("crossing_change"))


def tensor(values: Matrix) -> torch.Tensor:
    return torch.tensor(values, dtype=torch.float32)


def context_at(prep: Prepared, rows: np.ndarray, offset: int = 0) -> torch.Tensor:
    return tensor(prep.inputs.apply(prep.w.stack(prep.w.anchors[rows], offset)))


def action_at(prep: Prepared, rows: np.ndarray, step: int) -> torch.Tensor:
    return tensor(prep.actions.apply(prep.w.actions(prep.w.anchors[rows])[:, step]))


def regulariser(variant: str, z: torch.Tensor, generator: torch.Generator) -> torch.Tensor:
    if variant not in LAMBDA:
        return z.new_zeros(())
    directions = unit_directions(z.size(1), 256, generator)
    return sigreg(z, directions) if variant == "sigreg" else visreg(z, directions)


@dataclass
class Run:
    encoder: Encoder
    target: nn.Module
    predictor: Predictor
    optimizer: torch.optim.Optimizer
    step: int
    history: list[dict[str, float]]
    picker: np.random.Generator
    generator: torch.Generator


def fresh_run(prep: Prepared, seed: int) -> Run:
    torch.manual_seed(seed)
    width = prep.w.stack(prep.w.anchors[:1]).shape[1]
    encoder, predictor = Encoder(width), Predictor()
    optimizer = torch.optim.AdamW([*encoder.parameters(), *predictor.parameters()], lr=1e-3, weight_decay=1e-4)
    return Run(encoder=encoder, target=frozen_copy(encoder), predictor=predictor, optimizer=optimizer, step=0, history=[],
               picker=np.random.default_rng(seed), generator=torch.Generator().manual_seed(seed))


def save_run(run: Run, path: Path) -> None:
    state = {"encoder": run.encoder.state_dict(), "target": run.target.state_dict(), "predictor": run.predictor.state_dict(),
             "optimizer": run.optimizer.state_dict(), "step": run.step, "history": run.history,
             "picker": json.dumps(run.picker.bit_generator.state), "generator": run.generator.get_state()}
    torch.save(state, path.with_suffix(".tmp"))
    path.with_suffix(".tmp").replace(path)


def load_run(prep: Prepared, seed: int, path: Path) -> Run:
    run = fresh_run(prep, seed)
    if not path.exists():
        return run
    state = torch.load(path, weights_only=False)
    run.encoder.load_state_dict(state["encoder"])
    run.target.load_state_dict(state["target"])
    run.predictor.load_state_dict(state["predictor"])
    run.optimizer.load_state_dict(state["optimizer"])
    run.picker.bit_generator.state = json.loads(state["picker"])
    run.generator.set_state(state["generator"])
    return Run(encoder=run.encoder, target=run.target, predictor=run.predictor, optimizer=run.optimizer, step=int(state["step"]),
               history=list(state["history"]), picker=run.picker, generator=run.generator)


def train_step(variant: str, prep: Prepared, run: Run, batch: int) -> dict[str, float]:
    rows = run.picker.choice(prep.train, size=batch, replace=False)
    z = run.encoder(context_at(prep, rows))
    first = run.predictor(z, action_at(prep, rows, 0))
    second = run.predictor(first, action_at(prep, rows, 1))
    aims = [context_at(prep, rows, k) for k in (1, 2)]
    if variant in ("ema", "stopgrad"):
        source = run.target if variant == "ema" else run.encoder
        with torch.no_grad():
            goals = [source(a) for a in aims]
    else:
        goals = [run.encoder(a) for a in aims]
    prediction = ((first - goals[0]) ** 2).mean() + ((second - goals[1]) ** 2).mean()
    regular = regulariser(variant, z, run.generator)
    lam = LAMBDA.get(variant, 0.0)
    loss = (1 - lam) * prediction + lam * regular
    run.optimizer.zero_grad()
    loss.backward()
    run.optimizer.step()
    if variant == "ema":
        ema_update(run.target, run.encoder, 0.99)
    run.step += 1
    with torch.no_grad():
        return {"step": float(run.step), "prediction": float(prediction), "regulariser": float(regular), "std": float(z.std(0).mean()), "rank": effective_rank(z)}


def train(variant: str, prep: Prepared, run: Run, steps: int, batch: int, budget: float, began: float, path: Path) -> bool:
    while run.step < steps and variant != "untrained":
        if time.monotonic() - began > budget:
            save_run(run, path)
            return False
        record = train_step(variant, prep, run, batch)
        if run.step % 50 == 0 or run.step == steps:
            run.history.append(record)
        if run.step % 200 == 0:
            save_run(run, path)
    save_run(run, path)
    return True


def r2(predicted: Matrix, measured: Matrix) -> float:
    spread = ((measured - measured.mean(0)) ** 2).sum(0)
    keep = spread > 1e-9
    return float(np.mean(1 - ((predicted - measured) ** 2).sum(0)[keep] / spread[keep]))


@torch.no_grad()
def latents(module: nn.Module, prep: Prepared, rows: np.ndarray, offset: int = 0) -> Matrix:
    out: Matrix = module(context_at(prep, rows, offset)).double().numpy()
    return out


def facts_at(prep: Prepared, rows: np.ndarray, offset: int) -> Matrix:
    out: Matrix = prep.w.raw[prep.w.anchors[rows] + offset][:, prep.facts]
    return out


@torch.no_grad()
def evaluate(encoder: Encoder, target: nn.Module, predictor: Predictor, prep: Prepared, sample: int, seed: int) -> dict[str, object]:
    picker = np.random.default_rng(seed)
    train = picker.choice(prep.train, size=min(sample, len(prep.train)), replace=False)
    test = picker.choice(prep.test, size=min(sample, len(prep.test)), replace=False)
    z_test = encoder(context_at(prep, test))
    out: dict[str, object] = {"std": float(z_test.std(0).mean()), "rank": effective_rank(z_test), "test_rows": len(test), "train_rows": len(train)}
    groups = [int(g) for g in prep.w.seeds[train]]
    now_train, now_test = latents(encoder, prep, train), z_test.double().numpy()
    raw_train, raw_test = prep.inputs.apply(prep.w.stack(prep.w.anchors[train])), prep.inputs.apply(prep.w.stack(prep.w.anchors[test]))
    rolled = z_test
    horizons: dict[str, dict[str, float]] = {}
    for k in range(1, max(HORIZONS) + 1):
        rolled = predictor(rolled, action_at(prep, test, k - 1))
        if k not in HORIZONS:
            continue
        goal_train, goal_test = latents(target, prep, train, k), latents(target, prep, test, k)
        spread = float(((goal_test - goal_test.mean(0)) ** 2).sum(1).mean()) + 1e-12
        copy_now = latents(target, prep, test)
        facts_train, facts_test = facts_at(prep, train, k), facts_at(prep, test, k)
        probe = fit_ridge(goal_train, facts_train, groups)
        horizons[str(k)] = {
            "latent_error_rollout": float(((rolled.double().numpy() - goal_test) ** 2).sum(1).mean()) / spread,
            "latent_error_copy": float(((copy_now - goal_test) ** 2).sum(1).mean()) / spread,
            "surroundings_r2_rollout": r2(probe.predict(rolled.double().numpy()), facts_test),
            "surroundings_r2_from_now": r2(fit_ridge(now_train, facts_train, groups).predict(now_test), facts_test),
            "surroundings_r2_raw_now": r2(fit_ridge(raw_train, facts_train, groups).predict(raw_test), facts_test),
            "surroundings_r2_persist": r2(facts_at(prep, test, 0), facts_test),
        }
    countdown = prep.w.raw[prep.w.anchors][:, [prep.privileged]]
    signal = prep.w.raw[prep.w.anchors][:, [prep.facts[SURROUNDINGS.index("crossing_m")]]] < 99
    near_train, near_test = train[signal[train, 0]], test[signal[test, 0]]
    if len(near_train) > 50 and len(near_test) > 50:
        probe = fit_ridge(latents(encoder, prep, near_train), countdown[near_train], [int(g) for g in prep.w.seeds[near_train]])
        out["privileged_countdown_r2"] = r2(probe.predict(latents(encoder, prep, near_test)), countdown[near_test])
    out["horizons"] = horizons
    return out


THREAD_VARIABLES = ("OMP_NUM_THREADS", "VECLIB_MAXIMUM_THREADS", "OPENBLAS_NUM_THREADS")


def limit_threads() -> None:
    for name in THREAD_VARIABLES:
        value = os.environ.get(name)
        if value is None or not value.isdigit() or int(value) > 3:
            sys.exit(f"Set {name} to 3 or fewer before running; found {value!r}")
    torch.set_num_threads(3)
    torch.set_num_interop_threads(1)
    if torch.get_num_threads() > 3 or torch.get_num_interop_threads() > 1:
        sys.exit(f"torch is using {torch.get_num_threads()} threads and {torch.get_num_interop_threads()} interop threads")


def main() -> None:
    limit_threads()
    args = parser().parse_args()
    began = time.monotonic()
    args.out.mkdir(parents=True, exist_ok=True)
    result_path, checkpoint = args.out / f"{args.variant}.json", args.out / f"{args.variant}.pt"
    if result_path.exists():
        print(json.dumps({"variant": args.variant, "done": True}))
        return
    prep = prepare(args.data, set(args.held.split(",")))
    run = load_run(prep, args.seed, checkpoint)
    print(json.dumps({"variant": args.variant, "threads": torch.get_num_threads(), "interop": torch.get_num_interop_threads(), "windows": len(prep.w.anchors),
                      "train": len(prep.train), "test": len(prep.test), "from_step": run.step, "load_seconds": round(time.monotonic() - began, 1)}), flush=True)
    if not train(args.variant, prep, run, args.steps, args.batch, args.budget, began, checkpoint):
        print(json.dumps({"variant": args.variant, "paused_at": run.step, "seconds": round(time.monotonic() - began, 1)}), flush=True)
        return
    target = run.target if args.variant == "ema" else run.encoder
    result = {"variant": args.variant, "steps": run.step, "history": run.history, **evaluate(run.encoder, target, run.predictor, prep, args.sample, args.seed)}
    result_path.write_text(json.dumps(result, indent=1) + "\n")
    print(json.dumps({"variant": args.variant, "seconds": round(time.monotonic() - began, 1), "final": run.history[-1] if run.history else {},
                      "std": result["std"], "rank": result["rank"], "countdown_r2": result.get("privileged_countdown_r2"),
                      "h": {k: {m: round(v, 3) for m, v in row.items()} for k, row in result["horizons"].items()}}), flush=True)


if __name__ == "__main__":
    main()
