from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pytest

from scripts.minimac_heads import Features, delivery_order, paired_differences, raw_full, scale_of, six_scores, verdict_for


def test_brier_clips_probabilities_and_progress_is_scored_by_mean_absolute_error() -> None:
    truth = np.array([[1.0, 0.0, 2.0, 4.0, 0.0, 1.0], [0.0, 0.0, 1.0, 1.0, 1.0, 1.0]])
    predicted = np.array([[1.4, 0.5, 2.5, 4.0, -0.2, 0.0], [0.5, 0.0, 0.0, 3.0, 1.0, 1.0]])
    assert six_scores(predicted, truth) == pytest.approx([0.125, 0.125, 0.75, 1.0, 0.0, 0.5])


def test_the_full_raw_row_is_four_frames_and_the_pace_now_eight_times() -> None:
    windows = np.arange(2 * 4 * 96, dtype=np.float64).reshape(2, 4, 96)
    found = raw_full(windows, pace_column=5)
    assert found.shape == (2, 392)
    assert np.array_equal(found[:, :384], windows.reshape(2, -1))
    assert np.all(found[:, 384:] == windows[:, 3, 5:6])


def test_deliveries_are_ranked_by_the_second_they_were_completed() -> None:
    seeds = np.array([1, 1, 1, 1, 2, 2])
    machines = np.array([0, 0, 1, 1, 0, 0])
    trips = np.array([0, 0, 0, 0, 0, 0])
    delivered = np.array([90.0, 90.0, 40.0, 40.0, 10.0, 10.0])
    groups, ranks = delivery_order(seeds, machines, trips, delivered, np.arange(6))
    assert groups[0] == groups[1] and groups[2] == groups[3] and len(set(groups.tolist())) == 3
    assert ranks.tolist() == [1, 1, 0, 0, 2, 2]


def test_features_return_values_in_the_order_asked_and_refuse_rows_they_lack() -> None:
    features = Features(rows=np.array([3, 7, 9]), values={"a": np.array([[30.0], [70.0], [90.0]])})
    assert features.at("a", np.array([9, 3])).ravel().tolist() == [90.0, 30.0]
    with pytest.raises(ValueError):
        features.at("a", np.array([4]))


def test_scaling_leaves_a_column_without_spread_at_one() -> None:
    mean, scale = scale_of(np.array([[1.0, 5.0], [3.0, 5.0]]))
    assert mean.tolist() == [2.0, 5.0] and scale.tolist() == [1.0, 1.0]


def test_differences_are_opponent_minus_candidate_so_a_better_candidate_is_positive() -> None:
    scores = {"a": {"short": [[s, 300, name, [err] * 6] for s in range(1, 21) for name, err in (("minimac_short", 0.1 + 0.001 * s), ("raw_short", 0.2 + 0.001 * s))]}}
    found = paired_differences(scores, "short", "minimac_short", "raw_short", 300, 0)
    assert np.allclose(found["a"], 0.1)
    verdict = verdict_for(scores, "short", "minimac_short", "raw_short", 300, level=0.95, draws=200)
    assert verdict["earns"] and verdict["worse"] == []
    reverse = verdict_for(scores, "short", "raw_short", "minimac_short", 300, level=0.95, draws=200)
    assert not reverse["earns"] and reverse["worse"] == ["stop_3", "stop_5", "progress_3", "progress_5", "close_3", "close_5"]


def test_delivery_errors_come_from_the_whole_file_or_from_one_file_per_count(tmp_path: Path) -> None:
    from scripts.minimac_heads import delivery_errors

    whole = [[1, 5, {"a": [1.0]}], [1, 10, {"a": [2.0]}]]
    (tmp_path / "heads-deliveries-x.json").write_text(json.dumps({"errors": whole}))
    assert delivery_errors(tmp_path, "x") == whole
    for count, found in ((5, whole[:1]), (10, whole[1:])):
        (tmp_path / f"heads-deliveries-y-d{count}.json").write_text(json.dumps({"errors": found}))
    assert delivery_errors(tmp_path, "y") == whole
    assert delivery_errors(tmp_path, "z") is None
