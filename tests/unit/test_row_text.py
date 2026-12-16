from __future__ import annotations

from src.world.row_text import FACTS, moment_text


def facts(**changes: float) -> dict[str, float]:
    base = {"stage": 3.0, "speed": 1.26, "pace": 1.0, "crossing_m": 12.4, "crossing_open": 0.0, "free_0": 10.0, "people_near": 3.0, "cars_near": 1.0,
            "n0_kind": 1.0, "n0_f": 4.24, "n0_s": -1.06}
    return base | changes


def test_the_text_names_the_facts_in_a_fixed_order_with_their_rounding() -> None:
    assert moment_text(facts()) == "Rover to drop. Speed 1.3, pace 1. Crossing 12 m, closed. Free 10 m ahead. People 3, cars 1. Nearest person 4.2 ahead, side -1.1."


def test_a_missing_crossing_and_an_empty_street_are_said_plainly() -> None:
    text = moment_text(facts(crossing_m=99.0, people_near=0.0, cars_near=0.0, n0_kind=0.0))
    assert text == "Rover to drop. Speed 1.3, pace 1. No crossing. Free 10 m ahead. People 0, cars 0. Nobody near."


def test_the_facts_are_named_before_any_result() -> None:
    assert FACTS == ("stage", "speed", "pace", "crossing_m", "crossing_open", "free_0", "people_near", "cars_near", "n0_kind", "n0_f", "n0_s")


def test_the_long_text_holds_the_whole_frame_and_the_earlier_seconds() -> None:
    from src.world.row_text import Body, frame_text

    now = {"speed": 1.26, "accel": 0.04, "turn": -0.12, "charge": 83.6, "load": 1.0, "pace": 1.0, "goal_f": 12.4, "goal_s": -3.2, "goal_left": 40.2,
           "ahead2_f": 2.0, "ahead2_s": 0.1, "ahead5_f": 5.0, "ahead5_s": 0.2, "ahead10_f": 9.8, "ahead10_s": -1.1, "ahead20_f": 19.2, "ahead20_s": -3.4,
           "crossing_m": 12.4, "crossing_signal": 1.0, "crossing_open": 0.0, "people_near": 1.0, "cars_near": 1.0, "machines_near": 0.0,
           **{f"free_{k}": 10.0 if k != 3 else 4.5 for k in range(8)}}
    bodies = [Body(kind=1, f=4.24, s=-1.06, vf=0.31, vs=0.0), Body(kind=2, f=-15.0, s=3.0, vf=8.04, vs=-0.2)]
    text = frame_text(stage=3, now=now, earlier=[(1.04, 1.0), (1.1, 1.0), (1.2, 1.0)], bodies=bodies)
    assert text == ("Rover to drop. Speed 1.3, accel 0, turn -0.1, pace 1. Before: 1 at 1, 1.1 at 1, 1.2 at 1. Charge 84, load 1. "
                    "Goal 12 ahead, -3 side, 40 left. Path 2 0, 5 0, 10 -1, 19 -3. Crossing 12 m, signal, closed. Free 10 10 10 4 10 10 10 10. "
                    "People 1, cars 1, machines 0. Person 4.2 ahead, side -1.1, moving 0.3 0. Car -15 ahead, side 3, moving 8 -0.2.")


def test_the_long_text_says_when_there_is_no_crossing_and_nobody_near() -> None:
    from src.world.row_text import frame_text

    now = {name: 0.0 for name in ("speed", "accel", "turn", "charge", "load", "pace", "goal_f", "goal_s", "goal_left", "ahead2_f", "ahead2_s", "ahead5_f",
                                  "ahead5_s", "ahead10_f", "ahead10_s", "ahead20_f", "ahead20_s", "crossing_signal", "crossing_open", "people_near",
                                  "cars_near", "machines_near", *(f"free_{k}" for k in range(8)))} | {"crossing_m": 99.0}
    text = frame_text(stage=0, now=now, earlier=[(0.0, 0.0)] * 3, bodies=[])
    assert "No crossing." in text and text.endswith("Nobody near.")
