"""Fit a local formula decoder and select by validation sequence matches, then loss."""
from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import torch
from torch.nn import functional as F

from scripts.language_runtime import sha256
from scripts.formula_tasks import tasks, fingerprint
from src.model.formula import FormulaDecoder


def labels(raw: list[list[int]], symbols: list[int]) -> torch.Tensor:
    index = {token: j for j, token in enumerate(symbols)}
    rows = [torch.tensor([index[token] for token in row]) for row in raw]
    return torch.nn.utils.rnn.pad_sequence(rows, batch_first=True, padding_value=-100)


@torch.no_grad()
def validate(model: FormulaDecoder, batch: dict, targets: torch.Tensor, eos: int) -> tuple[int, float]:
    x, lengths = batch["features"], batch["lengths"]
    model.eval()
    logits = model(x, lengths, targets)
    loss = F.cross_entropy(logits.transpose(1, 2), targets)
    ids, _ = model.generate(x, lengths, eos)
    expected = targets.masked_fill(targets == -100, eos)
    size = max(expected.size(1), ids.size(1))
    ids = F.pad(ids, (0, size - ids.size(1)), value=eos)
    expected = F.pad(expected, (0, size - expected.size(1)), value=eos)
    return int(ids.eq(expected).all(1).sum()), float(loss)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    torch.set_num_threads(4)
    torch.manual_seed(332)
    data = torch.load(args.cache, map_location="cpu", weights_only=True, mmap=True)
    expanded = data.get("expanded", False)
    groups = tasks(expanded)
    train, val = (data["data"][name] for name in ("train", "validation"))
    for name in ("train", "validation"):
        if data["data"][name]["hash"] != fingerprint(groups[name]):
            raise ValueError("Feature cache belongs to a different split")
    args.output.mkdir(parents=True, exist_ok=False)
    symbols = sorted({i for row in train["answers"] for i in row})
    targets = labels(train["answers"], symbols)
    validation = labels(val["answers"], symbols)
    eos = symbols.index(data["eos"])
    dim = train["features"].size(-1)
    model = FormulaDecoder(dim, len(symbols))
    opt = torch.optim.AdamW(model.parameters(), lr=.003, weight_decay=.01)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, 32, eta_min=.00025)
    start = time.monotonic()
    best = (-1, -float("inf"))
    selected = 0
    history = []
    path = args.output / "decoder.pt"
    print("Train", targets.shape, "vocabulary", len(symbols), flush=True)
    for epoch in range(1, 33):
        model.train()
        losses = []
        for ix in torch.randperm(len(targets)).split(64):
            scores = model(train["features"][ix], train["lengths"][ix], targets[ix])
            loss = F.cross_entropy(scores.transpose(1, 2), targets[ix])
            opt.zero_grad(set_to_none=True)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1., error_if_nonfinite=True)
            opt.step()
            losses.append(loss.item())
        sched.step()
        exact, nll = validate(model, val, validation, eos)
        history.append({"epoch": epoch, "exact": exact, "loss": nll, "train_loss": sum(losses) / len(losses)})
        if (exact, -nll) > best:
            best = exact, -nll
            selected = epoch
            temporary = path.with_suffix(".partial")
            torch.save(model.state_dict(), temporary)
            temporary.replace(path)
        if epoch % 4 == 0 or epoch == 1:
            print(epoch, "exact", exact, "of", len(validation), "loss", round(nll, 5),
                  "seconds", round(time.monotonic() - start, 2), flush=True)
    model.load_state_dict(torch.load(path, map_location="cpu", weights_only=True))
    hits, nll = validate(model, val, validation, eos)
    if (hits, -nll) != best:
        raise RuntimeError("Reload failed to reproduce selected performance")
    report = {"schema": "minimac.formula.v1", "model_sha256": data["model_sha256"],
              "expanded": expanded,
              "tokenizer": data["tokenizer"], "seed": 332, "dim": dim, "symbols": symbols,
              "eos": eos, "parameters": sum(p.numel() for p in model.parameters()),
              "splits": {k: {"tasks": len(v), "formulas": len({t.answers() for t in v}),
                             "fingerprint": fingerprint(v)} for k, v in groups.items()},
              "validation": history, "best_epoch": selected, "decoder_sha256": sha256(path),
              "training_seconds": time.monotonic() - start}
    (args.output / "metrics.json").write_text(json.dumps(report, indent=2, allow_nan=False) + "\n")
    print("Selected", selected, "exact", hits)


if __name__ == "__main__":
    main()
