"""Teach the steering pilot in real time from the curved route search, then test it alone."""
from __future__ import annotations

import argparse
import json
import math
import os
import sys
import time
from collections.abc import Sequence
from concurrent.futures import ProcessPoolExecutor
from hashlib import sha256
from pathlib import Path

from src.continual.robot_world import Box, Pose, advance, glide
from src.continual.sensor_stream import SensorModel
from src.continual.steering import (MOVES, PIVOTS, TEST_SEEDS, VALIDATION_SEEDS, Chooser, Layout, Observation, Pilot,
                                    default_config, describe, digest, drive, evaluation_layouts, reactive, replay_route,
                                    run_school, sense, summarize, verify)

ROOT = Path(__file__).resolve().parents[1]
WEIGHTS = ROOT / "data" / "robots-10" / "sonar-weights.json"
OUTPUT = ROOT.parents[1] / "bench-runs" / "edge-live-20261213" / "steering"
SOURCES = ("src/continual/robot_world.py", "src/continual/robot_scenarios.py", "src/continual/sensor_stream.py",
           "src/continual/steering.py", "data/robots-10/sonar-weights.json")
SPLITS = {"validation": VALIDATION_SEEDS, "test": TEST_SEEDS}
LATE = 96


def sources() -> dict[str, str]:
    return {name: sha256((ROOT / name).read_bytes()).hexdigest() for name in SOURCES}


def load_teacher_model(path: Path = WEIGHTS) -> SensorModel:
    data = json.loads(path.read_bytes())
    return SensorModel.restore(data["active"] if "active" in data else data)


class Search:
    def __init__(self, model: SensorModel):
        self.model = model
        self.calls = 0
        self.seconds = 0.

    def __call__(self, pose: Pose, goal: tuple[float, float], boxes: list[Box]) -> list[int]:
        started = time.perf_counter()
        route = glide(self.model, pose, boxes, goal, True)
        self.seconds += time.perf_counter() - started
        self.calls += 1
        return route


def checkpoints(text: str | None, routes: int) -> dict:
    if not text:
        return {}
    return {"checkpoints": sorted({0, routes} | {int(part) for part in text.split(",") if part.strip()})}


def train(args: argparse.Namespace) -> None:
    if args.output is None:
        raise SystemExit("Training needs --output")
    config = default_config(routes=args.routes, seed=args.seed, hidden=args.hidden, memory=args.memory,
                            sweep=not args.no_sweep,
                            init_seed=args.init_seed, rate=args.rate, variety=not args.no_variety, window=args.window,
                            warmup=args.warmup, files=sources(), **checkpoints(args.checkpoints, args.routes))
    args.output.mkdir(parents=True, exist_ok=True)
    search = Search(load_teacher_model())
    started = time.perf_counter()
    with (args.output / "telemetry.jsonl").open("w") as log:
        def on_route(record: dict, share: float, pilot: Pilot) -> None:
            steps = record["steps"]
            row = dict(route=record["route"], scenario=record["scenario"], seed=record["seed"],
                       variant=record["variant"], steps=steps,
                       agreement=round(record["agreed"] / steps, 4) if steps else None,
                       pilot_share=round(record["pilot_steps"] / steps, 4) if steps else None,
                       vetoes=record["vetoes"], reached=record["reached"], exact=record["exact"],
                       outcome=record["outcome"], plans=record["plans"],
                       moving_pivot_labels=record["moving_pivot_labels"], revision=pilot.revision,
                       takeover=round(share, 4), teacher_calls=search.calls, teacher_s=round(search.seconds, 3),
                       wall=round(time.perf_counter() - started, 3))
            log.write(json.dumps(row) + "\n")
            log.flush()

        audit, snapshots = run_school(config, search, on_route=on_route)
    wall = time.perf_counter() - started
    (args.output / "audit.json").write_text(json.dumps(audit, separators=(",", ":")) + "\n")
    (args.output / "checkpoints.json").write_text(json.dumps({str(k): v for k, v in snapshots.items()}) + "\n")
    summary = dict(audit["totals"], wall_s=round(wall, 1), steps_per_s=round(audit["totals"]["steps"] / wall, 2),
                   teacher_calls=search.calls, teacher_s=round(search.seconds, 1),
                   learner_s=round(wall - search.seconds, 1),
                   agreement=round(audit["totals"]["agreed"] / max(1, audit["totals"]["steps"]), 4),
                   parameters=Pilot.restore(audit["final"]).parameters(), final_sha256=digest(audit["final"]),
                   head=audit["head"])
    (args.output / "summary.json").write_text(json.dumps(summary, indent=2) + "\n")
    print(json.dumps(summary, indent=2))


def check(path: Path) -> None:
    audit = json.loads(path.read_text())
    recorded = audit.get("config", {}).get("files", {}) if isinstance(audit, dict) else {}
    current = sources()
    changed = [name for name, value in recorded.items() if current.get(name) != value]
    if changed:
        print(f"Source changed since the run: {', '.join(changed)}", file=sys.stderr)
    try:
        result = verify(audit, Search(load_teacher_model()))
    except ValueError as error:
        hint = f" (changed since the run: {', '.join(changed)})" if changed else ""
        raise SystemExit(f"Verification failed: {error}{hint}")
    print(json.dumps(dict(result, verified=True), indent=2))


def native_exact(codes: list[int], layout: Layout) -> bool:
    pose = layout.start
    for code in codes:
        _, after = advance(pose, code, layout.goal, list(layout.boxes))
        if after is None:
            return False
        pose = after
    return bool(codes) and pose[:2] == tuple(layout.goal)


def teacher_rows(split: str) -> list[dict]:
    path = OUTPUT / f"teacher-{split}.json"
    files = sources()
    rows: list[dict] = []
    if path.exists():
        cached = json.loads(path.read_text())
        if {k: v for k, v in cached["files"].items() if k != "src/continual/steering.py"} == {
                k: v for k, v in files.items() if k != "src/continual/steering.py"}:
            rows = cached["rows"]
    if not rows:
        search = Search(load_teacher_model())
        for layout in evaluation_layouts(SPLITS[split]):
            started = time.perf_counter()
            codes = search(layout.start, layout.goal, list(layout.boxes))
            row = describe(layout, replay_route(codes, layout))
            row.update(plan_ms=round((time.perf_counter() - started) * 1000, 1), route_codes=len(codes),
                       native_exact=native_exact(codes, layout))
            rows.append(row)
        OUTPUT.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(dict(files=files, rows=rows)) + "\n")
    for row in rows:
        row.update(rejected_moves=0, route_pivots_chosen=row["route_pivots"], route_pivots_fallback=0)
    return rows


class Recorder:
    def __init__(self, chooser: Chooser):
        self.chooser = chooser
        self.rankings: list[list[int]] = []

    def __call__(self, observation: Observation) -> list[int]:
        ranked = self.chooser(observation)
        self.rankings.append(ranked)
        return ranked


def episode_row(chooser: Chooser, layout: Layout) -> dict:
    recorder = Recorder(chooser)
    episode = drive(recorder, layout.start, layout.goal, list(layout.boxes))
    row = describe(layout, episode)
    moved = False
    rejected = chosen = fallback = 0
    for code, ranked in zip(episode.codes, recorder.rankings, strict=True):
        rejected += ranked.index(code)
        if code in PIVOTS and moved:
            chosen += code == ranked[0]
            fallback += code != ranked[0]
        moved = moved or code not in PIVOTS
    row.update(rejected_moves=rejected, route_pivots_chosen=chosen, route_pivots_fallback=fallback)
    return row


def evaluate_rows(chooser: Chooser, split: str) -> list[dict]:
    return [episode_row(chooser, layout) for layout in evaluation_layouts(SPLITS[split])]


def evaluate_state(state: dict, split: str) -> list[dict]:
    pilot = Pilot.restore(state)
    before = digest(pilot.state())
    rows = evaluate_rows(pilot.chooser(), split)
    if digest(pilot.state()) != before:
        raise RuntimeError("Evaluation changed the pilot")
    return rows


def evaluate_reactive(split: str) -> list[dict]:
    return evaluate_rows(reactive, split)


def extended(rows: Sequence[dict], reference: Sequence[dict]) -> dict:
    summary = summarize(rows, reference)
    for name, part in summary.items():
        group = [row for row in rows if name in ("overall", row["scenario"])]
        part.update(rejected_moves_per_route=round(sum(row["rejected_moves"] for row in group) / len(group), 3),
                    route_pivots_chosen=sum(row["route_pivots_chosen"] for row in group),
                    route_pivots_fallback=sum(row["route_pivots_fallback"] for row in group))
    return summary


def load_run(run: Path) -> tuple[dict, dict[str, dict]]:
    audit = json.loads((run / "audit.json").read_text())
    states = json.loads((run / "checkpoints.json").read_text())
    for name, state in states.items():
        if audit["checkpoints"].get(name) != digest(state):
            raise SystemExit(f"Checkpoint {name} does not match the audit")
    return audit, states


def table(summary: dict) -> str:
    lines = []
    for name, row in summary.items():
        lines.append(f"  {name:8} reach {row['reached']:2}/{row['routes']:2}  exact {row['exact']:2}  "
                     f"timeouts {row['timeouts']:2}  vetoed steps/route {row['vetoes_per_route']:6.2f}  "
                     f"rejected/route {row['rejected_moves_per_route']:6.2f}  route pivots {row['route_pivots']:4} "
                     f"({row['route_pivots_chosen']} chosen, {row['route_pivots_fallback']} fallback)  "
                     f"steps/teacher {row['steps_vs_teacher']}")
    return "\n".join(lines)


def curve(args: argparse.Namespace) -> None:
    audit, states = load_run(args.curve)
    reference = teacher_rows("validation")
    order = sorted(states, key=int)
    with ProcessPoolExecutor(max_workers=max(1, args.jobs)) as pool:
        results = list(pool.map(evaluate_state, [states[name] for name in order], ["validation"] * len(order)))
    points: dict[str, dict] = {}
    for name, rows in zip(order, results):
        points[name] = dict(summary=extended(rows, reference), rows=rows)
        print(f"after {name} routes\n{table(points[name]['summary'])}", flush=True)
    (args.curve / "curve.json").write_text(json.dumps(dict(config=audit["config"], points=points)) + "\n")


def late_spread(run: Path) -> dict:
    points = json.loads((run / "curve.json").read_text())["points"]
    late = sorted((int(name) for name in points if int(name) >= LATE), key=int)
    reach = [points[str(n)]["summary"]["overall"]["reached"] for n in late]
    pivots = [points[str(n)]["summary"]["overall"]["route_pivots"] for n in late]
    return dict(checkpoints=late, reached=reach, route_pivots=pivots,
                reach_mean=round(sum(reach) / len(reach), 2), reach_spread=max(reach) - min(reach),
                pivots_mean=round(sum(pivots) / len(pivots), 1), pivots_spread=max(pivots) - min(pivots))


def choose(runs: list[Path]) -> None:
    candidates = []
    for run in runs:
        audit, _ = load_run(run)
        candidates.append(dict(late_spread(run), run=str(run), parameters=Pilot.restore(audit["final"]).parameters(),
                               hidden=audit["config"]["hidden"], memory=audit["config"]["memory"],
                               sweep=audit["config"]["sweep"]))
    best = max(candidates, key=lambda c: c["reach_mean"])
    eligible = [c for c in candidates if c["reach_mean"] >= best["reach_mean"] - best["reach_spread"]]
    chosen = min(eligible, key=lambda c: (c["parameters"], c["pivots_mean"]))
    result = dict(rule=f"best late mean reach over checkpoints >= {LATE}; smallest model within the best run's "
                       "late reach spread; then fewer route pivots", best=best["run"], chosen=chosen["run"],
                  candidates=candidates)
    (OUTPUT / "selection.json").write_text(json.dumps(result, indent=2) + "\n")
    print(json.dumps(result, indent=2))


def compare(run: Path, split: str, target: Path, jobs: int) -> None:
    audit, _ = load_run(run)
    reference = teacher_rows(split)
    with ProcessPoolExecutor(max_workers=max(1, min(3, jobs))) as pool:
        trained = pool.submit(evaluate_state, audit["final"], split)
        untrained = pool.submit(evaluate_state, audit["initial"], split)
        rule = pool.submit(evaluate_reactive, split)
        rows = dict(pilot=trained.result(), untrained=untrained.result(), reactive=rule.result(), teacher=reference)
    summaries = {name: extended(group, reference) for name, group in rows.items()}
    failures = [dict(scenario=row["scenario"], seed=row["seed"], cause=row["cause"], closest=row["closest"],
                     cells_left=row["cells_left"], steps=row["steps"], trace=row["trace"])
                for row in rows["pilot"] if not row["reached"]]
    spread = late_spread(run) if (run / "curve.json").exists() else None
    result = dict(split=split, run=str(run), config=audit["config"], pilot_sha256=digest(audit["final"]),
                  parameters=Pilot.restore(audit["final"]).parameters(), validation_late_spread=spread,
                  summaries=summaries, failures=failures, rows=rows)
    target.write_text(json.dumps(result, indent=1) + "\n")
    for name, summary in summaries.items():
        print(f"{name}\n{table(summary)}")
    print(f"failing: {[(f['scenario'], f['seed'], f['cause']) for f in failures]}")
    if spread:
        print(f"validation late-checkpoint spread: {spread}")


def bench(args: argparse.Namespace) -> None:
    audit, _ = load_run(args.bench)
    layouts = evaluation_layouts(VALIDATION_SEEDS)
    observations: list[Observation] = []
    labels: list[int] = []
    for layout in layouts[::8]:
        pose = layout.start
        recent: tuple[int, ...] = ()
        for _ in range(60):
            seen = sense(pose, layout.goal, list(layout.boxes), recent)
            choice = reactive(seen)
            for code in choice:
                _, after = advance(pose, code, layout.goal, list(layout.boxes))
                if after is not None:
                    break
            if after is None:
                break
            observations.append(seen)
            labels.append(code)
            pose, recent = after, (recent + (code,))[-4:]
    pilot = Pilot.restore(audit["final"])
    decide_rounds, update_rounds = [], []
    for _ in range(9):
        started = time.perf_counter()
        for seen in observations:
            pilot.decide(seen)
        decide_rounds.append((time.perf_counter() - started) / len(observations) * 1e6)
        started = time.perf_counter()
        for seen, label in zip(observations, labels):
            pilot.learn(pilot.decide(seen), label)
        update_rounds.append((time.perf_counter() - started) / len(observations) * 1e6)
    decide_us, update_us = min(decide_rounds), min(update_rounds)
    started = time.perf_counter()
    layout = layouts[0]
    for _ in range(200):
        sense(layout.start, layout.goal, list(layout.boxes), ())
    sense_us = (time.perf_counter() - started) / 200 * 1e6
    result = dict(parameters=pilot.parameters(), observations=len(observations), decide_us=round(decide_us, 1),
                  decide_and_update_us=round(update_us, 1),
                  decide_median_us=round(sorted(decide_rounds)[len(decide_rounds) // 2], 1),
                  decide_and_update_median_us=round(sorted(update_rounds)[len(update_rounds) // 2], 1),
                  load_average=os.getloadavg()[0], simulated_sonar_scan_us=round(sense_us, 1),
                  moves=len(MOVES), weights_kib=round(pilot.parameters() * 8 / 1024, 1))
    print(json.dumps(result, indent=2))
    (args.bench / "bench.json").write_text(json.dumps(result, indent=2) + "\n")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--verify", type=Path, metavar="AUDIT", help="Re-run the stream and compare")
    mode.add_argument("--curve", type=Path, metavar="RUN", help="Validation learning curve over checkpoints")
    mode.add_argument("--validate", type=Path, metavar="RUN", help="Final pilot and baselines on validation")
    mode.add_argument("--final-test", type=Path, metavar="RUN", help="Final pilot and baselines on the benchmark")
    mode.add_argument("--bench", type=Path, metavar="RUN", help="Time decide and update on this machine")
    mode.add_argument("--choose", type=Path, nargs="+", metavar="RUN", help="Pick a model from validation curves")
    parser.add_argument("--output", type=Path)
    parser.add_argument("--routes", type=int, default=32)
    parser.add_argument("--seed", type=int, default=0)
    parser.add_argument("--hidden", type=int, default=0)
    parser.add_argument("--memory", type=int, default=2)
    parser.add_argument("--init-seed", type=int, default=0)
    parser.add_argument("--rate", type=float, default=.5)
    parser.add_argument("--window", type=int, default=400)
    parser.add_argument("--warmup", type=int, default=100)
    parser.add_argument("--checkpoints", type=str)
    parser.add_argument("--no-variety", action="store_true")
    parser.add_argument("--no-sweep", action="store_true")
    parser.add_argument("--jobs", type=int, default=1)
    args = parser.parse_args()
    if args.verify:
        check(args.verify)
    elif args.curve:
        curve(args)
    elif args.validate:
        compare(args.validate, "validation", args.output or args.validate / "validation.json", args.jobs)
    elif args.final_test:
        target = args.output or OUTPUT / "final-test.json"
        if target.exists():
            raise SystemExit(f"{target} exists. The final test runs once.")
        compare(args.final_test, "test", target, args.jobs)
    elif args.bench:
        bench(args)
    elif args.choose:
        choose(args.choose)
    else:
        if not math.isfinite(args.rate):
            raise SystemExit("Invalid rate")
        train(args)


if __name__ == "__main__":
    main()
