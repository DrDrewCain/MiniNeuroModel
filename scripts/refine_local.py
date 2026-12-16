"""Balanced, bounded continuation on fresh regions of the two local corpora."""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import time
from collections.abc import Iterable, Iterator
from pathlib import Path

import torch

from scripts.continue_local import evaluate, sample
from scripts.pretrain import token_loss
from src.model.llm import ContinualLLM, ModelConfig
from src.tokenization.bpe_tokenizer import BPETokenizer


def training_rows(path: Path, tokenizer: BPETokenizer, rows: int, length: int,
                  start: int, stop: int, shards: int) -> torch.Tensor:
    """Sample nonoverlapping regions and shuffle packed sequences, preserving token order."""
    if not 0 <= start < stop <= 85 or shards < 1 or rows < shards or rows % shards:
        raise ValueError("choose disjoint training regions below 85% and equal-size shards")
    size = path.stat().st_size
    edges = [size * (start * shards + i * (stop - start)) // (100 * shards) for i in range(shards + 1)]
    packed = torch.cat([sample(path, tokenizer, a, b, rows // shards, length)
                        for a, b in zip(edges, edges[1:])])
    return packed[torch.randperm(rows)]


def rate(step: int, total: int, peak: float) -> float:
    warmup = max(1, total // 32)
    if step <= warmup:
        return peak * step / warmup
    progress = (step - warmup) / (total - warmup)
    return peak * (0.55 + 0.45 * math.cos(math.pi * progress))


def windows(row: bytes, width: int = 32) -> Iterator[bytes]:
    """All contiguous windows, aligned on 32-bit token boundaries."""
    for offset in range(0, len(row) - 4 * width + 1, 4):
        yield row[offset:offset + 4 * width]


def protected_windows(samples: Iterable[torch.Tensor]) -> set[bytes]:
    return {key for matrix in samples for row in matrix.int().numpy() for key in windows(row.tobytes())}


def exclude_overlaps(packed: torch.Tensor, protected: set[bytes], seen: set[bytes]) -> tuple[torch.Tensor, dict[str, int]]:
    indices = []
    duplicates = overlaps = 0
    for i, row in enumerate(packed.int().numpy()):
        raw = row.tobytes()
        if raw in seen:
            duplicates += 1
        elif any(key in protected for key in windows(raw)):
            overlaps += 1
        else:
            indices.append(i)
            seen.add(raw)
    return packed[indices], {"duplicates": duplicates, "overlaps": overlaps, "candidates": len(packed)}


def sha256(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkpoint", type=Path, required=True)
    parser.add_argument("--tokenizer", type=Path, required=True)
    parser.add_argument("--data", type=Path, required=True, nargs="+")
    parser.add_argument("--supplement", type=Path, nargs="+", default=[])
    parser.add_argument("--protect", type=Path, nargs="+", default=[])
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--device", choices=("cpu", "mps"), default="cpu")
    parser.add_argument("--steps", type=int, default=1152)
    parser.add_argument("--length", type=int, default=256)
    parser.add_argument("--per-source", type=int, default=4)
    parser.add_argument("--shards", type=int, default=32)
    parser.add_argument("--start", type=int, default=2)
    parser.add_argument("--stop", type=int, default=42)
    parser.add_argument("--interval", type=int, default=192)
    parser.add_argument("--lr", type=float, default=5e-5)
    parser.add_argument("--bf16", action="store_true")
    args = parser.parse_args()
    if min(args.steps, args.length, args.per_source, args.interval) < 1 or not 0 < args.lr < 1:
        parser.error("invalid training dimensions or learning rate")
    sources = args.data + args.supplement
    if len({p.name for p in sources}) != len(sources):
        parser.error("distinct filenames required")
    if {p.resolve() for p in sources} & {p.resolve() for p in args.protect}:
        parser.error("test files cannot be training sources")
    if args.device == "mps" and not torch.backends.mps.is_available():
        parser.error("Metal is unavailable")
    if args.output.exists():
        parser.error("choose a new output directory")
    torch.set_num_threads(min(8, torch.get_num_threads()))
    torch.manual_seed(42)
    base = torch.load(args.checkpoint, weights_only=True, map_location="cpu", mmap=True)
    config = ModelConfig(**base["config"])
    tok = BPETokenizer.load(str(args.tokenizer))
    if config.vocab_size != len(tok) or args.length > config.max_seq_len:
        parser.error("incompatible vocabulary or sequence length")
    model = ContinualLLM(config)
    model.load_state_dict(base["model_state_dict"], strict=True)
    holdout: dict[str, torch.Tensor] = {}
    validation: dict[str, torch.Tensor] = {}
    training: list[torch.Tensor] = []
    for path in args.data:
        size = path.stat().st_size
        split = size * 9 // 10
        holdout[path.name] = sample(path, tok, split, size, 32, args.length)
        validation[path.name] = sample(path, tok, size * 85 // 100, split, 32, args.length)
    audit: dict[str, dict[str, int]] = {}
    protected = protected_windows([*validation.values(), *holdout.values(),
                                   *(sample(p, tok, 0, p.stat().st_size, 32, args.length) for p in args.protect)])
    seen: set[bytes] = set()
    for path in sources:
        per_step = args.per_source if path in args.data else 1
        required = args.steps * per_step
        reserve = args.shards * math.ceil(required / (args.shards * 10)) if args.protect else 0
        packed = training_rows(path, tok, required + reserve, args.length, args.start, args.stop, args.shards)
        if args.protect:
            packed, audit[path.name] = exclude_overlaps(packed, protected, seen)
            if len(packed) < required:
                raise ValueError(f"Insufficient unique training rows in {path}")
        training.append(packed[:required].reshape(args.steps, per_step, args.length + 1))
        print("Packed", path.name, training[-1].shape, audit.get(path.name), flush=True)
    batches = torch.cat(training, dim=1)
    args.output.mkdir(parents=True, exist_ok=False)
    before = evaluate(model, holdout)
    print("Baseline", before, flush=True)
    model.to(args.device)
    if config.tie_embeddings and model.lm_head.weight is not model.token_embedding.weight:
        model.lm_head.weight = model.token_embedding.weight
    optimizer = torch.optim.AdamW(model.parameters(), lr=args.lr, betas=(0.9, 0.95),
                                  weight_decay=0.1, foreach=False)
    destination = args.output / "model.pt"
    temporary = args.output / "partial.pt"
    best = math.inf
    best_step = 0
    tokens = batches.size(1) * args.length
    history = []
    running = 0.0
    started = time.perf_counter()
    for step, batch in enumerate(batches, 1):
        model.train()
        learning_rate = rate(step, args.steps, args.lr)
        optimizer.param_groups[0]["lr"] = learning_rate
        optimizer.zero_grad(set_to_none=True)
        batch = batch.to(args.device)
        with torch.autocast(args.device, dtype=torch.bfloat16, enabled=args.bf16):
            logits, _, _ = model(batch[:, :-1])
            loss = token_loss(logits.float(), batch[:, 1:]) / tokens
        loss.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0, error_if_nonfinite=True)
        optimizer.step()
        running += loss.item()
        if step % 32 == 0 or step == 1:
            print("Step", step, "mean loss", round(running / step, 4), "tokens/s",
                  round(tokens * step / (time.perf_counter() - started)), flush=True)
        if args.device == "mps" and step % 64 == 0:
            torch.mps.empty_cache()
        if step % args.interval and step != args.steps:
            continue
        score = evaluate(model, validation)
        record = {"step": step, "lr": learning_rate, "train_loss": running / step, "validation": score}
        history.append(record)
        print(json.dumps(record, allow_nan=False), flush=True)
        with (args.output / "history.jsonl").open("a") as log:
            log.write(json.dumps(record, allow_nan=False) + "\n")
        validation_loss = score["loss"]
        if not isinstance(validation_loss, float) or not math.isfinite(validation_loss):
            raise ArithmeticError("Invalid validation loss")
        if validation_loss < best:
            best = validation_loss
            best_step = step
            torch.save({"config": base["config"], "model_state_dict": model.state_dict()}, temporary)
            temporary.replace(destination)
    elapsed = time.perf_counter() - started
    del model, optimizer
    saved = torch.load(destination, weights_only=True, mmap=True, map_location="cpu")
    selected = ContinualLLM(config)
    selected.load_state_dict(saved["model_state_dict"], strict=True)
    changed = 0
    for name, param in selected.named_parameters():
        if not torch.isfinite(param).all():
            raise ArithmeticError(f"Nonfinite parameter in {name}")
        changed += int((param.detach() != base["model_state_dict"][name]).sum().item())
    if not changed:
        raise RuntimeError("No parameters updated")
    after = evaluate(selected, holdout)
    result = {"before": before, "after": after, "best_step": best_step, "tokens": tokens * best_step,
              "total_training_tokens": tokens * args.steps, "training_seconds": elapsed,
              "history": history, "selection": "minimum validation loss on the 85-90% region by byte offset",
              "evaluation": "32 sequences starting in the final 10% of each source, full precision CPU",
              "args": vars(args), "overlap_audit": audit, "seed": 42,
              "optimizer": "fresh AdamW with warmup and cosine decay",
              "changed_parameters": changed, "parameters": selected.get_num_params(),
              "torch": str(torch.__version__), "parent_sha256": sha256(args.checkpoint),
              "model_sha256": sha256(destination)}
    (args.output / "metrics.json").write_text(json.dumps(result, default=str, indent=2, allow_nan=False) + "\n")
    print("Selected step", best_step, "after", after)


if __name__ == "__main__":
    main()
