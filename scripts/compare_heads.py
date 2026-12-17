from __future__ import annotations

import argparse
import json
from collections.abc import Callable, Sequence
from pathlib import Path

import numpy as np
import torch

from scripts.trunk_features import trip_key
from src.world.heads import fit_head, fit_ridge, mae
from src.world.quote_check import linear_fit
from src.world.trips import FEATURES, TARGETS, Matrix, Trip, load_trips, matrix, split_trips

Inputs = Callable[[Sequence[Trip]], Matrix]
Scores = dict[str, dict[str, float]]
BUSY_PEOPLE = 15.5


def parser() -> argparse.ArgumentParser:
    cli = argparse.ArgumentParser(description="Train one small head on raw situation facts and on MiniMac hidden states")
    cli.add_argument("--data", type=Path, default=Path("data/trips-01"))
    cli.add_argument("--trunk", type=Path, default=Path("data/trunk-13"))
    cli.add_argument("--machine", choices=("drone", "rover"), default="rover")
    cli.add_argument("--held-places", default="boston,tokyo,sydney")
    cli.add_argument("--output", type=Path, default=Path("data/heads-13.json"))
    return cli


def trunk_table(folder: Path) -> dict[str, np.ndarray]:
    table: dict[str, np.ndarray] = {}
    for path in sorted(folder.glob("shard-*.pt")):
        part = torch.load(path, weights_only=True)
        joined = torch.cat([part["last"], part["mean"]], dim=1).double().numpy()
        for k, key in enumerate(part["keys"]):
            table[str(key)] = joined[k]
    return table


def busiest(rows: Sequence[Trip]) -> list[Trip]:
    people = FEATURES.index("people")
    return [t for t in rows if t.features[people] > BUSY_PEOPLE]


def show(name: str, scores: Scores) -> None:
    print(f"  {name:<40}" + "".join(f" {label}: s {v['seconds']:7.2f} e {v['energy']:6.3f} |" for label, v in scores.items()), flush=True)


def score(predict: Callable[[Sequence[Trip]], Matrix], tests: dict[str, Sequence[Trip]]) -> Scores:
    out: Scores = {}
    for label, rows in tests.items():
        if rows:
            out[label] = dict(zip(TARGETS, mae(predict(rows), matrix(rows, "targets")), strict=True)) | {"rows": float(len(rows))}
    return out


def learned(inputs: Inputs, train: Sequence[Trip], tests: dict[str, Sequence[Trip]]) -> dict[str, Scores]:
    x, y, groups = inputs(train), matrix(train, "targets"), [t.seed for t in train]
    head, ridge = fit_head(x, y, groups), fit_ridge(x, y, groups)
    return {"head": score(lambda rows: head.predict(inputs(rows)), tests),
            "ridge": score(lambda rows: ridge.predict(inputs(rows)), tests)}


def quote_baselines(train: Sequence[Trip], tests: dict[str, Sequence[Trip]]) -> dict[str, Scores]:
    a, qa = matrix(train, "targets"), matrix(train, "quote")
    fixes = [linear_fit(qa[:, k], a[:, k]) for k in (0, 1)]
    padding = len(TARGETS) - 2

    def given(rows: Sequence[Trip]) -> Matrix:
        q = matrix(rows, "quote")
        return np.concatenate([q, np.zeros((len(rows), padding))], axis=1)

    def fixed(rows: Sequence[Trip]) -> Matrix:
        q = matrix(rows, "quote")
        return np.concatenate([np.stack([fixes[0](q[:, 0]), fixes[1](q[:, 1])], axis=1), np.zeros((len(rows), padding))], axis=1)

    mean = a.mean(axis=0)
    return {"quote as given": score(given, tests), "quote, linear fix from training seeds": score(fixed, tests),
            "training mean": score(lambda rows: np.repeat(mean[None], len(rows), axis=0), tests)}


def compare(trips: Sequence[Trip], held: tuple[str, ...], table: dict[str, np.ndarray]) -> dict[str, object]:
    covered = [t for t in trips if trip_key(t) in table]
    split = split_trips(covered, held_places=held)
    tests: dict[str, Sequence[Trip]] = {"held-out seeds": split.seeds, "held-out cities": split.place,
                                        "busiest, held out": busiest([*split.seeds, *split.place])}
    raw: Inputs = lambda rows: matrix(rows, "features")
    hidden: Inputs = lambda rows: np.stack([table[trip_key(t)] for t in rows])
    both: Inputs = lambda rows: np.concatenate([raw(rows), hidden(rows)], axis=1)
    report: dict[str, object] = {"rows": {"train": len(split.train), **{k: len(v) for k, v in tests.items()},
                                          "without trunk states": len(trips) - len(covered)}}
    print("  rows", report["rows"])
    baselines = quote_baselines(split.train, tests)
    for name, scores in baselines.items():
        show(name, scores)
    report["baselines"] = baselines
    for name, inputs in (("raw facts", raw), ("minimac-13 hidden", hidden), ("raw facts and hidden", both)):
        fits = learned(inputs, split.train, tests)
        for kind, scores in fits.items():
            show(f"{kind} on {name}", scores)
        report[name] = fits
    return report


def main() -> None:
    args = parser().parse_args()
    torch.set_num_threads(3)
    trips = load_trips(args.data.glob(f"{args.machine}-*.json.gz"))
    report = compare(trips, tuple(args.held_places.split(",")), trunk_table(args.trunk))
    args.output.write_text(json.dumps(report, indent=2) + "\n")


if __name__ == "__main__":
    main()
