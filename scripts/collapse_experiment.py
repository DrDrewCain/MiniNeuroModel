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
    fields: tuple[str, ...]
    action_names: tuple[str, ...]
    top_speed: float


def parser() -> argparse.ArgumentParser:
    cli = argparse.ArgumentParser(description="Compare EMA, stop-gradient, SIGReg and VISReg on rover motion, and measure how far ahead the predictor helps")
    cli.add_argument("--data", type=Path, default=Path("data/motion-smoke-02"))
    cli.add_argument("--actions", default="pace")
    cli.add_argument("--held", default="boston,kyiv,mexico-city")
    cli.add_argument("--variant", choices=VARIANTS)
    cli.add_argument("--summarise", action="store_true")
    cli.add_argument("--steps", type=int, default=600)
    cli.add_argument("--budget", type=float, default=150.0)
    cli.add_argument("--batch", type=int, default=256)
    cli.add_argument("--out", type=Path, default=Path("data/collapse-02"))
    cli.add_argument("--seed", type=int, default=7)
    cli.add_argument("--sample", type=int, default=8000)
    return cli


def prepare(data: Path, held: set[str], action_names: tuple[str, ...]) -> Prepared:
    motion = load_motion(data.glob("*.json.gz"))
    w = windows(motion, context=4, ahead=max(HORIZONS), every=2, actions=action_names)
    test_mask = np.array([p in held for p in w.places])
    train, test = np.where(~test_mask)[0], np.where(test_mask)[0]
    inputs = fit_scaler(w.stack(w.anchors[train]))
    actions = fit_scaler(w.actions(w.anchors[train])[:, 0])
    facts = [motion.fields.index(name) for name in SURROUNDINGS]
    speeds = w.raw[w.anchors[train], motion.fields.index("speed")]
    return Prepared(w=w, train=train, test=test, inputs=inputs, actions=actions, facts=facts, privileged=motion.fields.index("crossing_change"), fields=motion.fields,
                    action_names=action_names, top_speed=float(np.quantile(speeds, 0.99)))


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
    encoder, predictor = Encoder(width), Predictor(actions=len(prep.action_names))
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


ENCODER = "small network on the sensed numbers (two hidden layers of 256, 64 latent values); not MiniMac's trunk"
SLOTS = 8
RADIUS_M = 20.0
AHEAD_M = (2, 5, 10, 20)


def along_route(rows: Matrix, fields: tuple[str, ...], travelled: np.ndarray) -> tuple[Matrix, np.ndarray]:
    ahead = np.stack([np.zeros((len(rows), 2))] + [rows[:, [fields.index(f"ahead{m}_f"), fields.index(f"ahead{m}_s")]] for m in AHEAD_M], axis=1)
    pieces = np.diff(ahead, axis=1)
    lengths = np.linalg.norm(pieces, axis=2)
    ends = np.cumsum(lengths, axis=1)
    piece = np.minimum((ends < travelled[:, None]).sum(1), len(AHEAD_M) - 1)
    index = np.arange(len(rows))
    start = ends[index, piece] - lengths[index, piece]
    direction = pieces[index, piece] / np.maximum(lengths[index, piece], 1e-9)[:, None]
    still = ends[:, -1] < 1e-6
    direction[still] = np.array([1.0, 0.0])
    position = ahead[index, piece] + direction * (travelled - start)[:, None]
    position[still] = travelled[still, None] * np.array([1.0, 0.0])
    return position, np.arctan2(direction[:, 1], direction[:, 0])


def planned_travel(prep: Prepared, rows: np.ndarray, k: int) -> np.ndarray:
    moves = prep.w.actions(prep.w.anchors[rows])[:, :k]
    if "pace" in prep.action_names:
        paced: np.ndarray = prep.top_speed * moves[:, :, prep.action_names.index("pace")].sum(1)
        return paced
    measured: np.ndarray = moves[:, :, prep.action_names.index("speed")].sum(1)
    return measured


def constant_velocity(prep: Prepared, rows: np.ndarray, k: int) -> Matrix:
    fields, raw = prep.fields, prep.w.raw[prep.w.anchors[rows]]
    travelled = planned_travel(prep, rows, k)
    position, heading = along_route(raw, fields, travelled)
    c, s = np.cos(heading)[:, None], np.sin(heading)[:, None]
    kinds = raw[:, [fields.index(f"n{j}_kind") for j in range(SLOTS)]]
    f = raw[:, [fields.index(f"n{j}_f") for j in range(SLOTS)]] + k * raw[:, [fields.index(f"n{j}_vf") for j in range(SLOTS)]] - position[:, [0]]
    side = raw[:, [fields.index(f"n{j}_s") for j in range(SLOTS)]] + k * raw[:, [fields.index(f"n{j}_vs") for j in range(SLOTS)]] - position[:, [1]]
    forward, left = c * f + s * side, -s * f + c * side
    distance = np.where(kinds > 0, np.hypot(forward, left), np.inf)
    inside = distance <= RADIUS_M

    def count(kind: int, name: str) -> np.ndarray:
        listed = (kinds == kind).sum(1)
        counted: np.ndarray = (inside & (kinds == kind)).sum(1) + np.maximum(0, raw[:, fields.index(name)] - listed)
        return counted

    nearest = np.argmin(distance, axis=1)
    index = np.arange(len(rows))
    anyone = inside[index, nearest]
    crossing = raw[:, fields.index("crossing_m")]
    left_to_crossing = np.where(crossing < 99, crossing - travelled, 99.0)
    out: Matrix = np.stack([count(1, "people_near"), count(2, "cars_near"), np.where(anyone, forward[index, nearest], 0.0), np.where(anyone, left[index, nearest], 0.0),
                            raw[:, fields.index("free_0")], raw[:, fields.index("crossing_open")], np.where(left_to_crossing >= 0, left_to_crossing, 99.0)], axis=1)
    return out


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
    raw_stack = prep.inputs.apply(prep.w.stack(prep.w.anchors[test]))
    frame_width = prep.w.frames.shape[1]
    out: dict[str, object] = {"encoder": ENCODER, "std": float(z_test.std(0).mean()), "rank": effective_rank(z_test), "test_rows": len(test), "train_rows": len(train),
                              "raw_rank": effective_rank(torch.tensor(raw_stack)), "raw_frame_rank": effective_rank(torch.tensor(raw_stack[:, -frame_width:]))}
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
            "surroundings_r2_constant_velocity": r2(constant_velocity(prep, test, k), facts_test),
        }
    countdown = prep.w.raw[prep.w.anchors][:, [prep.privileged]]
    signal = prep.w.raw[prep.w.anchors][:, [prep.facts[SURROUNDINGS.index("crossing_m")]]] < 99
    near_train, near_test = train[signal[train, 0]], test[signal[test, 0]]
    if len(near_train) > 50 and len(near_test) > 50:
        probe = fit_ridge(latents(encoder, prep, near_train), countdown[near_train], [int(g) for g in prep.w.seeds[near_train]])
        out["privileged_countdown_r2"] = r2(probe.predict(latents(encoder, prep, near_test)), countdown[near_test])
    out["horizons"] = horizons
    return out


Result = dict[str, object]


def number(result: Result, *path: str) -> float:
    value: object = result
    for key in path:
        if not isinstance(value, dict):
            raise ValueError(f"Missing {'.'.join(path)}")
        value = value[key]
    if not isinstance(value, (int, float)):
        raise ValueError(f"{'.'.join(path)} is not a number")
    return float(value)


def stds(result: Result) -> list[float]:
    history = result.get("history")
    return [float(h["std"]) for h in history if isinstance(h, dict)] if isinstance(history, list) else []


def horizon(result: Result) -> int:
    best = 0
    for k in HORIZONS:
        h = ("horizons", str(k))
        beats_latent = number(result, *h, "latent_error_rollout") < number(result, *h, "latent_error_copy")
        beats_surroundings = number(result, *h, "surroundings_r2_rollout") > max(number(result, *h, "surroundings_r2_persist"), number(result, *h, "surroundings_r2_constant_velocity"))
        if beats_latent and beats_surroundings:
            best = k
    return best


def verdict(result: Result, untrained: Result) -> dict[str, object]:
    raw = number(result, "raw_rank")
    healthy_rank, collapsed_rank = min(16.0, 0.5 * raw), min(4.0, 0.125 * raw)
    rank, spread, history = number(result, "rank"), number(result, "std"), stds(result)
    peak, last = (max(history), history[-1]) if history else (spread, spread)
    now, floor = number(result, "horizons", "1", "surroundings_r2_from_now"), number(untrained, "horizons", "1", "surroundings_r2_from_now")
    raw_now = number(result, "horizons", "1", "surroundings_r2_raw_now")
    rolls = number(result, "horizons", "1", "latent_error_rollout") < number(result, "horizons", "1", "latent_error_copy")
    collapsed = rank < collapsed_rank or spread < 1e-3 or last < 0.1 * peak or now < floor
    healthy = rank >= healthy_rank and last >= 0.5 * peak and now >= floor and now >= 0.9 * raw_now and rolls
    return {"verdict": "collapse" if collapsed else "healthy" if healthy else "partial collapse", "rank": rank, "rank_needed_for_healthy": healthy_rank,
            "rank_below_is_collapse": collapsed_rank, "raw_rank": raw, "std_last_over_peak": last / peak if peak > 0 else 0.0,
            "r2_now_1s": now, "untrained_r2_now_1s": floor, "raw_r2_now_1s": raw_now, "rollout_beats_copy_1s": rolls, "horizon_s": horizon(result),
            "r2_rollout_3s": number(result, "horizons", "3", "surroundings_r2_rollout")}


def summarise(folder: Path) -> None:
    results = {path.stem: json.loads(path.read_text()) for path in sorted(folder.glob("*-s*.json"))}
    for name, result in results.items():
        seed = name.rsplit("-s", 1)[1]
        untrained = results.get(f"untrained-s{seed}")
        if untrained is None or name.startswith("untrained"):
            print(json.dumps({"run": name, "rank": result.get("rank"), "raw_rank": result.get("raw_rank"), "raw_frame_rank": result.get("raw_frame_rank"), "horizon_s": horizon(result)}))
            continue
        print(json.dumps({"run": name, **verdict(result, untrained)}))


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
    if args.summarise:
        summarise(args.out)
        return
    if args.variant is None:
        sys.exit("Name a --variant or ask to --summarise")
    began = time.monotonic()
    args.out.mkdir(parents=True, exist_ok=True)
    result_path, checkpoint = args.out / f"{args.variant}-s{args.seed}.json", args.out / f"{args.variant}-s{args.seed}.pt"
    if result_path.exists():
        print(json.dumps({"variant": args.variant, "done": True}))
        return
    prep = prepare(args.data, set(args.held.split(",")), tuple(args.actions.split(",")))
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
