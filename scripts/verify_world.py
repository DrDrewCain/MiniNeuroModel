"""Replay a simulator audit and check that instructions, observations and model updates agree."""
from __future__ import annotations

import argparse
import json
from pathlib import Path

from src.continual.robot_world import World
from src.continual.sensor_stream import SensorModel

SCHEMAS = ("minimac.world.v1", "minimac.world.v2", "minimac.world.v3", "minimac.world.v4")


def canonical(value: object) -> str:
    return json.dumps(value, sort_keys=True, allow_nan=False, separators=(",", ":"))


def gate(report: dict, name: str, old: bool) -> int:
    position = len(report["events"])+1 if old else report[name]
    if not old and (type(position) is not int or not 0 <= position <= len(report["events"])):
        raise ValueError(f"Invalid {name} version")
    return position


def check_world(report: dict, base: SensorModel) -> World:
    if (report["schema"] not in SCHEMAS or report["initial"] != base.state()
            or len(report["events"]) > 4096):
        raise ValueError("Invalid simulation origin")
    world = World(base)
    events = report["events"]
    legacy = report["schema"] == "minimac.world.v1"
    old_dock = report["schema"] in SCHEMAS[:2]
    old_drive = report["schema"] in SCHEMAS[:3]
    world.precision_from = gate(report, "precision_from", old_dock)
    world.smooth_from = gate(report, "smooth_from", old_drive)
    world.legacy_entries = len(events) if legacy else report["legacy_entries"]
    if type(world.legacy_entries) is not int or not 0 <= world.legacy_entries <= len(events):
        raise ValueError("Invalid legacy event count")
    position = 0
    while position < len(events):
        event = events[position]
        if type(event["version"]) is not int or event["version"] <= world.version:
            raise ValueError("Non-increasing version")
        # Stop and reset can advance the version without producing training examples.
        if event["version"] > world.version + 1:
            world.queue.clear()
            world.version = event["version"] - 1
        if event["kind"] == "blocked" or (event["kind"] == "step" and "after" in event):
            if not world.queue:
                raise ValueError("Unrequested move")
            world.tick()
        else:
            cmd = dict(event, version=world.version)
            if event["kind"] == "step":
                cmd["direction"] = event["instruction"]
            if event["kind"] == "instruction":
                cmd["text"] = event["instruction"]
            world.command(cmd)
        end = len(world.log)
        if end <= position or canonical(world.log[position:end]) != canonical(events[position:end]):
            raise ValueError(f"Movement mismatch at event {position}")
        position = end
    if report["view"]["version"] > world.version:
        world.command({"kind": "stop"})
        world.version = report["view"]["version"]
    actual = world.audit()
    if old_drive:
        actual["schema"] = report["schema"]
        del actual["smooth_from"]
        world.smooth_from = len(events)
    if old_dock:
        del actual["precision_from"]
        world.precision_from = len(events)
    if "scenario" not in report["view"]:
        for name in ("scenario","seed","spawn"):
            del actual["view"][name]
    if legacy:
        actual["schema"] = "minimac.world.v1"
        del actual["legacy_entries"], actual["view"]["mission"]
    if canonical(actual) != canonical(report):
        raise ValueError("Final state or weights mismatch")
    return world


if __name__ == "__main__":
    from scripts.robot_lab import load_model

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("audit", type=Path)
    parser.add_argument("--checkpoint", type=Path, default=Path("data/robots-10/sonar-weights.json"))
    args = parser.parse_args()
    audit = json.loads(args.audit.read_bytes())
    check_world(audit, load_model(args.checkpoint))
    print(f"Verified {audit['view']['steps']} steps and revision {audit['final']['revision']}")
