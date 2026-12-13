"""Score complete formulas against a finite set of inputs, with separate feedback points."""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import torch

from scripts.formula import predictions, sources
from scripts.formula_tasks import GRID, PROBES, SENSORS, Task, fingerprint, tasks
from src.model.formula_check import arithmetic, select

OBSERVATIONS = ((4, -6), (-8, 5), (3, 9))
MODES = ("adapter_08", "greedy", "search", "examples")


def measure(source: str, expected: tuple[int, ...]) -> dict:
    try:
        values = arithmetic(source, GRID)
    except ValueError:
        return {"accepted": False, "matching_inputs": 0, "correct": False}
    hits = sum(a == b for a, b in zip(values, expected, strict=True))
    return {"accepted": True, "matching_inputs": hits, "correct": hits == len(GRID)}


def describe(task: Task, baseline: str, predicted: dict) -> dict:
    expected = task.answers()
    if arithmetic(task.source, GRID) != expected:
        raise ValueError("Reference function and oracle differ")
    for key, count in (("greedy", 1), ("search", 8)):
        costs = [item["cost"] for item in predicted[key]]
        if (len(costs) != count or costs != sorted(costs) or not all(math.isfinite(c) and c >= 0 for c in costs)
                or not all(type(item["complete"]) is bool for item in predicted[key])):
            raise ValueError("Invalid candidate scores")
    examples = [(x, y, v) for (x, y), v in zip(OBSERVATIONS, task.answers(OBSERVATIONS), strict=True)]
    candidates = sources(predicted)
    # The reference function and the 49 test outputs are never passed to selection.
    status, raw = select(candidates, [])
    verified, selected = select(candidates, examples)
    variants = {"adapter_08": baseline, "greedy": sources(predicted, "greedy")[0],
                "search": "" if raw is None else candidates[raw],
                "examples": "" if selected is None else candidates[selected]}
    return {"prompt": task.prompt, "reference": task.source, "adapter_08": baseline, "predictions": predicted,
            "observations": [list(row) for row in examples],
            "selection": {"search": raw, "search_status": status, "examples": selected,
                          "examples_status": verified},
            "results": {k: measure(v, expected) for k, v in variants.items()}}


def summary(rows: list[dict]) -> dict:
    scores = {}
    for mode in MODES:
        items = [row["results"][mode] for row in rows]
        correct = sum(r["correct"] for r in items)
        accepted = sum(r["accepted"] for r in items)
        scores[mode] = {"total": len(rows), "correct": correct, "accuracy": correct / len(rows),
                        "accepted": accepted, "wrong_accepted": accepted - correct,
                        "rejected": len(rows) - accepted}
    return scores


def verify(report: dict) -> None:
    metadata = report["decoder"]
    expanded = metadata.get("expanded", False)
    groups = tasks(expanded)
    sets = {"compositions": groups["test"], "manual": PROBES}
    if report.get("with_sensors", expanded):
        sets["sensors"] = SENSORS
    full = [t for examples in sets.values() for t in examples]
    if (report["schema"] != "minimac.formula.benchmark.v1" or report["points"] != [list(p) for p in GRID]
            or set(GRID) & set(OBSERVATIONS) or report["baseline"]["model_sha256"] != metadata["model_sha256"]
            or report["baseline"]["fingerprint"] != fingerprint(full) or report["baseline"]["limit"] != 40
            or report["records"].keys() != sets.keys() or report["summary"].keys() != sets.keys()):
        raise ValueError("Mismatched benchmark inputs")
    for name, group in groups.items():
        split = metadata["splits"][name]
        if (split["fingerprint"] != fingerprint(group) or split["tasks"] != len(group)
                or split["formulas"] != len({t.answers() for t in group})):
            raise ValueError("Mismatched training split")
    best = max(metadata["validation"], key=lambda item: (item["exact"], -item["loss"]))
    if metadata["best_epoch"] != best["epoch"]:
        raise ValueError("Incorrect checkpoint selection")
    for name, group in sets.items():
        records = report["records"][name]
        for task, row in zip(group, records, strict=True):
            if row != describe(task, row["adapter_08"], row["predictions"]):
                raise ValueError("Recorded decision or test result differs")
        if summary(records) != report["summary"][name]:
            raise ValueError("Incorrect formula summary")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", type=Path, default=Path("checkpoints/general-next-token-07/model.pt"))
    parser.add_argument("--tokenizer", type=Path, default=Path("data/tokenizer"))
    parser.add_argument("--decoder", type=Path, default=Path("checkpoints/formula-09b"))
    parser.add_argument("--baseline", type=Path)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--verify", type=Path)
    parser.add_argument("--replay", action="store_true")
    parser.add_argument("--include-sensors", action="store_true",
                        help="Also run the new sensor prompt set with an older decoder")
    args = parser.parse_args()
    torch.set_num_threads(4)
    metadata = json.loads((args.decoder / "metrics.json").read_text())
    expanded = metadata.get("expanded", False)
    tests = tasks(expanded)["test"]
    with_sensors = expanded or args.include_sensors
    full = tests + PROBES + (SENSORS if with_sensors else [])
    if args.verify:
        report = json.loads(args.verify.read_text())
        if report["decoder"] != metadata:
            raise ValueError("Wrong model report")
        verify(report)
        if args.replay:
            full = tests + PROBES + (SENSORS if "sensors" in report["records"] else [])
            fresh = predictions(args.model, args.tokenizer, args.decoder, [t.prompt for t in full])
            rows = (report["records"]["compositions"] + report["records"]["manual"]
                    + report["records"].get("sensors", []))
            for current, saved in zip(fresh, rows, strict=True):
                for k in ("search", "greedy"):
                    for actual, expected in zip(current[k], saved["predictions"][k], strict=True):
                        if (actual["source"] != expected["source"] or actual["complete"] != expected["complete"]
                                or not math.isclose(actual["cost"], expected["cost"], abs_tol=1e-5)):
                            raise ValueError("Replayed model prediction differs")
        print("Verified", args.verify)
        return
    if not args.baseline or not args.output or args.output.exists() or args.replay:
        parser.error("Provide --verify or a baseline and a new output path")
    baseline = json.loads(args.baseline.read_text())
    if baseline["fingerprint"] != fingerprint(full):
        parser.error("Wrong baseline tasks")
    old = baseline.pop("outputs")
    candidates = predictions(args.model, args.tokenizer, args.decoder, [t.prompt for t in full])
    rows = [describe(t, base, opts) for t, base, opts in zip(full, old, candidates, strict=True)]
    end = len(tests) + len(PROBES)
    records = {"compositions": rows[:len(tests)], "manual": rows[len(tests):end]}
    if with_sensors:
        records["sensors"] = rows[end:]
    report = {"schema": "minimac.formula.benchmark.v1", "decoder": metadata, "baseline": baseline,
              "with_sensors": with_sensors,
              "method": "Complete greedy sequences, then eight beams with syntax filtering. Examples mode "
                        "selects the first candidate matching three extra observations. Every test requires "
                        "agreement on all 49 disjoint input pairs. No generated Python is run. Only bounded "
                        "two-input arithmetic functions are accepted. The first manual prompt was a known failure.",
              "points": [list(p) for p in GRID], "records": records,
              "summary": {name: summary(items) for name, items in records.items()}}
    verify(report)
    with args.output.open("x") as out:
        out.write(json.dumps(report, indent=2, allow_nan=False) + "\n")
    print(json.dumps(report["summary"], indent=2))


if __name__ == "__main__":
    main()
