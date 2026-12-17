from __future__ import annotations

import numpy as np

from src.world.readouts import (HORIZONS, TARGETS, anchor_rows, baseline_columns, brier, episode_block, judge, nearest_at_anchor, nearest_body, rank_score,
                                readout_targets, target_index)

FIELDS = ("t", "speed", "heading", "stage", "pace", "goal_left", "crossing_change",
          *[f"n{j}_{p}" for j in range(8) for p in ("kind", "f", "s", "vf", "vs")])


def column(name: str) -> int:
    return FIELDS.index(name)


def rows_for(seconds: int) -> np.ndarray:
    rows = np.zeros((seconds, len(FIELDS)))
    rows[:, column("t")] = np.arange(seconds)
    rows[:, column("stage")] = 1
    rows[:, column("pace")] = 1.0
    rows[:, column("speed")] = 2.0
    return rows


def test_blocked_counts_seconds_standing_against_its_will_and_stop_says_whether_any_came() -> None:
    rows = rows_for(20)
    rows[[5, 6], column("speed")] = 0.1
    rows[7, column("speed")] = 0.0
    rows[7, column("pace")] = 0.0
    out = readout_targets(rows, FIELDS)
    assert out[4, target_index("blocked_1")] == 1
    assert out[4, target_index("blocked_3")] == 2, "the third second stands still by choice, its pace is zero"
    assert out[4, target_index("stop_1")] == 1 and out[2, target_index("stop_2")] == 0 and out[2, target_index("stop_3")] == 1
    assert np.isnan(out[15, target_index("blocked_8")]), "a horizon that runs past the end is not measured"


def test_progress_is_the_distance_covered_from_the_measured_speeds() -> None:
    rows = rows_for(20)
    rows[10:, column("speed")] = 4.0
    out = readout_targets(rows, FIELDS)
    assert np.isclose(out[0, target_index("progress_2")], 4.0)
    assert np.isclose(out[9, target_index("progress_1")], 3.0)
    assert np.isclose(out[9, target_index("progress_3")], 3.0 + 4.0 + 4.0)


def test_close_says_whether_any_body_comes_within_one_metre_and_never_counts_an_empty_slot() -> None:
    rows = rows_for(20)
    rows[6, [column("n2_kind"), column("n2_f"), column("n2_s")]] = [1, 0.6, 0.5]
    rows[3, [column("n0_kind"), column("n0_f"), column("n0_s")]] = [0, 0.1, 0.0]
    out = readout_targets(rows, FIELDS)
    assert out[5, target_index("close_1")] == 1
    assert out[4, target_index("close_1")] == 0 and out[4, target_index("close_2")] == 1
    assert out[2, target_index("close_1")] == 0, "a slot of kind zero holds nobody"


def test_arrive_counts_seconds_to_the_goal_and_leaves_out_legs_that_never_finish() -> None:
    rows = rows_for(30)
    rows[12:16, column("stage")] = 2
    rows[16:, column("stage")] = 3
    out = readout_targets(rows, FIELDS)
    assert out[2, target_index("arrive")] == 10
    assert np.isnan(out[20, target_index("arrive")]), "the drop is never reached before the episode ends"
    rows[16:20, column("stage")] = 8
    rows[20:, column("stage")] = 4
    stuck = readout_targets(rows, FIELDS)
    assert np.isnan(stuck[17, target_index("arrive")]), "a rover that is stuck is not on its way"
    rows[14:16, column("stage")] = 3
    resumed = readout_targets(rows, FIELDS)
    assert resumed[14, target_index("arrive")] == 6, "a leg held up on the way still ends at its goal"


def test_anchors_take_moving_seconds_with_room_for_the_context_and_the_horizon() -> None:
    rows = rows_for(40)
    rows[20:24, column("stage")] = 2
    picked = anchor_rows(rows, FIELDS, every=5)
    assert list(picked) == [5, 10, 15, 25, 30]


def test_the_baselines_carry_the_stop_rate_forward_and_move_every_body_and_the_rover_on_their_velocities() -> None:
    rows = rows_for(20)
    rows[[8, 9], column("speed")] = 0.0
    rows[10, [column("n0_kind"), column("n0_f"), column("n0_s"), column("n0_vf")]] = [2, 7.0, 0.5, -1.0]
    base = baseline_columns(rows, FIELDS)
    rate = base[10, 0]
    assert np.isclose(rate, 0.5)
    assert base[10, 1 + HORIZONS.index(2)] == 0, "a car 7 m ahead closing at 3 m/s is still 1 m away after 2 s"
    assert base[10, 1 + HORIZONS.index(3)] == 1, "after 3 s it has come within 1 m"


def test_an_episode_block_keeps_windows_from_three_seconds_back_to_eight_ahead_with_the_planned_paces_and_targets() -> None:
    rows = rows_for(40)
    rows[:, column("pace")] = np.linspace(0.1, 1.0, 40)
    block = episode_block(rows, FIELDS, ("crossing_change",), every=10)
    assert list(block.anchors) == [10, 20, 30]
    assert block.frames.shape[:2] == (3, 12) and block.frames.dtype == np.float16
    assert np.allclose(block.paces[0], rows[11:19, column("pace")], atol=1e-6)
    assert block.targets.shape == (3, len(TARGETS))
    assert block.baselines.shape[0] == 3


def test_the_nearest_body_read_back_from_a_cached_anchor_frame_matches_the_raw_rows() -> None:
    rows = rows_for(40)
    rows[10, [column("n0_kind"), column("n0_f"), column("n0_s")]] = [3, 12.0, 9.0]
    rows[10, [column("n3_kind"), column("n3_f"), column("n3_s")]] = [2, 6.0, 8.0]
    rows[20, [column("n1_kind"), column("n1_f"), column("n1_s")]] = [0, 1.0, 1.0]
    rows[30, [column("n7_kind"), column("n7_f"), column("n7_s")]] = [1, -19.0, 3.0]
    block = episode_block(rows, FIELDS, ("crossing_change",), every=10)
    found = nearest_at_anchor(block.frames, FIELDS, ("crossing_change",))
    assert np.isclose(found[0], 10.0)
    assert np.isinf(found[1]), "a slot of kind zero holds nobody"
    assert np.isclose(found[2], np.hypot(19.0, 3.0), atol=0.02)
    assert np.allclose(found, nearest_body(rows, FIELDS)[block.anchors], atol=0.02)


def test_brier_and_rank_score_on_known_cases() -> None:
    truth = np.array([0.0, 0.0, 1.0, 1.0])
    assert np.isclose(brier(np.array([0.0, 0.0, 1.0, 1.0]), truth), 0.0)
    assert np.isclose(brier(np.array([0.5, 0.5, 0.5, 0.5]), truth), 0.25)
    assert np.isclose(rank_score(np.array([0.1, 0.2, 0.8, 0.9]), truth), 1.0)
    assert np.isclose(rank_score(np.array([0.5, 0.5, 0.5, 0.5]), truth), 0.5)


def scores(r1: tuple[float, float, float], r0: float, cv: float) -> dict[str, list[float]]:
    return {"R1": list(r1), "R0": [r0], "CV": [cv]}


def test_a_learned_arm_beats_another_only_by_more_than_the_spread_across_its_seeds() -> None:
    table = {"stop_3": scores((0.10, 0.11, 0.12), 0.15, 0.20), "progress_3": scores((1.0, 1.1, 1.2), 1.35, 2.0), "close_3": scores((0.05, 0.06, 0.07), 0.06, 0.08)}
    verdict = judge(table, "R1", ("R0", "CV"))
    assert verdict["beats"] == ["stop_3", "progress_3"]
    assert verdict["worse"] == []
    assert verdict["earns"] is True
    table["close_3"] = scores((0.10, 0.10, 0.11), 0.06, 0.08)
    assert judge(table, "R1", ("R0", "CV"))["earns"] is False
