from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pytest
import torch

from scripts.minimac_few_labels import STARTS, City
from scripts.minimac_heads import (MEASURES, Features, complete, delivery_part, features_from, main_part, raw_values, scaling_of, stored_states, verdict_for,
                                   verdict_step)
from scripts.readouts_experiment import HELD
from src.world.motion import STAGES
from src.world.readouts import TARGETS, target_index
from src.world.row_facts import BODY_VALUES, SHORT_NUMBERS, SLOTS, Layout, short_raw

LAYOUT = Layout(names=SHORT_NUMBERS + tuple(f"n{j}_{v}" for j in range(SLOTS) for v in BODY_VALUES))
PACE = LAYOUT.names.index("pace")
SPEED = LAYOUT.names.index("speed")
PEOPLE = LAYOUT.names.index("people_near")
FREE = LAYOUT.names.index("free_0")


def windows_for(rng: np.random.Generator, n: int) -> np.ndarray:
    now = np.zeros((n, LAYOUT.width))
    now[:, :LAYOUT.plain] = rng.normal(size=(n, LAYOUT.plain))
    now[np.arange(n), LAYOUT.plain + rng.integers(0, STAGES, n)] = 1.0
    kinds = rng.integers(0, 4, n)
    has = kinds > 0
    now[np.where(has)[0], LAYOUT.kind_columns(0).start + kinds[has] - 1] = 1.0
    earlier = rng.normal(size=(n, 3, LAYOUT.width))
    return np.concatenate([earlier, now[:, None, :]], axis=1)


def targets_for(windows: np.ndarray, rng: np.random.Generator) -> np.ndarray:
    now = windows[:, -1]
    n = len(now)
    lean = 1.5 * now[:, SPEED] - 1.0 * now[:, PEOPLE] + 0.8 * now[:, FREE]
    out = np.zeros((n, len(TARGETS)))
    for k in (3, 5):
        out[:, target_index(f"stop_{k}")] = rng.random(n) < 1 / (1 + np.exp(-(lean - 1.0)))
        out[:, target_index(f"progress_{k}")] = k * (1.0 + 0.5 * now[:, SPEED]) + 0.3 * rng.normal(size=n)
        out[:, target_index(f"close_{k}")] = rng.random(n) < 1 / (1 + np.exp(-(now[:, PEOPLE] - 2.0)))
    return out


def planted(raw_short: np.ndarray, rng: np.random.Generator, facts: bool, noise: float = 0.0) -> np.ndarray:
    rotation = np.linalg.qr(np.random.default_rng(99).normal(size=(896, 21)))[0].T
    out: np.ndarray = raw_short @ rotation + noise * rng.normal(size=(len(raw_short), 896)) if facts else rng.normal(size=(len(raw_short), 896))
    return out


def empty_long() -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    return np.array([], dtype=np.int64), np.zeros((0, 896)), np.array([], dtype=np.int64), np.array([], dtype=np.int64)


def city_case(name: str, seed: int, facts: bool, noise: float) -> tuple[City, dict[str, np.ndarray], Features]:
    rng = np.random.default_rng(seed)
    n = len(STARTS) * 300 + 1000
    windows = windows_for(rng, n)
    rows = np.arange(n)
    raw_short = np.stack([short_raw(w[-1], LAYOUT) for w in windows])
    features, _ = features_from((rows, planted(raw_short, rng, facts, noise), np.full(n, -1), np.zeros(n, dtype=np.int64)), empty_long(), windows, LAYOUT, PACE)
    city = City(name=name, frames=windows, targets=targets_for(windows, rng), seeds=np.repeat(np.arange(1, 31), -(-n // 30))[:n], seconds=np.arange(n, dtype=np.float64),
                machines=rng.integers(0, 4, n), trips=np.full(n, -1), delivered=np.full(n, np.nan))
    selection = {f"labels_s{s}": rows[(s - 1) * 300: s * 300] for s in STARTS} | {"evaluation": rows[-1000:]}
    return city, selection, features


def scores_for(facts: bool, noise: float, cities: int) -> dict[str, dict[str, list[list[object]]]]:
    scaling, _ = scaling_of(*training_inputs(facts, noise))
    found = {}
    for name, seed in (("a", 1), ("b", 2))[:cities]:
        city, selection, features = city_case(name, seed, facts, noise)
        part = main_part(city, selection, features, scaling)
        scores = part["scores"]
        assert isinstance(scores, dict)
        found[name] = scores
    return found


def training_inputs(facts: bool, noise: float = 0.0) -> tuple[dict[str, np.ndarray], dict[str, np.ndarray]]:
    rng = np.random.default_rng(7)
    windows = windows_for(rng, 2000)
    raw = raw_values(windows, LAYOUT, PACE, np.full(2000, SLOTS))
    return raw, {"minimac_short": planted(raw["raw_short"], rng, facts, noise)}


def test_stored_states_are_joined_across_shards_in_row_order(tmp_path: Path) -> None:
    folder = tmp_path / "minimac"
    folder.mkdir()
    pieces = [([5, 1], [[5.0], [1.0]], [2, 0], [0, 1]), ([3], [[3.0]], [1], [0])]
    for k, (written, values, lost, cut) in enumerate(pieces):
        torch.save({"rows": torch.tensor(written), "states": torch.tensor(values, dtype=torch.float16), "tokens": [1] * len(written), "kept": lost, "dropped": cut},
                   folder / f"short-x-{k:04d}.pt")
    rows, states, kept, dropped = stored_states(tmp_path, "short", "x")
    assert rows.tolist() == [1, 3, 5] and states[:, 0].tolist() == [1.0, 3.0, 5.0]
    assert kept.tolist() == [0, 1, 2] and dropped.tolist() == [1, 0, 0]


def test_features_line_up_states_raw_facts_and_long_rows_and_drop_the_bodies_the_text_lost() -> None:
    rng = np.random.default_rng(3)
    windows = windows_for(rng, 10)
    windows[:, -1, LAYOUT.kind_columns(0)] = [1.0, 0.0, 0.0]
    rows = np.arange(10) * 2
    short = (rows, np.arange(10.0)[:, None] * np.ones((1, 4)), np.full(10, -1), np.zeros(10, dtype=np.int64))
    long = (np.array([4, 10]), np.full((2, 4), 7.0), np.array([1, 0]), np.array([0, 1]))
    features, counts = features_from(short, long, windows, LAYOUT, PACE)
    assert np.array_equal(features.at("raw_short", np.array([6])), short_raw(windows[3, -1], LAYOUT)[None, :])
    assert features.at("raw_full", rows).shape == (10, 4 * LAYOUT.width + 8)
    assert np.isnan(features.values["minimac_long"][0]).all() and np.all(features.at("minimac_long", np.array([4, 10])) == 7.0)
    f0 = LAYOUT.names.index("n0_f")
    assert features.at("raw_long", np.array([4]))[0, f0] == windows[2, -1, f0]
    assert features.at("raw_long", np.array([10]))[0, f0] == 0.0
    assert counts == {"long_rows": 2, "rows_with_bodies_dropped": 1, "bodies_dropped": 1}
    with pytest.raises(ValueError):
        features_from(short, (np.array([5]), np.zeros((1, 4)), np.array([0]), np.array([0])), windows, LAYOUT, PACE)


def test_long_states_that_are_not_all_written_are_left_out() -> None:
    found = (np.array([1, 2]), np.ones((2, 3)), np.array([0, 0]), np.array([0, 0]))
    assert len(complete(found, np.array([1, 2, 3]))[0]) == 0
    assert complete(found, np.array([1, 2]))[0].tolist() == [1, 2]


def test_scaling_standardises_each_input_on_its_training_rows_and_the_random_map_is_fixed() -> None:
    raw, minimac = training_inputs(True)
    scaling, smallest = scaling_of(raw, minimac)
    for name in ("raw_short", "raw_full"):
        scaled = scaling.apply(name, raw[name])
        moving = raw[name].std(0) > 1e-9
        assert np.allclose(scaled.mean(0), 0.0, atol=1e-9) and np.allclose(scaled.std(0)[moving], 1.0)
    assert np.allclose(scaling.apply("minimac_short", minimac["minimac_short"]).std(0), 1.0)
    mapped = scaling.apply("random_short", raw["raw_short"])
    assert mapped.shape == (2000, 896) and np.allclose(mapped.mean(0), 0.0, atol=1e-6)
    again, _ = scaling_of(raw, minimac)
    assert np.array_equal(again.apply("random_short", raw["raw_short"][:5]), mapped[:5])
    assert smallest["raw_short"] > 0.1


def stop_and_worse(facts: bool, noise: float, cities: int) -> tuple[dict[str, dict[str, float]], object, object]:
    found = verdict_for(scores_for(facts, noise, cities), "short", "minimac_short", "raw_short", 300, level=0.95, draws=2000)
    measures = found["measures"]
    assert isinstance(measures, dict)
    return measures, found["earns"], found["worse"]


def test_a_state_that_is_the_21_facts_turned_into_896_columns_is_never_called_worse() -> None:
    measures, earns, worse = stop_and_worse(True, 0.0, 2)
    assert earns is False and worse == []
    assert all(abs(m["mean"]) < 0.003 for m in measures.values())


def test_with_a_little_noise_the_planted_state_stays_within_a_hundredth_of_the_gaps_track_a_found() -> None:
    measures, earns, _ = stop_and_worse(True, 0.01, 1)
    assert earns is False
    assert all(abs(m["mean"]) < 0.003 for m in measures.values())


def test_a_state_of_pure_noise_is_called_worse() -> None:
    measures, earns, worse = stop_and_worse(False, 0.0, 1)
    assert earns is False and isinstance(worse, list) and "stop_3" in worse
    assert measures["stop_3"]["mean"] < -0.01


def delivery_case(rng: np.random.Generator, facts: bool) -> tuple[City, dict[str, np.ndarray], Features]:
    per_trip, trips_per = 10, 3
    seeds, machines, trips, delivered = [], [], [], []
    for seed in range(1, 31):
        for machine in range(4):
            for trip in range(trips_per):
                seeds += [seed] * per_trip
                machines += [machine] * per_trip
                trips += [trip] * per_trip
                delivered += [100.0 * trip + 7.0 * machine] * per_trip
    n = len(seeds)
    windows = windows_for(rng, n)
    targets = targets_for(windows, rng)
    targets[:, target_index("arrive")] = 40 + 30 * windows[:, -1, SPEED] + rng.normal(size=n)
    rows = np.arange(n)
    raw_short = np.stack([short_raw(w[-1], LAYOUT) for w in windows])
    features, _ = features_from((rows, planted(raw_short, rng, facts), np.full(n, -1), np.zeros(n, dtype=np.int64)), empty_long(), windows, LAYOUT, PACE)
    city = City(name="d", frames=windows, targets=targets, seeds=np.array(seeds), seconds=np.arange(n, dtype=np.float64), machines=np.array(machines),
                trips=np.array(trips), delivered=np.array(delivered))
    return city, {"evaluation": rows[np.array(seeds) >= 26], "thin_rows": rows}, features


def test_the_delivery_heads_learn_arrival_from_the_first_deliveries_and_score_each_evaluation_delivery() -> None:
    rng = np.random.default_rng(5)
    scaling, _ = scaling_of(*training_inputs(True))
    city, selection, features = delivery_case(rng, True)
    found = delivery_part(city, selection, features, scaling, (5, 50))
    errors = found["errors"]
    assert isinstance(errors, list) and len(errors) == 2 * len(STARTS)
    assert found["evaluation_deliveries"] == 5 * 4 * 3
    last = [e for s, c, e in errors if c == 50]
    raw = np.mean([np.mean(e["raw_short"]) for e in last])
    plain = np.mean([np.mean(e["plain_mean"]) for e in last])
    held = np.mean([np.mean(e["minimac_short"]) for e in last])
    assert raw < 0.2 * plain and abs(held - raw) < 0.1 * raw


def write_scores(folder: Path, gap: float) -> None:
    for city in HELD:
        rows = [[s, c, name, [err] * len(MEASURES)] for s in STARTS for c in (20, 50, 100, 300)
                for name, err in (("minimac_short", 0.10 + 0.001 * s), ("raw_short", 0.10 + gap + 0.001 * s), ("random_short", 0.12), ("raw_full", 0.11))]
        (folder / f"heads-main-{city}.json").write_text(json.dumps({"scores": {"short": rows}, "counts": {}, "ranks": {}}))
        errors = [[s, d, {"minimac_short": [10.0, 12.0], "raw_short": [13.0, 15.0], "random_short": [11.0, 11.0], "raw_full": [5.0, 5.0], "plain_mean": [30.0, 30.0]}]
                  for s in STARTS for d in (5, 10, 20, 50)]
        if city == HELD[0]:
            for d in (5, 10, 20, 50):
                (folder / f"heads-deliveries-{city}-d{d}.json").write_text(json.dumps({"errors": [e for e in errors if e[1] == d]}))
        else:
            (folder / f"heads-deliveries-{city}.json").write_text(json.dumps({"errors": errors}))


def test_the_verdict_step_reads_every_city_and_reports_the_main_cell_the_control_and_the_deliveries(tmp_path: Path) -> None:
    folder = tmp_path / "minimac"
    folder.mkdir()
    write_scores(folder, 0.02)
    found = verdict_step(tmp_path)
    main = found["main"]
    assert isinstance(main, dict) and main["earns"] is True
    assert main["main"] == {"mean": pytest.approx(0.02), "low": pytest.approx(0.02), "high": pytest.approx(0.02)}
    control = found["against_random_map"]
    assert isinstance(control, dict) and control["earns"] is True
    deliveries = found["deliveries"]
    assert isinstance(deliveries, dict) and deliveries["minimac_short_vs_raw_short_5"]["mean"] == pytest.approx(3.0)
    assert deliveries["raw_short_vs_plain_mean_50"]["mean"] == pytest.approx(16.0)
    assert (folder / "verdict.json").exists()


def test_reading_the_facts_back_gives_one_for_a_planted_state_and_nothing_for_noise() -> None:
    from scripts.minimac_heads import readback

    rng = np.random.default_rng(11)
    raw, _ = training_inputs(True)
    facts = raw["raw_short"]
    test = np.stack([short_raw(w[-1], LAYOUT) for w in windows_for(rng, 500)])
    folds = (np.arange(2000) * 5) // 2000
    kept = readback(planted(facts, rng, True, 0.01), facts, planted(test, rng, True, 0.01), test, folds)
    assert all(r is None or r > 0.99 for r in kept) and sum(r is not None for r in kept) == 21
    lost = readback(planted(facts, rng, False), facts, planted(test, rng, False), test, folds)
    assert all(r is None or r < 0.05 for r in lost)


def test_the_read_back_summary_gives_mean_median_and_the_share_below_zero_and_skips_facts_that_do_not_vary() -> None:
    from scripts.minimac_heads import summary_known

    found = summary_known([[0.5, None], [-1.0, None], [0.9, None]])
    assert found["mean"][0] == pytest.approx(0.4 / 3) and found["median"][0] == 0.5 and found["below_zero"][0] == pytest.approx(1 / 3)
    assert found["mean"][1] is None
