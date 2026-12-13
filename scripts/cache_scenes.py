"""Cache simulator scenes and journeys for a seed range as JSON lines, resumable seed by seed."""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import torch

from scripts.robot_data import ROOT
from scripts.robot_lab import load_model
from src.teach.records import Json, items, scene_from, scene_record
from src.teach.scene import Scene, scenes_and_journeys


def seed_record(seed: int, scenes: list[Scene], journeys: list[tuple[Scene, Scene]]) -> Json:
    return {"seed": seed, "scenes": [scene_record(s) for s in scenes],
            "journeys": [[scene_record(a), scene_record(b)] for a, b in journeys]}


def read_cache(path: Path) -> dict[int, tuple[list[Scene], list[tuple[Scene, Scene]]]]:
    found: dict[int, tuple[list[Scene], list[tuple[Scene, Scene]]]] = {}
    if not path.exists():
        return found
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        data = json.loads(line)
        if not isinstance(data, dict) or type(data.get("seed")) is not int:
            raise ValueError(f"Bad cache line in {path}")
        record: Json = {str(k): v for k, v in data.items()}
        pairs: list[tuple[Scene, Scene]] = []
        raw = record.get("journeys")
        if not isinstance(raw, list):
            raise ValueError("journeys must be a list")
        for pair in raw:
            if not isinstance(pair, list) or len(pair) != 2 or not all(isinstance(p, dict) for p in pair):
                raise ValueError("A journey is two scenes")
            first, second = ({str(k): v for k, v in p.items()} for p in pair)
            pairs.append((scene_from(first), scene_from(second)))
        seed = record["seed"]
        if isinstance(seed, int):
            found[seed] = ([scene_from(s) for s in items(record, "scenes")], pairs)
    return found


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--start", type=int, required=True)
    parser.add_argument("--count", type=int, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--threads", type=int, default=2)
    args = parser.parse_args()
    torch.set_num_threads(args.threads)
    done = read_cache(args.output)
    model = load_model(ROOT / "sonar-weights.json")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("a", encoding="utf-8") as out:
        for seed in range(args.start, args.start + args.count):
            if seed in done:
                continue
            scenes, journeys = scenes_and_journeys(model, seed)
            out.write(json.dumps(seed_record(seed, scenes, journeys), allow_nan=False) + "\n")
            out.flush()
    print("Cached", len(read_cache(args.output)), "seeds in", args.output, flush=True)


if __name__ == "__main__":
    main()
