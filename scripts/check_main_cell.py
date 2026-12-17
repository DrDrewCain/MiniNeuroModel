from __future__ import annotations

import argparse
import gzip
import json
from pathlib import Path

import numpy as np
import torch
from sklearn.linear_model import Ridge
from sklearn.model_selection import LeaveOneGroupOut, cross_val_predict

CITIES = ("boston", "kyiv", "mexico-city", "sydney")
ALPHAS = [10.0 ** k for k in range(-3, 7)]
STOP_3 = [1, 2, 3, 5, 8].index(3) * 4 + 1
ANCHOR = 3
STAGES, KINDS = 9, 3
NUMBERS = ("speed", "pace", "crossing_m", "crossing_open", "free_0", "people_near", "cars_near")


def plain_names(recordings: Path) -> list[str]:
    with gzip.open(sorted(recordings.glob("rover-*.json.gz"))[0], "rt") as handle:
        meta = json.load(handle)["meta"]
    hidden = set(meta.get("sensePrivileged", [])) | {"t", "heading", "stage"}
    return [name for name in meta["senseFields"] if name not in hidden and not name.endswith("_kind")]


def facts(now: np.ndarray, names: list[str]) -> np.ndarray:
    plain = len(names)
    stage = np.eye(STAGES)[np.argmax(now[:, plain: plain + STAGES], axis=1)]
    numbers = now[:, [names.index(n) for n in NUMBERS]]
    kind = now[:, plain + STAGES: plain + STAGES + KINDS]
    body = now[:, [names.index("n0_f"), names.index("n0_s")]]
    out: np.ndarray = np.concatenate([stage, numbers, kind, body], axis=1).astype(np.float64)
    return out


def states(folder: Path, place: str) -> tuple[np.ndarray, np.ndarray]:
    parts = [torch.load(p, weights_only=False) for p in sorted(folder.glob(f"short-{place}-*.pt"))]
    rows = np.concatenate([p["rows"].numpy() for p in parts])
    values = np.concatenate([p["states"].float().numpy() for p in parts]).astype(np.float64)
    order = np.argsort(rows)
    return rows[order], values[order]


def city_arrays(cache: Path, moments: Path, city: str) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    listed = []
    for path in moments.glob(f"rover-{city}-*.npz"):
        with np.load(path) as m:
            if str(m["city"]) == city:
                listed.append((int(m["seed"]), path.name))
    now, target, machine = [], [], []
    for _, name in sorted(listed):
        with np.load(cache / name) as c, np.load(moments / name) as m:
            now.append(np.asarray(c["frames"][:, ANCHOR], dtype=np.float64))
            target.append(c["targets"][:, STOP_3])
            machine.append(m["machine"])
    return np.concatenate(now), np.concatenate(target), np.concatenate(machine)


def standardiser(values: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    spread = values.std(0)
    return values.mean(0), np.where(spread > 1e-9, spread, 1.0)


def groups_of(machines: np.ndarray) -> np.ndarray:
    if len(np.unique(machines)) >= 2:
        return machines
    out: np.ndarray = (np.arange(len(machines)) * 4) // len(machines)
    return out


def brier(x: np.ndarray, y: np.ndarray, machines: np.ndarray, test: np.ndarray, truth: np.ndarray) -> float:
    groups = groups_of(machines)
    errors = [float(((cross_val_predict(Ridge(alpha=a), x, y, groups=groups, cv=LeaveOneGroupOut()) - y) ** 2).sum()) for a in ALPHAS]
    model = Ridge(alpha=ALPHAS[int(np.argmin(errors))]).fit(x, y)
    return float(np.mean((np.clip(model.predict(test), 0.0, 1.0) - truth) ** 2))


def main() -> None:
    cli = argparse.ArgumentParser(description="Recount Track A's main cell with scikit-learn, sharing no code with the first count")
    cli.add_argument("--out", type=Path, default=Path("data/latent-01"))
    cli.add_argument("--cache", type=Path, default=Path("data/readouts-01/cache"))
    cli.add_argument("--recordings", type=Path, default=Path("data/motion-02"))
    args = cli.parse_args()
    names = plain_names(args.recordings)
    frames = np.load(args.out / "train-frames.npy", mmap_mode="r")
    sample = np.sort(np.random.default_rng(8).choice(len(frames), size=50000, replace=False))
    raw_mean, raw_scale = standardiser(facts(np.asarray(frames[sample, ANCHOR], dtype=np.float64), names))
    _, train_states = states(args.out / "minimac", "train")
    state_mean, state_scale = standardiser(train_states)
    pooled: dict[str, list[float]] = {"minimac": [], "raw": [], "raw_minus_minimac": []}
    for city in CITIES:
        now, target, machine = city_arrays(args.cache, args.out / "moments", city)
        rows, held = states(args.out / "minimac", city)
        position = {int(r): k for k, r in enumerate(rows)}
        with np.load(args.out / "minimac" / f"select-{city}.npz") as z:
            evaluation = z["evaluation"]
            labels = {s: z[f"labels_s{s}"][:300] for s in range(1, 21)}
        inputs = {"minimac": lambda r: (held[[position[int(k)] for k in r]] - state_mean) / state_scale, "raw": lambda r: (facts(now[r], names) - raw_mean) / raw_scale}
        found: dict[str, list[float]] = {"minimac": [], "raw": []}
        for chosen in labels.values():
            for name, read in inputs.items():
                found[name].append(brier(read(chosen), target[chosen], machine[chosen], read(evaluation), target[evaluation]))
        pooled["minimac"].append(float(np.mean(found["minimac"])))
        pooled["raw"].append(float(np.mean(found["raw"])))
        pooled["raw_minus_minimac"].append(float(np.mean(np.array(found["raw"]) - np.array(found["minimac"]))))
        print(city, {k: round(v[-1], 5) for k, v in pooled.items()}, flush=True)
    print(json.dumps({k: float(np.mean(v)) for k, v in pooled.items()}))


if __name__ == "__main__":
    main()
