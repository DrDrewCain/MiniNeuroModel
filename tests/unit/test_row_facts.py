from __future__ import annotations

import numpy as np

from src.world.row_facts import layout_of, long_raw, long_text_fitted, short_facts, short_raw
from src.world.row_text import moment_text

FIELDS = ("t", "speed", "accel", "heading", "turn", "charge", "load", "stage", "pace", "goal_f", "goal_s", "goal_left", "ahead2_f", "ahead2_s", "ahead5_f", "ahead5_s",
          "ahead10_f", "ahead10_s", "ahead20_f", "ahead20_s", "crossing_m", "crossing_signal", "crossing_open", "crossing_change",
          *(f"free_{k}" for k in range(8)), "people_near", "cars_near", "machines_near",
          *(name for j in range(8) for name in (f"n{j}_kind", f"n{j}_f", f"n{j}_s", f"n{j}_vf", f"n{j}_vs")))
LAYOUT = layout_of(FIELDS, ("crossing_change",))


def frame(**values: float) -> np.ndarray:
    out = np.zeros(LAYOUT.width)
    for name, value in values.items():
        out[LAYOUT.names.index(name)] = value
    return out


def with_stage_and_bodies(row: np.ndarray, stage: int, kinds: list[int]) -> np.ndarray:
    row[LAYOUT.plain + stage] = 1.0
    for j, kind in enumerate(kinds):
        row[LAYOUT.plain + 9 + 3 * j + kind - 1] = 1.0
    return row


def crowded() -> np.ndarray:
    row = frame(speed=1.26, pace=1.0, crossing_m=12.4, free_0=10.0, people_near=1.0, cars_near=1.0, n0_f=4.24, n0_s=-1.06, n0_vf=0.31, n1_f=-15.0, n1_s=3.0,
                n1_vf=8.04)
    return with_stage_and_bodies(row, 3, [1, 2])


def test_the_layout_holds_the_plain_fields_then_the_stage_then_eight_kinds() -> None:
    assert len(LAYOUT.names) == 63 and LAYOUT.plain == 63 and LAYOUT.width == 96
    assert LAYOUT.names[0] == "speed" and LAYOUT.names[5] == "pace" and "crossing_change" not in LAYOUT.names


def test_the_short_facts_read_the_stage_and_the_nearest_body_from_their_one_hot_columns() -> None:
    found = short_facts(crowded(), LAYOUT)
    assert found["stage"] == 3.0 and found["n0_kind"] == 1.0 and found["n0_f"] == 4.24
    assert moment_text(found).startswith("Rover to drop. Speed 1.3, pace 1. Crossing 12 m, closed.")


def test_the_short_raw_facts_are_twenty_one_numbers_in_a_fixed_order() -> None:
    raw = short_raw(crowded(), LAYOUT)
    assert raw.shape == (21,)
    assert raw[:9].tolist() == [0, 0, 0, 1, 0, 0, 0, 0, 0]
    assert raw[9:16].tolist() == [1.26, 1.0, 12.4, 0.0, 10.0, 1.0, 1.0]
    assert raw[16:19].tolist() == [1, 0, 0]
    assert raw[19:].tolist() == [4.24, -1.06]


def test_a_long_text_over_the_limit_drops_its_farthest_bodies_and_its_raw_twin_drops_the_same() -> None:
    window = np.stack([frame(speed=1.0, pace=1.0), frame(speed=1.1, pace=1.0), frame(speed=1.2, pace=0.5), crowded()])
    words = len(long_text_fitted(window, LAYOUT, lambda text: len(text.split()), limit=10_000)[0].split())
    text, kept = long_text_fitted(window, LAYOUT, lambda text: len(text.split()), limit=words - 1)
    assert kept == 1 and "Person 4.2" in text and "Car" not in text
    raw = long_raw(window, LAYOUT, kept)
    assert raw.shape == (102,)
    second = [LAYOUT.names.index(name) for name in ("n1_f", "n1_s", "n1_vf", "n1_vs")]
    assert np.all(raw[second] == 0.0) and np.all(raw[LAYOUT.plain + 9 + 3: LAYOUT.plain + 9 + 6] == 0.0)
    assert raw[LAYOUT.names.index("n0_f")] == 4.24 and raw[LAYOUT.plain + 9] == 1.0
    assert raw[96:].tolist() == [1.0, 1.0, 1.1, 1.0, 1.2, 0.5]
    assert long_raw(window, LAYOUT, 2)[second].tolist() == [-15.0, 3.0, 8.04, 0.0]
