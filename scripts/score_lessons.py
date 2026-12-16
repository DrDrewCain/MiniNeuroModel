"""Score a checkpoint on the fixed lesson exam: forced choice, blanked-state control and free generation."""
from __future__ import annotations

import argparse
import hashlib
import json
import time
from pathlib import Path

import torch

from scripts.language_runtime import load_base, tokenizer_hashes
from scripts.refine_local import BPETokenizer, ContinualLLM, sha256
from src.model.attention import AttentionCache
from src.teach.exam import Item, accuracy, choose, contrast, generation_report, greedy, item_from, judge, verify


class Cached:
    def __init__(self, model: ContinualLLM):
        self.model = model
        self.cache: list[AttentionCache] | None = None

    def __call__(self, ids: torch.Tensor) -> torch.Tensor:
        with torch.no_grad():
            output, self.cache, _ = self.model(ids, past_key_values=self.cache, use_cache=True)
        logits: torch.Tensor = output
        return logits


def load_exam(path: Path, tokenizer: Path) -> tuple[list[Item], dict[str, object]]:
    content = json.loads(path.read_text(encoding="utf-8"))
    records = content["items"]
    found = hashlib.sha256(json.dumps(records, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    if found != content["items_sha256"]:
        raise ValueError("The exam items do not match their recorded hash")
    if content["tokenizer"] != tokenizer_hashes(tokenizer):
        raise ValueError("The tokenizer differs from the one the exam was built with")
    built = [item_from(record) for record in records]
    problems = [p for item in built for p in verify(item)]
    if problems:
        raise ValueError(f"The exam no longer matches the simulator: {problems[:5]}")
    return built, {"path": str(path), "items_sha256": found, "file_sha256": sha256(path), "items": len(built)}


def save(path: Path, report: dict[str, object]) -> None:
    partial = path.with_suffix(".partial")
    partial.write_text(json.dumps(report, indent=2, allow_nan=False) + "\n")
    partial.replace(path)


def scores_from(value: object, exam: list[Item]) -> list[list[float]]:
    if not isinstance(value, list) or len(value) != len(exam):
        raise ValueError("Stored scores must hold one list per exam item")
    result: list[list[float]] = []
    for row, item in zip(value, exam):
        if (not isinstance(row, list) or len(row) != len(item.candidates)
                or not all(isinstance(score, float) for score in row)):
            raise ValueError(f"Stored scores for {item.ident} do not match its candidates")
        result.append([float(score) for score in row])
    return result


def summarise(exam: list[Item], provenance: dict[str, object], earlier: Path) -> dict[str, object]:
    stored = json.loads(earlier.read_text(encoding="utf-8"))
    if not isinstance(stored, dict) or not isinstance(stored.get("exam"), dict):
        raise ValueError("Not a lesson exam report")
    if stored["exam"].get("items_sha256") != provenance["items_sha256"]:
        raise ValueError("The stored scores belong to a different exam")
    with_state = scores_from(stored.get("choice_scores"), exam)
    blanked = scores_from(stored.get("blank_scores"), exam)
    kept = {key: stored[key] for key in ("checkpoint", "checkpoint_sha256", "method", "free_generation") if key in stored}
    return {**kept, "exam": provenance, "summarised_from": {"path": str(earlier), "sha256": sha256(earlier)},
            "forced_choice": accuracy(exam, with_state), "blanked_state": accuracy(exam, blanked),
            "state_effect": contrast(exam, with_state, blanked)}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkpoint", type=Path)
    parser.add_argument("--from-scores", type=Path, help="Recompute the summaries from an earlier report's scores")
    parser.add_argument("--exam", type=Path, default=Path("data/lessons-01/exam.json"))
    parser.add_argument("--tokenizer", type=Path,
                        default=Path.home() / "Custom_ML_Agent/data/tokenizers/wikitext_8k_byte_level")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--generate", type=int, default=240, help="Items with free generation, spread over the exam")
    parser.add_argument("--max-new", type=int, default=40)
    parser.add_argument("--batch", type=int, default=16)
    args = parser.parse_args()
    if args.output.exists():
        parser.error("Choose a new output file")
    if (args.checkpoint is None) == (args.from_scores is None):
        parser.error("Give either --checkpoint or --from-scores")
    if args.from_scores is not None:
        exam, provenance = load_exam(args.exam, args.tokenizer)
        summary = summarise(exam, provenance, args.from_scores)
        save(args.output, summary)
        print("State effect", json.dumps(summary["state_effect"]), flush=True)
        return
    torch.set_num_threads(4)
    tok = BPETokenizer.load(str(args.tokenizer))
    eos = tok.eos_token_id
    if eos is None:
        parser.error("The tokenizer needs an end-of-text token")
    exam, provenance = load_exam(args.exam, args.tokenizer)
    model = load_base(args.checkpoint, tok)
    report: dict[str, object] = {"checkpoint": str(args.checkpoint), "checkpoint_sha256": sha256(args.checkpoint),
                                 "exam": provenance, "method": (
        "Forced choice by total log-probability of each candidate's tokens plus the end-of-text token, given the "
        "prompt (state line, the person's question and the robot tag). The blanked control removes the state line. "
        "Free generation is greedy, stops at a newline or end of text, and is read back with the rendered forms.")}
    started = time.monotonic()

    def logits(ids: torch.Tensor) -> torch.Tensor:
        output: torch.Tensor = model(ids)[0]
        return output

    scores = choose(logits, tok.encode, eos, exam, blank=False, batch=args.batch)
    chosen_report = accuracy(exam, scores)
    report.update(forced_choice=chosen_report, choice_scores=scores, seconds=time.monotonic() - started)
    save(args.output, report)
    print("Forced choice", json.dumps(chosen_report["overall"]), flush=True)
    blank = choose(logits, tok.encode, eos, exam, blank=True, batch=args.batch)
    blank_report = accuracy(exam, blank)
    report.update(blanked_state=blank_report, blank_scores=blank, state_effect=contrast(exam, scores, blank),
                  seconds=time.monotonic() - started)
    save(args.output, report)
    print("Blanked state", json.dumps(blank_report["overall"]), flush=True)
    stops = {i for i in range(len(tok)) if "\n" in tok.decode([i], skip_special_tokens=False)} | {eos}
    stride = max(1, len(exam) // max(1, args.generate))
    results = []
    for item in exam[::stride][:args.generate]:
        produced = greedy(Cached(model), tok.encode(item.prompt), stops, args.max_new)
        reply = tok.decode(produced).strip()
        results.append((item, reply, judge(item.candidates[item.answer].facts, reply)))
    generated = generation_report(results)
    report.update(free_generation=generated, seconds=time.monotonic() - started)
    save(args.output, report)
    print("Free generation", json.dumps({k: generated[k] for k in ("checked", "correct", "wrong", "missing")}),
          flush=True)


if __name__ == "__main__":
    main()
