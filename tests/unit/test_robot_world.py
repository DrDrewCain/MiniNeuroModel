import json
import math

import pytest

from scripts.live_sensors import Session
from scripts.verify_world import canonical, check_world
from src.continual.robot_world import (ALIGN, APPROACH, ARC, ARRIVE, CURVES, LAYOUT, RADIUS, STEP, TURN, Pose,
                                       World, arc, commands, move, overlaps, scan)
from src.continual.sensor_stream import ACTIONS, SONAR, Frame, SensorModel

LEGACY_MAZE_ROUTE = "LLLFFLFFFFFFFRFSFFFSFFSFFFFRFLFLLFLFFFFLLFLFFFLFRFSFFFSFFSFFFFFRFFFFFFFSFRFFFFRFFFFFFFFFAPP"
LETTERS = {-2: "F", -3: "L", -4: "R", -5: "S", ALIGN: "A", APPROACH: "P"}


def send(world: World, kind: str, **kwargs: object) -> None:
    world.command(dict(kind=kind, version=world.version, **kwargs))


def drive(world: World, scenario: str, seed: int) -> list[int]:
    send(world, "drop", scenario=scenario, seed=seed)
    planned = len(world.log)
    send(world, "auto")
    while world.queue:
        world.tick()
    steps: list[int] = world.log[planned]["steps"]
    return steps


def moves(world: World) -> list[dict]:
    return [event for event in world.log if event["kind"] == "step" and "after" in event]


def curved(event: dict) -> bool:
    before: list[float] = list(event["before"])
    after: list[float] = list(event["after"])
    return before[:2] != after[:2] and before[2] != after[2]


def test_real_time_training_phases_have_identical_starting_weights():
    raw = SensorModel(SONAR)
    frames = [Frame(i, (1. + .01*i,) * 24, "Move-Forward") for i in range(6)]
    session = Session(SONAR, {SONAR: (raw, frames[2:])}, prefixes={SONAR: frames[:2]})
    with pytest.raises(ValueError):
        session.control("freeze")
    session.advance()
    session.advance()
    assert session.monitor.stream.active.state() == session.monitor.stream.frozen.state()
    assert not session.warming and session.monitor.total == 0
    session.control("freeze")
    session.advance()
    assert session.monitor.events[0]["delta"] == 0 and "error" not in session.monitor.events[0]
    session.control("learn")
    for _ in range(3):
        session.advance()
    assert session.ended and session.report()["warmup"]["metrics"]["frames"] == 2
    assert session.monitor.view()["labels"] == 4
    session.control(SONAR)
    assert session.warming and not session.ended and session.monitor.stream.active.revision == 0


def test_sonar_beams_follow_heading_and_hit_real_boxes():
    assert scan(Pose(0, 0, 0), [])[::6] == (5., 4., 5., 4.)
    assert scan(Pose(0, 0, math.pi/2), [])[::6] == (4., 5., 4., 5.)
    assert scan(Pose(), list(LAYOUT))[0] == pytest.approx(1.925)
    assert move(Pose(4.6, 0, 0), 0, []) is None


@pytest.mark.parametrize("text", ["", "jump", "forward then jump", "turn left 14", "go forward 0",
                                  "forward 49", "backward", "forward and right 99", "turn right then"])
def test_malformed_routes_do_not_execute_partial_actions(text):
    world = World(SensorModel(SONAR))
    before = world.audit()
    with pytest.raises(ValueError):
        send(world, "instruction", text=text)
    assert world.audit() == before


def test_route_forecasts_precede_feedback_and_reproduce():
    base = SensorModel(SONAR)
    world = World(base)
    assert commands("Forward 4, turn left, forward 2") == [0]*4 + [1]*4 + [0]*2
    send(world, "instruction", text="Forward 4, turn left, forward 2")
    while world.queue:
        world.tick()
    assert world.steps == world.labels == world.model.revision == 10
    assert world.pose == pytest.approx((-2.97, 1.86, -math.pi/2))
    assert world.log[1]["forecast"] == list(world.log[1]["sensors"])
    assert world.log[1]["observed"] == world.log[2]["sensors"]
    assert base.state() == world.base.state()
    report = json.loads(json.dumps(world.audit()))
    check_world(report, base)
    report["events"][3]["observed"][1] += .2
    with pytest.raises(ValueError, match="mismatch"):
        check_world(report, base)


def test_collision_does_not_reinforce_and_invalid_edits_are_atomic():
    world = World(SensorModel(SONAR))
    send(world, "instruction", text="forward 20")
    while world.queue:
        before = world.model.state()
        world.tick()
    assert world.status.startswith("Blocked") and world.model.state() == before
    for x, z in [(world.pose.x, world.pose.z), (float("nan"), 0), (0, 11), (-.4, -2.5)]:
        with pytest.raises(ValueError):
            send(world, "crate", index=0, x=x, z=z)
    send(world, "crate", index=6, x=0., z=2.6)
    assert not world.history
    send(world, "step", direction="forward")
    assert world.status == "Complete"
    check_world(json.loads(json.dumps(world.audit())), world.base)


def test_stop_duplicate_commands_freeze_and_automatic_feedback():
    world = World(SensorModel(SONAR))
    send(world, "auto")
    assert world.model.policy == world.base.policy and world.labels == 0
    send(world, "stop")
    world.tick()
    assert world.steps == 1 and not world.queue
    send(world, "teach", value=False)
    before = world.model.state()
    cmd = {"version": world.version, "kind": "step", "direction": "left"}
    world.command(cmd)
    with pytest.raises(ValueError):
        world.command(cmd)
    assert world.model.state() == before
    send(world, "home")
    send(world, "teach", value=True)
    send(world, "step", direction="left")
    assert world.model.policy != world.base.policy
    check_world(json.loads(json.dumps(world.audit())), world.base)
    send(world, "reset")
    assert world.model.state() == world.base.state() and not world.log


def test_arc_turns_while_moving_and_checks_the_whole_sweep():
    start = Pose(0., 0., 0.)
    end = arc(start, STEP, TURN, [])
    radius = STEP / TURN
    assert end is not None
    assert end == pytest.approx((radius * math.sin(TURN), radius * (1 - math.cos(TURN)), TURN))
    outward = (math.sin(TURN / 2), -math.cos(TURN / 2))
    reach = radius + RADIUS - .005
    crate = [(outward[0] * reach, radius + outward[1] * reach, .002, .002, 1.)]
    chord = ((start.x + end.x) / 2, (start.z + end.z) / 2)
    assert not any(overlaps(x, z, RADIUS, crate) for x, z in (start[:2], end[:2], chord))
    assert arc(start, STEP, TURN, crate) is None


def test_model_drive_curves_through_a_maze_and_docks_exactly():
    world = World(SensorModel(SONAR))
    revision = world.model.revision
    planned = drive(world, "maze", 1)
    assert any(code <= ARC for code in planned) and ARRIVE in planned and ALIGN not in planned
    assert any(curved(event) and event["delta"] > 0 for event in moves(world))
    assert world.pose[:2] == world.goal and world.status == "Dock reached"
    assert not any(overlaps(event["after"][0], event["after"][1], RADIUS, world.boxes) for event in moves(world))
    assert world.labels == 0 and world.model.revision > revision and world.model.policy == world.base.policy


def test_audit_recorded_before_smooth_driving_replays_with_pivots_then_upgrades():
    base = SensorModel(SONAR)
    world = World(base)
    world.smooth_from = 4096
    planned = drive(world, "maze", 1)
    assert "".join(LETTERS[code] for code in planned) == LEGACY_MAZE_ROUTE
    report = json.loads(json.dumps(world.audit()))
    report["schema"] = "minimac.world.v3"
    del report["smooth_from"]
    restored = check_world(report, base)
    assert canonical(restored.log) == canonical(report["events"])
    upgraded = drive(restored, "maze", 1)
    assert any(code <= ARC for code in upgraded) and restored.pose[:2] == restored.goal
    after = json.loads(json.dumps(restored.audit()))
    assert after["schema"] == "minimac.world.v4" and after["smooth_from"] == len(report["events"])
    check_world(after, base)


def test_smooth_drive_audit_round_trips_and_rejects_tampering():
    base = SensorModel(SONAR)
    world = World(base)
    drive(world, "maze", 1)
    report = json.loads(json.dumps(world.audit()))
    assert report["schema"] == "minimac.world.v4" and report["smooth_from"] == 0
    check_world(report, base)
    index = next(i for i, event in enumerate(report["events"]) if event["kind"] == "step" and curved(event))
    tampered = json.loads(json.dumps(report))
    tampered["events"][index]["observed"][0] += .1
    with pytest.raises(ValueError, match="mismatch"):
        check_world(tampered, base)
    report["smooth_from"] = len(report["events"])
    with pytest.raises(ValueError, match="mismatch"):
        check_world(report, base)


@pytest.mark.parametrize("index", range(len(CURVES)))
def test_arc_queue_codes_never_decode_as_docking_or_pivots(index):
    code = ARC - index
    assert code < 0 and code not in (-1, -2, -3, -4, -5, ALIGN, APPROACH, ARRIVE)
    world = World(SensorModel(SONAR))
    world.queue.append(code)
    world.tick()
    turn, label = CURVES[index]
    assert world.pose == arc(Pose(), STEP, turn, list(LAYOUT))
    assert world.last is not None and not world.last["manual"] and world.last["action"] == ACTIONS[label]
    assert world.status == "Complete"


def test_model_drive_turns_around_from_rest_and_never_stops_to_turn_once_moving():
    world = World(SensorModel(SONAR))
    planned = drive(world, "maze", 9)
    still = [event["before"][:2] == event["after"][:2] for event in moves(world)]
    setting_off = still.index(False)
    assert setting_off > 0 and not any(still[setting_off:])
    assert any(code in (ARC - 2, ARC - 3) for code in planned) and ALIGN not in planned
    assert world.pose[:2] == world.goal and world.status == "Dock reached"
