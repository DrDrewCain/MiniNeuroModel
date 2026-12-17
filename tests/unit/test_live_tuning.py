from __future__ import annotations

import numpy as np
import pytest

from src.world.live_streams import Stream
from src.world.live_tuning import (CITIES, FINAL_CITIES, FIRST_MOMENT, HELD_CITIES, LEFT_OUT, MIN_WAITS, TUNING_WINDOW, against, gap_by_count, kept_streams, last_rise, per_stream, plain_cells,
                                   rate_cells, restricted, scored_of, stream_groups, covers, count_table, pick_early, cells_in)


def test_the_streams_are_twelve_tuning_and_twelve_more_cities_with_seoul_left_out_and_the_final_and_held_cities_kept_apart() -> None:
    assert len(CITIES) == 24 and len(set(CITIES)) == 24
    assert CITIES[:12] == ("amsterdam", "bangkok", "barcelona", "beijing", "berlin", "cairo", "chicago-downtown", "hong-kong", "las-vegas", "los-angeles", "miami",
                           "moscow")
    assert set(LEFT_OUT) == {"seoul"} and "seoul" not in CITIES
    assert not set(CITIES) & set(FINAL_CITIES) and not set(CITIES) & set(HELD_CITIES)
    assert FINAL_CITIES == ("mumbai", "paris", "sao-paulo", "tokyo") and MIN_WAITS == 10 and TUNING_WINDOW == (1800, 3592) and FIRST_MOMENT == 31


def stream_of(truths: np.ndarray, stage: np.ndarray, valid: np.ndarray) -> Stream:
    seconds, machines = valid.shape
    return Stream(frames=np.zeros((seconds, machines, 2), dtype=np.float32), truths=truths, baselines=truths, stage=stage, pace=np.zeros((seconds, machines)),
                  valid=valid)


def test_scored_moments_are_valid_moving_asked_moments_from_second_31() -> None:
    valid = np.ones((40, 2), dtype=bool)
    valid[35:] = False
    stage = np.ones((40, 2), dtype=int)
    stage[33, 0] = 0
    truths = np.zeros((40, 2, 1))
    truths[32, 1, 0] = np.nan
    found = scored_of(stream_of(truths, stage, valid))
    expected = np.zeros((40, 2), dtype=bool)
    expected[31:35] = True
    expected[33, 0] = False
    expected[32, 1] = False
    assert np.array_equal(found, expected)


def test_kept_streams_need_ten_waits_for_the_crossing_and_any_scored_moment_for_blocked() -> None:
    scored = {"a": np.zeros((3600, 1), dtype=bool), "b": np.zeros((3600, 1), dtype=bool), "c": np.zeros((3600, 1), dtype=bool)}
    scored["a"][1800:1840:2] = True
    scored["b"][1800:1818:2] = True
    scored["b"][100:200] = True
    assert kept_streams("opens_5", scored) == ["a"]
    assert kept_streams("stop_8", scored) == ["a", "b"]


def test_rate_cells_take_each_start_s_city_and_rate_and_score_brier_on_scored_moments_in_the_window() -> None:
    truths = {c: np.zeros((3600, 1, 1)) for c in ("a", "b")}
    truths["a"][2000, 0, 0] = 1.0
    scored = {c: np.zeros((3600, 1), dtype=bool) for c in ("a", "b")}
    scored["a"][[2000, 2001, 100]] = True
    scored["b"][[3000, 3595]] = True
    forecasts = np.full((4, 3600, 1, 1), 0.5)
    forecasts[1, 100] = 9.0
    forecasts[3, 3000] = 0.1
    starts = [("a", 1e-3), ("b", 1e-3), ("a", 3e-3), ("b", 3e-3)]
    cells = rate_cells(forecasts, starts, ["b", "a"], truths, scored)
    assert set(cells) == {1e-3, 3e-3}
    assert cells[1e-3].tolist() == pytest.approx([0.25, 0.25])
    assert cells[3e-3].tolist() == pytest.approx([0.01, 0.25])
    plain = plain_cells(["a"], truths, scored)
    assert set(plain) == {0.0} and np.isfinite(plain[0.0]).all()


def test_against_compares_each_learner_at_its_best_rate_and_at_every_shared_rate() -> None:
    rng = np.random.default_rng(1)
    base = rng.uniform(0.1, 0.3, 10)
    candidate = {1e-4: base - 0.05, 3e-4: base + 0.10}
    opponent = {1e-4: base + 0.20, 3e-4: base, 1e-3: base + 0.5}
    found = against(candidate, opponent, 2000, 0)
    assert found["rates"] == [1e-4, 3e-4]
    best = found["best"]
    matched = found["matched"]
    assert isinstance(best, dict) and isinstance(matched, dict)
    assert best["mean"] == pytest.approx(0.05) and best["low"] > 0
    assert set(matched) == {"0.0001", "0.0003"}


def test_per_stream_differences_take_each_learner_at_its_own_best_rate() -> None:
    candidate = {1e-4: np.array([0.1, 0.4]), 3e-4: np.array([0.3, 0.3])}
    opponent = {3e-4: np.array([0.2, 0.2]), 1e-3: np.array([0.5, 0.6])}
    found = per_stream(candidate, opponent, ["x", "y"])
    assert found == pytest.approx({"x": -0.1, "y": 0.2})


def test_stream_groups_split_the_kept_streams_in_order_into_near_equal_parts() -> None:
    kept = [f"c{k}" for k in range(19)]
    found = stream_groups(kept, 4)
    assert [len(g) for g in found] == [5, 5, 5, 4]
    assert [c for g in found for c in g] == kept
    assert stream_groups(kept[:2], 4) == [["c0"], ["c1"]]


def test_restricted_keeps_only_the_rates_every_learner_ran() -> None:
    cells = {1e-4: np.array([0.1]), 3e-4: np.array([0.2]), 3e-3: np.array([0.05])}
    found = restricted(cells, (1e-4, 3e-4, 1e-3))
    assert sorted(found) == [1e-4, 3e-4]
    with pytest.raises(ValueError):
        restricted({3e-3: np.array([0.05])}, (1e-4,))


def test_covers_needs_every_kept_stream_at_every_rate_exactly_once() -> None:
    kept, rates = ["a", "b"], (1e-4, 1e-3)
    whole = [("a", 1e-4), ("b", 1e-4), ("a", 1e-3), ("b", 1e-3)]
    assert covers(whole, kept, rates)
    assert not covers(whole[:3], kept, rates)
    assert not covers(whole + [("a", 1e-4)], kept, rates)


def test_the_count_table_forecasts_the_smoothed_share_seen_so_far_for_its_key_and_learns_a_moment_only_8_seconds_later() -> None:
    seconds = 24
    counts = np.zeros((seconds, 2), dtype=np.int64)
    counts[:, 0], counts[:, 1] = 3, 5
    signal = np.ones((seconds, 2), dtype=bool)
    signal[:, 1] = False
    truths = np.zeros((seconds, 2))
    truths[::2, 0] = 1.0
    pooled = np.ones((seconds, 2), dtype=bool)
    pooled[:, 1] = np.arange(seconds) >= 6
    found = count_table(counts, signal, truths, pooled, weight=1.0)
    assert np.allclose(found[:8, 0], 0.5) and np.allclose(found[6:8, 1], 0.5)
    assert np.isnan(found[:6, 1]).all()
    assert found[8, 0] == 1.0
    assert np.isclose(found[10, 0], (2 + 2 / 3) / (3 + 1)) and np.isclose(found[10, 1], 2 / 3)
    assert np.isclose(found[16, 1], (5 / 12) / (3 + 1))
    changed = truths.copy()
    changed[12:] = 1 - changed[12:]
    again = count_table(counts, signal, changed, pooled, weight=1.0)
    assert np.array_equal(np.nan_to_num(found[:20], nan=-9.0), np.nan_to_num(again[:20], nan=-9.0))
    assert not np.allclose(found[20:, 0], again[20:, 0])


def test_pick_early_takes_the_lowest_mean_and_on_a_tie_the_lower_rate() -> None:
    assert pick_early({3e-4: np.array([0.2, 0.3]), 1e-4: np.array([0.3, 0.3]), 1e-3: np.array([0.1, np.nan])}) == 1e-3
    assert pick_early({(1e-4, 3e-4): np.array([0.2]), (3e-5, 1e-3): np.array([0.2]), (1e-4, 1e-4): np.array([0.25])}) == (3e-5, 1e-3)
    assert pick_early({3e-3: np.array([0.2]), 1e-4: np.array([0.2])}) == 1e-4


def test_cells_in_scores_each_key_per_stream_inside_the_window_only() -> None:
    truths = {"a": np.zeros((10, 1, 1)), "b": np.ones((10, 1, 1))}
    scored = {"a": np.ones((10, 1), dtype=bool), "b": np.ones((10, 1), dtype=bool)}
    forecasts = np.zeros((2, 10, 1, 1))
    forecasts[0, :5], forecasts[0, 5:] = 0.5, 1.0
    forecasts[1, :5], forecasts[1, 5:] = 0.5, 0.0
    starts = [("a", (1e-4, 3e-4)), ("b", (1e-4, 3e-4))]
    early = cells_in(forecasts, starts, ["a", "b"], truths, scored, (0, 5))
    late = cells_in(forecasts, starts, ["a", "b"], truths, scored, (5, 10))
    assert np.allclose(early[(1e-4, 3e-4)], [0.25, 0.25]) and np.allclose(late[(1e-4, 3e-4)], [1.0, 1.0])


def test_the_gap_by_count_splits_each_stream_s_brier_difference_into_parts_that_add_up_to_it() -> None:
    truths = {"a": np.array([[1.0, 0.0], [0.0, 1.0], [1.0, 0.0]]), "b": np.array([[0.0, 0.0], [1.0, 1.0], [0.0, 1.0]])}
    scored = {"a": np.array([[True, True], [True, False], [True, True]]), "b": np.ones((3, 2), dtype=bool)}
    signal = {"a": np.array([[True, False], [True, True], [False, True]]), "b": np.ones((3, 2), dtype=bool)}
    closed = {"a": np.array([[17, 0], [18, 18], [3, 17]]), "b": np.array([[0, 17], [18, 18], [17, 0]])}
    mine = np.array([[[0.2, 0.5], [0.4, 0.9], [0.6, 0.1]], [[0.3, 0.7], [0.5, 0.2], [0.8, 0.6]]])
    table = np.array([[[0.9, 0.1], [0.1, 0.8], [0.7, 0.3]], [[0.1, 0.2], [0.9, 0.9], [0.2, 0.4]]])
    parts = gap_by_count(mine, table, ["a", "b"], truths, scored, signal, closed, (0, 3))
    per = [float(np.mean(((mine[k] - truths[c]) ** 2 - (table[k] - truths[c]) ** 2)[scored[c]])) for k, c in enumerate(["a", "b"])]
    assert np.isclose(sum(parts.values()), np.mean(per))
    a_17 = (((0.2 - 1.0) ** 2 - (0.9 - 1.0) ** 2) + ((0.1 - 0.0) ** 2 - (0.3 - 0.0) ** 2)) / 5
    b_17 = (((0.7 - 0.0) ** 2 - (0.2 - 0.0) ** 2) + ((0.8 - 0.0) ** 2 - (0.2 - 0.0) ** 2)) / 6
    assert np.isclose(parts["17"], (a_17 + b_17) / 2)
    assert set(parts) == {"unsignalised", "0", "17", "18"}


def test_last_rise_is_the_second_at_which_the_largest_value_seen_on_any_machine_last_grew() -> None:
    closed = np.array([[0, 1], [2, 0], [0, 2], [3, 1], [1, 0], [0, 3]])
    assert last_rise(closed) == 3
    assert last_rise(np.zeros((4, 2), dtype=int)) == 0
