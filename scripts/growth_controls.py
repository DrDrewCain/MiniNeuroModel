"""Negative and positive controls and a power curve for the earned-growth gate on tiny CPU models."""
from __future__ import annotations

import argparse
from dataclasses import asdict, dataclass
import hashlib
import json
import math
from pathlib import Path
import tempfile
import time

import torch

from src.model.growth import AdamW, NoiseFloor, Plan, Record, Thresholds, Trainer, Trial, grow, price_rule, run_trial
from src.model.llm import ContinualLLM, ModelConfig

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = Path.home() / "ProjectScone/bench-runs/edge-live-20261213/growth/controls.json"
VOCAB = 32
LENGTH = 25


@dataclass(frozen=True)
class Task:
    follow: float = .75
    rows: int = 32
    heldout: int = 64
    warmup: int = 300
    warmup_lr: float = 1e-2


@dataclass(frozen=True)
class Setting:
    width: int
    lr: float
    window: int
    split: str = "principal"


def mapping(seed: int) -> torch.Tensor:
    return torch.randperm(VOCAB, generator=torch.Generator().manual_seed(10_007 * seed + 1))


def chains(table: torch.Tensor, rows: int, follow: float, generator: torch.Generator) -> torch.Tensor:
    out = torch.empty(rows, LENGTH, dtype=torch.long)
    out[:, 0] = torch.randint(0, VOCAB, (rows,), generator=generator)
    for t in range(1, LENGTH):
        jump = torch.rand(rows, generator=generator) >= follow
        out[:, t] = torch.where(jump, torch.randint(0, VOCAB, (rows,), generator=generator), table[out[:, t - 1]])
    return out


def parent(seed: int, width: int, task: Task) -> tuple[ContinualLLM, Trainer, torch.Generator, torch.Tensor]:
    generator = torch.Generator().manual_seed(seed)
    table = mapping(seed)
    torch.manual_seed(seed)
    model = ContinualLLM(ModelConfig(vocab_size=VOCAB, d_model=16, num_layers=1, num_query_heads=2, num_kv_heads=1,
                                     d_ff=width, max_seq_len=64))
    trainer = Trainer(model, AdamW(task.warmup_lr))
    for step in range(task.warmup):
        for group in trainer.optimizer.param_groups:
            group["lr"] = task.warmup_lr * (.05 + .95 * .5 * (1 + math.cos(math.pi * step / task.warmup)))
        trainer.step(chains(table, task.rows, task.follow, generator))
    return model, trainer, generator, table


def retune(trainer: Trainer, lr: float) -> None:
    trainer.settings = AdamW(lr)
    for group in trainer.optimizer.param_groups:
        group["lr"] = lr


def trial(seed: int, setting: Setting, task: Task, workdir: Path, looks: int = 4, replicas: int = 4) -> Trial:
    model, trainer, generator, table = parent(seed, setting.width, task)
    retune(trainer, setting.lr)
    heldout = chains(table, task.heldout, task.follow, generator)
    plan = Plan(setting.window, looks, replicas, setting.split, task.heldout)
    batches = [chains(table, task.rows, task.follow, generator) for _ in range(plan.steps)]
    price = price_rule(.001, model, setting.window, setting.window)["price"]
    if not isinstance(price, float):
        raise TypeError("The price rule must produce a number")
    return run_trial(trainer, batches, heldout, heldout[:4, :16], workdir, Thresholds(price=price), plan,
                     NoiseFloor())


def summary(result: Trial, seed: int, seconds: float) -> Record:
    final = result.verdict
    benefit = final["benefit"]
    if not isinstance(benefit, dict):
        raise TypeError("The verdict must hold a benefit record")
    return dict(seed=seed, accepted=result.accepted, decision=final["decision"], failed=final["failed"],
                looks_used=len(result.looks), benefit=benefit["mean"], required=benefit["required"],
                se=benefit["se"], drift_sd=benefit["drift"]["sd"] if isinstance(benefit["drift"], dict) else None,
                multiplier=benefit["multiplier"], control_losses=final["control_losses"],
                candidate_loss=final["candidate_loss"], curve=[dict(look=p["look"], benefit=p.get("mean"))
                                                              for p in result.curve()[1:]],
                splits=result.growth["splits"], seconds=seconds)


def study(name: str, seeds: list[int], setting: Setting, task: Task, workdir: Path) -> Record:
    rows = []
    for seed in seeds:
        began = time.monotonic()
        result = trial(seed, setting, task, workdir)
        rows.append(summary(result, seed, time.monotonic() - began))
        print(name, seed, rows[-1]["accepted"], rows[-1]["decision"], rows[-1]["looks_used"],
              f"{rows[-1]['benefit']:.4f}", f"{rows[-1]['required']:.4f}", rows[-1]["failed"],
              f"{rows[-1]['seconds']:.0f}s", flush=True)
    accepted = sum(1 for r in rows if r["accepted"] is True)
    return dict(name=name, setting=asdict(setting), task=asdict(task), seeds=seeds, accepted=accepted,
                trials=len(rows), rate=accepted / len(rows), runs=rows)


def heldout_loss(model: ContinualLLM, rows: torch.Tensor) -> float:
    model.eval()
    with torch.no_grad():
        logits = model(rows[:, :-1])[0].flatten(0, 1)
        return float(torch.nn.functional.cross_entropy(logits, rows[:, 1:].flatten()))


def true_effect(seed: int, setting: Setting, task: Task, steps: int) -> Record:
    model, trainer, generator, table = parent(seed, setting.width, task)
    retune(trainer, setting.lr)
    heldout = chains(table, 512, task.follow, generator)
    batches = [chains(table, task.rows, task.follow, generator) for _ in range(steps)]
    state = {k: v.clone() for k, v in model.state_dict().items()}
    moments = {name: {k: v.clone() for k, v in values.items()} for name, values in trainer.moments().items()}
    for batch in batches:
        trainer.step(batch)
    control = heldout_loss(model, heldout)
    model.load_state_dict(state)
    trainer.adopt(moments)
    grow(trainer, heldout[:4, :16], 0, setting.split)
    for batch in batches:
        trainer.step(batch)
    candidate = heldout_loss(model, heldout)
    return dict(seed=seed, control=control, candidate=candidate, benefit=control - candidate)


def digest() -> dict[str, str]:
    return {name: hashlib.sha256((ROOT / name).read_bytes()).hexdigest()
            for name in ("src/model/growth.py", "src/model/sparse.py", "scripts/growth_controls.py")}


def main() -> None:
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--studies", nargs="+", default=["negative", "positive", "power"],
                     choices=["negative", "positive", "copy", "power"])
    cli.add_argument("--seeds", type=int, default=20)
    cli.add_argument("--first-seed", type=int, default=100, help="Report seeds start here; tuning used 1 to 99")
    cli.add_argument("--window", type=int, default=15)
    cli.add_argument("--positive-width", type=int, default=4)
    cli.add_argument("--negative-width", type=int, default=64)
    cli.add_argument("--power-widths", type=int, nargs="+", default=[6, 8, 12])
    cli.add_argument("--power-seeds", type=int, default=10)
    cli.add_argument("--effect-steps", type=int, default=240)
    cli.add_argument("--effect-seeds", type=int, default=3)
    cli.add_argument("--output", type=Path, default=OUTPUT)
    args = cli.parse_args()
    torch.set_num_threads(1)
    task = Task()
    seeds = list(range(args.first_seed, args.first_seed + args.seeds))
    previous = json.loads(args.output.read_text()) if args.output.exists() else {}
    report: Record = dict(previous if isinstance(previous, dict) else {}, sha256=digest(), defaults=dict(
        looks=4, calibration_replicas=4, z=2., price="rule with min_gain 0.001", share=.5, divergence=1e-6))
    args.output.parent.mkdir(parents=True, exist_ok=True)

    def save() -> None:
        args.output.write_text(json.dumps(report, indent=1, allow_nan=False) + "\n")

    with tempfile.TemporaryDirectory() as folder:
        workdir = Path(folder)
        if "negative" in args.studies:
            report["negative"] = [study(f"negative lr {lr:g}", seeds, Setting(args.negative_width, lr, args.window),
                                        task, workdir) for lr in (3e-3, 1e-2)]
            save()
        if "positive" in args.studies:
            report["positive"] = study("positive", seeds, Setting(args.positive_width, 3e-3, args.window), task,
                                       workdir)
            save()
        if "copy" in args.studies:
            report["positive_copy"] = study("positive copy", seeds,
                                            Setting(args.positive_width, 3e-3, args.window, "copy"), task, workdir)
            save()
        if "power" in args.studies:
            curve = []
            for width in [args.positive_width, *args.power_widths, args.negative_width]:
                setting = Setting(width, 3e-3, args.window)
                effects = [true_effect(seed, setting, task, args.effect_steps)
                           for seed in range(args.first_seed, args.first_seed + args.effect_seeds)]
                gate = study(f"power width {width}", seeds[:args.power_seeds], setting, task, workdir)
                curve.append(dict(width=width, true_benefit=math.fsum(e["benefit"] for e in effects) / len(effects),
                                  effects=effects, accepted=gate["accepted"], trials=gate["trials"],
                                  rate=gate["rate"], runs=gate["runs"]))
                report["power"] = curve
                save()
    save()


if __name__ == "__main__":
    main()
