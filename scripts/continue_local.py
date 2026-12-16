"""Bounded next-token training on local text with a reserved evaluation sample."""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import time
from pathlib import Path

import torch

from scripts.pretrain import token_loss, train_epoch
from scripts.text_quality import validate_text
from src.model.llm import ContinualLLM, ModelConfig
from src.tokenization.bpe_tokenizer import BPETokenizer


def sample(path: Path, tokenizer: BPETokenizer, start: int, stop: int, rows: int,
           length: int) -> torch.Tensor:
    """Pack whole lines from disjoint byte ranges, dropping boundary fragments."""
    ids: list[int] = []
    required = rows * (length + 1)
    with path.open("rb") as source:
        source.seek(start)
        if start:
            source.readline()
        while source.tell() < stop and len(ids) < required:
            raw = source.readline()
            if not raw or source.tell() > stop:
                break
            decoded = raw.decode("utf-8")
            validate_text(decoded, path)
            line = decoded.strip()
            if line:
                ids.extend(tokenizer.encode(line, add_special_tokens=True))
    if len(ids) < required:
        raise ValueError(f"Insufficient text in {path} for {rows} rows")
    return torch.tensor(ids[:required], dtype=torch.long).reshape(rows, length + 1)


@torch.no_grad()
def evaluate(model: ContinualLLM, samples: dict[str, torch.Tensor]) -> dict[str, object]:
    model.eval()
    device = next(model.parameters()).device
    total = correct = 0
    loss = 0.0
    by_source: dict[str, float] = {}
    for name, rows in samples.items():
        subtotal = 0.0
        for batch in rows.split(4):
            batch = batch.to(device)
            labels = batch[:, 1:]
            logits, _, _ = model(batch[:, :-1])
            subtotal += token_loss(logits, labels).item()
            correct += int((logits.argmax(-1) == labels).sum().item())
            total += labels.numel()
        by_source[name] = subtotal / rows[:, 1:].numel()
        loss += subtotal
    return {"tokens": total, "loss": loss / total, "perplexity": math.exp(loss / total),
            "accuracy": correct / total, "loss_by_source": by_source}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkpoint", type=Path, required=True)
    parser.add_argument("--tokenizer", type=Path, required=True)
    parser.add_argument("--data", type=Path, required=True, nargs="+")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--steps", type=int, default=96)
    parser.add_argument("--length", type=int, default=128)
    parser.add_argument("--lr", type=float, default=3e-5)
    args = parser.parse_args()
    if args.steps < 1 or args.length < 1 or not 0 < args.lr < 1:
        parser.error("invalid training parameters")
    if len({path.name for path in args.data}) != len(args.data):
        parser.error("each input must have a distinct filename")
    args.output.mkdir(parents=True, exist_ok=False)
    torch.set_num_threads(min(8, torch.get_num_threads()))
    torch.manual_seed(42)
    checkpoint = torch.load(args.checkpoint, map_location="cpu", mmap=True, weights_only=True)
    config = ModelConfig(**checkpoint["config"])
    tokenizer = BPETokenizer.load(str(args.tokenizer))
    if config.vocab_size != len(tokenizer) or args.length > config.max_seq_len:
        raise ValueError("Incompatible vocabulary or sequence length")
    model = ContinualLLM(config)
    model.load_state_dict(checkpoint["model_state_dict"], strict=True)
    training: list[torch.Tensor] = []
    evaluation: dict[str, torch.Tensor] = {}
    for path in args.data:
        size = path.stat().st_size
        split = size * 9 // 10
        training.append(sample(path, tokenizer, 0, split, args.steps, args.length))
        evaluation[path.name] = sample(path, tokenizer, split, size, 32, args.length)
    batches = [{"input_ids": x[:, :-1], "labels": x[:, 1:]} for x in torch.stack(training, dim=1)]
    before = evaluate(model, evaluation)
    print("Before", before, flush=True)
    # The old optimizer's moments correspond to a different target offset.
    optimizer = torch.optim.AdamW(model.parameters(), lr=args.lr, betas=(0.9, 0.95),
                                  weight_decay=0.1, foreach=False)
    started = time.perf_counter()
    loss = train_epoch(model, batches, optimizer, "cpu", epoch=1)
    elapsed = time.perf_counter() - started
    del optimizer
    changed = 0
    for name, param in model.named_parameters():
        if not torch.isfinite(param).all():
            raise ArithmeticError(f"Nonfinite parameter in {name}")
        changed += int((param.detach() != checkpoint["model_state_dict"][name]).sum().item())
    if not changed:
        raise RuntimeError("No parameters updated")
    destination = args.output / "model.pt"
    torch.save({"config": checkpoint["config"], "model_state_dict": model.state_dict()}, destination)
    del model
    saved = torch.load(destination, map_location="cpu", weights_only=True, mmap=True)
    reloaded = ContinualLLM(config)
    reloaded.load_state_dict(saved["model_state_dict"], strict=True)
    after = evaluate(reloaded, evaluation)
    print("After", after, flush=True)
    prompt = "The history of science"
    ids = torch.tensor([tokenizer.encode(prompt)], dtype=torch.long)
    generated = reloaded.generate(ids, max_new_tokens=24, do_sample=False)
    result = {"before": before, "after": after, "train_loss": loss, "steps": args.steps,
              "tokens": args.steps * len(training) * args.length, "length": args.length,
              "training_seconds": elapsed, "device": "cpu", "torch": str(torch.__version__),
              "parameters": reloaded.get_num_params(), "changed_parameters": changed,
              "optimizer": "fresh AdamW", "lr": args.lr, "seed": 42,
              "parent_epoch": checkpoint.get("epoch"), "parent": str(args.checkpoint),
              "sources": [str(path) for path in args.data], "tokenizer": str(args.tokenizer),
              "sampling": "First complete lines in first 90% for training and last 10% for evaluation by byte offset",
              "generation": tokenizer.decode(generated[0].tolist())}
    for key, path in (("parent_sha256", args.checkpoint), ("model_sha256", destination)):
        with path.open("rb") as stream:
            result[key] = hashlib.file_digest(stream, "sha256").hexdigest()
    report = json.dumps(result, indent=2, allow_nan=False)
    (args.output / "metrics.json").write_text(report + "\n", encoding="utf-8")
    print(report)


if __name__ == "__main__":
    main()
