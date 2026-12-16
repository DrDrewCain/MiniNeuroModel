import json
import math
import subprocess
import sys
from collections.abc import Callable
from pathlib import Path

import pytest

from src.continual import robot_world
from src.continual.robot_world import ALIGN, ARC, ARRIVE, DOCK_RADIUS, MAX_ROUTE, RADIUS, TURN, Pose, advance, overlaps
from src.continual.robot_scenarios import SCENARIOS
from src.continual.steering import (MOVES, PIVOTS, TEST_SEEDS, TRAIN_SEEDS, VALIDATION_SEEDS, Observation, Pilot,
                                    default_config, drive, evaluate, evaluation_layouts, final_approach, reactive,
                                    run_school, sense, takeover, training_layout, validate_config, verify)

ROOT = Path(__file__).resolve().parents[2]
OPEN: list[tuple[float, float, float, float, float]] = []


def canonical(data: object) -> str:
    return json.dumps(data, sort_keys=True, separators=(",", ":"), allow_nan=False)


def scripted_teacher(pattern: tuple[int, ...], length: int = MAX_ROUTE + 1):
    calls: list[tuple[Pose, list[int]]] = []

    def teacher(pose: Pose, goal: tuple[float, float], boxes: list) -> list[int]:
        start, plan = pose, []
        for code in (pattern * (length // len(pattern) + 1))[:length]:
            _, after = advance(pose, code, goal, boxes)
            if after is None:
                code, after = 2, advance(pose, 2, goal, boxes)[1]
            assert after is not None
            plan.append(code)
            pose = after
        calls.append((start, plan))
        return plan

    return teacher, calls


def forced(**overrides: object) -> dict:
    settings: dict = dict(routes=2, warmup=0, takeover=[-2., -1., 1.], checkpoints=[0, 1, 2])
    settings.update(overrides)
    return default_config(**settings)


def observation(bearing: float = 0., recent: tuple[int, ...] = ()) -> Observation:
    return Observation(tuple(2. + .1 * i for i in range(24)), bearing, 3., recent)


def test_moves_are_queue_codes_and_arcs_and_pivots_are_distinct_classes() -> None:
    assert MOVES == (0, ARC, ARC - 1, ARC - 2, ARC - 3, 1, 2, 3) and len(set(MOVES)) == 8
    assert PIVOTS == {1, 2, 3}
    pose = Pose(0., 0., 0.)
    arc_label, arc_pose = advance(pose, ARC, (3., 0.), OPEN)
    pivot_label, pivot_pose = advance(pose, 1, (3., 0.), OPEN)
    assert arc_label == pivot_label and arc_pose is not None and pivot_pose is not None
    assert arc_pose[:2] != pose[:2] and pivot_pose[:2] == pose[:2]
    pilot = Pilot()
    before = pilot.decide(observation()).probabilities
    for _ in range(5):
        pilot.learn(pilot.decide(observation()), ARC)
    after = pilot.decide(observation()).probabilities
    assert after[MOVES.index(ARC)] > before[MOVES.index(ARC)]
    assert after[MOVES.index(1)] < before[MOVES.index(1)]
    with pytest.raises(ValueError):
        pilot.learn(pilot.decide(observation()), ARRIVE)


def test_observation_is_egocentric_and_mirrors_with_the_world() -> None:
    boxes = [(1.1, 1.1, 1.06, 1.06, 1.), (-2.2, 0., 1.06, 1.06, 1.)]
    pose, goal = Pose(.3, -.4, .7), (2.5, -1.9)
    seen = sense(pose, goal, boxes, (0, ARC))
    mirrored = sense(Pose(pose.x, -pose.z, -pose.yaw), (goal[0], -goal[1]),
                     [(x, -z, w, d, h) for x, z, w, d, h in boxes], (0, ARC))
    assert set(Observation._fields) == {"ranges", "bearing", "distance", "recent"}
    assert mirrored.ranges == pytest.approx(seen.ranges[:1] + seen.ranges[:0:-1], abs=1e-4)
    assert mirrored.bearing == pytest.approx(-seen.bearing)
    assert mirrored.distance == pytest.approx(seen.distance)


def test_label_is_the_teachers_queue_code_and_plans_are_followed_without_replanning() -> None:
    teacher, calls = scripted_teacher((ARC, 0, 0, ARC - 3, 2))
    events: list[dict] = []
    config = default_config(routes=1, checkpoints=[0, 1], variety=False, takeover=[.3, .8, 0.])
    audit, _ = run_school(config, teacher, observer=events.append)
    assert len(calls) == 1 and all(not event["pilot"] for event in events)
    assert [event["label"] for event in events] == calls[0][1][:len(events)]
    assert [event["executed"] for event in events] == [event["label"] for event in events]
    assert {event["label"] for event in events} >= {ARC, ARC - 3, 2}
    assert audit["records"][0]["plans"] == 1


def test_deviation_triggers_a_replan_from_the_new_pose() -> None:
    teacher, calls = scripted_teacher((2,))
    events: list[dict] = []
    run_school(forced(routes=1, checkpoints=[0, 1]), teacher, observer=events.append)
    deviations = sum(event["executed"] != event["label"] for event in events[:-1])
    assert all(event["pilot"] for event in events)
    assert deviations > 0 and len(calls) == 1 + deviations
    replanned = [i + 1 for i, event in enumerate(events[:-1]) if event["executed"] != event["label"]]
    assert all(calls[k][0] == events[i]["pose"] for k, i in enumerate(replanned, start=1))


def test_choice_is_scored_before_the_update_and_weights_change_before_the_next_decision() -> None:
    teacher, _ = scripted_teacher((ARC, 0, ARC - 1, 0), length=6)
    events: list[dict] = []

    def observe(event: dict) -> None:
        events.append(dict(event, state=canonical(event["state_before"])))

    audit, _ = run_school(forced(routes=1, checkpoints=[0, 1]), teacher, observer=observe)
    assert len(events) > 3
    for event, following in zip(events, events[1:]):
        assert following["revision_before"] == event["revision_after"] == event["revision_before"] + 1
        assert following["state"] != event["state"]
    for event in events:
        pilot = Pilot.restore(json.loads(event["state"]))
        decision = pilot.decide(event["observation"])
        assert decision.probabilities == event["probabilities"]
        assert event["choice"] == pilot.ranked(decision.probabilities)[0]
        assert event["agreed"] == (event["choice"] == event["label"])
    assert audit["final"]["revision"] == len(events) == audit["totals"]["steps"]
    assert audit["totals"]["agreed"] == sum(event["agreed"] for event in events)


def test_evaluation_never_calls_the_search_and_never_changes_weights(monkeypatch: pytest.MonkeyPatch) -> None:
    pilot = Pilot(hidden=4, memory=2, seed=3)
    for code in MOVES * 3:
        pilot.learn(pilot.decide(observation(code / 10)), code)
    before = canonical(pilot.state())

    def forbidden(*args: object, **kwargs: object) -> list[int]:
        raise AssertionError("search called during evaluation")

    originals = {robot_world.glide, robot_world.navigate}
    patched = 0
    for module in list(sys.modules.values()):
        for name in ("glide", "navigate"):
            if getattr(module, name, None) in originals:
                monkeypatch.setattr(module, name, forbidden)
                patched += 1
    monkeypatch.setattr(Pilot, "learn", forbidden)
    assert patched >= 2
    rows = evaluate(pilot.chooser(), evaluation_layouts(VALIDATION_SEEDS[:1]))
    assert len(rows) == len(SCENARIOS) and all(row["steps"] <= MAX_ROUTE for row in rows)
    assert canonical(pilot.state()) == before


def test_a_colliding_move_is_vetoed_counted_and_never_executed() -> None:
    start = Pose(4.5, 0., 0.)
    assert advance(start, 0, (0., 0.), OPEN)[1] is None

    def stubborn(seen: Observation) -> list[int]:
        return [0, ARC - 3] + [code for code in MOVES if code not in (0, ARC - 3)]

    episode = drive(stubborn, start, (0., 0.), OPEN, cap=6)
    assert episode.vetoes >= 1 and episode.codes[0] != 0
    assert not any(overlaps(pose.x, pose.z, RADIUS, OPEN) for pose in episode.poses)


def test_training_and_evaluation_seeds_are_disjoint() -> None:
    evaluation = set(VALIDATION_SEEDS) | set(TEST_SEEDS)
    assert set(TEST_SEEDS) == set(range(16)) and set(VALIDATION_SEEDS) == set(range(1000, 1016))
    layouts = [training_layout(i, 0, True) for i in range(64)]
    assert all(layout.seed >= TRAIN_SEEDS == 100000 for layout in layouts)
    assert not evaluation & {layout.seed for layout in layouts}
    assert {layout.scenario for layout in layouts} == set(SCENARIOS)
    for layout in layouts:
        assert not overlaps(layout.start.x, layout.start.z, RADIUS, list(layout.boxes))
        assert math.dist(layout.start[:2], layout.goal) > DOCK_RADIUS
    with pytest.raises(ValueError):
        validate_config(default_config(routes=2**31))


@pytest.mark.parametrize("change", [
    lambda s: s["outer"][0].__setitem__(0, float("nan")),
    lambda s: s["outer"][0].__setitem__(0, float("inf")),
    lambda s: s["outer"][0].__setitem__(0, 99.),
    lambda s: s["outer"][0].__setitem__(0, True),
    lambda s: s["outer"][0].__setitem__(0, "1"),
    lambda s: s["outer"][0].pop(),
    lambda s: s["outer"].pop(),
    lambda s: s["inner"].pop(),
    lambda s: s["inner"][1].append(0.),
    lambda s: s.__setitem__("revision", True),
    lambda s: s.__setitem__("revision", -1),
    lambda s: s.__setitem__("hidden", 3),
    lambda s: s.__setitem__("memory", 5),
    lambda s: s.__setitem__("sweep", 1),
    lambda s: s.__setitem__("rate", float("nan")),
    lambda s: s.__setitem__("rate", 0),
    lambda s: s.__setitem__("schema", "other"),
    lambda s: s.__setitem__("extra", 1),
    lambda s: s.pop("seed"),
])
def test_restore_rejects_malformed_state(change: Callable[[dict], object]) -> None:
    state = json.loads(json.dumps(Pilot(hidden=2, memory=1, seed=5).state()))
    assert Pilot.restore(state).state() == state
    change(state)
    with pytest.raises(ValueError):
        Pilot.restore(state)


@pytest.mark.parametrize("seen", [
    Observation((float("nan"),) * 24, 0., 1., ()), Observation((1.,) * 23, 0., 1., ()),
    Observation((1.,) * 24, float("inf"), 1., ()), Observation((1.,) * 24, 0., -1., ()),
    Observation((1.,) * 24, 0., 1., (ARRIVE,)), Observation((True,) * 24, 0., 1., ()),
])
def test_decide_rejects_malformed_observations(seen: Observation) -> None:
    pilot = Pilot()
    with pytest.raises(ValueError):
        pilot.decide(seen)


def test_updates_stay_bounded_and_size_counts_every_weight() -> None:
    pilot = Pilot(hidden=3, memory=2, seed=1, rate=2.)
    for _ in range(400):
        pilot.learn(pilot.decide(observation(2.5)), 3)
    state = pilot.state()
    assert all(abs(v) <= 8. for rows in (state["inner"], state["outer"]) for row in rows for v in row)
    width = len(pilot.encode(observation()))
    assert pilot.parameters() == 3 * width + 8 * 4
    assert Pilot(memory=0).parameters() == 8 * len(Pilot(memory=0).encode(observation()))


def test_sweep_features_predict_blocked_moves_from_sonar_alone() -> None:
    wall = sense(Pose(4.3, 0., 0.), (0., 0.), OPEN, ())
    side = sense(Pose(4.3, 0., math.pi / 2), (0., 0.), OPEN, ())
    middle = sense(Pose(0., 0., 0.), (3., 0.), OPEN, ())
    with_sweep, without = Pilot(memory=0, sweep=True), Pilot(memory=0, sweep=False)
    blocked, turned, clear = (with_sweep.encode(seen)[-5:] for seen in (wall, side, middle))
    assert blocked[0] > .5 and clear == [0.] * 5
    assert turned[0] < blocked[0] and turned[1] > turned[2] and turned[3] > turned[4]
    assert with_sweep.parameters() - without.parameters() == 8 * 5
    assert with_sweep.encode(wall)[:-5] == without.encode(wall)


def test_takeover_rises_with_recent_agreement() -> None:
    config = default_config()
    low = takeover([0] * 200 + [1] * 200, config)
    high = takeover([1] * 400, config)
    assert takeover([1] * 10, config) == 0. and 0. <= low < high <= 1.


def test_reactive_rule_turns_toward_the_dock_and_final_approach_reports_alignment() -> None:
    assert reactive(observation(0.))[0] == 0
    assert reactive(observation(TURN))[0] == ARC - 1
    assert reactive(observation(-2 * TURN))[0] == ARC - 2
    assert reactive(observation(math.pi * .9))[0] in PIVOTS
    goal = (0., 0.)
    facing = final_approach(Pose(-.3, 0., 0.), goal, OPEN)
    away = final_approach(Pose(-.3, 0., math.pi), goal, OPEN)
    assert facing == (True, False) and away == (True, True)


def test_school_run_is_deterministic_and_verify_rejects_tampering() -> None:
    teacher, _ = scripted_teacher((ARC, 0, ARC - 1, 0, 2), length=6)
    config = forced(hidden=3)
    audit, snapshots = run_school(config, teacher)
    again, _ = run_school(config, scripted_teacher((ARC, 0, ARC - 1, 0, 2), length=6)[0])
    assert canonical(audit) == canonical(again)
    assert sorted(snapshots) == [0, 1, 2] and snapshots[2] == audit["final"]
    report = json.loads(json.dumps(audit))
    assert verify(report, teacher)["final_revision"] == audit["final"]["revision"]
    for tamper, message in [
        (lambda a: a["final"]["outer"][0].__setitem__(0, a["final"]["outer"][0][0] + 1e-9), "final"),
        (lambda a: a["records"][1].__setitem__("vetoes", a["records"][1]["vetoes"] + 1), "record"),
        (lambda a: a["config"].__setitem__("seed", 7), "config"),
    ]:
        tampered = json.loads(json.dumps(audit))
        tamper(tampered)
        with pytest.raises(ValueError, match=message):
            verify(tampered, teacher)


def test_cli_tiny_run_with_the_real_search_reproduces_and_verifies(tmp_path: Path) -> None:
    command = [sys.executable, "-m", "scripts.steering_school"]
    for name in ("a", "b"):
        subprocess.run(command + ["--routes", "3", "--warmup", "100000", "--output", str(tmp_path / name)],
                       cwd=ROOT, check=True, capture_output=True, text=True)
    first = json.loads((tmp_path / "a" / "audit.json").read_text())
    second = json.loads((tmp_path / "b" / "audit.json").read_text())
    assert canonical(first) == canonical(second) and first["totals"]["steps"] > 0
    lines = (tmp_path / "a" / "telemetry.jsonl").read_text().splitlines()
    assert [json.loads(line)["route"] for line in lines] == [0, 1, 2]
    assert {"agreement", "pilot_share", "vetoes", "reached", "revision", "wall"} <= set(json.loads(lines[0]))
    checked = subprocess.run(command + ["--verify", str(tmp_path / "a" / "audit.json")],
                             cwd=ROOT, capture_output=True, text=True)
    assert checked.returncode == 0, checked.stderr
    first["final"]["outer"][2][5] += 1e-6
    (tmp_path / "a" / "audit.json").write_text(json.dumps(first))
    rejected = subprocess.run(command + ["--verify", str(tmp_path / "a" / "audit.json")],
                              cwd=ROOT, capture_output=True, text=True)
    assert rejected.returncode != 0 and "final" in rejected.stderr
