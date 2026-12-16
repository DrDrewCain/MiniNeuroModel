"""Inspect raw greedy continuations and count repeated four-token spans within each answer."""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import torch

from scripts.fit_recall import BPETokenizer, ContinualLLM, load_base, sha256

PROMPTS = (
    "The history of science", "When the battery of a robot runs low,",
    "The capital of France is", "As the sun rose over the mountains,",
    "The station was empty except for", "We decided to leave the village because",
    "I had never seen anything quite like", "She opened the letter and read",
    "The first sign of winter was", "Even before the door opened, he knew",
    "A simple way to explain gravity is", "When a glass of water freezes,",
    "To measure the distance between two points,", "The main purpose of a library is",
    "Plants need sunlight because", "In a small town by the sea,",
    "The robot stopped at the edge of", "The camera captured a picture of",
    "When the connection was lost, the computer", "The wheels turned slowly as",
)


def repetition(ids: list[int], size: int = 4) -> tuple[int, int]:
    spans = [tuple(ids[i:i + size]) for i in range(len(ids) - size + 1)]
    return len(spans) - len(set(spans)), len(spans)


@torch.no_grad()
def measure(model: ContinualLLM, tok: BPETokenizer, *, search: bool = False) -> dict[str, object]:
    observations = []
    repeated, total, count = 0, 0, 0
    # Batch equal-length prompts so padding cannot change their predictions.
    inputs = [tok.encode(prompt) for prompt in PROMPTS]
    for width in sorted({len(row) for row in inputs}):
        indices = [i for i, row in enumerate(inputs) if len(row) == width]
        ids = torch.tensor([inputs[i] for i in indices])
        if search:
            plan = model.plan(ids, width=4, horizon=64, repeat_cost=2., eos_token_id=tok.eos_token_id)
            outputs = torch.cat((ids, plan.paths[:, 0]), dim=1)
        else:
            outputs = model.generate(ids, max_new_tokens=64, do_sample=False, eos_token_id=tok.eos_token_id)
        for index, row in zip(indices, outputs.tolist(), strict=True):
            answer = row[width:]
            if tok.eos_token_id is not None and tok.eos_token_id in answer:
                answer = answer[:answer.index(tok.eos_token_id)]
            duplicates, spans = repetition(answer)
            observations.append({"prompt": PROMPTS[index], "continuation": tok.decode(answer),
                                 "ids": answer, "tokens": len(answer), "repeated": duplicates, "spans": spans})
            repeated += duplicates
            total += spans
            count += len(answer)
    return {"mode": "search" if search else "greedy", "prompts": len(inputs),
            "tokens": count, "repeated": repeated, "spans": total,
            "fraction": repeated / total if total else None, "observations": observations}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tokenizer", type=Path, required=True)
    parser.add_argument("--model", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--search", action="store_true", help="Probe the same four-beam decoding as reason_edge")
    args = parser.parse_args()
    torch.set_num_threads(4)
    tok = BPETokenizer.load(str(args.tokenizer))
    model = load_base(args.model, tok)
    result = measure(model, tok, search=args.search)
    result["sha256"] = sha256(args.model)
    with args.output.open("x") as dest:
        dest.write(json.dumps(result, indent=2, allow_nan=False) + "\n")
    print({key: value for key, value in result.items() if key != "observations"})


if __name__ == "__main__":
    main()
