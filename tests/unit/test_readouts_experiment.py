from __future__ import annotations

import gzip
import json
import resource
from dataclasses import replace
from pathlib import Path

import numpy as np
import torch

from scripts.readouts_experiment import (PATIENCE, Data, by_surroundings, cache_all, check_rows, chosen_episodes, cv_predictions, fit_chunked_ridge, load_data, load_or_fresh,
                                        measure, readout_table, ridge_predictions, run_predictions, step_once, train_piece, verdicts)
from src.world.heads import fit_scaler, ridge_weights
from src.world.readouts import HORIZONS, TARGETS, target_index


def synthetic(n: int, seed: int, width: int = 6) -> Data:
    rng = np.random.default_rng(seed)
    frames = rng.normal(size=(n, 12, width)).astype(np.float16)
    paces = rng.uniform(0, 1, size=(n, 8))
    targets = np.zeros((n, len(TARGETS)))
    signal = frames[:, 3, 0].astype(np.float64) + paces[:, 0]
    for k in HORIZONS:
        targets[:, target_index(f"progress_{k}")] = k * (1.5 + signal) + rng.normal(scale=0.1, size=n)
        stop = (signal + rng.normal(scale=0.5, size=n) > 1.2).astype(np.float64)
        targets[:, target_index(f"stop_{k}")] = stop
        targets[:, target_index(f"blocked_{k}")] = stop * k / 2
        targets[:, target_index(f"close_{k}")] = (rng.uniform(size=n) < 0.05).astype(np.float64)
    targets[:, target_index("arrive")] = np.where(rng.uniform(size=n) < 0.9, 100 + 10 * signal, np.nan)
    baselines = np.zeros((n, 1 + len(HORIZONS)))
    baselines[:, 0] = rng.uniform(0, 0.2, size=n)
    cities = np.array(["alpha" if i % 2 else "beta" for i in range(n)])
    seeds = np.arange(n) % 10
    return Data(frames=frames, paces=paces, targets=targets, baselines=baselines, cities=cities, seeds=seeds, episodes=np.array([f"e{i % 20}" for i in range(n)]), speed_column=0,
                pace_column=1)


def test_the_ridge_built_from_chunks_matches_the_ridge_solved_at_once() -> None:
    data = synthetic(600, 1)
    rows = np.arange(600)
    fitted = fit_chunked_ridge(data, rows, chunk=97)
    x = np.concatenate([data.frames[:, :4].reshape(600, -1).astype(np.float64), data.paces], axis=1)
    y = data.targets[:, : len(TARGETS) - 1]
    train = ~(data.seeds % 7 == 3)
    sx, sy = fit_scaler(x[train]), fit_scaler(y[train])
    direct = ridge_weights(sx.apply(x[train]), sy.apply(y[train]), fitted.penalty)
    assert np.allclose(fitted.weights[:, : len(TARGETS) - 1], direct, atol=1e-6)
    assert np.allclose(fitted.inputs.mean, sx.mean, atol=1e-6)


def test_constant_velocity_carries_the_stop_rate_forward_and_moves_at_the_planned_paces() -> None:
    data = synthetic(10, 2)
    predicted = cv_predictions(data, np.arange(10), top_speed=2.0)
    rate = data.baselines[:, 0]
    assert np.allclose(predicted[:, target_index("stop_3")], 1 - (1 - rate) ** 3)
    assert np.allclose(predicted[:, target_index("blocked_2")], rate * 2)
    assert np.allclose(predicted[:, target_index("progress_5")], 2.0 * data.paces[:, :5].sum(1))
    assert np.all(np.isnan(predicted[:, target_index("arrive")]))


def test_measures_report_the_base_rate_and_score_blocked_seconds_only_where_a_stop_came() -> None:
    data = synthetic(400, 3)
    rows = np.arange(400)
    perfect = measure(data.targets.copy(), data, rows)
    assert perfect["pooled"]["stop_3"]["brier"] == 0.0
    assert perfect["pooled"]["blocked_3"]["mae_when_stopped"] == 0.0
    assert set(perfect["by_city"]) == {"alpha", "beta"}
    base = perfect["pooled"]["stop_3"]["base_rate"]
    assert 0 < base < 1
    shifted = data.targets.copy()
    shifted[data.targets[:, target_index("blocked_3")] == 0, target_index("blocked_3")] = 5.0
    assert measure(shifted, data, rows)["pooled"]["blocked_3"]["mae_when_stopped"] == 0.0


def test_the_shares_of_training_episodes_are_fixed_and_nested() -> None:
    names = [f"rover-city-{i}" for i in range(30)]
    tenth, third, everything = (set(chosen_episodes(names, share)) for share in (0.1, 1 / 3, 1.0))
    assert len(tenth) == 3 and len(third) == 10 and len(everything) == 30
    assert tenth <= third <= everything
    assert chosen_episodes(names, 0.1) == chosen_episodes(list(reversed(names)), 0.1)


def test_a_training_run_stops_inside_its_budget_and_resumes_where_it_left_off(tmp_path: Path) -> None:
    data = synthetic(800, 4)
    rows = np.arange(800)
    ridge = fit_chunked_ridge(data, rows, chunk=200)
    checkpoint = tmp_path / "run.pt"
    run = load_or_fresh("R1", data, rows, ridge, seed=5, checkpoint=checkpoint)
    finished = train_piece(run, data, rows, budget=0.0, checkpoint=checkpoint, max_steps=40, batch=64, every=10)
    assert not finished
    again = load_or_fresh("R1", data, rows, ridge, seed=5, checkpoint=checkpoint)
    assert again.step == run.step
    assert train_piece(again, data, rows, budget=60.0, checkpoint=checkpoint, max_steps=40, batch=64, every=10)
    assert again.step == 40
    latent = load_or_fresh("R2", data, rows, ridge, seed=5, checkpoint=tmp_path / "latent.pt")
    assert train_piece(latent, data, rows, budget=60.0, checkpoint=tmp_path / "latent.pt", max_steps=20, batch=64, every=10)


def test_a_run_stopped_at_the_cap_goes_on_when_the_cap_is_raised_and_one_stopped_by_patience_does_not(tmp_path: Path) -> None:
    data = synthetic(800, 4)
    rows = np.arange(800)
    ridge = fit_chunked_ridge(data, rows, chunk=200)
    checkpoint = tmp_path / "run.pt"
    run = load_or_fresh("R1", data, rows, ridge, seed=5, checkpoint=checkpoint)
    assert train_piece(run, data, rows, budget=60.0, checkpoint=checkpoint, max_steps=20, batch=64, every=10)
    longer = load_or_fresh("R1", data, rows, ridge, seed=5, checkpoint=checkpoint)
    assert longer.done and longer.since < PATIENCE
    assert train_piece(longer, data, rows, budget=60.0, checkpoint=checkpoint, max_steps=40, batch=64, every=10)
    assert longer.step == 40
    patient = load_or_fresh("R1", data, rows, ridge, seed=5, checkpoint=checkpoint)
    patient.since = PATIENCE
    assert train_piece(patient, data, rows, budget=60.0, checkpoint=checkpoint, max_steps=80, batch=64, every=10)
    assert patient.step == 40, "a run that patience ended stays ended"


def test_the_test_rows_split_into_crowded_and_clear_moments_score_each_part_on_its_own_rows() -> None:
    data = synthetic(400, 6)
    rows = np.arange(400)
    nearest = np.where(rows % 3 == 0, 8.0, np.inf)
    nearest[1] = 20.0
    nearest[2] = 20.5
    guess = data.targets.copy()
    guess[:, target_index("stop_3")] = 0.5
    split = by_surroundings({"perfect": [data.targets.copy()], "guess": [guess, data.targets.copy()]}, data, rows, nearest)
    crowded = (rows % 3 == 0) | (rows == 1)
    assert split["crowded"]["rows"] == int(crowded.sum()) and split["clear"]["rows"] == int((~crowded).sum())
    assert split["crowded"]["arms"]["perfect"][0]["stop_3"]["brier"] == 0.0
    assert split["clear"]["arms"]["guess"][0] == measure(guess[~crowded], data, rows[~crowded])["pooled"]
    assert len(split["crowded"]["arms"]["guess"]) == 2


def result(arm: str, seed: int, stop: float, progress: float, close: float, city: str = "alpha") -> dict[str, object]:
    scores = {f"stop_{k}": {"brier": stop, "rank": 0.7, "base_rate": 0.1} for k in HORIZONS}
    scores |= {f"progress_{k}": {"mae": progress} for k in HORIZONS}
    scores |= {f"close_{k}": {"brier": close, "rank": 0.6, "base_rate": 0.01} for k in HORIZONS}
    return {"arm": arm, "share": "all", "seed": seed, "pooled": scores, "by_city": {city: scores}}


def test_the_table_gathers_every_seed_of_an_arm_and_the_verdicts_follow_the_written_criteria() -> None:
    results = [result("R0", 0, 0.15, 1.35, 0.06), {**result("CV", 0, 0.20, 2.0, 0.08), "share": None}]
    results += [result("R1", s, 0.10 + s / 100, 1.0 + s / 10, 0.06) for s in range(3)]
    results += [result("R2", s, 0.10 + s / 100, 0.6 + s / 10, 0.06) for s in range(3)]
    table = readout_table(results, "pooled", 3)
    assert np.allclose(table["blocked_3"]["R1"], [0.10, 0.11, 0.12])
    assert table["progress_3"]["CV"] == [2.0]
    verdict = verdicts(results, "pooled")
    assert verdict["R1_earns"] == {"beats": ["blocked_3", "progress_3"], "worse": [], "earns": True}
    assert verdict["latent_earns"] == {"beats": ["progress_3", "progress_5"], "worse": [], "earns": True}


def test_a_run_starts_at_the_ridge_and_keeps_it_when_training_only_makes_validation_worse(tmp_path: Path) -> None:
    data = synthetic(800, 6)
    rows = np.arange(800)
    ridge = fit_chunked_ridge(data, rows, chunk=200)
    run = load_or_fresh("R1", data, rows, ridge, seed=7, checkpoint=tmp_path / "run.pt")
    start = run_predictions(run, data, rows)
    assert np.allclose(start, ridge_predictions(ridge, data, rows), atol=1e-4, equal_nan=True)
    for group in run.optimizer.param_groups:
        group["lr"] = 50.0
    assert train_piece(run, data, rows, budget=60.0, checkpoint=tmp_path / "run.pt", max_steps=30, batch=64, every=10)
    assert np.allclose(run_predictions(run, data, rows), start, atol=1e-6, equal_nan=True)


SENSED = ("t", "speed", "heading", "stage", "pace", "goal_left", "crossing_change",
          *[f"n{j}_{p}" for j in range(8) for p in ("kind", "f", "s", "vf", "vs")])


def write_episode(folder: Path, city: str, seed: int) -> None:
    rows = np.zeros((40, len(SENSED)))
    rows[:, SENSED.index("t")] = np.arange(40)
    rows[:, SENSED.index("stage")] = 1
    rows[:, SENSED.index("speed")] = 1.5
    rows[:, SENSED.index("pace")] = np.where(np.arange(40) % 3 == 0, 0.5, 1.0)
    episode = {"meta": {"units": "metres", "senseFields": list(SENSED), "sensePrivileged": ["crossing_change"], "city": city, "seed": seed},
               "motion": {"r1": rows.tolist()}}
    with gzip.open(folder / f"rover-{city}-{seed}.json.gz", "wt") as handle:
        json.dump(episode, handle)


def test_the_cache_loads_back_without_holding_a_file_open_per_episode_and_without_future_paces(tmp_path: Path) -> None:
    source, cache = tmp_path / "source", tmp_path / "cache"
    source.mkdir()
    for seed in range(1, 41):
        write_episode(source, "alpha", seed)
    write_episode(source, "boston", 1)
    assert cache_all(source, cache, budget=120.0) == {"made": 41, "unreadable": [], "left": 0}
    soft, hard = resource.getrlimit(resource.RLIMIT_NOFILE)
    resource.setrlimit(resource.RLIMIT_NOFILE, (40, hard))
    try:
        train = load_data(cache, held=False)
    finally:
        resource.setrlimit(resource.RLIMIT_NOFILE, (soft, hard))
    assert set(train.cities.tolist()) == {"alpha"} and len(set(train.episodes.tolist())) == 40
    now = train.frames[:, 3, train.pace_column].astype(np.float64)
    assert np.allclose(train.paces, now[:, None] * np.ones((1, 8)))
    future = load_data(cache, held=True, paces="future")
    assert set(future.cities.tolist()) == {"boston"}
    assert not np.allclose(future.paces, future.paces[:, :1])


def test_the_rows_that_decide_early_stopping_come_from_every_training_city() -> None:
    data = replace(synthetic(4000, 8), seeds=(np.arange(4000) // 2) % 10)
    ordered = np.argsort(data.cities, kind="stable")
    picked = check_rows(data, ordered, size=200)
    assert len(picked) == 200 and set(data.cities[picked].tolist()) == {"alpha", "beta"}
    assert np.all(data.seeds[picked] % 7 == 3)
    assert np.array_equal(picked, check_rows(data, ordered, size=200))


def test_the_linear_arm_trained_on_the_same_loss_as_r1_moves_only_its_linear_path(tmp_path: Path) -> None:
    data = synthetic(800, 9)
    rows = np.arange(800)
    ridge = fit_chunked_ridge(data, rows, chunk=200)
    run = load_or_fresh("R0abs", data, rows, ridge, seed=3, checkpoint=tmp_path / "linear.pt")
    for _ in range(20):
        step_once(run, data, rows, 64)
    x = torch.tensor(run.inputs.apply(data.inputs(rows[:50])), dtype=torch.float32)
    with torch.no_grad():
        assert float(run.model.mlp(x).abs().max()) == 0.0
    assert not np.allclose(run.model.linear.weight.detach().numpy(), ridge.weights.T, atol=1e-4)


def test_the_r1_verdict_also_faces_the_linear_arm_on_the_same_loss_when_it_was_run() -> None:
    results = [result("R0", 0, 0.15, 1.35, 0.06), {**result("CV", 0, 0.20, 2.0, 0.08), "share": None}]
    results += [result("R1", s, 0.10 + s / 100, 1.0 + s / 10, 0.06) for s in range(3)]
    assert verdicts(results, "pooled")["R1_earns"] == {"beats": ["blocked_3", "progress_3"], "worse": [], "earns": True}
    results += [result("R0abs", s, 0.15, 1.05 + s / 100, 0.06) for s in range(3)]
    assert verdicts(results, "pooled")["R1_earns"] == {"beats": ["blocked_3"], "worse": [], "earns": False}
