from __future__ import annotations

import numpy as np

import torch

from scripts.collapse_experiment import Prepared, constant_velocity, fresh_run, horizon, verdict
from src.world.heads import fit_scaler
from src.world.motion import ACTION_FIELDS, Windows

FIELDS = ("t", "speed", "accel", "turn", "stage", "pace", *[f"ahead{m}_{a}" for m in (2, 5, 10, 20) for a in ("f", "s")],
          "crossing_m", "crossing_open", "crossing_change", "free_0", "people_near", "cars_near",
          *[f"n{j}_{p}" for j in range(8) for p in ("kind", "f", "s", "vf", "vs")])


def prepared(rows: np.ndarray, chosen: tuple[str, ...] = ACTION_FIELDS, top_speed: float = 1.0) -> Prepared:
    moves = rows[:, [FIELDS.index(name) for name in chosen]]
    w = Windows(frames=rows, moves=moves, raw=rows, anchors=np.array([0]), places=["grid"], seeds=np.array([1]), context=1, ahead=3)
    return Prepared(w=w, train=np.array([0]), test=np.array([0]), inputs=fit_scaler(rows), actions=fit_scaler(moves), facts=[], privileged=FIELDS.index("crossing_change"),
                    fields=FIELDS, action_names=chosen, top_speed=top_speed)


def test_the_constant_velocity_baseline_moves_each_neighbour_on_its_velocity_and_the_rover_along_its_route() -> None:
    rows = np.zeros((4, len(FIELDS)))
    for m in (2, 5, 10, 20):
        rows[0, FIELDS.index(f"ahead{m}_f")] = m
    rows[0, [FIELDS.index(n) for n in ("n0_kind", "n0_f", "n0_vf", "n1_kind", "n1_f", "n1_s", "n1_vs")]] = [1, 10, -1, 2, 15, 0, 3]
    rows[0, [FIELDS.index(n) for n in ("people_near", "cars_near", "crossing_m", "crossing_open", "free_0")]] = [3, 1, 10, 1, 7]
    rows[1:, FIELDS.index("speed")] = 1.0
    facts = constant_velocity(prepared(rows), np.array([0]), 2)[0]
    people, cars, nearest_f, nearest_s, free, open_now, crossing = facts
    assert people == 3 and cars == 1
    assert np.isclose(nearest_f, 6.0) and np.isclose(nearest_s, 0.0)
    assert free == 7 and open_now == 1 and np.isclose(crossing, 8.0)
    far = constant_velocity(prepared(rows), np.array([0]), 3)[0]
    assert far[1] == 1, "the car 12 m ahead and 9 m to the side is still within 20 m"
    rows[0, FIELDS.index("n0_kind")] = 0
    rows[0, FIELDS.index("n1_vs")] = 12
    gone = constant_velocity(prepared(rows), np.array([0]), 2)[0]
    assert gone[1] == 0 and gone[2] == 0 and gone[3] == 0, "a car that drives out of the 20 m circle is no longer sensed"


def test_when_the_action_is_the_chosen_pace_the_rover_keeps_to_its_route_at_that_pace_of_its_top_speed() -> None:
    rows = np.zeros((4, len(FIELDS)))
    for m in (2, 5, 10, 20):
        rows[0, FIELDS.index(f"ahead{m}_f")] = m
    rows[0, [FIELDS.index(n) for n in ("crossing_m", "n0_kind", "n0_f")]] = [10, 1, 10]
    rows[1:, FIELDS.index("pace")] = [0.5, 0.0, 1.0]
    rows[1:, FIELDS.index("speed")] = 9.0
    facts = constant_velocity(prepared(rows, ("pace",), 2.0), np.array([0]), 3)[0]
    assert np.isclose(facts[6], 7.0) and np.isclose(facts[2], 7.0)


def result_with(rank: float, now: float, roll: float, copy: float) -> dict[str, object]:
    h = {str(k): {"latent_error_rollout": roll, "latent_error_copy": copy, "surroundings_r2_rollout": 0.5, "surroundings_r2_persist": 0.4,
                  "surroundings_r2_constant_velocity": 0.45, "surroundings_r2_from_now": now, "surroundings_r2_raw_now": 0.8} for k in (1, 2, 3, 5, 8)}
    return {"rank": rank, "raw_rank": 60.0, "std": 0.5, "history": [{"std": 0.6}, {"std": 0.5}], "horizons": h}


def test_the_verdict_follows_the_rules_written_before_the_run() -> None:
    untrained = result_with(50.0, 0.4, 2.0, 1.0)
    assert verdict(result_with(30.0, 0.75, 0.2, 0.5), untrained)["verdict"] == "healthy"
    assert verdict(result_with(2.0, 0.75, 0.2, 0.5), untrained)["verdict"] == "collapse"
    assert verdict(result_with(30.0, 0.5, 0.2, 0.5), untrained)["verdict"] == "partial collapse"
    assert horizon(result_with(30.0, 0.75, 0.2, 0.5)) == 8
    assert horizon(result_with(30.0, 0.75, 0.6, 0.5)) == 0


def test_a_fresh_run_sizes_its_predictor_to_the_chosen_actions() -> None:
    rows = np.zeros((4, len(FIELDS)))
    run = fresh_run(prepared(rows, ("pace",)), 1)
    first = run.predictor.net[0]
    assert isinstance(first, torch.nn.Linear) and first.in_features == 64 + 1
