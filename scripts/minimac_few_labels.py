from __future__ import annotations

import argparse
import json
import resource
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import torch

from scripts.latent_few_labels import frame_fields, load_train_set, raw_rows
from scripts.readouts_experiment import HELD, limit_threads
from src.world.live_stream import evaluation_rows, labelled_deliveries, labelled_moments, thinned_trips
from src.world.readouts import CONTEXT
from src.world.row_facts import Layout, layout_of, long_text_fitted, short_facts
from src.world.row_text import moment_text
from src.model.llm import ContinualLLM
from src.world.trips import Matrix

STARTS = tuple(range(1, 21))
LAST_LABEL_SEED = 25
EVALUATION_SEEDS = (26, 30)
MAX_LABELS = 300
MAX_DELIVERIES = 50
EVALUATION_ROWS = 2000
SCALER_ROWS = 2000
LONG_LIMIT = 256
SHARD = 512
BATCH = 16
BATCHES = {"short": 64, "long": 16}
THIN_EVERY = 4
LONG_EVERY = 2


@dataclass(frozen=True)
class City:
    name: str
    frames: np.ndarray
    targets: Matrix
    seeds: np.ndarray
    seconds: np.ndarray
    machines: np.ndarray
    trips: np.ndarray
    delivered: np.ndarray


def city_paths(cache: Path, moments: Path, city: str) -> list[tuple[Path, Path]]:
    found = []
    for path in sorted(moments.glob(f"rover-{city}-*.npz")):
        with np.load(path) as m:
            if str(m["city"]) == city:
                found.append((int(m["seed"]), cache / path.name, path))
    return [(c, m) for _, c, m in sorted(found)]


def load_city(cache: Path, moments: Path, city: str) -> City:
    parts: dict[str, list[np.ndarray]] = {k: [] for k in ("frames", "targets", "seeds", "seconds", "machines", "trips", "delivered")}
    for cached, moment in city_paths(cache, moments, city):
        with np.load(cached) as c, np.load(moment) as m:
            parts["frames"].append(c["frames"])
            parts["targets"].append(c["targets"])
            parts["seeds"].append(np.full(len(c["targets"]), int(m["seed"])))
            for key, name in (("seconds", "second"), ("machines", "machine"), ("trips", "trip"), ("delivered", "delivered")):
                parts[key].append(m[name])
    joined = {k: np.concatenate(v) for k, v in parts.items()}
    return City(name=city, **joined)


def city_selection(city: City) -> dict[str, np.ndarray]:
    found = {f"labels_s{s}": labelled_moments(city.seeds, city.seconds, city.machines, s, MAX_LABELS, LAST_LABEL_SEED) for s in STARTS}
    found |= {f"deliveries_s{s}": labelled_deliveries(city.seeds, city.machines, city.trips, city.delivered, s, MAX_DELIVERIES, LAST_LABEL_SEED) for s in STARTS}
    found["evaluation"] = evaluation_rows(city.seeds, city.seconds, city.machines, EVALUATION_SEEDS[0], EVALUATION_SEEDS[1], EVALUATION_ROWS)
    labels = np.concatenate([found[f"labels_s{s}"] for s in STARTS])
    deliveries = np.concatenate([found[f"deliveries_s{s}"] for s in STARTS])
    union = np.unique(deliveries)
    keys = np.stack([city.seeds[union], city.machines[union], city.trips[union]], axis=1)
    found["thin_rows"] = thinned_trips(union, keys, city.seconds[union], THIN_EVERY)
    found["evaluation_long"] = found["evaluation"][::LONG_EVERY]
    found["long_rows"] = np.unique(np.concatenate([labels, found["evaluation_long"]]))
    found["short_rows"] = np.unique(np.concatenate([labels, found["thin_rows"], found["evaluation"]]))
    return found


def scaler_windows(out: Path) -> np.ndarray:
    data = load_train_set(out)
    rows = np.sort(np.random.default_rng(7).choice(len(data.seeds), size=SCALER_ROWS, replace=False))
    windows: np.ndarray = np.asarray(data.frames[rows, :CONTEXT], dtype=np.float64)
    return windows


def select_step(cache: Path, out: Path) -> dict[str, object]:
    folder = out / "minimac"
    folder.mkdir(parents=True, exist_ok=True)
    sizes: dict[str, object] = {}
    for city in HELD:
        found = city_selection(load_city(cache, out / "moments", city))
        np.savez(folder / f"select-{city}.npz", **found)
        sizes[city] = {"short": len(found["short_rows"]), "long": len(found["long_rows"]), "evaluation": len(found["evaluation"]), "thinned_delivery_moments": len(found["thin_rows"])}
    return {"rows": sizes, "scaler_rows": SCALER_ROWS}


def short_text(window: np.ndarray, layout: Layout) -> str:
    return moment_text(short_facts(window[-1], layout))


def texts_for(windows: np.ndarray, layout: Layout, kind: str, count: Callable[[str], int]) -> tuple[list[str], list[int]]:
    if kind == "short":
        return [short_text(w, layout) for w in windows], [-1] * len(windows)
    fitted = [long_text_fitted(w, layout, count, LONG_LIMIT) for w in windows]
    return [t for t, _ in fitted], [k for _, k in fitted]


@dataclass(frozen=True)
class Reader:
    model: ContinualLLM
    encode: Callable[[str], list[int]]
    device: torch.device


def load_reader(checkpoint: Path) -> Reader:
    from scripts.language_runtime import load_base
    from src.tokenization.bpe_tokenizer import BPETokenizer

    tokenizer = BPETokenizer.load(str(checkpoint.parent / "tokenizer"))
    device = torch.device("mps" if torch.backends.mps.is_available() else "cpu")
    model = load_base(checkpoint, tokenizer)
    if device.type != "cpu":
        model = model.to(device=device, dtype=torch.float16)
    return Reader(model=model, encode=tokenizer.encode, device=device)


@torch.no_grad()
def mean_states(reader: Reader, texts: list[str], batch: int = BATCH) -> tuple[torch.Tensor, list[int]]:
    from scripts.trunk_features import hidden_states

    rows = [reader.encode(t) for t in texts]
    if any(len(r) > LONG_LIMIT for r in rows):
        raise ValueError("A text is longer than the model was trained on")
    order = sorted(range(len(rows)), key=lambda k: len(rows[k]))
    means = [hidden_states(reader.model, [rows[k] for k in order[i: i + batch]], reader.device)[1] for i in range(0, len(order), batch)]
    placed = torch.empty(len(rows), means[0].shape[1], dtype=torch.float16)
    placed[torch.tensor(order)] = torch.cat(means).to(torch.float16)
    return placed, [len(r) for r in rows]


def time_step(cache: Path, out: Path, data_folder: Path, checkpoint: Path, batch: int) -> dict[str, object]:
    began = time.monotonic()
    layout = layout_of(*frame_fields(data_folder))
    city = load_city(cache, out / "moments", HELD[0])
    rows = np.load(out / "minimac" / f"select-{HELD[0]}.npz")["long_rows"][:256]
    windows = np.asarray(city.frames[rows, :CONTEXT], dtype=np.float64)
    reader = load_reader(checkpoint)
    loaded = time.monotonic() - began
    result: dict[str, object] = {"load_seconds": round(loaded, 1), "device": str(reader.device), "batch": batch}
    for kind in ("short", "long"):
        texts, kept = texts_for(windows, layout, kind, lambda t: len(reader.encode(t)))
        start = time.monotonic()
        states, tokens = mean_states(reader, texts, batch)
        seconds = time.monotonic() - start
        result[kind] = {"texts": len(texts), "seconds": round(seconds, 2), "texts_per_second": round(len(texts) / seconds, 1), "mean_tokens": float(np.mean(tokens)),
                        "max_tokens": max(tokens), "width": int(states.shape[1]), "rows_with_bodies_dropped": sum(1 for k, w in zip(kept, windows, strict=True) if k >= 0 and k < bodies_in(w, layout))}
    result["max_resident_gb"] = round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 2 ** 30, 2)
    return result


def bodies_in(window: np.ndarray, layout: Layout) -> int:
    from src.world.row_facts import bodies_of

    return len(bodies_of(window[-1], layout))


def shard_path(out: Path, kind: str, place: str, index: int) -> Path:
    return out / "minimac" / f"{kind}-{place}-{index:04d}.pt"


def wanted_rows(out: Path, kind: str, place: str) -> np.ndarray:
    if place == "train":
        return np.arange(SCALER_ROWS)
    with np.load(out / "minimac" / f"select-{place}.npz") as z:
        found: np.ndarray = z[f"{kind}_rows"]
        return found


def pending(out: Path, kind: str) -> list[tuple[str, int]]:
    places = ("train", *HELD)
    return [(place, k) for place in places for k in range(-(-len(wanted_rows(out, kind, place)) // SHARD)) if not shard_path(out, kind, place, k).exists()]


def place_windows(cache: Path, out: Path, place: str, rows: np.ndarray) -> np.ndarray:
    if place == "train":
        chosen: np.ndarray = scaler_windows(out)[rows]
        return chosen
    city = load_city(cache, out / "moments", place)
    found: np.ndarray = np.asarray(city.frames[rows, :CONTEXT], dtype=np.float64)
    return found


def states_step(cache: Path, out: Path, data_folder: Path, checkpoint: Path, kind: str, budget: float, began: float) -> dict[str, object]:
    jobs = pending(out, kind)
    if not jobs:
        return {"kind": kind, "finished": True}
    layout, reader = layout_of(*frame_fields(data_folder)), load_reader(checkpoint)
    written, cut, longest = 0, 0, 0.0
    for place, index in jobs:
        if time.monotonic() - began + longest > budget:
            break
        shard_began = time.monotonic()
        rows = wanted_rows(out, kind, place)[index * SHARD: (index + 1) * SHARD]
        windows = place_windows(cache, out, place, rows)
        texts, kept = texts_for(windows, layout, kind, lambda t: len(reader.encode(t)))
        states, tokens = mean_states(reader, texts, BATCHES[kind])
        dropped = [max(0, bodies_in(w, layout) - k) if k >= 0 else 0 for w, k in zip(windows, kept, strict=True)]
        cut += sum(1 for d in dropped if d)
        path = shard_path(out, kind, place, index)
        torch.save({"rows": torch.tensor(rows), "states": states, "tokens": tokens, "kept": kept, "dropped": dropped}, path.with_suffix(".tmp"))
        path.with_suffix(".tmp").replace(path)
        written += 1
        longest = max(longest, time.monotonic() - shard_began)
    return {"kind": kind, "finished": not pending(out, kind), "written": written, "left": len(pending(out, kind)), "rows_with_bodies_dropped": cut}


def parser() -> argparse.ArgumentParser:
    cli = argparse.ArgumentParser(description="MiniMac-13's hidden state as an input for few labels in a new city")
    cli.add_argument("--data", type=Path, default=Path("data/motion-02"))
    cli.add_argument("--cache", type=Path, default=Path("data/readouts-01/cache"))
    cli.add_argument("--out", type=Path, default=Path("data/latent-01"))
    cli.add_argument("--checkpoint", type=Path, default=Path("checkpoints/minimac-13/model.pt"))
    cli.add_argument("--step", choices=("select", "time", "states"), required=True)
    cli.add_argument("--kind", choices=("short", "long"), default="short")
    cli.add_argument("--budget", type=float, default=190.0)
    cli.add_argument("--batch", type=int, default=BATCH)
    return cli


def main() -> None:
    limit_threads()
    args = parser().parse_args()
    began = time.monotonic()
    if args.step == "select":
        result = select_step(args.cache, args.out)
    elif args.step == "states":
        result = states_step(args.cache, args.out, args.data, args.checkpoint, args.kind, args.budget, began)
    else:
        result = time_step(args.cache, args.out, args.data, args.checkpoint, args.batch)
    print(json.dumps(result, indent=1), flush=True)


if __name__ == "__main__":
    main()
