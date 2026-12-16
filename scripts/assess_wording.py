"""Score the same simulated trajectories under alternate wordings, with no further updates."""
from __future__ import annotations

import argparse
import json
import statistics
from pathlib import Path

import torch

from scripts.adapt_world import QUESTIONS, measure
from scripts.edge_demo import checkpoint_files, restore


ORIGINAL = {str(i): tuple(group[i] for group in QUESTIONS) for i in (-3, -2, -1)}
EXTRA = {
    "axis": ("Describe its horizontal movement. It is going",
             "Describe its vertical movement. It is going",
             "Describe the change in distance to the goal. It is getting"),
    "alternatives": ("Is the machine drifting right or left? My answer would be",
                     "Is the machine drifting down or up? My answer would be",
                     "Is the machine getting closer or further? My answer would be"),
    "coordinates": ("Trace the robot along the x axis. It shifts",
                    "Trace the robot along the y axis. It shifts",
                    "Trace the robot relative to the target. It winds up"),
    "short": ("Left or right on this step? I think",
              "Up or down on this step? I think",
              "Further or closer on this step? I think"),
}


TRANSFER = {
    "displacement": ("What is the direction of horizontal displacement? I predict",
                     "What is the direction of vertical displacement? I predict",
                     "How does the separation from the target change? I predict"),
    "single_letter": ("Read the trajectory in x. Motion is",
                      "Read the trajectory in y. Motion is",
                      "Read the trajectory with respect to the goal. The machine is"),
    "choice": ("Would you label this as going left or going right? I'd pick",
               "Would you label this as going up or going down? I'd pick",
               "Would you label this as getting further or getting closer? I'd pick"),
    "concise": ("Which way on the x axis?", "Which way on the y axis?", "How far from the goal now?"),
}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tokenizer", type=Path, required=True)
    parser.add_argument("--runs", nargs="+", required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    torch.set_num_threads(4)
    results: dict[str, dict[str, object]] = {}
    for name in args.runs:
        files = checkpoint_files(root, root / "checkpoints" / name)
        learner, tok = restore(files, args.tokenizer)
        results[name] = {}
        for group, prompts, seed in (("original", ORIGINAL, 700110), ("fresh", EXTRA, 700210),
                                     ("transfer", TRANSFER, 700310)):
            report = measure(learner, tok, 0.2, seed, prompts)
            scores = report["word_accuracy"]
            if not isinstance(scores, dict):
                raise ValueError("Missing scores")
            results[name][group] = {"mean": statistics.mean(scores.values()), "by_wording": scores,
                                    "seed": seed, "words_per_wording": report["words_scored"],
                                    "position_error_12": report["error_12"]}
            print(name, group, results[name][group], flush=True)
        del learner
    with args.output.open("x") as out:
        out.write(json.dumps({"original": ORIGINAL, "fresh": EXTRA, "transfer": TRANSFER, "runs": results},
                             indent=2, allow_nan=False) + "\n")


if __name__ == "__main__":
    main()
