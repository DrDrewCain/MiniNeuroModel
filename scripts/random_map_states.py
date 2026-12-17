from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import TypedDict

import numpy as np
import numpy.typing as npt
import torch

from src.world.jepa import Encoder

FACTS = 14
WIDTH = 896
HIDDEN = 256
SEEDS = (1, 2, 3, 4, 5)

Vector = npt.NDArray[np.float64]


class State(TypedDict):
    key: str
    A: None
    B: list[float]


def map_for(seed: int) -> Encoder:
    torch.manual_seed(seed)
    return Encoder(FACTS, WIDTH, HIDDEN)


def facts_of(path: Path) -> list[tuple[str, list[float]]]:
    found: list[tuple[str, list[float]]] = []
    for run in json.loads(path.read_text()):
        for lesson in run["lessons"]:
            facts = [float(v) for v in lesson["b"]]
            if len(facts) != FACTS:
                raise ValueError(f"{lesson['key']} has {len(facts)} facts, not {FACTS}")
            found.append((str(lesson["key"]), facts))
    return found


def scale_from(path: Path) -> tuple[Vector, Vector]:
    values = np.asarray([facts for _, facts in facts_of(path)], dtype=np.float64)
    spread = values.std(0)
    return values.mean(0), np.where(spread > 1e-9, spread, 1.0)


def five_digits(value: float) -> float:
    return float(f"{value:.5g}")


def states_for(seed: int, scale: tuple[Vector, Vector], scored: Path) -> list[State]:
    offers = facts_of(scored)
    mean, spread = scale
    inputs = (np.asarray([facts for _, facts in offers], dtype=np.float64) - mean) / spread
    with torch.no_grad():
        mapped = map_for(seed).double()(torch.tensor(inputs, dtype=torch.float64)).numpy()
    return [{"key": key, "A": None, "B": [five_digits(float(v)) for v in row]} for (key, _), row in zip(offers, mapped)]


def main() -> None:
    parser = argparse.ArgumentParser(description="Write a fixed random map's states of facts B, one file per seed")
    parser.add_argument("--tuning", type=Path, required=True)
    parser.add_argument("--scored", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    torch.set_num_threads(3)
    scale = scale_from(args.tuning)
    args.out.mkdir(parents=True, exist_ok=True)
    for seed in SEEDS:
        states = states_for(seed, scale, args.scored)
        target = args.out / f"map-{seed}.jsonl"
        target.write_text("".join(json.dumps(state) + "\n" for state in states))
        print(json.dumps({"seed": seed, "states": len(states), "file": str(target)}))


if __name__ == "__main__":
    main()
