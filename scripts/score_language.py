"""Paired, full-precision evaluation of two language checkpoints and optional prefix recall."""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import torch

from scripts.fit_recall import BPETokenizer, PrefixRecall, compare, load_base, samples, sha256, summarize


def paired_delta(scores: torch.Tensor) -> dict[str, object]:
    """Bootstrap adjacent blocks of four sequences, stratified by source."""
    if scores.ndim != 2 or not scores.numel() or scores.size(1) % 4:
        raise ValueError("Expected equally sized sources with complete four-row blocks")
    blocks = scores.double().reshape(scores.size(0), -1, 4).mean(-1)
    draws = torch.randint(blocks.size(1), (scores.size(0), 4000, blocks.size(1)),
                          generator=torch.Generator().manual_seed(19))
    means = torch.gather(blocks[:, None].expand_as(draws), 2, draws).mean((0, 2))
    return {"delta_points": float(blocks.mean()), "interval_95": means.quantile(
        torch.tensor([.025, .975], dtype=torch.double)).tolist()}


def evaluate_checkpoint(path: Path, tok: BPETokenizer, head: PrefixRecall,
                        groups: dict[str, dict[str, torch.Tensor]]) -> dict[str, torch.Tensor]:
    model = load_base(path, tok)
    result = {}
    for name, sources in groups.items():
        if name == "validation":
            continue
        scores = torch.stack([compare(model, head, rows) for rows in sources.values()])
        result[name] = scores
        print(path, name, summarize(scores.flatten(0, 1)), flush=True)
    return result


def paired_results(groups: dict[str, dict[str, torch.Tensor]], before: dict[str, torch.Tensor],
                   after: dict[str, torch.Tensor]) -> dict[str, object]:
    results: dict[str, object] = {}
    for name, old in before.items():
        new = after[name]
        results[name] = {
            "targets": old.size(0) * old.size(1) * 256,
            "before": summarize(old.flatten(0, 1)), "after": summarize(new.flatten(0, 1)),
            "row_columns": ["correct", "negative_log_likelihood", "recall_correct",
                            "recall_negative_log_likelihood"],
            "rows": {source: {"before": old[index].tolist(), "after": new[index].tolist()}
                     for index, source in enumerate(groups[name])},
            "by_source": {source: {"before": summarize(old[index]), "after": summarize(new[index])}
                          for index, source in enumerate(groups[name])},
            "weights_vs_baseline": paired_delta((new[:, :, 0] - old[:, :, 0]) * (100 / 256)),
            "with_recall_vs_baseline": paired_delta((new[:, :, 2] - old[:, :, 0]) * (100 / 256)),
            "recall_vs_weights": paired_delta((new[:, :, 2] - new[:, :, 0]) * (100 / 256)),
        }
    return results


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-root", type=Path, required=True)
    parser.add_argument("--before", type=Path, required=True)
    parser.add_argument("--after", type=Path, required=True)
    parser.add_argument("--recall", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--extra-prose", action="store_true", help="Also evaluate the three reserved books")
    args = parser.parse_args()
    torch.set_num_threads(4)
    tok = BPETokenizer.load(str(args.data_root / "tokenizers/wikitext_8k_byte_level"))
    if tok.eos_token_id is None:
        parser.error("Need a document delimiter")
    head = PrefixRecall(tok.eos_token_id)
    head.load_state_dict(torch.load(args.recall, weights_only=True, map_location="cpu"), strict=True)
    head.eval()
    groups = samples(args.data_root, tok)
    if args.extra_prose:
        from scripts.prepare_stream import prose_test
        groups["new_prose"] = prose_test(args.data_root, tok)
    before = evaluate_checkpoint(args.before, tok, head, groups)
    after = evaluate_checkpoint(args.after, tok, head, groups)
    report = {"sha256": {str(p): sha256(p) for p in (args.before, args.after, args.recall)},
              "method": "Full vocabulary, teacher-forced, 256 targets per row. Each prefix resets per row. "
                        "Recall has access only to observed tokens through the current input. "
                        "Intervals use 4,000 paired block resamples within each source, four rows per block. "
                        "Results apply to these passages. Earlier pretraining overlap is unknown.",
              "results": paired_results(groups, before, after)}
    with args.output.open("x") as out:
        out.write(json.dumps(report, indent=2, allow_nan=False) + "\n")


if __name__ == "__main__":
    main()
