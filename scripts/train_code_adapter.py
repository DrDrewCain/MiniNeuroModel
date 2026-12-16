"""Learn a small programming completion head from local answer tokens on CPU."""
from __future__ import annotations

import argparse
import json
import math
import time
from pathlib import Path

import torch
from torch import nn
from torch.nn import functional as F

from scripts.code_adapter import RANK, adapter, load_head, tokenizer_hashes
from scripts.code_tasks import CONTEXT, LIMIT, SEED, Example, batches, split
from scripts.fit_recall import BPETokenizer, ContinualLLM, load_base, predict, sha256


@torch.no_grad()
def features(model: ContinualLLM, records: list[Example]) -> tuple[torch.Tensor, torch.Tensor]:
    """Reuse fixed hidden states across epochs. No original evaluation targets enter training."""
    count = sum(len(x.answer) for x in records)
    x = torch.empty((count, model.config.d_model), dtype=torch.float16)
    y = torch.empty(count, dtype=torch.long)
    filled = 0
    for i, (_, tokens, labels, mask) in enumerate(batches(records), 1):
        _, hidden = predict(model, tokens)
        stop = filled + int(mask.sum())
        x[filled:stop] = hidden[mask]
        y[filled:stop] = labels[mask]
        filled = stop
        if i % 48 == 0:
            print("Encoded", filled, "of", count, flush=True)
    if filled != count or not x.isfinite().all():
        raise ValueError("Invalid answer features")
    return x, y


@torch.no_grad()
def score(output: nn.Linear, head: nn.Module, validation: tuple[torch.Tensor, torch.Tensor]) -> float:
    x, y = validation
    total = 0.
    for a, b in zip(x.split(512), y.split(512), strict=True):
        total += F.cross_entropy(output(a.float()) + head(a.float()), b, reduction="sum").item()
    if not math.isfinite(total):
        raise ValueError("Nonfinite validation loss")
    return total / len(y)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", type=Path, required=True)
    parser.add_argument("--tokenizer", type=Path, required=True)
    parser.add_argument("--data", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    torch.set_num_threads(4)
    torch.manual_seed(SEED)
    start = time.monotonic()
    args.output.mkdir(parents=True, exist_ok=False)
    tokenizer = BPETokenizer.load(str(args.tokenizer))
    groups, audit = split(args.data, tokenizer)
    model = load_base(args.model, tokenizer).requires_grad_(False)
    validation = features(model, groups["validation"])
    x, y = features(model, groups["train"])
    output = model.lm_head
    del model
    head = adapter(x.size(1), len(tokenizer))
    base_loss = score(output, head, validation)
    print("Before", base_loss, flush=True)
    opt = torch.optim.AdamW(head.parameters(), lr=.0025)
    schedule = torch.optim.lr_scheduler.CosineAnnealingLR(opt, 6, eta_min=.00025)
    best_loss, best_epoch = base_loss, 0
    history = []
    path = args.output / "head.pt"
    for epoch in range(1, 7):
        for ix in torch.randperm(len(y)).split(512):
            batch = x[ix].float()
            logits = output(batch) + head(batch)
            loss = F.cross_entropy(logits, y[ix])
            opt.zero_grad(set_to_none=True)
            loss.backward()
            nn.utils.clip_grad_norm_(head.parameters(), 1., error_if_nonfinite=True)
            opt.step()
        val_loss = score(output, head, validation)
        print("Epoch", epoch, "validation loss", val_loss, flush=True)
        history.append({"epoch": epoch, "loss": val_loss, "lr": opt.param_groups[0]["lr"]})
        if val_loss < best_loss:
            best_loss, best_epoch = val_loss, epoch
            temporary = path.with_suffix(".partial")
            torch.save(head.state_dict(), temporary)
            temporary.replace(path)
        schedule.step()
    if not best_epoch:
        raise RuntimeError("No improvement on the validation set")
    reloaded = load_head(path, x.size(1), len(tokenizer))
    if score(output, reloaded, validation) != best_loss:
        raise RuntimeError("Saved adapter does not reproduce the best loss")
    report = {"format": 1, "base_sha256": sha256(args.model), "adapter_sha256": sha256(path),
              "tokenizer": tokenizer_hashes(args.tokenizer), "data_sha256": sha256(args.data),
              "context_tokens": CONTEXT, "answer_limit": LIMIT, "seed": SEED, "filter": audit,
              "tasks": {k: [r.key for r in rows] for k, rows in groups.items()},
              "training_tokens_per_epoch": len(y), "validation_tokens": len(validation[1]),
              "rank": RANK, "trainable": sum(p.numel() for p in head.parameters()),
              "validation_before": base_loss, "validation": history, "best_epoch": best_epoch,
              "elapsed_seconds": time.monotonic() - start}
    (args.output / "metrics.json").write_text(json.dumps(report, indent=2, allow_nan=False) + "\n")
    print("Selected", best_epoch, report["elapsed_seconds"], flush=True)


if __name__ == "__main__":
    main()
