"""Measure route planning and exact dock arrival across generated sites."""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path
from statistics import median
from time import perf_counter

from scripts.robot_data import ROOT
from scripts.robot_lab import load_model
from src.continual.robot_sites import KINDS, SIZES, build
from src.continual.site_drive import Pose, route


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--seeds", type=int, default=3)
    args = parser.parse_args()
    if args.seeds < 1:
        parser.error("Use at least one seed")
    model = load_model(ROOT / "sonar-weights.json")
    runs: list[dict] = []
    summary = {}
    for size in SIZES:
        for kind in KINDS:
            for seed in range(args.seeds):
                layout = build(kind, seed, size)
                site = layout.to_json()
                pose, goal = Pose(*layout.start), layout.goals[0]
                start = perf_counter()
                record = dict(kind=kind, seed=seed, size=size, boxes=len(layout.boxes), layout=site["sha256"])
                result: dict[str, object]
                try:
                    track = route(site, pose, goal, model)
                    result = dict(exact=track.points[-1] == goal, length=track.length,
                                  decisions=track.decisions, chords=len(track.points)-1)
                except ValueError as error:
                    result = dict(exact=False, error=str(error))
                runs.append(dict(record, ms=(perf_counter()-start)*1000, **result))
        subset = [r for r in runs if r["size"] == size]
        times = sorted(r["ms"] for r in subset)
        summary[size] = dict(trials=len(times), exact=sum(r["exact"] for r in subset), median_ms=median(times),
                             p95_ms=times[math.ceil(.95*len(times))-1], longest_m=max(r.get("length", 0) for r in subset))
        print(size, summary[size], flush=True)
        args.output.write_text(json.dumps(dict(revision=model.revision, summary=summary, runs=runs), indent=2)+"\n")


if __name__ == "__main__":
    main()
