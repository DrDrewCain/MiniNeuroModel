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
