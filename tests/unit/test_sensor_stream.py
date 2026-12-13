import io
import json
from zipfile import ZipFile

import pytest

from scripts import sensor_audit
from scripts.live_sensors import Session
from scripts.robot_data import read_wrench
from scripts.sensor_audit import Monitor, restore, snapshot, verify
from src.continual.sensor_stream import ACTIONS, SONAR, WRENCH, Frame, SensorModel, Stream


def sonar(seq: int, action: str | None = ACTIONS[0]) -> Frame:
    return Frame(seq, (1. + .01 * seq,) * 24, action)


def test_no_label_leak_and_frozen_sibling():
    model = SensorModel(SONAR)
    a, b = Stream(model), Stream(model)
    first, other = a.ingest(sonar(10)), b.ingest(sonar(10, ACTIONS[1]))
    assert first["probabilities"] == other["probabilities"]
    assert a.active.weights() != b.active.weights()
    assert a.frozen.state() == model.state()
    assert not first["gap"] and "error" not in first
    event = a.ingest(sonar(11))
    assert event["expected"] == first["forecast"]
    assert event["error"] == pytest.approx(.01)
    assert event["probabilities"] != event["frozen_probabilities"]


def test_unlabelled_observations_update_dynamics_only_after_feedback():
    stream = Stream(SensorModel(SONAR))
    for i in range(2):
        assert stream.ingest(sonar(i, None))["delta"] == 0
    event = stream.ingest(sonar(2, None))
    assert event["delta"] > 0 and event["revision"] == 1
    assert event["predicted_action"] in ACTIONS
    assert stream.active.policy == stream.frozen.policy
    assert stream.active.response != stream.frozen.response


@pytest.mark.parametrize("frame", [
    sonar(0), sonar(2, "unknown"), Frame(2, (float("nan"),) * 24), Frame(2, (float("inf"),) * 24),
    Frame(2, (7.,) * 24), Frame(2, (1.,)), Frame(True, (1.,) * 24), Frame(2, (True,) * 24),
])
def test_invalid_frame_never_changes_state(frame):
    stream = Stream(SensorModel(SONAR))
    stream.ingest(sonar(0))
    before = snapshot(stream)
    with pytest.raises(ValueError):
        stream.ingest(frame)
    assert snapshot(stream) == before


def test_gaps_and_episode_resets_drop_pending_forecast():
    stream = Stream(SensorModel(WRENCH))
    for i in range(3):
        stream.ingest(Frame(i, (float(i),) * 6))
    for i, boundary in [(4, False), (5, True)]:
        event = stream.ingest(Frame(i, (1.,) * 6, boundary=boundary))
        assert event["gap"] != boundary
        assert "error" not in event and event["delta"] == 0 and len(stream.history) == 1


def test_live_rejects_bad_frames_and_resumes_exactly():
    session = Session(SONAR, {}, Stream(SensorModel(SONAR)))
    row = json.dumps({"seq": 0, "values": [1.] * 24, "action": ACTIONS[0]}).encode() + b"\n"
    session.read(io.BytesIO(b"invalid\n" + b"x"*5000 + b"\n" + row * 2))
    state = session.get("/state.json")
    assert state["count"] == 1 and state["rejected"] == 3 and state["ended"]
    assert state["length"] is None and not state["recording"]
    with pytest.raises(ValueError):
        session.control("sonar")
    restored = restore(json.loads(json.dumps(session.get("/weights.json"))))
    with pytest.raises(ValueError):
        restored.ingest(sonar(0))
    assert restored.ingest(sonar(1)) == session.monitor.stream.ingest(sonar(1))


def test_controls_switch_learning_without_hiding_errors_or_counting_replays_twice():
    session = Session(SONAR, {SONAR: (SensorModel(SONAR), [sonar(0), sonar(1)])})
    session.control("freeze")
    session.monitor.accept(sonar(0))
    event = session.monitor.accept(sonar(1))
    assert event["delta"] == 0 and event["error"] > 0
    session.control("learn")
    session.control("pause")
    assert session.paused
    session.control("play")
    assert not session.paused
    session.control(SONAR)
    assert session.session == 2 and session.monitor.total == 0 and session.monitor.learning
    assert session.monitor.accept(sonar(0))["delta"] > 0


def test_bounded_segment_reproduces_and_detects_tampering(monkeypatch):
    monkeypatch.setattr(sensor_audit, "SEGMENT", 4)
    monitor = Monitor(Stream(SensorModel(SONAR)), False)
    for i in range(7):
        monitor.learning = i != 4
        monitor.accept(sonar(i))
    report = json.loads(json.dumps(monitor.audit()))
    assert report["segment_offset"] == 4 and len(report["events"]) == 3
    verify(report)
    report["events"][2]["error"] += .1
    with pytest.raises(ValueError, match="does not reproduce"):
        verify(report)


def test_wrench_dedup_ignores_failure_name_and_preserves_boundaries():
    raw = io.BytesIO()
    with ZipFile(raw, "w") as archive:
        for i in range(1, 6):
            archive.writestr(f"lp{i}.data", f"fault{i}\n" + (f"{i%2} 1 2 3 4 5\n" * 15))
    with ZipFile(raw) as archive:
        frames = read_wrench(archive)
    assert len(frames) == 30 and [f.seq for f in frames if f.boundary] == [0, 15]
