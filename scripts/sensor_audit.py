"""Run and independently replay a causal sensor learning experiment. Standard library only."""
from __future__ import annotations

import argparse
import json
from collections import deque
from math import ceil, dist
from pathlib import Path
from statistics import fmean
from time import perf_counter_ns, time_ns

from scripts.robot_data import ARCHIVES, ROOT, load, recording as get_recording
from src.continual.sensor_stream import Frame, SensorModel, Stream

WINDOW = 90
SEGMENT = 8192


def metrics(events: list[dict]) -> dict:
    scored = [e for e in events if "error" in e]
    labels = [e for e in events if e["action"] is not None]
    times = sorted(e["compute_us"] for e in events)
    result = {
        "frames": len(events), "transitions": len(scored), "labels": len(labels),
        "updates": sum(e["delta"] > 0 for e in events),
        "movement_updates": sum(e["policy_delta"] > 0 for e in events),
        "gaps": sum(e["gap"] for e in events),
        "p95_us": times[ceil(.95 * len(times)) - 1] if times else None,
    }
    for name in ("error", "frozen_error", "hold_error"):
        result[name] = fmean(e[name] for e in scored) if scored else None
    for name, key in (("accuracy", "predicted_action"), ("frozen_accuracy", "frozen_action")):
        result[name] = fmean(e["action"] == e[key] for e in labels) if labels else None
    return result


def frame_from(data: dict) -> Frame:
    if (not isinstance(data, dict) or set(data) - {"seq", "values", "action", "boundary"}
            or "seq" not in data or not isinstance(data.get("values"), list)):
        raise ValueError("Invalid frame object")
    return Frame(data["seq"], tuple(data["values"]), data.get("action"), data.get("boundary", False))


def snapshot(stream: Stream) -> dict:
    return {"active": stream.active.state(), "frozen": stream.frozen.state(), "last_seq": stream.last_seq,
            "history": [{"seq": f.seq, "values": list(f.values), "action": f.action, "boundary": f.boundary}
                        for f in stream.history]}


def restore(state: dict) -> Stream:
    stream = Stream(SensorModel.restore(state["frozen"]))
    stream.active = SensorModel.restore(state["active"])
    last = state["last_seq"]
    if (stream.active.source != stream.frozen.source or stream.active.revision < stream.frozen.revision
            or stream.active.context != stream.frozen.context or stream.active.base_sha256 != stream.frozen.base_sha256
            or type(last) is not int or not -1 <= last < 2**53 or len(state["history"]) > 3):
        raise ValueError("Invalid stream metadata")
    for row in state["history"]:
        frame = frame_from(row)
        frame.validate(stream.active.source)
        if stream.history and (frame.boundary or frame.seq != stream.history[-1].seq + 1):
            raise ValueError("Invalid stream history")
        stream.history.append(frame)
    if stream.history:
        if stream.history[-1].seq != last:
            raise ValueError("Inconsistent last frame")
        stream.expected, stream.basis = stream.active.forecast(stream.history)
        stream.control, _ = stream.frozen.forecast(stream.history)
    stream.last_seq = last
    return stream


class Monitor:
    """Bound live memory. Each exported segment starts with its own reproducible state."""

    def __init__(self, stream: Stream, recording: bool):
        self.stream = stream
        self.recording = recording
        self.initial = snapshot(stream)
        self.events: list[dict] = []
        self.recent: deque[dict] = deque(maxlen=WINDOW)
        self.total = 0
        self.rejected = 0
        self.learning = True
        self.labels = self.correct = self.frozen_correct = 0

    def accept(self, frame: Frame) -> dict:
        when = time_ns()
        next_segment = snapshot(self.stream) if len(self.events) == SEGMENT else None
        start = perf_counter_ns()
        event = self.stream.ingest(frame, train=self.learning)
        event.update(compute_us=(perf_counter_ns() - start) / 1000, received_ns=str(when))
        if next_segment is not None:
            self.initial = next_segment
            self.events = []
        self.events.append(event)
        self.recent.append(event)
        self.total += 1
        if frame.action is not None:
            self.labels += 1
            self.correct += int(event["predicted_action"] == frame.action)
            self.frozen_correct += int(event["frozen_action"] == frame.action)
        return event

    def view(self) -> dict:
        window = list(self.recent)
        weights = self.stream.active.weights()
        baseline = self.stream.frozen.weights()
        return {
            "source": self.stream.active.source, "recording": self.recording, "learning": self.learning,
            "count": self.total, "rejected": self.rejected, "revision": self.stream.active.revision,
            "warm_revision": self.stream.frozen.revision, "distance": dist(weights, baseline),
            "base_sha256": self.stream.active.base_sha256,
            "labels": self.labels, "correct": self.correct, "frozen_correct": self.frozen_correct,
            "parameters": len(weights), "response": [r.copy() for r in self.stream.active.response],
            "frozen_response": self.stream.frozen.response,
            "last": window[-1] if window else None, "window": metrics(window),
            "series": [[e["seq"], e.get("error"), e.get("frozen_error"), e.get("hold_error"), e["delta"],
                        int(e["predicted_action"] == e["action"]) if e["action"] else None,
                        int(e["frozen_action"] == e["action"]) if e["action"] else None]
                       for e in window],
        }

    def audit(self) -> dict:
        source = self.stream.active.source
        return {"schema": "minimac.sensor.v1", "source": source,
                "archive_sha256": ARCHIVES[source][1] if self.recording else None,
                "initial": self.initial, "final": snapshot(self.stream), "events": self.events.copy(),
                "metrics": metrics(self.events), "rejected": self.rejected, "segment_offset": self.total - len(self.events)}


def verify(report: dict, root: Path = ROOT) -> None:
    if report["schema"] != "minimac.sensor.v1" or len(report["events"]) > SEGMENT:
        raise ValueError("Invalid audit schema or event count")
    stream = restore(report["initial"])
    source = stream.active.source
    if source != report["source"]:
        raise ValueError("Inconsistent source")
    recording = report["archive_sha256"] is not None
    if recording:
        if report.get("phase") == "warmup":
            model, frames, _ = get_recording(source, root)
        else:
            model, frames = load(source, root)
        if (report["archive_sha256"] != ARCHIVES[source][1] or report["initial"] != snapshot(Stream(model))
                or len(report["events"]) > len(frames) or report["segment_offset"] != 0):
            raise ValueError("Recording baseline mismatch")
        if "warmup" in report:
            prefix = report["warmup"]
            if (prefix.get("phase") != "warmup" or prefix["archive_sha256"] != report["archive_sha256"]
                    or "warmup" in prefix or prefix["final"]["active"] != report["initial"]["active"]
                    or len(prefix["events"]) != frames[0].seq):
                raise ValueError("Warmup mismatch")
            verify(prefix, root)
    for i, event in enumerate(report["events"]):
        frame = frames[i] if recording else Frame(event["seq"], tuple(event["sensors"]), event["action"], event["boundary"])
        elapsed = event["compute_us"]
        if (type(event["learning"]) is not bool or type(elapsed) not in (float, int)
                or not 0 <= elapsed < 1e12 or not event["received_ns"].isdecimal()):
            raise ValueError("Invalid event metadata")
        actual = stream.ingest(frame, train=event["learning"])
        actual.update(compute_us=elapsed, received_ns=event["received_ns"])
        if actual != event:
            raise ValueError(f"Event {i} does not reproduce")
    if snapshot(stream) != report["final"] or metrics(report["events"]) != report["metrics"]:
        raise ValueError("Final checkpoint or metrics mismatch")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, default=ROOT)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--output", type=Path)
    group.add_argument("--verify", type=Path)
    args = parser.parse_args()
    if args.verify:
        report = json.loads(args.verify.read_bytes())
        verify(report, args.data)
        print(f"Verified {len(report['events'])} frames and final weights")
        return
    args.output.mkdir(exist_ok=True, parents=True)
    summary = {}
    for source in ARCHIVES:
        model, frames = load(source, args.data)
        monitor = Monitor(Stream(model), True)
        for frame in frames:
            monitor.accept(frame)
        report = monitor.audit()
        path = args.output / f"{source}.json"
        path.write_text(json.dumps(report, separators=(",", ":"), allow_nan=False))
        verify(json.loads(path.read_bytes()), args.data)
        summary[source] = dict(report["metrics"], warm_frames=frames[0].seq, weight_distance=monitor.view()["distance"],
                               parameters=len(model.weights()), verified=True, archive_sha256=ARCHIVES[source][1])
    result = json.dumps(summary, indent=2, allow_nan=False)
    (args.output / "summary.json").write_text(result + "\n")
    print(result)


if __name__ == "__main__":
    main()
