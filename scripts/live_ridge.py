from __future__ import annotations

import argparse
import json
import sys
import time
from collections.abc import Callable
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from scripts.live_events import closed_path, event_inputs, event_stream, signal_of, table_forecasts
from scripts.live_fresh import OLD, OLDER, SELECTION_WINDOW, chosen, code_hash, old_raw32, versus
from src.world.live_tuning import CROSSING, TUNING_WINDOW, cells_in, gap_by_count, stream_groups
from src.world.running_ridge import count_switches, ridge_forecasts

RECORDINGS = Path("data/motion-02")
CONTEXT = 32
LEARNERS = ("count", "raw32")


def features_of(learner: str, city: str) -> tuple[Callable[[int], np.ndarray], int]:
    if learner == "count":
        switches = count_switches(np.load(closed_path(OLD, city)), signal_of(RECORDINGS, city))
        return (lambda second: switches[second]), 0
    frames = event_stream(OLD, OLDER, city, CROSSING).frames.astype(np.float64)
    return (lambda second: frames[second - CONTEXT + 1: second + 1].transpose(1, 0, 2).reshape(frames.shape[1], -1)), CONTEXT - 1


def run_step(folder: Path, learner: str, group: int, groups: int) -> dict[str, object]:
    began = time.monotonic()
    names, truths, scored = event_inputs(OLD, OLDER, CROSSING)
    cities = stream_groups(names, groups)[group]
    place = folder / "ridge" / learner / f"group-{group}-of-{groups}"
    if (place / "forecasts.npy").exists():
        return {"name": place.name, "skipped": True}
    found = []
    for city in cities:
        features, first = features_of(learner, city)
        found.append(ridge_forecasts(features, scored[city], np.nan_to_num(truths[city][..., 0]), first)[..., None])
    place.mkdir(parents=True, exist_ok=True)
    np.save(place / "forecasts.npy", np.stack(found).astype(np.float32))
    (place / "setup.json").write_text(json.dumps({"learner": learner, "cities": cities, "code": code_hash()}, indent=1) + "\n")
    return {"name": f"{learner}/{place.name}", "cities": cities, "seconds": round(time.monotonic() - began, 1)}


def forecasts_of(folder: Path, learner: str, names: list[str]) -> np.ndarray | None:
    places = sorted((folder / "ridge" / learner).glob("group-*"))
    if not places or not all((p / "forecasts.npy").exists() for p in places):
        return None
    order: dict[str, np.ndarray] = {}
    for place in places:
        cities = json.loads((place / "setup.json").read_text())["cities"]
        order.update(zip(cities, np.load(place / "forecasts.npy").astype(np.float64), strict=True))
    if set(order) != set(names):
        return None
    stacked: np.ndarray = np.stack([order[c] for c in names])
    return stacked


def score_step(folder: Path) -> dict[str, object]:
    names, truths, scored = event_inputs(OLD, OLDER, CROSSING)
    starts = [(c, 0.0) for c in names]
    table = table_forecasts(OLD, RECORDINGS, names, truths, scored)
    table_errors = cells_in(table, starts, names, truths, scored, TUNING_WINDOW)[0.0]
    old_key, old_errors = chosen(old_raw32(names, truths, scored, SELECTION_WINDOW), old_raw32(names, truths, scored, TUNING_WINDOW))
    out: dict[str, object] = {"streams": names, "table": float(np.mean(table_errors)), "raw32_live": {"picked": old_key, "brier": float(np.mean(old_errors))}}
    signal = {c: signal_of(RECORDINGS, c) for c in names}
    closed = {c: np.load(closed_path(OLD, c)) for c in names}
    labels = {c: truths[c][..., 0] for c in names}
    for learner, opponent, label in (("count", table_errors, "against_table"), ("raw32", old_errors, "against_raw32_live")):
        mine = forecasts_of(folder, learner, names)
        if mine is None:
            continue
        errors = cells_in(mine, starts, names, truths, scored, TUNING_WINDOW)[0.0]
        out[learner] = {"brier": float(np.mean(errors)), label: versus(errors, opponent), "against_table_too": versus(errors, table_errors),
                        "gap_to_table_by_count": gap_by_count(mine[..., 0], table[..., 0], names, labels, scored, signal, closed, TUNING_WINDOW)}
    return out


def main() -> None:
    cli = argparse.ArgumentParser()
    cli.add_argument("--step", choices=("run", "score"), required=True)
    cli.add_argument("--learner", choices=LEARNERS, default="count")
    cli.add_argument("--group", type=int, default=0)
    cli.add_argument("--groups", type=int, default=1)
    cli.add_argument("--folder", type=Path, default=Path("data/live-03"))
    args = cli.parse_args()
    if args.step == "run":
        result = run_step(args.folder, args.learner, args.group, args.groups)
    else:
        result = score_step(args.folder)
        (args.folder / "ridge-score.json").write_text(json.dumps(result, indent=1) + "\n")
    print(json.dumps(result, indent=1))


if __name__ == "__main__":
    main()
