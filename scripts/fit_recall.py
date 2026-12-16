"""Fit a small causal copy head on local text. Reserve the final 15% for scoring."""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import torch

from scripts.language_runtime import load_base, predict
from scripts.refine_local import (BPETokenizer, ContinualLLM, exclude_overlaps,
                                  protected_windows, sample, sha256, training_rows)
from src.model.recall import Observations, PrefixRecall


def corpora(root: Path) -> tuple[list[Path], list[Path]]:
    general = [root / "training/general" / name for name in ("wikitext.txt", "fineweb-edu.txt")]
    # The historic Stack Overflow capture contains binary data decoded as text.
    external = [root / "external/gutenberg/gutenberg_11.txt"]
    return general, external


def samples(root: Path, tokenizer: BPETokenizer) -> dict[str, dict[str, torch.Tensor]]:
    general, external = corpora(root)
    groups: dict[str, dict[str, torch.Tensor]] = {
        "validation": {}, "heldout": {}, "external_prose": {}, "distributed": {}
    }
    for path in general:
        size = path.stat().st_size
        split = size * 9 // 10
        groups["validation"][path.name] = sample(path, tokenizer, size * 85 // 100, split, 32, 256)
        groups["heldout"][path.name] = sample(path, tokenizer, split, size, 32, 256)
        # Sample across the rest of the reserved region instead of one contiguous passage.
        groups["distributed"][path.name] = torch.cat([
            sample(path, tokenizer, size * pct // 100, size * (pct + 1) // 100, 16, 256)
            for pct in range(91, 99)
        ])
    for path in external:
        groups["external_prose"][path.name] = sample(path, tokenizer, 0, path.stat().st_size, 32, 256)
    return groups


@torch.no_grad()
def compare(model: ContinualLLM, recall: PrefixRecall, rows: torch.Tensor) -> torch.Tensor:
    """Per row return correct counts and summed negative log likelihoods for both predictors."""
    results = []
    for batch in rows.split(4):
        inputs, target = batch[:, :-1], batch[:, 1:]
        logits, hidden = predict(model, inputs)
        memory = Observations.read(inputs, logits, hidden, recall.eos)
        probabilities = recall(memory, inputs, logits, hidden, model.config.max_seq_len)
        fields = []
        for distribution in (logits.softmax(-1), probabilities):
            hits = distribution.argmax(-1).eq(target).sum(-1)
            mass = distribution.gather(-1, target.unsqueeze(-1)).squeeze(-1)
            fields.extend([hits, -mass.clamp_min(1e-30).log().double().sum(-1)])
        results.append(torch.stack(fields, dim=1))
    return torch.cat(results)


def summarize(scores: torch.Tensor, length: int = 256) -> dict[str, float]:
    accuracy, loss, assisted, assisted_loss = (scores.mean(0) / length).tolist()
    return {"accuracy": accuracy, "perplexity": math.exp(loss), "recall_accuracy": assisted,
            "recall_perplexity": math.exp(assisted_loss), "recall_loss": assisted_loss}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-root", type=Path, required=True)
    parser.add_argument("--checkpoint", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--rows", type=int, default=384, help="Rows per corpus in multiples of 32")
    args = parser.parse_args()
    if not 32 <= args.rows <= 1024 or args.rows % 32:
        parser.error("Use a multiple of 32 between 32 and 1024 rows per source")
    torch.manual_seed(73)
    torch.set_num_threads(4)
    tok = BPETokenizer.load(str(args.data_root / "tokenizers/wikitext_8k_byte_level"))
    if tok.eos_token_id is None:
        parser.error("Need a document delimiter")
    groups = samples(args.data_root, tok)
    holdback = protected_windows(rows for group in groups.values() for rows in group.values())
    seen: set[bytes] = set()
    audit = {}
    selected = []
    for path in corpora(args.data_root)[0]:
        candidates = training_rows(path, tok, args.rows + 32, 256, 63, 65, 16)
        rows, audit[path.name] = exclude_overlaps(candidates, holdback, seen)
        if len(rows) < args.rows:
            raise RuntimeError(f"Insufficient unique training rows in {path}")
        selected.append(rows[:args.rows])
    train = torch.stack(selected, dim=1).flatten(0, 1)
    validation = torch.cat(list(groups["validation"].values()))
    model = load_base(args.checkpoint, tok)
    head = PrefixRecall(tok.eos_token_id)
    optimizer = torch.optim.AdamW(head.parameters(), lr=0.025, weight_decay=0.01)
    batches = train.split(4)
    schedule = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, len(batches), eta_min=0.003)
    args.output.mkdir(parents=True, exist_ok=False)
    history = []
    best_loss = math.inf
    selected_step = 0
    destination = args.output / "recall.pt"
    for step, batch in enumerate(batches, 1):
        inputs, targets = batch[:, :-1], batch[:, 1:]
        logits, hidden = predict(model, inputs)
        optimizer.zero_grad(set_to_none=True)
        loss = head.loss(inputs, logits, hidden, targets)
        loss.backward()
        torch.nn.utils.clip_grad_norm_(head.parameters(), 1.0, error_if_nonfinite=True)
        optimizer.step()
        schedule.step()
        if step % 32 == 0:
            print("Step", step, "loss", loss.item(), flush=True)
        if step % 96 == 0 or step == len(batches):
            metrics = summarize(compare(model, head, validation))
            print("Validation", step, metrics, flush=True)
            history.append({"step": step, **metrics})
            if metrics["recall_loss"] < best_loss:
                best_loss = metrics["recall_loss"]
                selected_step = step
                temp = destination.with_suffix(".partial")
                torch.save(head.state_dict(), temp)
                temp.replace(destination)
    report = {"backbone": str(args.checkpoint), "backbone_sha256": sha256(args.checkpoint),
              "seed": 73, "training_region_percent": [63, 65], "overlap_audit": audit,
              "targets": len(train) * 256, "parameters": sum(p.numel() for p in head.parameters()),
              "best_step": selected_step, "validation": history, "recall_sha256": sha256(destination)}
    (args.output / "metrics.json").write_text(json.dumps(report, indent=2, allow_nan=False) + "\n")


if __name__ == "__main__":
    main()
