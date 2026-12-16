"""Check the code adapter, task split and summary against the per-task measurements."""
from __future__ import annotations

import argparse
import json
from pathlib import Path

from scripts.fit_recall import sha256
from scripts.score_code import calculations


def verify(report: dict) -> None:
    if report["schema"] != "minimac.code.v1" or set(report["rows"]) != {"05", "07", "07_with_adapter"}:
        raise ValueError("Unexpected benchmark")
    train = report["training"]
    tasks = train["tasks"]
    combined = [key for group in ("train", "validation", "test") for key in tasks[group]]
    if len(set(combined)) != len(combined) or len(tasks["train"]) != 1792 or len(tasks["validation"]) != 96:
        raise ValueError("Overlapping or missing task IDs")
    best = min(train["validation"], key=lambda item: item["loss"])
    if best["epoch"] != train["best_epoch"] or not 0 < best["loss"] < train["validation_before"]:
        raise ValueError("Invalid validation selection")
    if calculations(report["rows"], tasks["test"]) != report["summary"]:
        raise ValueError("Summary differs from per-task measurements")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("adapter", type=Path)
    args = parser.parse_args()
    report = json.loads((args.adapter / "performance.json").read_text())
    if (report["training"] != json.loads((args.adapter / "metrics.json").read_text())
            or report["training"]["adapter_sha256"] != sha256(args.adapter / "head.pt")):
        raise ValueError("Wrong training record or adapter")
    verify(report)
    print("Verified", args.adapter)


if __name__ == "__main__":
    main()
