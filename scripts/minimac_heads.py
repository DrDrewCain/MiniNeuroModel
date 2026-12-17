from __future__ import annotations

import argparse
import json
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import torch

from scripts.latent_few_labels import frame_fields, load_train_set, raw_rows
from scripts.minimac_few_labels import LAST_LABEL_SEED, STARTS, City, load_city, scaler_windows, wanted_rows
from scripts.readouts_experiment import HELD, limit_threads
from src.world.few_heads import Interval, delivery_folds, fit_head, machine_folds, main_verdict, stratified_interval, two_way_interval
from src.world.jepa import Encoder, effective_rank
from src.world.latent_health import fact_r2
from src.world.live_stream import labelled_deliveries
from src.world.readouts import CONTEXT, target_index
from src.world.row_facts import SLOTS, Layout, layout_of, long_raw, short_raw
from src.world.trips import Matrix

MEASURES = (("stop_3", "brier"), ("stop_5", "brier"), ("progress_3", "mae"), ("progress_5", "mae"), ("close_3", "brier"), ("close_5", "brier"))
LABEL_COUNTS = (20, 50, 100, 300)
DELIVERY_COUNTS = (5, 10, 20, 50)
MAIN_COUNT = 300
RANDOM_SEED = 1
RAW_SCALER_ROWS = 50000
SHORT_INPUTS = ("minimac_short", "raw_short", "random_short", "raw_full")
LONG_INPUTS = ("minimac_long", "raw_long")
DRAWS = 10000
MAIN_LEVEL, SECONDARY_LEVEL = 0.95, 0.994

Scores = dict[str, dict[str, list[list[object]]]]


@dataclass(frozen=True)
class Features:
    rows: np.ndarray
    values: dict[str, Matrix]

    def at(self, name: str, rows: np.ndarray) -> Matrix:
        index = np.clip(np.searchsorted(self.rows, rows), 0, len(self.rows) - 1)
        if not np.array_equal(self.rows[index], rows):
            raise ValueError(f"{name} lacks some rows")
        out: Matrix = self.values[name][index]
        return out


def six_scores(predicted: Matrix, truth: Matrix) -> list[float]:
    found = []
    for k, (_, metric) in enumerate(MEASURES):
        if metric == "brier":
            found.append(float(np.mean((np.clip(predicted[:, k], 0.0, 1.0) - truth[:, k]) ** 2)))
        else:
            found.append(float(np.mean(np.abs(predicted[:, k] - truth[:, k]))))
    return found


def raw_full(windows: np.ndarray, pace_column: int) -> Matrix:
    pace = windows[:, CONTEXT - 1, pace_column: pace_column + 1]
    out: Matrix = np.concatenate([windows.reshape(len(windows), -1), np.repeat(pace, 8, axis=1)], axis=1)
    return out


def delivery_order(seeds: np.ndarray, machines: np.ndarray, trips: np.ndarray, delivered: np.ndarray, rows: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    keys = np.stack([seeds[rows], machines[rows], trips[rows]], axis=1)
    unique, inverse = np.unique(keys, axis=0, return_inverse=True)
    inverse = inverse.reshape(-1)
    done = np.array([delivered[rows][inverse == k][0] for k in range(len(unique))])
    rank = np.empty(len(unique), dtype=np.int64)
    rank[np.lexsort((unique[:, 1], done, unique[:, 0]))] = np.arange(len(unique))
    return inverse, rank[inverse]


def scale_of(values: Matrix) -> tuple[Matrix, Matrix]:
    spread = values.std(0)
    return values.mean(0), np.where(spread > 1e-9, spread, 1.0)


def random_map(width: int) -> Encoder:
    torch.manual_seed(RANDOM_SEED)
    return Encoder(21, width, 256)


def stored_states(out: Path, kind: str, place: str) -> tuple[np.ndarray, Matrix, np.ndarray, np.ndarray]:
    parts = [torch.load(path, weights_only=False) for path in sorted((out / "minimac").glob(f"{kind}-{place}-*.pt"))]
    if not parts:
        return np.array([], dtype=np.int64), np.zeros((0, 0)), np.array([], dtype=np.int64), np.array([], dtype=np.int64)
    rows = np.concatenate([part["rows"].numpy() for part in parts])
    states = np.concatenate([part["states"].float().numpy() for part in parts]).astype(np.float64)
    kept = np.concatenate([np.array(part["kept"]) for part in parts])
    dropped = np.concatenate([np.array(part["dropped"]) for part in parts])
    order = np.argsort(rows)
    return rows[order], states[order], kept[order], dropped[order]


def raw_values(windows: np.ndarray, layout: Layout, pace_column: int, kept: np.ndarray) -> dict[str, Matrix]:
    return {"raw_short": np.stack([short_raw(w[-1], layout) for w in windows]), "raw_full": raw_full(windows, pace_column),
            "raw_long": np.stack([long_raw(w, layout, int(k)) for w, k in zip(windows, kept, strict=True)])}


def place_windows(cache: Path, out: Path, place: str, rows: np.ndarray) -> np.ndarray:
    if place == "train":
        chosen: np.ndarray = scaler_windows(out)[rows]
        return chosen
    city = load_city(cache, out / "moments", place)
    found: np.ndarray = np.asarray(city.frames[rows, :CONTEXT], dtype=np.float64)
    return found


Stored = tuple[np.ndarray, Matrix, np.ndarray, np.ndarray]


def features_from(short: Stored, long: Stored, windows: np.ndarray, layout: Layout, pace_column: int) -> tuple[Features, dict[str, int]]:
    short_rows, short_states, _, _ = short
    long_rows, long_states, kept, dropped = long
    kept_all = np.full(len(short_rows), SLOTS)
    long_index = np.searchsorted(short_rows, long_rows)
    if len(long_rows) and not np.array_equal(short_rows[np.clip(long_index, 0, len(short_rows) - 1)], long_rows):
        raise ValueError("long rows are not among the short rows")
    kept_all[long_index] = kept
    values = {"minimac_short": short_states} | raw_values(windows, layout, pace_column, kept_all)
    if len(long_rows):
        full = np.full((len(short_rows), long_states.shape[1]), np.nan)
        full[long_index] = long_states
        values["minimac_long"] = full
    counts = {"long_rows": len(long_rows), "rows_with_bodies_dropped": int((dropped > 0).sum()), "bodies_dropped": int(dropped.sum())}
    return Features(rows=short_rows, values=values), counts


def complete(found: Stored, wanted: np.ndarray) -> Stored:
    if np.array_equal(found[0], wanted):
        return found
    return found[0][:0], found[1][:0], found[2][:0], found[3][:0]


def place_features(cache: Path, out: Path, layout: Layout, place: str, pace_column: int) -> tuple[Features, dict[str, int]]:
    short = stored_states(out, "short", place)
    if not np.array_equal(short[0], wanted_rows(out, "short", place)):
        raise ValueError(f"{place}: the short states are not all written")
    long = complete(stored_states(out, "long", place), wanted_rows(out, "long", place))
    return features_from(short, long, place_windows(cache, out, place, short[0]), layout, pace_column)


@dataclass(frozen=True)
class Scaling:
    mean: dict[str, Matrix]
    scale: dict[str, Matrix]
    mapper: Encoder

    def apply(self, name: str, values: Matrix) -> Matrix:
        if name == "random_short":
            values = self.mapped(values)
        out: Matrix = (values - self.mean[name]) / self.scale[name]
        return out

    def mapped(self, raw_short: Matrix) -> Matrix:
        with torch.no_grad():
            found: Matrix = self.mapper(torch.tensor(self.apply("raw_short", raw_short), dtype=torch.float32)).double().numpy()
        return found


def training_raw(out: Path, layout: Layout) -> dict[str, Matrix]:
    data = load_train_set(out)
    rows = np.sort(np.random.default_rng(8).choice(len(data.seeds), size=RAW_SCALER_ROWS, replace=False))
    windows = np.asarray(data.frames[rows, :CONTEXT], dtype=np.float64)
    found = raw_values(windows, layout, data.pace_column, np.full(len(rows), SLOTS))
    if not np.array_equal(found["raw_full"], raw_rows(data, rows)):
        raise ValueError("The full raw row differs from the one the health checks used")
    return found


def scaling_of(raw: dict[str, Matrix], minimac: dict[str, Matrix]) -> tuple[Scaling, dict[str, float]]:
    mean, scale = {}, {}
    for name, values in raw.items():
        mean[name], scale[name] = scale_of(values)
    for name in ("minimac_short", "minimac_long"):
        if name in minimac:
            mean[name], scale[name] = scale_of(minimac[name])
    mapper = random_map(minimac["minimac_short"].shape[1])
    partial = Scaling(mean=mean, scale=scale, mapper=mapper)
    mean["random_short"], scale["random_short"] = scale_of(partial.mapped(raw["raw_short"]))
    smallest = {name: float(raw[name].std(0)[raw[name].std(0) > 1e-9].min()) for name in raw}
    return Scaling(mean=mean, scale=scale, mapper=mapper), smallest


def scaling_from(cache: Path, out: Path, layout: Layout, pace_column: int) -> tuple[Scaling, dict[str, float]]:
    minimac, _ = place_features(cache, out, layout, "train", pace_column)
    return scaling_of(training_raw(out, layout), minimac.values)


def inputs_at(features: Features, scaling: Scaling, names: tuple[str, ...], rows: np.ndarray) -> dict[str, Matrix]:
    return {name: scaling.apply(name, features.at("raw_short" if name == "random_short" else name, rows)) for name in names}


def main_part(city: City, selection: dict[str, np.ndarray], features: Features, scaling: Scaling) -> dict[str, object]:
    columns = [target_index(n) for n, _ in MEASURES]
    names = SHORT_INPUTS + tuple(n for n in LONG_INPUTS if n in features.values or n == "raw_long")
    parts = {"short": selection["evaluation"]} | ({"long": selection["evaluation_long"]} if "minimac_long" in features.values else {})
    tests = {part: inputs_at(features, scaling, names if part == "long" else SHORT_INPUTS, rows) for part, rows in parts.items()}
    scores: dict[str, list[list[object]]] = {part: [] for part in parts}
    chosen: dict[str, list[int]] = {name: [] for name in names}
    for start in STARTS:
        stream = selection[f"labels_s{start}"]
        for count in LABEL_COUNTS:
            labels = stream[:count]
            train = inputs_at(features, scaling, names, labels)
            for name in names:
                head = fit_head(train[name], city.targets[labels][:, columns], machine_folds(city.machines[labels]))
                chosen[name].extend(head.chosen)
                for part, rows in parts.items():
                    if name in tests[part]:
                        scores[part].append([start, count, name, six_scores(head.predict(tests[part][name]), city.targets[rows][:, columns])])
    return {"scores": scores, "chosen": chosen}


def delivery_part(city: City, selection: dict[str, np.ndarray], features: Features, scaling: Scaling, counts: tuple[int, ...]) -> dict[str, object]:
    arrive = target_index("arrive")
    rows = selection["evaluation"][city.trips[selection["evaluation"]] >= 0]
    truth = city.targets[rows, arrive]
    if not np.all(np.isfinite(truth)):
        raise ValueError(f"{city.name}: an evaluation trip moment has no arrival")
    groups, _ = delivery_order(city.seeds, city.machines, city.trips, city.delivered, rows)
    test = inputs_at(features, scaling, SHORT_INPUTS, rows)
    thin = selection["thin_rows"]
    errors: list[object] = []
    for start in STARTS:
        for count in counts:
            chosen = labelled_deliveries(city.seeds, city.machines, city.trips, city.delivered, start, count, LAST_LABEL_SEED)
            labels = chosen[np.isin(chosen, thin)]
            if len(labels) == 0:
                continue
            keys, order = delivery_order(city.seeds, city.machines, city.trips, city.delivered, labels)
            if order.max() + 1 < count:
                continue
            train = inputs_at(features, scaling, SHORT_INPUTS, labels)
            y = city.targets[labels, arrive][:, None]
            if not np.all(np.isfinite(y)):
                raise ValueError(f"{city.name}: a labelled trip moment has no arrival")
            found = {name: fit_head(train[name], y, delivery_folds(keys, order)).predict(test[name])[:, 0] for name in SHORT_INPUTS}
            found["plain_mean"] = np.full(len(rows), float(y.mean()))
            errors.append([start, count, {name: [float(np.abs(p - truth)[groups == g].mean()) for g in range(int(groups.max()) + 1)] for name, p in found.items()}])
    return {"errors": errors, "evaluation_deliveries": int(groups.max()) + 1, "evaluation_moments": len(rows)}


def ranks(features: Features, scaling: Scaling, rows: np.ndarray) -> dict[str, float]:
    found = inputs_at(features, scaling, SHORT_INPUTS, rows)
    return {name: effective_rank(torch.tensor(values)) for name, values in found.items()}


def heads_step(cache: Path, out: Path, data_folder: Path, place: str, part: str, count: int | None) -> dict[str, object]:
    layout = layout_of(*frame_fields(data_folder))
    pace_column = load_train_set(out).pace_column
    scaling, smallest = scaling_from(cache, out, layout, pace_column)
    city = load_city(cache, out / "moments", place)
    with np.load(out / "minimac" / f"select-{place}.npz") as z:
        selection = {k: z[k] for k in z.files}
    features, counts = place_features(cache, out, layout, place, pace_column)
    chosen_counts = DELIVERY_COUNTS if count is None else (count,)
    result = main_part(city, selection, features, scaling) if part == "main" else delivery_part(city, selection, features, scaling, chosen_counts)
    result |= {"counts": counts, "smallest_raw_spread": smallest, "ranks": ranks(features, scaling, selection["evaluation"])}
    suffix = "" if part == "main" or count is None else f"-d{count}"
    (out / "minimac" / f"heads-{part}-{place}{suffix}.json").write_text(json.dumps(result) + "\n")
    return {"place": place, "part": part, "counts": counts, "smallest_raw_spread": smallest}


def readback(train_x: Matrix, train_y: Matrix, test_x: Matrix, test_y: Matrix, folds: np.ndarray) -> list[float | None]:
    return fact_r2(fit_head(train_x, train_y, folds).predict(test_x), test_y)


FACT_NAMES = tuple(f"stage_{k}" for k in range(9)) + ("speed", "pace", "crossing_m", "crossing_open", "free_0", "people_near", "cars_near",
                                                       "n0_person", "n0_car", "n0_machine", "n0_f", "n0_s")
READBACK_FOLDS = 5


def summary_known(values: list[list[float | None]]) -> dict[str, list[float | None]]:
    columns = [[v for v in column if v is not None] for column in zip(*values, strict=True)]
    return {"mean": [float(np.mean(c)) if c else None for c in columns], "median": [float(np.median(c)) if c else None for c in columns],
            "below_zero": [float(np.mean(np.array(c) < 0)) if c else None for c in columns]}


def mean_known(values: list[list[float | None]]) -> list[float | None]:
    out: list[float | None] = []
    for column in zip(*values, strict=True):
        known = [v for v in column if v is not None]
        out.append(float(np.mean(known)) if known else None)
    return out


def readback_step(cache: Path, out: Path, data_folder: Path) -> dict[str, object]:
    layout = layout_of(*frame_fields(data_folder))
    pace_column = load_train_set(out).pace_column
    scaling, _ = scaling_from(cache, out, layout, pace_column)
    train, _ = place_features(cache, out, layout, "train", pace_column)
    folds = (np.arange(len(train.rows)) * READBACK_FOLDS) // len(train.rows)
    facts = train.values["raw_short"]
    inputs = {"minimac_short": scaling.apply("minimac_short", train.values["minimac_short"]), "random_short": scaling.apply("random_short", facts)}
    from_training: dict[str, list[list[float | None]]] = {name: [] for name in inputs}
    from_labels: dict[str, list[list[float | None]]] = {name: [] for name in inputs}
    from_varied: dict[str, list[list[float | None]]] = {name: [] for name in inputs}
    draws = [np.sort(np.random.default_rng(seed).choice(len(train.rows), size=MAIN_COUNT, replace=False)) for seed in range(20)]
    small_folds = (np.arange(MAIN_COUNT) * READBACK_FOLDS) // MAIN_COUNT
    for place in HELD:
        city = load_city(cache, out / "moments", place)
        with np.load(out / "minimac" / f"select-{place}.npz") as z:
            selection = {k: z[k] for k in z.files}
        features, _ = place_features(cache, out, layout, place, pace_column)
        evaluation = selection["evaluation"]
        test = inputs_at(features, scaling, tuple(inputs), evaluation)
        truth = features.at("raw_short", evaluation)
        for name in inputs:
            from_training[name].append(readback(inputs[name], facts, test[name], truth, folds))
            from_varied[name].extend(readback(inputs[name][rows], facts[rows], test[name], truth, small_folds) for rows in draws)
            starts = []
            for start in STARTS:
                labels = selection[f"labels_s{start}"][:MAIN_COUNT]
                found = inputs_at(features, scaling, (name,), labels)[name]
                starts.append(readback(found, features.at("raw_short", labels), test[name], truth, machine_folds(city.machines[labels])))
            from_labels[name].extend(starts)
    result: dict[str, object] = {"facts": list(FACT_NAMES), "from_2000_training_rows": {name: mean_known(v) for name, v in from_training.items()},
                                 "from_300_labels": {name: summary_known(v) for name, v in from_labels.items()},
                                 "from_300_varied_training_rows": {name: summary_known(v) for name, v in from_varied.items()}}
    (out / "minimac" / "readback.json").write_text(json.dumps(result, indent=1) + "\n")
    return result


def paired_differences(scores: Scores, part: str, candidate: str, opponent: str, count: int, measure: int) -> dict[str, np.ndarray]:
    found = {}
    for city, parts in scores.items():
        table = {(int(str(s)), str(n)): v for s, c, n, v in parts[part] if int(str(c)) == count and isinstance(v, list)}
        starts = sorted({s for s, n in table if n == candidate and (s, opponent) in table})
        found[city] = np.array([float(table[(s, opponent)][measure]) - float(table[(s, candidate)][measure]) for s in starts])
    return found


def interval_of(found: Interval) -> dict[str, float]:
    return {"mean": found.mean, "low": found.low, "high": found.high}


def verdict_for(scores: Scores, part: str, candidate: str, opponent: str, count: int, level: float, draws: int) -> dict[str, object]:
    measures = {name: stratified_interval(paired_differences(scores, part, candidate, opponent, count, k), draws=draws, seed=0, level=level) for k, (name, _) in enumerate(MEASURES)}
    worse_side = {name: stratified_interval(paired_differences(scores, part, candidate, opponent, count, k), draws=draws, seed=0, level=MAIN_LEVEL) for k, (name, _) in enumerate(MEASURES)}
    verdict = main_verdict(measures["stop_3"], worse_side)
    return verdict | {"measures": {name: interval_of(found) for name, found in measures.items()}}


def delivery_differences(errors: dict[str, list[list[object]]], candidate: str, opponent: str, count: int) -> dict[str, np.ndarray]:
    found = {}
    for city, listed in errors.items():
        rows = [np.array(e[opponent]) - np.array(e[candidate]) for s, c, e in listed if int(str(c)) == count and isinstance(e, dict)]
        if rows:
            found[city] = np.stack(rows)
    return found


def delivery_errors(folder: Path, city: str) -> list[list[object]] | None:
    whole = folder / f"heads-deliveries-{city}.json"
    if whole.exists():
        found: list[list[object]] = json.loads(whole.read_text())["errors"]
        return found
    parts = [folder / f"heads-deliveries-{city}-d{count}.json" for count in DELIVERY_COUNTS]
    present = [p for p in parts if p.exists()]
    if not present:
        return None
    return [row for p in present for row in json.loads(p.read_text())["errors"]]


def verdict_step(out: Path) -> dict[str, object]:
    folder = out / "minimac"
    main = {city: json.loads((folder / f"heads-main-{city}.json").read_text()) for city in HELD}
    scores: Scores = {city: found["scores"] for city, found in main.items()}
    result: dict[str, object] = {"main": verdict_for(scores, "short", "minimac_short", "raw_short", MAIN_COUNT, MAIN_LEVEL, DRAWS),
                                 "against_random_map": verdict_for(scores, "short", "minimac_short", "random_short", MAIN_COUNT, MAIN_LEVEL, DRAWS),
                                 "counts": {city: found["counts"] for city, found in main.items()}, "ranks": {city: found["ranks"] for city, found in main.items()}}
    secondary: dict[str, object] = {}
    for count in LABEL_COUNTS:
        secondary[f"short_vs_raw_{count}"] = verdict_for(scores, "short", "minimac_short", "raw_short", count, SECONDARY_LEVEL, DRAWS)
        secondary[f"raw_short_vs_raw_full_{count}"] = verdict_for(scores, "short", "raw_full", "raw_short", count, SECONDARY_LEVEL, DRAWS)
        if all("long" in found for found in scores.values()):
            secondary[f"long_vs_raw_long_{count}"] = verdict_for(scores, "long", "minimac_long", "raw_long", count, SECONDARY_LEVEL, DRAWS)
            secondary[f"long_vs_raw_full_{count}"] = verdict_for(scores, "long", "minimac_long", "raw_full", count, SECONDARY_LEVEL, DRAWS)
            secondary[f"long_vs_short_{count}"] = verdict_for(scores, "long", "minimac_long", "minimac_short", count, SECONDARY_LEVEL, DRAWS)
    result["secondary"] = secondary
    found_errors = {city: delivery_errors(folder, city) for city in HELD}
    errors = {city: e for city, e in found_errors.items() if e is not None}
    if len(errors) == len(HELD):
        pairs = [(n, "raw_short") for n in ("minimac_short", "random_short", "raw_full")] + [("raw_short", "plain_mean"), ("raw_full", "plain_mean")]
        result["deliveries"] = {f"{a}_vs_{b}_{count}": interval_of(two_way_interval(delivery_differences(errors, a, b, count), draws=2000, seed=0, level=SECONDARY_LEVEL))
                                for count in DELIVERY_COUNTS for a, b in pairs}
    (folder / "verdict.json").write_text(json.dumps(result, indent=1) + "\n")
    return result


def parser() -> argparse.ArgumentParser:
    cli = argparse.ArgumentParser(description="Few-label heads on MiniMac-13's hidden state and its raw opponents")
    cli.add_argument("--data", type=Path, default=Path("data/motion-02"))
    cli.add_argument("--cache", type=Path, default=Path("data/readouts-01/cache"))
    cli.add_argument("--out", type=Path, default=Path("data/latent-01"))
    cli.add_argument("--step", choices=("heads", "verdict", "readback"), required=True)
    cli.add_argument("--place", choices=HELD, default=HELD[0])
    cli.add_argument("--part", choices=("main", "deliveries"), default="main")
    cli.add_argument("--count", type=int, choices=DELIVERY_COUNTS, default=None)
    return cli


def main() -> None:
    limit_threads()
    args = parser().parse_args()
    if args.step == "heads":
        result = heads_step(args.cache, args.out, args.data, args.place, args.part, args.count)
    elif args.step == "readback":
        result = readback_step(args.cache, args.out, args.data)
    else:
        result = verdict_step(args.out)
    print(json.dumps(result, indent=1), flush=True)


if __name__ == "__main__":
    main()
