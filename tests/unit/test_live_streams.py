from __future__ import annotations

import numpy as np

from src.world.live_streams import (EVENTS, FIRST, MEASURES, Stream, batch_moments, crossing_opens, episode_closed, episode_events, episode_stream, pool_counts,
                                    progress_stats, running_scale, seconds_closed, switched_stream)
from src.world.motion import frame_inputs
from src.world.readouts import AHEAD, baseline_columns, readout_targets, target_index

SLOT_FIELDS = tuple(f"n{j}_{v}" for j in range(8) for v in ("kind", "f", "s", "vf", "vs"))
FIELDS = ("t", "heading", "stage", "speed", "accel", "turn", "pace", "crossing_m", "crossing_signal", "crossing_open", "crossing_change", "free_0") + SLOT_FIELDS


def machine_rows(rng: np.random.Generator, seconds: int) -> np.ndarray:
    rows = np.zeros((seconds, len(FIELDS)))
    rows[:, FIELDS.index("t")] = np.arange(1, seconds + 1)
    rows[:, FIELDS.index("stage")] = rng.choice([0, 1, 3, 7, 2], size=seconds)
    rows[:, FIELDS.index("speed")] = np.abs(rng.normal(1.0, 0.8, seconds))
    rows[:, FIELDS.index("pace")] = rng.integers(0, 2, seconds)
    rows[:, FIELDS.index("free_0")] = rng.uniform(0, 10, seconds)
    rows[:, FIELDS.index("crossing_m")] = np.where(rng.random(seconds) < 0.3, 99.0, rng.uniform(0, 40, seconds))
    rows[:, FIELDS.index("crossing_signal")] = 1.0
    rows[:, FIELDS.index("crossing_open")] = rng.integers(0, 2, seconds)
    for j in range(8):
        rows[:, FIELDS.index(f"n{j}_kind")] = rng.integers(0, 4, seconds)
        for v in ("f", "s", "vf", "vs"):
            rows[:, FIELDS.index(f"n{j}_{v}")] = rng.normal(0, 3, seconds)
    return rows


def episode(seed: int, seconds: int, machines: int = 4) -> list[np.ndarray]:
    rng = np.random.default_rng(seed)
    return [machine_rows(rng, seconds + 30) for _ in range(machines)]


def test_an_episode_stream_holds_each_second_s_frame_its_six_truths_and_constant_velocity() -> None:
    rows = episode(1, 60)
    stream = episode_stream(rows, FIELDS, ("crossing_change",), 60)
    assert stream.frames.shape == (60, 4, frame_inputs(rows[0], FIELDS, ("crossing_change",)).shape[1])
    for m, table in enumerate(rows):
        cut = table[:60]
        assert np.array_equal(stream.frames[:, m], frame_inputs(cut, FIELDS, ("crossing_change",)).astype(np.float32))
        truths = readout_targets(cut, FIELDS)
        for k, name in enumerate(MEASURES):
            known = stream.valid[:, m]
            assert np.array_equal(stream.truths[known, m, k], truths[known, target_index(name)])
        base = baseline_columns(cut, FIELDS)
        speed = cut[:, FIELDS.index("speed")]
        assert np.array_equal(stream.baselines[:, m], np.stack([base[:, 0], base[:, 0], 3 * speed, 5 * speed, base[:, 3], base[:, 4]], axis=1))
        assert np.array_equal(stream.stage[:, m], cut[:, FIELDS.index("stage")].astype(int))
    expected = (np.arange(60) >= FIRST) & (np.arange(60) + AHEAD <= 59)
    assert np.array_equal(stream.valid, np.repeat(expected[:, None], 4, axis=1))
    assert not np.isnan(stream.truths[stream.valid]).any()


def test_a_switched_stream_takes_the_second_city_from_the_switch_and_drops_moments_that_straddle_it() -> None:
    first = episode_stream(episode(1, 80), FIELDS, ("crossing_change",), 80)
    second = episode_stream(episode(2, 80), FIELDS, ("crossing_change",), 80)
    both = switched_stream(first, second, 40)
    assert np.array_equal(both.frames[:40], first.frames[:40]) and np.array_equal(both.frames[40:], second.frames[40:])
    assert np.array_equal(both.truths[both.valid[:, 0], 0], np.concatenate([first.truths[:40, 0], second.truths[40:, 0]])[both.valid[:, 0]])
    seconds = np.arange(80)
    expected = ((seconds >= FIRST) & (seconds + AHEAD < 40)) | ((seconds >= 40 + FIRST) & (seconds + AHEAD <= 79))
    assert np.array_equal(both.valid[:, 2], expected)


def small_stream(valid: np.ndarray, stage: np.ndarray) -> Stream:
    seconds, machines = valid.shape
    zeros = np.zeros((seconds, machines, 6))
    return Stream(frames=np.zeros((seconds, machines, 3), dtype=np.float32), truths=zeros, baselines=zeros, stage=stage, pace=np.zeros((seconds, machines)),
                  valid=valid)


def test_a_batch_takes_the_newest_moments_first_and_draws_the_rest_only_from_older_ones() -> None:
    valid = np.zeros((40, 4), dtype=bool)
    valid[3:32] = True
    valid[20, 2] = False
    order, older = pool_counts(valid)
    uniforms = np.linspace(0.0, 0.999, 32)
    picked = batch_moments(order, older, valid, 28, uniforms)
    assert picked is not None and picked.shape == (32, 2)
    assert picked[[0, 1, 3]].tolist() == [[20, 0], [20, 1], [20, 3]] and picked[2, 0] < 20
    assert (picked[4:, 0] < 20).all() and (picked[4:, 0] >= 3).all()
    assert valid[picked[:, 0], picked[:, 1]].all()
    assert batch_moments(order, older, valid, 10, uniforms) is None
    first = batch_moments(order, older, valid, 11, uniforms)
    assert first is not None and (first[:, 0] == 3).all()


def test_the_running_scale_is_the_mean_and_spread_of_every_frame_seen_so_far() -> None:
    rng = np.random.default_rng(4)
    frames = rng.normal(size=(10, 4, 3)).astype(np.float32)
    frames[:, :, 2] = 5.0
    total, squares = np.zeros(3), np.zeros(3)
    for t in range(6):
        total, squares = total + frames[t].sum(0), squares + (frames[t].astype(np.float64) ** 2).sum(0)
    mean, spread = running_scale(total, squares, 6 * 4)
    seen = frames[:6].reshape(-1, 3).astype(np.float64)
    assert np.allclose(mean, seen.mean(0)) and np.allclose(spread[:2], seen.std(0)[:2]) and spread[2] == 1.0


def test_progress_is_scaled_by_the_moving_moments_already_in_the_pool() -> None:
    valid = np.zeros((30, 2), dtype=bool)
    valid[3:22] = True
    stage = np.where(np.arange(30)[:, None] % 2 == 0, 1, 0) * np.ones((1, 2), dtype=int)
    truths = np.zeros((30, 2, 6))
    truths[:, :, 2] = np.arange(30)[:, None] + np.array([[0.0, 0.5]])
    truths[:, :, 3] = 2 * truths[:, :, 2]
    stream = Stream(frames=np.zeros((30, 2, 3), dtype=np.float32), truths=truths, baselines=truths, stage=stage, pace=np.zeros((30, 2)), valid=valid)
    mean, spread = progress_stats(stream)
    pool = (np.arange(30)[:, None] <= 20 - AHEAD) & valid & (stage == 1)
    values = truths[pool]
    assert np.allclose(mean[20], values[:, 2:4].mean(0)) and np.allclose(spread[20], values[:, 2:4].std(0))
    assert np.array_equal(mean[5], [0.0, 0.0]) and np.array_equal(spread[5], [1.0, 1.0])


def crossing_rows(distance: list[float], opened: list[int]) -> np.ndarray:
    rows = np.zeros((len(distance), len(FIELDS)))
    rows[:, FIELDS.index("crossing_m")] = distance
    rows[:, FIELDS.index("crossing_open")] = opened
    return rows


def test_a_closed_crossing_ahead_opens_when_it_is_seen_open_or_left_behind_within_five_seconds() -> None:
    seen = crossing_rows([20, 15, 10, 6, 3, 1, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1])
    found = crossing_opens(seen, FIELDS)
    assert found.tolist()[:8] == [0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 1.0, 1.0] and np.isnan(found[8:]).all()
    passed = crossing_rows([12, 8, 4, 1, 0, 0, 0, 0, 99, 99, 99, 99, 99, 99], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
    found = crossing_opens(passed, FIELDS)
    assert found.tolist()[:8] == [0.0, 0.0, 0.0, 1.0, 1.0, 1.0, 1.0, 1.0]
    assert np.isnan(found[8:]).all()


def test_a_crossing_replaced_away_from_the_line_leaves_the_question_unasked_and_far_or_open_crossings_are_not_asked() -> None:
    rerouted = crossing_rows([25, 22, 19, 16, 28, 26, 24, 22, 20, 18, 16, 14], [0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1])
    found = crossing_opens(rerouted, FIELDS)
    assert np.isnan(found[:4]).all()
    unasked = crossing_rows([45, 40, 35, 31, 25, 20, 99, 99, 10, 5, 5, 5, 5, 5, 5], [0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0])
    found = crossing_opens(unasked, FIELDS)
    assert np.isnan(found[[0, 1, 2, 3, 4, 5, 6, 7]]).all() and found[8] == 0.0 and np.isnan(found[-5:]).all()


def test_the_event_truths_are_blocked_within_eight_seconds_and_the_crossing_opening_cut_to_the_episode() -> None:
    rows = episode(3, 60)
    events = episode_events(rows, FIELDS, 60)
    assert EVENTS == ("stop_8", "opens_5") and events.shape == (60, 4, 2)
    for m, table in enumerate(rows):
        cut = table[:60]
        assert np.array_equal(events[:, m, 0], readout_targets(cut, FIELDS)[:, target_index("stop_8")], equal_nan=True)
        assert np.array_equal(events[:, m, 1], crossing_opens(cut, FIELDS), equal_nan=True)


def test_progress_stats_follow_the_columns_asked_for_and_none_when_none_are_asked() -> None:
    valid = np.ones((20, 1), dtype=bool)
    truths = np.arange(40, dtype=float).reshape(20, 1, 2)
    stream = Stream(frames=np.zeros((20, 1, 3), dtype=np.float32), truths=truths, baselines=truths, stage=np.ones((20, 1), dtype=int), pace=np.zeros((20, 1)),
                    valid=valid)
    mean, spread = progress_stats(stream, (1,))
    assert mean.shape == (20, 1) and np.isclose(mean[12, 0], truths[: 12 - AHEAD + 1, 0, 1].mean())
    empty_mean, empty_spread = progress_stats(stream, ())
    assert empty_mean.shape == (20, 0) and empty_spread.shape == (20, 0)


def test_the_seconds_seen_closed_count_one_crossing_s_closed_run_and_restart_when_it_opens_or_changes() -> None:
    rows = crossing_rows([99, 50, 40, 30, 20, 10, 0, 0, 0, 25, 20, 99, 15], [0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1, 0, 0])
    assert seconds_closed(rows, FIELDS).tolist() == [0, 1, 2, 0, 1, 2, 3, 4, 5, 1, 0, 0, 1]
    long = crossing_rows([5.0] * 40, [0] * 40)
    assert seconds_closed(long, FIELDS).tolist() == list(range(1, 33)) + [32] * 8
    assert seconds_closed(long, FIELDS, 10).max() == 10


def test_the_closed_counts_of_an_episode_are_each_machine_s_cut_to_the_episode() -> None:
    rows = episode(6, 50)
    found = episode_closed(rows, FIELDS, 50)
    assert found.shape == (50, 4)
    for m, table in enumerate(rows):
        assert np.array_equal(found[:, m], seconds_closed(table[:50], FIELDS))
