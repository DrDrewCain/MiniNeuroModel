"""Teach the model to leave artificial repetitions after natural training prefixes."""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import mlx.core as mx
import mlx.nn as nn
import torch

from scripts.mlx_backend import Weights, forward, from_torch, save_weights, trainer
from scripts.refine_local import ModelConfig, rate, sha256
from scripts.train_stream import evaluate, verify

CLEAN = 224
EXTRA = 32


def prepare(rows: torch.Tensor, seed: int) -> torch.Tensor:
    """Preserve the real prefix. The last 32 slots are synthetic negative targets only."""
    if rows.ndim != 2 or rows.size(1) != CLEAN + EXTRA + 1:
        raise ValueError("Expected 257 token rows")
    rng = torch.Generator().manual_seed(seed)
    prefix = rows[:, :CLEAN + 1]
    lengths = torch.randint(2, 21, (len(rows), 1), generator=rng)
    positions = torch.arange(EXTRA)[None] % lengths
    synthetic = prefix.gather(1, CLEAN + 1 - lengths + positions)
    # Exclude document boundaries and genuine continuations that start with the same phrase.
    original = rows[:, CLEAN + 1:CLEAN + 5]
    valid = (synthetic.ne(0).all(1) & original.ne(0).all(1)
             & synthetic[:, :4].ne(original).any(1))
    synthetic = torch.where(valid[:, None], synthetic, torch.zeros_like(synthetic))
    return torch.cat((prefix, synthetic), dim=1)


def correction_loss(weights: Weights, rows: mx.array, config: ModelConfig) -> mx.array:
    logits = forward(weights, rows[:, :-1], config, mixed=True)
    targets = rows[:, 1:]
    clean = nn.losses.cross_entropy(logits[:, :CLEAN], targets[:, :CLEAN], reduction="mean")
    # Start at the fourth repeated token. No synthetic token is a positive example.
    negatives = targets[:, CLEAN + 3:]
    nll = nn.losses.cross_entropy(logits[:, CLEAN + 3:], negatives)
    valid = negatives != 0
    penalty = -mx.log1p(-mx.minimum(mx.exp(-nll), 0.99999))
    loss: mx.array = clean + 0.12 * mx.sum(penalty * valid) / mx.maximum(mx.sum(valid), 1)
    return loss


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkpoint", type=Path, required=True)
    parser.add_argument("--stream", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    torch.set_num_threads(4)
    manifest = json.loads((args.stream / "manifest.json").read_text())
    path = args.stream / "batches.pt"
    if manifest["sha256"] != sha256(path):
        raise ValueError("Training data changed")
    data = torch.load(path, weights_only=True, map_location="cpu")
    source = data["stream"]
    if source.ndim != 3 or source.size(0) < 96 or source.size(1) != 8:
        parser.error("Expected at least 96 complete batches")
    indices = torch.randperm(len(source), generator=torch.Generator().manual_seed(1007))[:96]
    original = source[indices].flatten(0, 1)
    batches = prepare(original, 202).reshape(96, 8, -1)
    saved = torch.load(args.checkpoint, map_location="cpu", weights_only=True, mmap=True)
    config = ModelConfig(**saved["config"])
    params = from_torch(saved["model_state_dict"], config)
    args.output.mkdir(parents=True, exist_ok=False)
    before = evaluate(params, config, data["validation"])
    print("Before", before, flush=True)
    update, optimizer = trainer(params, config, correction_loss)
    for step, batch in enumerate(batches, 1):
        lr = mx.array(rate(step, len(batches), 0.000006))
        params, loss, norm = update(params, mx.array(batch.numpy()), lr)
        mx.eval(params, optimizer.state, loss, norm)
        if not math.isfinite(loss.item()) or not math.isfinite(norm.item()):
            raise ArithmeticError("Nonfinite gradient or loss")
        if step % 24 == 0:
            print(step, loss.item(), flush=True)
    after = evaluate(params, config, data["validation"])
    destination = args.output / "model.pt"
    save_weights(params, config, destination)
    difference = verify(params, config, destination, original[:1, :64])
    result = {"before": before, "after": after, "steps": len(batches), "peak_lr": 6e-6,
              "positive_replay": len(original) * CLEAN,
              "negative_targets": int(batches[:, :, CLEAN + 4:].count_nonzero()),
              "parent_sha256": sha256(args.checkpoint), "model_sha256": sha256(destination),
              "stream_sha256": manifest["sha256"], "max_logit_difference": difference}
    (args.output / "metrics.json").write_text(json.dumps(result, indent=2, allow_nan=False) + "\n")
    print(result)


if __name__ == "__main__":
    main()
