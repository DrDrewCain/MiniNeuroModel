from __future__ import annotations

import numpy as np
import pytest

from src.world.live_scores import first_lasting_window, first_low_rank, plain_rate, recovery_minutes, window_errors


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
