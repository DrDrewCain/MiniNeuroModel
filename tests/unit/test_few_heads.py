from __future__ import annotations

import numpy as np

from src.world.few_heads import (PENALTY_GRID, Interval, delivery_folds, fit_head, machine_folds, main_verdict, stratified_interval, two_way_interval)


def test_folds_leave_one_machine_out_when_two_machines_have_labels_and_use_time_blocks_otherwise() -> None:
    assert machine_folds(np.array([2, 0, 2, 1, 0])).tolist() == [2, 0, 2, 1, 0]
    assert machine_folds(np.array([3] * 8)).tolist() == [0, 0, 1, 1, 2, 2, 3, 3]


def test_delivery_folds_leave_out_a_fifth_of_the_deliveries_in_the_order_they_were_completed() -> None:
    keys = np.array([7, 7, 2, 9, 9, 9, 4, 1, 1, 5])
    order = np.array([3, 3, 1, 4, 4, 4, 2, 0, 0, 5])
    folds = delivery_folds(keys, order)
    assert len(set(folds.tolist())) == 5
    assert folds[0] == folds[1] and len(set(folds[3:6].tolist())) == 1


def test_the_head_matches_closed_form_ridge_with_an_unpenalised_intercept_at_the_chosen_penalty() -> None:
    rng = np.random.default_rng(1)
    x = rng.normal(size=(60, 4))
    y = (x @ np.array([1.0, -2.0, 0.5, 0.0]) + 3.0 + 0.1 * rng.normal(size=60))[:, None]
    head = fit_head(x, y, machine_folds(np.arange(60) % 3))
    penalty = PENALTY_GRID[head.chosen[0]]
    xc, yc = x - x.mean(0), y - y.mean(0)
    weights = np.linalg.solve(xc.T @ xc + penalty * np.eye(4), xc.T @ yc)
    assert np.allclose(head.predict(x), (x - x.mean(0)) @ weights + y.mean(0), atol=1e-8)
    assert penalty <= 1.0


def test_pure_noise_picks_a_large_penalty_and_a_constant_target_is_predicted_as_its_mean() -> None:
    rng = np.random.default_rng(2)
    x = rng.normal(size=(40, 30))
    y = np.stack([rng.normal(size=40), np.zeros(40)], axis=1)
    head = fit_head(x, y, machine_folds(np.arange(40) % 4))
    assert PENALTY_GRID[head.chosen[0]] >= 10.0
    assert np.all(head.predict(rng.normal(size=(5, 30)))[:, 1] == 0.0)


def test_rows_without_a_label_are_left_out_of_that_target_only() -> None:
    rng = np.random.default_rng(3)
    x = rng.normal(size=(50, 3))
    y = np.stack([x[:, 0], np.where(np.arange(50) < 25, x[:, 1], np.nan)], axis=1)
    head = fit_head(x, y, machine_folds(np.arange(50) % 2))
    found = head.predict(x)
    assert np.all(np.isfinite(found))
    assert np.corrcoef(found[:, 1], x[:, 1])[0, 1] > 0.99


def test_the_pooled_interval_averages_the_city_means_and_collapses_when_every_start_agrees() -> None:
    found = stratified_interval({"a": np.full(20, 0.5), "b": np.full(20, 1.5)}, draws=200, seed=0)
    assert found.mean == 1.0 and found.low == 1.0 and found.high == 1.0
    noisy = stratified_interval({"a": np.random.default_rng(4).normal(size=20), "b": np.random.default_rng(5).normal(size=20)}, draws=2000, seed=0)
    assert noisy.low < noisy.mean < noisy.high


def test_the_two_way_interval_resamples_starts_and_deliveries_together() -> None:
    same = two_way_interval({"a": np.full((20, 7), 2.0)}, draws=100, seed=0)
    assert same.mean == same.low == same.high == 2.0
    rng = np.random.default_rng(6)
    spread = two_way_interval({"a": rng.normal(size=(20, 7)) + 1.0}, draws=1000, seed=0)
    assert spread.low < 1.0 + 0.5 and spread.high > spread.low


def test_the_main_verdict_needs_a_win_in_the_main_cell_and_no_measure_worse() -> None:
    win, flat, loss = Interval(0.01, 0.001, 0.02), Interval(0.0, -0.01, 0.01), Interval(-0.02, -0.03, -0.01)
    assert main_verdict(win, {"stop_3": win, "close_5": flat})["earns"]
    assert not main_verdict(flat, {"stop_3": flat})["earns"]
    assert not main_verdict(win, {"stop_3": win, "progress_5": loss})["earns"]
    assert main_verdict(win, {"stop_3": win, "progress_5": loss})["worse"] == ["progress_5"]
