"""Continue MiniMac on a disjoint local stream and export the best weights in PyTorch format."""
from __future__ import annotations

import argparse
import json
import math
import shutil
import signal
import sys
import time
from collections.abc import Iterable
from dataclasses import dataclass, field
from importlib.metadata import version
from pathlib import Path
from types import FrameType
from typing import cast

import mlx.core as mx
import mlx.nn as nn
import numpy as np
import torch

from scripts.mlx_backend import Weights, forward, from_torch, save_weights, trainer
from scripts.refine_local import ContinualLLM, ModelConfig, sha256

GIGABYTE = 1 << 30
STORED_ROWS = 8
WIDE = "validation_wide"


class LowDisk(RuntimeError):
    pass


class Interrupted(RuntimeError):
    pass


@dataclass(frozen=True)
class Plan:
    lr: float
    interval: int
    steps: int
    warmup: int
    checkpoint_bytes: int
    min_free: int = 3 * GIGABYTE


@dataclass
class Stop:
    requested: bool = False

    def request(self, signum: int, frame: FrameType | None) -> None:
        self.requested = True


@dataclass
class Progress:
    best_loss: float
    best: dict[str, object] = field(default_factory=dict)
    last: dict[str, object] = field(default_factory=dict)
    history: list[dict[str, object]] = field(default_factory=list)
    total_loss: float = 0.0
    window_loss: float = 0.0
    window_steps: int = 0
    tokens: int = 0
    compute_seconds: float = 0.0
    started: float = field(default_factory=time.monotonic)


def schedule(step: int, total: int, peak: float, warmup: int) -> float:
    if step <= warmup:
        return peak * step / max(1, warmup)
    progress = (step - warmup) / max(1, total - warmup)
    return peak * (0.55 + 0.45 * math.cos(math.pi * progress))


def regroup(stream: torch.Tensor, rows: int) -> torch.Tensor:
    if rows < STORED_ROWS or rows % STORED_ROWS:
        raise ValueError("Rows per step must be a multiple of 8")
    if rows == STORED_ROWS:
        return stream
    joined = rows // STORED_ROWS
    usable = len(stream) // joined * joined
    return stream[:usable].reshape(-1, rows, stream.size(2))


def evaluate(weights: Weights, config: ModelConfig, validation: dict[str, torch.Tensor]) -> dict[str, float]:
    losses, hits = 0.0, 0
    count = 0
    for rows in validation.values():
        for batch in rows.split(4):
            tokens = mx.array(batch.int().numpy())
            logits = forward(weights, tokens[:, :-1], config)
            targets = tokens[:, 1:]
            nll = nn.losses.cross_entropy(logits, targets, reduction="sum")
            correct = mx.sum(mx.argmax(logits, axis=-1) == targets)
            mx.eval(nll, correct)
            losses += nll.item()
            hits += cast(int, correct.item())
            count += targets.size
    if not count or not math.isfinite(losses):
        raise ArithmeticError("Nonfinite or missing validation loss")
    return {"loss": losses / count, "accuracy": hits / count, "perplexity": math.exp(losses / count)}


def evaluate_wide(weights: Weights, config: ModelConfig, wide: dict[str, torch.Tensor]) -> dict[str, object] | None:
    if not wide:
        return None
    by_source = {name: evaluate(weights, config, {name: rows}) for name, rows in wide.items()}
    targets = {name: rows.size(0) * (rows.size(1) - 1) for name, rows in wide.items()}
    total = sum(targets.values())
    return {"loss": sum(by_source[name]["loss"] * targets[name] for name in wide) / total,
            "accuracy": sum(by_source[name]["accuracy"] * targets[name] for name in wide) / total,
            "by_source": by_source}


def verify(weights: Weights, config: ModelConfig, path: Path, sample: torch.Tensor) -> float:
    model = ContinualLLM(config).eval()
    model.load_state_dict(torch.load(path, weights_only=True, map_location="cpu", mmap=True)["model_state_dict"],
                          strict=True)
    with torch.no_grad():
        expected = model(sample.long())[0]
    actual = forward(weights, mx.array(sample.int().numpy()), config)
    converted = torch.from_numpy(np.array(actual, copy=True))
    torch.testing.assert_close(converted, expected, rtol=0.0001, atol=0.0003)
    return float((expected - converted).abs().max().item())


def ensure_space(directory: Path, needed: int, minimum: int) -> None:
    free = shutil.disk_usage(directory).free
    if free - needed >= minimum:
        return
    raise LowDisk(f"Stopped before saving: {free / GIGABYTE:.2f} GB free, and a {needed / GIGABYTE:.2f} GB "
                  f"checkpoint would leave less than {minimum / GIGABYTE:.1f} GB")


def write_json(path: Path, content: dict[str, object]) -> None:
    temporary = path.with_suffix(".partial")
    temporary.write_text(json.dumps(content, indent=2, allow_nan=False) + "\n")
    temporary.replace(path)


def snapshot(initial: dict[str, object], progress: Progress, record: dict[str, object], plan: Plan,
             state: str) -> dict[str, object]:
    best_step = progress.best.get("step", 0)
    return {**initial, "state": state, **record, "lr": plan.lr, "scheduled_lr": record.get("lr"), "steps": plan.steps,
            "best": progress.best or None, "last": progress.last or None, "history": progress.history,
            "best_step": best_step,
            "selected_targets": progress.best.get("tokens_seen", 0), "processed_targets": progress.tokens,
            "model_sha256": progress.best.get("sha256")}


def measure(weights: Weights, config: ModelConfig, step: int, lr: float, validation: dict[str, torch.Tensor],
            wide: dict[str, torch.Tensor], progress: Progress) -> tuple[dict[str, object], dict[str, float]]:
    elapsed = time.monotonic() - progress.started
    score = evaluate(weights, config, validation)
    record: dict[str, object] = {
        "step": step, "lr": lr, "tokens_seen": progress.tokens, "seconds": elapsed,
        "tokens_per_second": progress.tokens / progress.compute_seconds,
        "wall_tokens_per_second": progress.tokens / elapsed,
        "training_loss": progress.window_loss / max(1, progress.window_steps),
        "mean_training_loss": progress.total_loss / step,
        "validation": score, WIDE: evaluate_wide(weights, config, wide)}
    progress.window_loss, progress.window_steps = 0.0, 0
    return record, score


def checkpoint(weights: Weights, config: ModelConfig, record: dict[str, object], score: dict[str, float], plan: Plan,
               output: Path, initial: dict[str, object], progress: Progress) -> None:
    loss = score["loss"]
    improved = loss < progress.best_loss
    target = output / ("model.pt" if improved else "last.pt")
    progress.history.append(record)
    try:
        ensure_space(output, plan.checkpoint_bytes, plan.min_free)
    except LowDisk as error:
        write_json(output / "status.json", {**snapshot(initial, progress, record, plan, "stopped"),
                                            "reason": str(error)})
        raise
    metadata: dict[str, object] = {"step": record["step"], "tokens_seen": record["tokens_seen"], "lr": record["lr"],
                                   "validation": record["validation"], WIDE: record[WIDE]}
    save_weights(weights, config, target, metadata)
    progress.last = {"step": record["step"], "path": target.name}
    if improved:
        progress.best_loss = loss
        progress.best = {**metadata, "path": target.name, "sha256": sha256(target)}
        (output / "last.pt").unlink(missing_ok=True)
    write_json(output / "status.json", snapshot(initial, progress, record, plan, "running"))


def kept(output: Path, progress: Progress) -> str:
    if progress.best:
        return f"best weights are in {output / 'model.pt'}"
    latest = f"; the latest weights are in {output / 'last.pt'}" if progress.last else ""
    return f"no step beat the parent, so the parent remains the best model{latest}"


def train(weights: Weights, config: ModelConfig, batches: Iterable[torch.Tensor], validation: dict[str, torch.Tensor],
          wide: dict[str, torch.Tensor], plan: Plan, output: Path, initial: dict[str, object],
          stop: Stop | None = None) -> tuple[Weights, dict[str, object]]:
    before = initial["validation_before"]
    if not isinstance(before, dict):
        raise TypeError("validation_before must hold the parent's validation score")
    progress = Progress(best_loss=float(before["loss"]))
    update, optimizer = trainer(weights, config)
    record: dict[str, object] = {}
    for step, batch in enumerate(batches, 1):
        tick = time.monotonic()
        lr = schedule(step, plan.steps, plan.lr, plan.warmup)
        weights, loss, norm = update(weights, mx.array(batch.numpy()), mx.array(lr, dtype=mx.float32))
        mx.eval(weights, optimizer.state, loss, norm)
        value = loss.item()
        if not math.isfinite(value) or not math.isfinite(norm.item()):
            raise ArithmeticError(f"Nonfinite update at {step}")
        progress.compute_seconds += time.monotonic() - tick
        progress.tokens += batch.size(0) * (batch.size(1) - 1)
        progress.total_loss += value
        progress.window_loss += value
        progress.window_steps += 1
        if step in (1, 16) or step % 64 == 0:
            print("Step", step, "loss", round(progress.total_loss / step, 4), "tokens/s",
                  round(progress.tokens / progress.compute_seconds), flush=True)
        if stop is not None and stop.requested:
            write_json(output / "status.json", {**snapshot(initial, progress, record, plan, "interrupted"),
                                                "reason": f"Interrupted after step {step}"})
            raise Interrupted(f"Interrupted after step {step}; {kept(output, progress)}")
        if step % plan.interval and step < plan.steps:
            continue
        if optimizer.step.item() != step:
            raise RuntimeError("Optimizer lost its state")
        record, score = measure(weights, config, step, lr, validation, wide, progress)
        checkpoint(weights, config, record, score, plan, output, initial, progress)
        print("Validation", json.dumps(record, allow_nan=False), "selected", progress.best.get("step", 0), flush=True)
    return weights, snapshot(initial, progress, record, plan, "completed")


def load_stream(path: Path, vocabulary: int) -> tuple[torch.Tensor, dict[str, torch.Tensor], dict[str, torch.Tensor]]:
    manifest = json.loads((path / "manifest.json").read_text())
    source = path / "batches.pt"
    if manifest["sha256"] != sha256(source):
        raise ValueError("Training stream changed")
    data = torch.load(source, weights_only=True, map_location="cpu")
    stream = data["stream"]
    if (stream.ndim != 3 or stream.dtype != torch.int32 or stream.shape[1:] != (STORED_ROWS, 257)
            or not len(stream) or stream.min() < 0 or stream.max() >= vocabulary):
        raise ValueError("Invalid packed stream")
    return stream, data["validation"], data.get(WIDE, {})


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkpoint", type=Path, required=True)
    parser.add_argument("--stream", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--lr", type=float, default=0.000035)
    parser.add_argument("--interval", type=int, default=512)
    parser.add_argument("--steps", type=int, default=0, help="Optimizer steps after any skipped ones; 0 runs all")
    parser.add_argument("--skip", type=int, default=0, help="Optimizer steps at the start of the stream to leave out")
    parser.add_argument("--rows", type=int, default=STORED_ROWS, help="Rows per optimizer step, a multiple of 8")
    parser.add_argument("--warmup", type=int, help="Warmup steps; the default is 1/32 of the run")
    parser.add_argument("--min-free-gb", type=float, default=3.0)
    args = parser.parse_args()
    if not 0 < args.lr < 0.01 or args.interval < 1 or args.output.exists() or min(args.steps, args.skip) < 0:
        parser.error("Use a new output directory, positive interval and a small learning rate")
    if not mx.metal.is_available():
        parser.error("This training path requires a local Metal device")
    torch.set_num_threads(4)
    saved = torch.load(args.checkpoint, weights_only=True, map_location="cpu", mmap=True)
    config = ModelConfig(**saved["config"])
    stream, validation, wide = load_stream(args.stream, config.vocab_size)
    batches = regroup(stream, args.rows)[args.skip:]
    if not len(batches) or args.steps > len(batches):
        parser.error(f"The stream holds {len(batches)} steps of {args.rows} rows after skipping {args.skip}")
    batches = batches[:args.steps or None]
    warmup = max(1, len(batches) // 32) if args.warmup is None else args.warmup
    plan = Plan(args.lr, args.interval, len(batches), warmup, args.checkpoint.stat().st_size,
                int(args.min_free_gb * GIGABYTE))
    weights = from_torch(saved["model_state_dict"], config)
    del saved
    probe = batches[0, :1, :64]
    max_error = verify(weights, config, args.checkpoint, probe)
    print("Full checkpoint max logit difference", max_error, flush=True)
    args.output.mkdir(parents=True, exist_ok=False)
    try:
        ensure_space(args.output, 2 * plan.checkpoint_bytes, plan.min_free)
    except LowDisk as error:
        sys.exit(str(error))
    baseline = evaluate(weights, config, validation)
    print("Validation before", baseline, flush=True)
    manifest = json.loads((args.stream / "manifest.json").read_text())
    initial = {"parent_sha256": sha256(args.checkpoint), "stream_sha256": manifest["sha256"],
               "steps": len(batches), "skipped_steps": args.skip, "rows": args.rows, "lr": args.lr,
               "warmup": warmup, "interval": args.interval,
               "schedule": "linear warmup, then cosine from the peak to 10% of it", "mlx": version("mlx"),
               "optimizer": "AdamW 0.9/0.95 with bias correction and gradient norm clipping at 1",
               "precision": "bfloat16 compute, float32 master weights, optimizer and evaluation",
               "validation_before": baseline, f"{WIDE}_before": evaluate_wide(weights, config, wide),
               "max_logit_difference": max_error}
    (args.output / "run.json").write_text(json.dumps(initial, indent=2) + "\n")
    stop = Stop()
    signal.signal(signal.SIGINT, stop.request)
    signal.signal(signal.SIGTERM, stop.request)
    started = time.monotonic()
    try:
        weights, report = train(weights, config, iter(batches), validation, wide, plan, args.output, initial, stop)
    except (LowDisk, Interrupted) as error:
        sys.exit(str(error))
    if report["best_step"] == len(batches):
        report["export_max_logit_difference"] = verify(weights, config, args.output / "model.pt", probe)
    report["training_seconds"] = time.monotonic() - started
    write_json(args.output / "status.json", report)
    write_json(args.output / "metrics.json", report)
    if not report["best_step"]:
        sys.exit("No validation improvement over the parent; no weights were exported")
    print("Selected step", report["best_step"], flush=True)


if __name__ == "__main__":
    main()
