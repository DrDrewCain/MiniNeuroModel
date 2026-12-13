"""Headless, reproducible goal and RGB-D checks. These runs never update the checkpoint."""
from __future__ import annotations

import argparse
import json
import math
import statistics
from pathlib import Path
from random import Random
from time import perf_counter

from scripts.robot_data import ROOT
from scripts.robot_lab import load_model
from src.continual.robot_scenarios import SCENARIOS
from src.continual.robot_vision import HEIGHT, WIDTH, detect
from src.continual.robot_world import ALIGN, BEND, RADIUS, STEP, World, overlaps
from src.continual.sensor_stream import SensorModel


def p95(samples: list[float]) -> float:
    return sorted(samples)[math.ceil(.95*len(samples))-1]


PLACES = ("start", "route", "dock")


def turned(event: dict) -> float:
    return math.remainder(event["after"][2] - event["before"][2], math.tau)


def motion(event: dict) -> str:
    chord = math.dist(event["before"][:2], event["after"][:2])
    turn = turned(event)
    if not chord:
        return "rotate"
    if abs(turn) <= 1e-9:
        return "straight"
    travel = chord * (turn/2) / math.sin(turn/2)
    return "arc" if abs(turn) * STEP <= BEND * travel + 1e-9 else "rotate"


def pivots(moves: list[tuple[int, dict]]) -> list[dict]:
    runs: list[dict] = []
    moved = False
    previous = ""
    for code, event in moves:
        kind = motion(event)
        moved = moved or kind != "rotate"
        where = "" if kind != "rotate" else "dock" if code == ALIGN else "route" if moved else "start"
        degrees = math.degrees(turned(event))
        if where and where == previous:
            runs[-1].update(steps=runs[-1]["steps"]+1, degrees=round(runs[-1]["degrees"]+degrees, 3))
        elif where:
            runs.append(dict(where=where, steps=1, degrees=round(degrees, 3)))
        previous = where
    return runs


def motions(log: list[dict]) -> dict:
    planned = [code for event in log if event["kind"] == "auto" for code in event["steps"]]
    events = [event for event in log if event["kind"] == "step" and "after" in event]
    kinds = [motion(event) for event in events]
    runs = pivots(list(zip(planned, events)))
    counts = {f"{where}_rotate_steps": sum(run["steps"] for run in runs if run["where"] == where)
              for where in PLACES}
    return dict(rotate_steps=kinds.count("rotate"), arc_steps=kinds.count("arc"),
                straight_steps=kinds.count("straight"), **counts, pivots=runs)


def trial(model: SensorModel, scenario: str, seed: int) -> dict:
    world = World(model)
    world.command(dict(kind="drop", scenario=scenario, seed=seed, version=0))
    world.command(dict(kind="teach", value=False, version=1))
    started = perf_counter()
    failure = ""
    try:
        world.command(dict(kind="auto", version=2))
    except ValueError as exc:
        failure = str(exc)
    plan_ms = (perf_counter()-started)*1000
    while world.queue:
        world.tick()
    collisions = sum(overlaps(event["after"][0], event["after"][1], RADIUS, world.boxes)
                     for event in world.log if "after" in event)
    return dict(scenario=scenario, seed=seed, start=world.spawn, goal=world.goal, pose=world.pose,
                exact=world.pose[:2] == world.goal, steps=world.steps, collisions=collisions,
                distance=world.distance(), decision_ms=round(plan_ms, 3), status=failure or world.status,
                **motions(world.log))


def camera_probe(seed: int) -> dict:
    # Independent synthetic pixel fixtures. No rendered scene identifiers or ground truth enter detect().
    rng = Random(seed)
    far = rng.randrange(1350, 4100)
    near = rng.randrange(250,650)
    obstructed = seed % 2 == 0
    has_marker = seed % 4 in (0, 1)
    missing = seed % 11 == 0
    x0 = rng.randint(13,125)
    y0 = rng.randint(8,70)
    rgb = bytearray(b"\x60\x7b\x82\xff" * (WIDTH*HEIGHT))
    depth = bytearray(bytes([far//256, far%256, 0, 255]) * (WIDTH*HEIGHT))
    for i in range(WIDTH*HEIGHT):
        x,y = i%WIDTH,i//WIDTH
        j = i*4
        if obstructed and 58 <= x <= 98 and 28 <= y <= 82:
            d = near+rng.randrange(-10,11)
            depth[j:j+2] = d.to_bytes(2, "big")
        if missing or rng.random() < .02:
            depth[j:j+2] = b"\0\0"
        if has_marker and x0 <= x < x0+8 and y0 <= y < y0+8:
            rgb[j:j+3] = bytes((rng.randrange(218,256), rng.randrange(20,65), rng.randrange(165,241)))
    if not has_marker:
        # Include isolated colored noise and a non-matching warm panel.
        rgb[0:4] = b"\xff\x24\xcb\xff"
        rgb[400:440] = b"\xff\xbc\x34\xff"*10
    observed = detect(bytes(rgb+depth))
    return dict(seed=seed, near=obstructed, marker=has_marker, missing=missing,
                returned_range=observed["front"], expected_range=None if missing else (near if obstructed else far)/1000,
                detected=observed["dock"] is not None, compute_us=observed["compute_us"])


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", type=Path, default=ROOT/"sonar-weights.json")
    parser.add_argument("--seeds", type=int, default=16)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if not 1 <= args.seeds <= 500:
        parser.error("Use 1 to 500 seeds per layout")
    model = load_model(args.model)
    rows = []
    for scenario in SCENARIOS:
        subset = [trial(model, scenario, i) for i in range(args.seeds)]
        print(scenario, sum(row["exact"] for row in subset), "of",len(subset), flush=True)
        rows.extend(subset)
    probes = [camera_probe(i) for i in range(200)]
    valid = [row for row in probes if row["expected_range"] is not None]
    steps = sum(row["steps"] for row in rows)
    rotations = sum(row["rotate_steps"] for row in rows)
    summary = dict(checkpoint=model.revision, trials=len(rows), exact=sum(row["exact"] for row in rows),
                   collisions=sum(row["collisions"] for row in rows),
                   steps=steps, rotate_steps=rotations, arc_steps=sum(row["arc_steps"] for row in rows),
                   straight_steps=sum(row["straight_steps"] for row in rows),
                   rotate_share=round(rotations/max(1, steps), 4), steps_per_route=round(steps/len(rows), 2),
                   routes_with_rotation=sum(row["rotate_steps"] > 0 for row in rows),
                   **{f"{where}_rotate_steps": sum(row[f"{where}_rotate_steps"] for row in rows) for where in PLACES},
                   **{f"{where}_pivots": sum(run["where"] == where for row in rows for run in row["pivots"])
                      for where in PLACES},
                   reversals=sum(abs(run["degrees"]) >= 135 for row in rows for run in row["pivots"]),
                   p95_plan_ms=p95([row["decision_ms"] for row in rows]),
                   median_plan_ms=statistics.median(row["decision_ms"] for row in rows),
                   synthetic_pixel_fixtures=len(probes),
                   marker_misses=sum(row["marker"] and not row["detected"] for row in probes),
                   false_markers=sum(row["detected"] and not row["marker"] for row in probes),
                   missing_reported_as_clear=sum(row["missing"] and row["returned_range"] is not None for row in probes),
                   missed_close=sum(row["near"] and (row["returned_range"] is None or row["returned_range"]>.7)
                                    for row in valid),
                   false_close=sum(not row["near"] and row["returned_range"] is not None and row["returned_range"]<=.7
                                   for row in valid),
                   p95_detector_ms=p95([row["compute_us"] for row in probes])/1000)
    args.output.write_text(json.dumps(dict(summary=summary, routes=rows, synthetic_vision=probes), indent=2)+"\n")
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
