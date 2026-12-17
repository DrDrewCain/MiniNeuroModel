from __future__ import annotations

import numpy as np

from src.world.live_stream import delivered_trips, labelled_deliveries, labelled_moments, sequence_moments
from src.world.readouts import anchor_rows

STAGE_FIELDS = ("t", "stage", "speed")


def test_a_delivered_trip_joins_its_pickup_leg_and_its_drop_leg_and_ends_at_the_drop() -> None:
    stage = np.array([0, 0, 1, 1, 8, 1, 2, 2, 3, 3, 8, 3, 4, 4, 0, 7, 7, 0, 1, 1, 2, 3, 3, 0])
    trip, delivered = delivered_trips(stage)
    assert trip.tolist() == [-1, -1, 0, 0, -1, 0, -1, -1, 0, 0, -1, 0, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1]
    assert set(delivered[trip == 0].tolist()) == {12}
    assert np.all(delivered[trip < 0] == -1)


def test_a_drop_leg_that_began_before_the_recording_is_still_a_delivery() -> None:
    trip, delivered = delivered_trips(np.array([3, 3, 4, 0, 1, 2, 3, 4]))
    assert trip.tolist() == [0, 0, -1, -1, 1, -1, 1, -1]
    assert delivered.tolist() == [2, 2, -1, -1, 7, -1, 7, -1]


def test_a_pickup_that_never_reaches_a_drop_belongs_to_no_trip() -> None:
    trip, _ = delivered_trips(np.array([1, 1, 2, 0, 0]))
    assert np.all(trip == -1)


def test_moments_follow_the_cache_anchors_and_carry_their_second_and_trip() -> None:
    stage = np.array([0, 1, 1, 1, 1, 1, 2, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
    t = np.arange(len(stage), dtype=np.float64) + 100.0
    rows = np.stack([t, stage.astype(np.float64), np.ones(len(stage))], axis=1)
    moments = sequence_moments(rows, STAGE_FIELDS, every=5, machine=2)
    anchors = anchor_rows(rows, STAGE_FIELDS, 5)
    assert np.array_equal(moments.second, t[anchors])
    assert np.all(moments.machine == 2)
    assert moments.trip.tolist() == [0] * len(anchors)
    assert np.all(moments.delivered == 122.0)
    assert moments.deliveries == 1


def test_labels_come_in_time_order_from_the_start_episode_with_machines_interleaved() -> None:
    seeds = np.array([1, 1, 1, 1, 2, 2, 2, 3, 3])
    seconds = np.array([10, 5, 5, 0, 0, 5, 10, 0, 5], dtype=np.float64)
    machines = np.array([0, 1, 0, 1, 0, 0, 1, 0, 0])
    assert labelled_moments(seeds, seconds, machines, start=1, count=4, last=3).tolist() == [3, 2, 1, 0]
    assert labelled_moments(seeds, seconds, machines, start=2, count=4, last=3).tolist() == [4, 5, 6, 7]


def test_a_stream_never_reaches_past_its_last_episode() -> None:
    seeds = np.array([1, 1, 2, 2, 3])
    zeros = np.zeros(5)
    found = labelled_moments(seeds, np.array([0, 5, 0, 5, 0], dtype=np.float64), zeros.astype(np.int64), start=2, count=10, last=2)
    assert found.tolist() == [2, 3]


def test_deliveries_are_taken_whole_in_the_order_they_were_completed() -> None:
    seeds = np.array([1, 1, 1, 1, 1, 1, 2, 2])
    machines = np.array([0, 0, 1, 1, 0, 1, 0, 0])
    trips = np.array([0, 0, 0, 0, -1, 1, 0, 0])
    delivered = np.array([300, 300, 200, 200, np.nan, 900, 50, 50], dtype=np.float64)
    assert labelled_deliveries(seeds, machines, trips, delivered, start=1, count=1, last=2).tolist() == [2, 3]
    assert labelled_deliveries(seeds, machines, trips, delivered, start=1, count=2, last=2).tolist() == [0, 1, 2, 3]
    assert labelled_deliveries(seeds, machines, trips, delivered, start=1, count=4, last=2).tolist() == [0, 1, 2, 3, 5, 6, 7]
    assert labelled_deliveries(seeds, machines, trips, delivered, start=2, count=5, last=2).tolist() == [6, 7]


def test_evaluation_rows_are_every_kth_moment_of_the_last_episodes_in_stream_order() -> None:
    from src.world.live_stream import evaluation_rows

    seeds = np.repeat(np.array([25, 26, 27]), 6)
    seconds = np.tile(np.array([0, 0, 5, 5, 10, 10], dtype=np.float64), 3)
    machines = np.tile(np.array([0, 1, 0, 1, 0, 1]), 3)
    found = evaluation_rows(seeds, seconds, machines, first=26, last=27, wanted=4)
    assert found.tolist() == [6, 9, 12, 15]
    assert evaluation_rows(seeds, seconds, machines, first=26, last=27, wanted=100).tolist() == list(range(6, 18))


def test_thinning_keeps_every_kth_moment_of_each_trip_from_its_first() -> None:
    from src.world.live_stream import thinned_trips

    rows = np.arange(10)
    keys = np.array([[1, 0, 0]] * 6 + [[1, 1, 0]] * 4)
    seconds = np.array([25, 0, 5, 10, 15, 20, 0, 5, 10, 15], dtype=np.float64)
    assert thinned_trips(rows, keys, seconds, every=2).tolist() == [1, 3, 5, 6, 8]
