"""Generate an optional two-reading formula as JSON text. No hardware or execution interface."""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import torch

from scripts.language_runtime import BPETokenizer, load_base, sha256, tokenizer_hashes
from scripts.formula_features import encode
from src.model.formula import FormulaDecoder
from src.model.formula_check import select


def predictions(checkpoint: Path, tokenizer: Path, directory: Path, prompts: list[str]) -> list[dict]:
    metadata = json.loads((directory / "metrics.json").read_text())
    path = directory / "decoder.pt"
    if (metadata["schema"] != "minimac.formula.v1" or sha256(checkpoint) != metadata["model_sha256"]
            or tokenizer_hashes(tokenizer) != metadata["tokenizer"] or sha256(path) != metadata["decoder_sha256"]):
        raise ValueError("Model, tokenizer or decoder mismatch")
    tok = BPETokenizer.load(str(tokenizer))
    symbols = metadata["symbols"]
    eos = metadata["eos"]
    if (not 1 < len(symbols) <= 128 or not all(type(i) is int and 0 <= i < len(tok) for i in symbols)
            or sorted(set(symbols)) != symbols or not 0 <= eos < len(symbols) or symbols[eos] != tok.eos_token_id):
        raise ValueError("Invalid decoder vocabulary")
    if any(not p.strip() or len(p) > 320 for p in prompts):
        raise ValueError("Expected a short prompt")
    model = load_base(checkpoint, tok)
    features, lengths = encode(model, tok, prompts)
    del model
    network = FormulaDecoder(features.size(-1), len(symbols))
    network.load_state_dict(torch.load(path, map_location="cpu", weights_only=True), strict=True)
    network.eval()
    outputs: list[dict] = [{} for _ in prompts]
    for width, key in ((1, "greedy"), (8, "search")):
        plan = network.plan(features, lengths, eos, width)
        for record, rows, scores in zip(outputs, plan.paths.tolist(), plan.costs.tolist(), strict=True):
            options = []
            for row, cost in zip(rows, scores, strict=True):
                complete = eos in row
                ids = row[:row.index(eos)] if complete else row
                options.append({"source": tok.decode([symbols[k] for k in ids]), "cost": cost, "complete": complete})
            record[key] = options
    return outputs


def sources(record: dict, key: str = "search") -> list[str]:
    return [entry["source"] if entry["complete"] else "" for entry in record[key]]


def main() -> None:
    import sys
    from contextlib import redirect_stdout
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", type=Path, default=Path("checkpoints/general-next-token-07/model.pt"))
    parser.add_argument("--tokenizer", type=Path, default=Path("data/tokenizer"))
    parser.add_argument("--decoder", type=Path, default=Path("checkpoints/formula-09b"))
    parser.add_argument("--prompt", required=True)
    parser.add_argument("--example", nargs=3, type=int, action="append", default=[], metavar=("X", "Y", "OUTPUT"))
    args = parser.parse_args()
    torch.set_num_threads(4)
    with redirect_stdout(sys.stderr):
        options = sources(predictions(args.model, args.tokenizer, args.decoder, [args.prompt])[0])
    status, index = select(options, args.example)
    print(json.dumps({"status": status, "rank": None if index is None else index + 1,
                      "suggestion": None if index is None else options[index], "executed": False}, allow_nan=False))


if __name__ == "__main__":
    main()
