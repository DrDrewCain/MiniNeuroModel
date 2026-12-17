from __future__ import annotations

import numpy as np
import pytest

from src.world.live_scores import best_rate, first_lasting_window, first_low_rank, plain_rate, readback_r2, recovery_minutes, waits_in, window_errors


def test_window_errors_average_each_start_s_scored_moments_with_brier_for_chances_and_absolute_error_for_progress() -> None:
    forecasts = np.zeros((2, 10, 2, 6))
    truths = np.zeros((2, 10, 2, 6))
    truths[0, 4, 0, 0] = 1.0
    forecasts[0, 4, 0, 0] = 1.5
    forecasts[1, 5, 1, 0] = 0.5
    forecasts[:, :, :, 2] = 2.0
    truths[:, :, :, 2] = -1.0
    scored = np.zeros((2, 10, 2), dtype=bool)
    scored[:, 4:6] = True
    scored[0, 5, 1] = False
    found = window_errors(forecasts, truths, scored, 4, 6, 0)
    assert found.tolist() == pytest.approx([0.0, 0.25 / 4])
    assert window_errors(forecasts, truths, scored, 4, 6, 2).tolist() == pytest.approx([3.0, 3.0])
    assert np.isnan(window_errors(forecasts, truths, scored, 0, 4, 0)).all()


def test_the_plain_rate_is_the_mean_of_the_scored_moments_already_in_the_pool() -> None:
    truths = np.zeros((1, 20, 2, 6))
    truths[0, :, 0, 0] = np.arange(20)
    truths[0, :, 1, 0] = 100.0
    scored = np.zeros((1, 20, 2), dtype=bool)
    scored[0, 3:15, 0] = True
    scored[0, 5, 1] = True
    found = plain_rate(truths, scored)
    assert np.isnan(found[0, 10, 0, 0])
    assert found[0, 11, 1, 0] == pytest.approx(3.0)
    assert found[0, 13, 0, 0] == pytest.approx((3 + 4 + 5 + 100) / 4)


def test_the_lasting_window_is_the_first_from_which_the_learner_stays_better() -> None:
    assert first_lasting_window(np.array([5.0, 3.0, 4.0, 2.0, 1.0]), np.array([4.0, 4.0, 3.0, 3.0, 3.0])) == 3
    assert first_lasting_window(np.array([1.0, 1.0]), np.array([2.0, 2.0])) == 0
    assert first_lasting_window(np.array([1.0, 3.0]), np.array([2.0, 2.0])) is None


def test_recovery_counts_minutes_after_the_switch_until_the_last_five_minutes_reach_the_reference() -> None:
    seconds = 3600
    errors = np.full((seconds, 1), 0.3)
    errors[2400:] = 0.0
    scored = np.ones((seconds, 1), dtype=bool)
    assert recovery_minutes(errors, scored, 1800, 0.1) == 14
    assert recovery_minutes(np.full((seconds, 1), 0.3), scored, 1800, 0.1) is None
    early = np.full((seconds, 1), 0.3)
    early[1800:] = 0.0
    early[:1800] = 9.0
    assert recovery_minutes(early, scored, 1800, 0.1) == 1


def test_the_first_low_rank_minute_is_found_per_start() -> None:
    health = [{"minute": 1, "rank": [30.0, 10.0], "spread": [1.0, 1.0]}, {"minute": 2, "rank": [12.0, 20.0], "spread": [1.0, 1.0]}]
    assert first_low_rank(health, 2, 16.0) == [2, 1]
    assert first_low_rank(health, 2, 5.0) == [None, None]


def report_case() -> tuple[dict[str, np.ndarray], np.ndarray, np.ndarray, list[str], list[str], list[int]]:
    rng = np.random.default_rng(0)
    starts, seconds = 16, 3600
    truths = np.zeros((starts, seconds, 2, 6))
    truths[..., 0] = rng.random((starts, seconds, 2)) < 0.3
    scored = np.zeros((starts, seconds, 2), dtype=bool)
    scored[:, 3:3592] = True
    scored[8:, 1792:1803] = False
    good = np.where(truths > 0, 0.9, 0.1)
    good[8:] = np.where(truths[8:] > 0, 0.95, 0.05)
    flat = np.full_like(truths, 0.3)
    bad = np.where(truths > 0, 0.1, 0.9)
    bad[8:] = np.where(truths[8:] > 0, 0.15, 0.85)
    forecasts = {"cold": good, "constant_velocity": flat, "untrained_frozen": flat, "raw": bad, "cold_i": flat, "plain_rate": flat}
    cities = ["a", "a", "b", "b", "c", "c", "d", "d"]
    pairs = ["a-b", "a-b", "b-c", "b-c", "c-d", "c-d", "d-a", "d-a"]
    partner = [2, 3, 4, 5, 6, 7, 0, 1]
    return forecasts, truths, scored, cities, pairs, partner


def test_the_stage_one_report_names_each_question_s_winner_and_draws_the_curve() -> None:
    from src.world.live_scores import stage_one_report

    forecasts, truths, scored, cities, pairs, partner = report_case()
    found = stage_one_report(forecasts, truths, scored, cities, pairs, partner, draws=500, seed=1)
    questions = found["questions"]
    assert isinstance(questions, dict)
    assert questions["q1_vs_constant_velocity"]["earns"] is True and questions["q1_vs_untrained_frozen"]["earns"] is True
    assert questions["q4_vs_raw"]["earns"] is True and questions["q4_vs_raw"]["mean"] == pytest.approx(0.81 - 0.01, abs=1e-9)
    curve = found["curve"]
    assert isinstance(curve, dict) and len(curve["cold"]) == 12 and curve["cold"][0] == pytest.approx(0.01)
    assert found["lasting_window_vs_constant_velocity"] == 0
    switched = found["switched"]
    assert isinstance(switched, dict)
    recovery = switched["recovery"]
    assert recovery["cold"]["median"] == 1 and recovery["cold"]["not_back"] == 0.0
    assert recovery["raw"]["not_back"] == 0.0 and recovery["raw"]["median"] == 1


def test_waits_are_runs_of_consecutive_scored_seconds_of_one_machine_inside_the_window() -> None:
    scored = np.zeros((2, 20, 2), dtype=bool)
    scored[0, 3:6, 0] = True
    scored[0, 8:9, 0] = True
    scored[0, 4:12, 1] = True
    scored[1, 14:18, 1] = True
    assert waits_in(scored, (5, 15)).tolist() == [3, 1]
    assert waits_in(scored, (0, 20)).tolist() == [3, 1]
    assert waits_in(scored, (9, 12)).tolist() == [1, 0]


def test_the_best_rate_has_the_lowest_mean_over_the_streams_kept_and_ignores_streams_left_out() -> None:
    cells = {3e-4: np.array([0.30, 0.10, 9.0]), 1e-3: np.array([0.20, 0.15, 0.0]), 3e-3: np.array([0.25, 0.25, np.nan])}
    keep = np.array([True, True, False])
    assert best_rate(cells, keep) == 1e-3
    assert best_rate(cells, np.array([True, True, True])) == 1e-3
    assert best_rate({1e-3: np.array([0.2, np.nan]), 3e-3: np.array([0.1, 0.5])}, np.array([True, False])) == 3e-3


def test_the_read_back_is_a_ridge_fit_scored_by_r2_on_held_moments_for_each_target() -> None:
    rng = np.random.default_rng(3)
    x = rng.normal(size=(400, 5))
    y = np.stack([x @ np.array([1.0, -2.0, 0.5, 0.0, 3.0]) + 4.0, rng.normal(size=400), np.full(400, 2.0)], axis=1)
    found = readback_r2(x[:300], y[:300], x[300:], y[300:], 1e-6)
    assert found[0] > 0.999 and found[1] < 0.05 and np.isnan(found[2])
