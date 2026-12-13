"""Compare answer-token prediction on the same local test tasks. Never run generated code."""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import torch
from torch.nn import functional as F

from scripts.code_adapter import attach, load_head, tokenizer_hashes
from scripts.code_tasks import CONTEXT, LIMIT, Example, batches, split
from scripts.fit_recall import BPETokenizer, ContinualLLM, load_base, sha256


@torch.no_grad()
def evaluate(model: ContinualLLM, tok: BPETokenizer, records: list[Example]) -> dict[str, dict]:
    nonspace = torch.tensor([bool(tok.decode([i]).strip()) for i in range(len(tok))])
    result = {}
    for group, tokens, labels, mask in batches(records):
        logits = model(tokens)[0]
        hits = logits.argmax(-1).eq(labels)
        losses = F.cross_entropy(logits.transpose(1, 2), labels, reduction="none")
        for i, item in enumerate(group):
            visible = mask[i] & nonspace[labels[i]]
            result[item.key] = {
                "targets": int(mask[i].sum()), "correct": int(hits[i, mask[i]].sum()),
                "nll": float(losses[i, mask[i]].double().sum()),
                "nonspace": int(visible.sum()), "nonspace_correct": int(hits[i, visible].sum()),
            }
    # Measure the common prefix of a free-running greedy completion and a reference.
    # A different valid formulation may get no credit. No sampling or test-time updates.
    for item in records[:24]:
        prompt = torch.tensor([item.prompt])
        guess = model.generate(prompt, do_sample=False, max_new_tokens=8,
                               eos_token_id=tok.eos_token_id)[0, len(item.prompt):].tolist()
        prefix = 0
        for actual, target in zip(guess, item.answer[:8]):
            if actual != target:
                break
            prefix += 1
        result[item.key]["prefix"] = prefix
    return result


def summarize(rows: dict[str, dict]) -> dict[str, float]:
    lengths = []
    for row in rows.values():
        if not (0 <= row["nonspace_correct"] <= row["nonspace"] <= row["targets"] <= LIMIT
                and row["nonspace_correct"] <= row["correct"] <= row["targets"] and row["targets"] >= 8
                and row["correct"] - row["nonspace_correct"] <= row["targets"] - row["nonspace"]
                and math.isfinite(row["nll"]) and row["nll"] >= 0):
            raise ValueError("Invalid programming score")
        if "prefix" in row:
            if not 0 <= row["prefix"] <= 8:
                raise ValueError("Invalid completion prefix")
            lengths.append(row["prefix"])
    def total(key: str) -> int:
        return sum(int(r[key]) for r in rows.values())
    if len(lengths) != 24 or not total("nonspace"):
        raise ValueError("Incomplete test")
    return {"total_tokens": total("targets"), "accuracy": total("correct") / total("targets"),
            "nonspace_tokens": total("nonspace"), "nonspace_accuracy": total("nonspace_correct") / total("nonspace"),
            "perplexity": math.exp(sum(r["nll"] for r in rows.values()) / total("targets")),
            "mean_prefix_of_8": sum(lengths) / 24, "exact_first_8_of_24": lengths.count(8)}


def difference(before: dict[str, dict], after: dict[str, dict]) -> dict:
    keys = sorted(before)
    if before.keys() != after.keys() or any(before[k][field] != after[k][field]
                                           for k in keys for field in ("targets", "nonspace")):
        raise ValueError("Unpaired test inputs")
    counts = torch.tensor([before[k]["targets"] for k in keys], dtype=torch.double)
    delta = torch.tensor([after[k]["correct"] - before[k]["correct"] for k in keys], dtype=torch.double)
    indices = torch.randint(len(keys), (4000, len(keys)), generator=torch.Generator().manual_seed(982))
    draws = 100 * delta[indices].sum(1) / counts[indices].sum(1)
    return {"points": float(100 * delta.sum() / counts.sum()),
            "interval_95": draws.quantile(torch.tensor([.025, .975], dtype=torch.double)).tolist()}


def calculations(rows: dict[str, dict], test: list[str]) -> dict:
    if len(set(test)) != len(test) or len(test) != 192:
        raise ValueError("Expected 192 distinct test examples")
    for group in rows.values():
        if set(group) != set(test) or {k for k, v in group.items() if "prefix" in v} != set(test[:24]):
            raise ValueError("Score does not cover the reserved examples")
    return {"scores": {k: summarize(r) for k, r in rows.items()},
            "adapter_vs_base": difference(rows["07"], rows["07_with_adapter"]),
            "base_vs_05": difference(rows["05"], rows["07"])}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, required=True)
    parser.add_argument("--tokenizer", type=Path, required=True)
    parser.add_argument("--baseline", type=Path, required=True)
    parser.add_argument("--model", type=Path, required=True)
    parser.add_argument("--adapter", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    torch.set_num_threads(4)
    if args.output.exists():
        parser.error("Choose a new output path")
    training = json.loads((args.adapter / "metrics.json").read_text())
    weights = args.adapter / "head.pt"
    if (training["data_sha256"] != sha256(args.data) or training["tokenizer"] != tokenizer_hashes(args.tokenizer)
            or training["base_sha256"] != sha256(args.model) or training["adapter_sha256"] != sha256(weights)
            or training["answer_limit"] != LIMIT or training["context_tokens"] != CONTEXT):
        raise ValueError("Unmatched model, tokenizer or data")
    tok = BPETokenizer.load(str(args.tokenizer))
    groups, audit = split(args.data, tok)
    if training["tasks"] != {k: [r.key for r in v] for k, v in groups.items()} or training["filter"] != audit:
        raise ValueError("Different train/test split")
    results = {}
    for label, path in (("05", args.baseline), ("07", args.model)):
        model = load_base(path, tok)
        results[label] = evaluate(model, tok, groups["test"])
        print(label, summarize(results[label]), flush=True)
        if label == "07":
            head = load_head(weights, model.config.d_model, len(tok))
            model.lm_head = attach(model.lm_head, head)
            results["07_with_adapter"] = evaluate(model, tok, groups["test"])
            print("With adapter", summarize(results["07_with_adapter"]), flush=True)
        del model
    summary = calculations(results, training["tasks"]["test"])
    report = {"schema": "minimac.code.v1", "baseline_sha256": sha256(args.baseline), "training": training,
              "method": "Same 192 local programming records per model. Score the first 128 answer tokens "
                        "with true preceding tokens. Exclude prompt, padding and end markers. For the first "
                        "24 examples also compare eight greedy tokens without teacher forcing. Interval uses "
                        "4,000 paired task resamples. Prior pretraining overlap unknown. No program execution.",
              "rows": results, "summary": summary}
    with args.output.open("x") as out:
        out.write(json.dumps(report, indent=2, allow_nan=False) + "\n")
    print(summary["adapter_vs_base"])


if __name__ == "__main__":
    main()
