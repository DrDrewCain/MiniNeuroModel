"""Generate completions from local adapter 08 using only the new prompts."""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import torch

from scripts.code_adapter import attach, load_head, load_base, BPETokenizer, sha256, tokenizer_hashes
from scripts.formula_tasks import PROBES, SENSORS, tasks, fingerprint


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", type=Path, required=True)
    parser.add_argument("--tokenizer", type=Path, required=True)
    parser.add_argument("--adapter", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--extend", type=Path, help="Existing baseline for compositions and manual prompts")
    args = parser.parse_args()
    torch.set_num_threads(4)
    config = json.loads((args.adapter / "metrics.json").read_text())
    path = args.adapter / "head.pt"
    if (sha256(args.model) != config["base_sha256"] or sha256(path) != config["adapter_sha256"]
            or tokenizer_hashes(args.tokenizer) != config["tokenizer"]):
        raise ValueError("Inconsistent adapter metadata")
    tok = BPETokenizer.load(str(args.tokenizer))
    model = load_base(args.model, tok)
    model.lm_head = attach(model.lm_head, load_head(path, model.config.d_model, len(tok)))
    group = tasks()["test"] + PROBES
    start = 0
    if args.extend:
        previous = json.loads(args.extend.read_text())
        if (previous["fingerprint"] != fingerprint(group) or previous["adapter_sha256"] != config["adapter_sha256"]
                or previous["model_sha256"] != config["base_sha256"] or previous["limit"] != 40
                or len(previous["outputs"]) != len(group)):
            parser.error("Wrong previous run")
        start = len(group)
    group += SENSORS
    inputs = [tok.encode(f"### Instruction:\n{item.prompt}\n\n### Input:\n\n\n### Output:\n")[-80:]
              for item in group]
    results = [""] * len(group)
    if start:
        results[:start] = previous["outputs"]
    for width in sorted({len(x) for x in inputs}):
        indices = [j for j, x in enumerate(inputs) if len(x) == width and j >= start]
        if not indices:
            continue
        for batch in range(0, len(indices), 16):
            ix = indices[batch:batch + 16]
            tokens = torch.tensor([inputs[j] for j in ix])
            outputs = model.generate(tokens, max_new_tokens=40, do_sample=False, eos_token_id=tok.eos_token_id)
            for j, row in zip(ix, outputs[:, width:].tolist(), strict=True):
                if tok.eos_token_id in row:
                    row = row[:row.index(tok.eos_token_id)]
                results[j] = tok.decode(row)
        print("Scored prompt length", width, "count", len(indices), flush=True)
    report = {"adapter_sha256": config["adapter_sha256"], "model_sha256": config["base_sha256"],
              "fingerprint": fingerprint(group), "limit": 40, "outputs": results}
    with args.output.open("x") as out:
        out.write(json.dumps(report, indent=2, allow_nan=False) + "\n")


if __name__ == "__main__":
    main()
