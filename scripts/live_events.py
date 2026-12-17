from __future__ import annotations

import argparse
import json
import time
from dataclasses import asdict, replace
from pathlib import Path

import numpy as np
import torch

from scripts.live_stage_one import TUNING_CITIES, TUNING_EPISODE, TUNING_WINDOW, Start, device_now, read_stream, seed_of
from src.world.live_learner import Config, create_learner, load_learner, save_learner, stream_set, watch_until
from src.world.live_memory import MemoryConfig, create_memory_learner, load_memory_learner, save_memory_learner
from src.world.live_memory import watch_until as memory_watch_until
from src.world.live_scores import best_rate, compared, plain_rate, waits_in, window_errors
from src.world.live_streams import EVENTS, SECONDS, Stream, episode_events, episode_stream
from src.world.motion import MOVING_STAGES, load_motion

MORE_CITIES = ("munich", "new-york", "rome", "san-diego", "san-francisco", "san-jose", "seattle", "shanghai", "singapore", "toronto", "vancouver", "washington")
CITIES = TUNING_CITIES + MORE_CITIES
LONGEST = 32
FIRST_MOMENT = LONGEST - 1
CONTEXTS = (1, 4, 32)
RATES = (3e-4, 1e-3, 3e-3)
MIN_WAITS = 10
DRAWS = 10000
LOWER_RATE = 1e-4
GRID = (LOWER_RATE,) + RATES
VARIANTS = {"candidate": (True, False), "untrained": (False, False), "through": (True, True)}


def frames_path(folders: list[Path], city: str) -> Path | None:
    found = [f / "streams" / f"{city}-{TUNING_EPISODE}.npz" for f in folders]
    return next((p for p in found if p.exists()), None)


def events_path(folder: Path, city: str) -> Path:
    return folder / "events" / f"{city}-{TUNING_EPISODE}.npy"


def streams_step(recordings: Path, folder: Path, old: Path, budget: float) -> dict[str, object]:
    began, built = time.monotonic(), []
    (folder / "streams").mkdir(parents=True, exist_ok=True)
    (folder / "events").mkdir(parents=True, exist_ok=True)
    for city in CITIES:
        has_frames, has_events = frames_path([old, folder], city) is not None, events_path(folder, city).exists()
        if has_frames and has_events:
            continue
        if time.monotonic() - began > budget:
            break
        motion = load_motion([recordings / f"rover-{city}-{TUNING_EPISODE}.json.gz"])
        rows = [seq.rows for seq in motion.sequences]
        if not has_frames:
            target = folder / "streams" / f"{city}-{TUNING_EPISODE}.npz"
            np.savez(target.with_suffix(".tmp.npz"), **asdict(episode_stream(rows, motion.fields, motion.privileged, SECONDS)))
            target.with_suffix(".tmp.npz").replace(target)
        if not has_events:
            np.save(events_path(folder, city).with_suffix(".tmp.npy"), episode_events(rows, motion.fields, SECONDS))
            events_path(folder, city).with_suffix(".tmp.npy").replace(events_path(folder, city))
        built.append(city)
    missing = [c for c in CITIES if frames_path([old, folder], c) is None or not events_path(folder, c).exists()]
    return {"built": built, "missing": missing, "seconds": round(time.monotonic() - began, 1)}


def event_stream(folder: Path, old: Path, city: str, event: str) -> Stream:
    place = frames_path([old, folder], city)
    if place is None:
        raise FileNotFoundError(f"no stream for {city}")
    stream = read_stream(place.parent.parent, city, TUNING_EPISODE)
    return replace(stream, truths=np.load(events_path(folder, city))[..., [EVENTS.index(event)]])


def run_name(event: str, context: int) -> str:
    return f"{event}-raw-c{context}"


def starts_for(rates: tuple[float, ...]) -> list[Start]:
    return [Start(f"{city}-{TUNING_EPISODE}-r{rate:g}", city, TUNING_EPISODE, "", seed_of(city, TUNING_EPISODE), rate, 0.0) for rate in rates for city in CITIES]


def run_step(folder: Path, old: Path, event: str, context: int, budget: float, name: str = "", starts: list[Start] | None = None) -> dict[str, object]:
    began = time.monotonic()
    name = name or run_name(event, context)
    place = folder / "runs" / name
    starts = starts or starts_for(RATES)
    data = stream_set([event_stream(folder, old, s.city, event) for s in starts], torch.float32, device_now(), (event,), FIRST_MOMENT)
    if (place / "state.pt").exists():
        learner = load_learner(place, data)
    else:
        config = Config(kind="raw", context=context, measures=(event,))
        learner = create_learner(config, data, [s.seed for s in starts], [s.rate for s in starts], [s.decode for s in starts])
        place.mkdir(parents=True, exist_ok=True)
        (place / "setup.json").write_text(json.dumps({"config": asdict(config), "starts": [asdict(s) for s in starts]}, indent=1) + "\n")
    first = learner.next_second
    watch_until(learner, data, SECONDS, budget - (time.monotonic() - began) - 15)
    save_learner(learner, place)
    spent = time.monotonic() - began
    return {"name": name, "from": first, "to": learner.next_second, "done": learner.next_second >= SECONDS, "seconds": round(spent, 1),
            "per_step_ms": round(1000 * spent / max(learner.next_second - first, 1), 1)}


def kept_cities(folder: Path) -> list[str]:
    found = json.loads((folder / "step-one.json").read_text())[EVENTS[1]]["streams_kept"]
    return [str(c) for c in found]


def kept_starts(folder: Path, rates: tuple[float, ...]) -> list[Start]:
    return [s for s in starts_for(rates) if s.city in kept_cities(folder)]


def memory_step(folder: Path, old: Path, variant: str, budget: float) -> dict[str, object]:
    began = time.monotonic()
    name = f"{EVENTS[1]}-memory-{variant}"
    place = folder / "runs" / name
    starts = kept_starts(folder, GRID)
    data = stream_set([event_stream(folder, old, s.city, EVENTS[1]) for s in starts], torch.float32, device_now(), (EVENTS[1],), FIRST_MOMENT)
    if (place / "state.pt").exists():
        learner = load_memory_learner(place, data)
    else:
        watch, through = VARIANTS[variant]
        config = MemoryConfig(unroll=LONGEST, watch=watch, through=through, measures=(EVENTS[1],))
        learner = create_memory_learner(config, data, [s.seed for s in starts], [s.rate for s in starts])
        place.mkdir(parents=True, exist_ok=True)
        (place / "setup.json").write_text(json.dumps({"config": asdict(config), "starts": [asdict(s) for s in starts]}, indent=1) + "\n")
    first = learner.next_second
    memory_watch_until(learner, data, SECONDS, budget - (time.monotonic() - began) - 25)
    save_memory_learner(learner, place)
    spent = time.monotonic() - began
    return {"name": name, "from": first, "to": learner.next_second, "done": learner.next_second >= SECONDS, "seconds": round(spent, 1),
            "per_step_ms": round(1000 * spent / max(learner.next_second - first, 1), 1)}


def run_cells(folder: Path, run: str, kept: list[str], truths: dict[str, np.ndarray], scored: dict[str, np.ndarray]) -> dict[float, np.ndarray]:
    starts = [Start(**s) for s in json.loads((folder / "runs" / run / "setup.json").read_text())["starts"]]
    forecasts = np.load(folder / "runs" / run / "forecasts.npy").astype(np.float64)
    found: dict[float, dict[str, float]] = {}
    for k, start in enumerate(starts):
        if start.city in kept:
            error = window_errors(forecasts[k: k + 1], truths[start.city][None], scored[start.city][None], *TUNING_WINDOW, 0)[0]
            found.setdefault(start.rate, {})[start.city] = float(error)
    return {rate: np.array([errors[c] for c in kept]) for rate, errors in found.items()}


def against(candidate: dict[float, np.ndarray], opponent: dict[float, np.ndarray]) -> dict[str, object]:
    keep = np.ones(len(next(iter(candidate.values()))), dtype=bool)
    mine, theirs = best_rate(candidate, keep), best_rate(opponent, keep)
    return {"best": interval_of(candidate[mine], opponent[theirs], keep), "rates": [mine, theirs],
            "matched": {f"{rate:g}": interval_of(candidate[rate], opponent[rate], keep) for rate in GRID if rate in candidate and rate in opponent}}


def step_two_report(folder: Path, old: Path) -> dict[str, object]:
    kept = kept_cities(folder)
    streams = {city: event_stream(folder, old, city, EVENTS[1]) for city in kept}
    truths = {c: s.truths for c, s in streams.items()}
    scored = {c: scored_of(s) for c, s in streams.items()}
    raw = {context: {**run_cells(folder, run_name(EVENTS[1], context), kept, truths, scored),
                     **run_cells(folder, f"{run_name(EVENTS[1], context)}-lower", kept, truths, scored)} for context in (1, 32)}
    memory = {v: run_cells(folder, f"{EVENTS[1]}-memory-{v}", kept, truths, scored) for v in VARIANTS}
    plain = {0.0: np.array([float(window_errors(plain_rate(truths[c][None], scored[c][None]), truths[c][None], scored[c][None], *TUNING_WINDOW, 0)[0])
                            for c in kept])}
    opponents = {"numbers_alone": raw[1], "untrained_memory": memory["untrained"], "numbers_32s": raw[32], "plain_rate": plain}
    table = {name: {f"{r:g}": float(np.nanmean(v)) for r, v in cells.items()} for name, cells in
             {"candidate": memory["candidate"], "through": memory["through"], **opponents}.items()}
    return {"streams": kept, "brier": table, "candidate": {o: against(memory["candidate"], cells) for o, cells in opponents.items()},
            "through": {o: against(memory["through"], cells) for o, cells in opponents.items()},
            "candidate_vs_through": against(memory["candidate"], memory["through"])}


def scored_of(stream: Stream) -> np.ndarray:
    out: np.ndarray = stream.valid & (np.arange(len(stream.valid))[:, None] >= FIRST_MOMENT) & np.isin(stream.stage, MOVING_STAGES) & np.isfinite(stream.truths[..., 0])
    return out


def interval_of(candidate: np.ndarray, opponent: np.ndarray, keep: np.ndarray) -> dict[str, object]:
    return compared(candidate[keep], opponent[keep], ["streams"] * int(keep.sum()), 0.95, DRAWS, 0)


def event_report(folder: Path, old: Path, event: str) -> dict[str, object]:
    streams = [event_stream(folder, old, city, event) for city in CITIES]
    truths = np.stack([s.truths for s in streams])
    scored = np.stack([scored_of(s) for s in streams])
    waits = waits_in(scored, TUNING_WINDOW)
    keep = waits >= MIN_WAITS if event == "opens_5" else scored[:, TUNING_WINDOW[0]: TUNING_WINDOW[1]].any(axis=(1, 2))
    cells: dict[int, dict[float, np.ndarray]] = {}
    for context in CONTEXTS:
        forecasts = np.load(folder / "runs" / run_name(event, context) / "forecasts.npy").astype(np.float64)
        cells[context] = {rate: window_errors(forecasts[k * len(CITIES): (k + 1) * len(CITIES)], truths, scored, *TUNING_WINDOW, 0) for k, rate in enumerate(RATES)}
    plain = window_errors(plain_rate(truths, scored), truths, scored, *TUNING_WINDOW, 0)
    best = {context: best_rate(cells[context], keep) for context in CONTEXTS}
    chosen = {context: cells[context][best[context]] for context in CONTEXTS}
    return {"streams_kept": [c for c, k in zip(CITIES, keep, strict=True) if k], "waits": dict(zip(CITIES, waits.tolist(), strict=True)),
            "brier": {f"c{context}": {f"{rate:g}": float(np.nanmean(cells[context][rate][keep])) for rate in RATES} for context in CONTEXTS},
            "plain_rate": float(np.nanmean(plain[keep])), "best_rate": {f"c{c}": best[c] for c in CONTEXTS},
            "c32_vs_c1": interval_of(chosen[32], chosen[1], keep), "c32_vs_c4": interval_of(chosen[32], chosen[4], keep),
            "c4_vs_c1": interval_of(chosen[4], chosen[1], keep), "c1_vs_plain": interval_of(chosen[1], plain, keep),
            "c32_vs_c1_matched": {f"{rate:g}": interval_of(cells[32][rate], cells[1][rate], keep) for rate in RATES},
            "per_stream_c32_minus_c1": {c: (None if not k else float(chosen[32][i] - chosen[1][i])) for i, (c, k) in enumerate(zip(CITIES, keep, strict=True))}}


def main() -> None:
    cli = argparse.ArgumentParser(description="Step 1: does a longer past help raw learning live on two events")
    cli.add_argument("--step", choices=("streams", "run", "score", "lower", "memory", "score-two"), required=True)
    cli.add_argument("--folder", type=Path, default=Path("data/live-02"))
    cli.add_argument("--old", type=Path, default=Path("data/live-01"))
    cli.add_argument("--recordings", type=Path, default=Path("data/motion-02"))
    cli.add_argument("--budget", type=float, default=200.0)
    cli.add_argument("--event", choices=EVENTS, default=EVENTS[1])
    cli.add_argument("--context", type=int, choices=CONTEXTS, default=1)
    cli.add_argument("--variant", choices=tuple(VARIANTS), default="candidate")
    args = cli.parse_args()
    result: dict[str, object]
    if args.step == "streams":
        result = streams_step(args.recordings, args.folder, args.old, args.budget)
    elif args.step == "run":
        result = run_step(args.folder, args.old, args.event, args.context, args.budget)
    elif args.step == "lower":
        result = run_step(args.folder, args.old, EVENTS[1], args.context, args.budget, f"{run_name(EVENTS[1], args.context)}-lower",
                          kept_starts(args.folder, (LOWER_RATE,)))
    elif args.step == "memory":
        result = memory_step(args.folder, args.old, args.variant, args.budget)
    elif args.step == "score-two":
        result = step_two_report(args.folder, args.old)
        (args.folder / "step-two.json").write_text(json.dumps(result, indent=1) + "\n")
    else:
        result = {event: event_report(args.folder, args.old, event) for event in EVENTS}
        (args.folder / "step-one.json").write_text(json.dumps(result, indent=1) + "\n")
    print(json.dumps(result, indent=1))


if __name__ == "__main__":
    main()
