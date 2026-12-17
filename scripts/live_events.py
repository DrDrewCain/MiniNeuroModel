from __future__ import annotations

import argparse
import json
import time
from dataclasses import asdict, replace
from pathlib import Path

import numpy as np
import torch

from scripts.live_stage_one import TUNING_EPISODE, Start, device_now, read_stream, seed_of
from src.world.live_learner import Config, create_learner, load_learner, save_learner, stream_set, watch_until
from src.world.live_memory import MemoryConfig, create_memory_learner, load_memory_learner, save_memory_learner
from src.world.live_memory import watch_until as memory_watch_until
from src.world.live_scores import best_rate, compared
from src.world.live_streams import EVENTS, SECONDS, Stream, episode_closed, episode_events, episode_stream
from src.world.live_scores import waits_in
from src.world.live_tuning import CITIES, FIRST_MOMENT, TUNING_WINDOW, against, kept_streams, per_stream, plain_cells, rate_cells, scored_of
from src.world.motion import load_motion

LONGEST = 32
CONTEXTS = (1, 4, 32)
RATES = (3e-4, 1e-3, 3e-3)
DRAWS = 10000
LOWER_RATE = 1e-4
GRID = (LOWER_RATE,) + RATES
VARIANTS = {"candidate": (True, False), "untrained": (False, False), "through": (True, True)}


def frames_path(folders: list[Path], city: str) -> Path | None:
    found = [f / "streams" / f"{city}-{TUNING_EPISODE}.npz" for f in folders]
    return next((p for p in found if p.exists()), None)


def events_path(folder: Path, city: str) -> Path:
    return folder / "events" / f"{city}-{TUNING_EPISODE}.npy"


def closed_path(folder: Path, city: str) -> Path:
    return folder / "closed" / f"{city}-{TUNING_EPISODE}.npy"


def closed_step(recordings: Path, folder: Path) -> dict[str, object]:
    (folder / "closed").mkdir(parents=True, exist_ok=True)
    built = []
    for city in CITIES:
        if closed_path(folder, city).exists():
            continue
        motion = load_motion([recordings / f"rover-{city}-{TUNING_EPISODE}.json.gz"])
        np.save(closed_path(folder, city), episode_closed([seq.rows for seq in motion.sequences], motion.fields, SECONDS))
        built.append(city)
    return {"built": built}


def with_oracle(folder: Path, stream: Stream, city: str) -> Stream:
    closed = np.load(closed_path(folder, city)).astype(np.float32)
    return replace(stream, frames=np.concatenate([stream.frames, closed[..., None]], axis=-1))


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


def run_step(folder: Path, old: Path, event: str, context: int, budget: float, name: str = "", starts: list[Start] | None = None,
             oracle: bool = False) -> dict[str, object]:
    chosen = starts or starts_for(RATES)
    config = Config(kind="raw", context=context, frame=97 if oracle else 96, measures=(event,))
    return learner_run(folder, old, name or run_name(event, context), chosen, config, [s.decode for s in chosen], budget, oracle)


JEPA_WIDTH = 32
JEPA_VARIANTS = {"candidate": ("latent", True, False, 0.5), "frozen": ("frozen", True, False, 0.0), "labels": ("latent", False, True, 0.0)}


def jepa_step(folder: Path, old: Path, variant: str, budget: float) -> dict[str, object]:
    kind, watch, through, decode = JEPA_VARIANTS[variant]
    config = Config(kind=kind, context=LONGEST, width=JEPA_WIDTH, latent=JEPA_WIDTH, watch=watch, through=through, measures=(EVENTS[1],), decode_now=decode > 0)
    starts = kept_starts(folder, GRID)
    return learner_run(folder, old, f"{EVENTS[1]}-jepa-{variant}", starts, config, [decode] * len(starts), budget)


def learner_run(folder: Path, old: Path, name: str, starts: list[Start], config: Config, decodes: list[float], budget: float, oracle: bool = False) -> dict[str, object]:
    began = time.monotonic()
    event = config.measures[0]
    place = folder / "runs" / name
    streams = [event_stream(folder, old, s.city, event) for s in starts]
    if oracle:
        streams = [with_oracle(folder, stream, s.city) for stream, s in zip(streams, starts, strict=True)]
    data = stream_set(streams, torch.float32, device_now(), (event,), FIRST_MOMENT)
    if (place / "state.pt").exists():
        learner = load_learner(place, data)
    else:
        learner = create_learner(config, data, [s.seed for s in starts], [s.rate for s in starts], decodes)
        place.mkdir(parents=True, exist_ok=True)
        (place / "setup.json").write_text(json.dumps({"config": asdict(config), "decodes": decodes, "starts": [asdict(s) for s in starts]}, indent=1) + "\n")
    first = learner.next_second
    watch_until(learner, data, SECONDS, budget - (time.monotonic() - began) - 15)
    save_learner(learner, place)
    spent = time.monotonic() - began
    return {"name": name, "from": first, "to": learner.next_second, "done": learner.next_second >= SECONDS, "seconds": round(spent, 1),
            "per_step_ms": round(1000 * spent / max(learner.next_second - first, 1), 1)}


def labels_step(folder: Path, old: Path, readout_rate: float, budget: float, chrono: bool = False) -> dict[str, object]:
    starts = kept_starts(folder, GRID)
    config = MemoryConfig(unroll=LONGEST, warmup=LONGEST, watch=False, through=True, measures=(EVENTS[1],), chrono=LONGEST if chrono else 0,
                          history_from=TUNING_WINDOW[0] if chrono else 0)
    name = f"{EVENTS[1]}-memory-{'chrono' if chrono else 'labels'}-r{readout_rate:g}"
    return memory_run(folder, old, name, config, starts, [readout_rate] * len(starts), [s.rate for s in starts], {"readout_rate": readout_rate}, budget)


def chrono_untrained_step(folder: Path, old: Path, budget: float) -> dict[str, object]:
    starts = kept_starts(folder, GRID)
    config = MemoryConfig(unroll=LONGEST, warmup=LONGEST, watch=False, through=False, measures=(EVENTS[1],), chrono=LONGEST, history_from=TUNING_WINDOW[0])
    rates = [s.rate for s in starts]
    return memory_run(folder, old, f"{EVENTS[1]}-memory-chrono-untrained", config, starts, rates, rates, {}, budget)


def memory_run(folder: Path, old: Path, name: str, config: MemoryConfig, starts: list[Start], rates: list[float], memory_rates: list[float],
               extra: dict[str, float], budget: float) -> dict[str, object]:
    began = time.monotonic()
    place = folder / "runs" / name
    data = stream_set([event_stream(folder, old, s.city, EVENTS[1]) for s in starts], torch.float32, device_now(), (EVENTS[1],), config.unroll + config.warmup - 1)
    if (place / "state.pt").exists():
        learner = load_memory_learner(place, data)
    else:
        learner = create_memory_learner(config, data, [s.seed for s in starts], rates, memory_rates)
        place.mkdir(parents=True, exist_ok=True)
        (place / "setup.json").write_text(json.dumps({"config": asdict(config), **extra, "starts": [asdict(s) for s in starts]}, indent=1) + "\n")
    first = learner.next_second
    memory_watch_until(learner, data, SECONDS, budget - (time.monotonic() - began) - 25)
    save_memory_learner(learner, place)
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


def run_cells(folder: Path, run: str, kept: list[str], truths: dict[str, np.ndarray], scored: dict[str, np.ndarray], forecasts_file: str = "forecasts.npy") -> dict[float, np.ndarray]:
    starts = [Start(**s) for s in json.loads((folder / "runs" / run / "setup.json").read_text())["starts"]]
    forecasts = np.load(folder / "runs" / run / forecasts_file).astype(np.float64)
    return rate_cells(forecasts, [(s.city, s.rate) for s in starts], kept, truths, scored)


def step_two_report(folder: Path, old: Path) -> dict[str, object]:
    kept = kept_cities(folder)
    streams = {city: event_stream(folder, old, city, EVENTS[1]) for city in kept}
    truths = {c: s.truths for c, s in streams.items()}
    scored = {c: scored_of(s) for c, s in streams.items()}
    raw = raw_grid(folder, kept, truths, scored)
    memory = {v: run_cells(folder, f"{EVENTS[1]}-memory-{v}", kept, truths, scored) for v in VARIANTS}
    plain = plain_cells(kept, truths, scored)
    opponents = {"numbers_alone": raw[1], "untrained_memory": memory["untrained"], "numbers_32s": raw[32], "plain_rate": plain}
    table = {name: {f"{r:g}": float(np.nanmean(v)) for r, v in cells.items()} for name, cells in
             {"candidate": memory["candidate"], "through": memory["through"], **opponents}.items()}
    return {"streams": kept, "brier": table, "candidate": {o: against(memory["candidate"], cells, DRAWS, 0) for o, cells in opponents.items()},
            "through": {o: against(memory["through"], cells, DRAWS, 0) for o, cells in opponents.items()},
            "candidate_vs_through": against(memory["candidate"], memory["through"], DRAWS, 0)}


def raw_grid(folder: Path, kept: list[str], truths: dict[str, np.ndarray], scored: dict[str, np.ndarray]) -> dict[int, dict[float, np.ndarray]]:
    return {context: {**run_cells(folder, run_name(EVENTS[1], context), kept, truths, scored),
                      **run_cells(folder, f"{run_name(EVENTS[1], context)}-lower", kept, truths, scored)} for context in (1, 32)}


def event_inputs(folder: Path, old: Path, event: str) -> tuple[list[str], dict[str, np.ndarray], dict[str, np.ndarray]]:
    streams = {city: event_stream(folder, old, city, event) for city in CITIES}
    scored = {c: scored_of(s) for c, s in streams.items()}
    return kept_streams(event, scored), {c: s.truths for c, s in streams.items()}, scored


def mean_of(cells: dict[float, np.ndarray]) -> dict[str, float]:
    return {f"{rate:g}": float(np.nanmean(v)) for rate, v in sorted(cells.items())}


def event_report(folder: Path, old: Path, event: str) -> dict[str, object]:
    kept, truths, scored = event_inputs(folder, old, event)
    cells = {context: run_cells(folder, run_name(event, context), kept, truths, scored) for context in CONTEXTS}
    plain = plain_cells(kept, truths, scored)
    return {"streams_kept": kept, "waits": {c: int(waits_in(scored[c][None], TUNING_WINDOW)[0]) for c in CITIES},
            "per_stream_c32_minus_c1": per_stream(cells[32], cells[1], kept), "brier": {f"c{c}": mean_of(cells[c]) for c in CONTEXTS},
            "plain_rate": float(np.nanmean(plain[0.0])),
            "c32_vs_c1": against(cells[32], cells[1], DRAWS, 0), "c32_vs_c4": against(cells[32], cells[4], DRAWS, 0),
            "c4_vs_c1": against(cells[4], cells[1], DRAWS, 0), "c1_vs_plain": against(cells[1], plain, DRAWS, 0)}


def labels_pairs(folder: Path, kept: list[str], truths: dict[str, np.ndarray], scored: dict[str, np.ndarray], forecasts_file: str) -> dict[str, np.ndarray]:
    found = {}
    for run in sorted((folder / "runs").glob(f"{EVENTS[1]}-memory-labels-r*")):
        if not (run / forecasts_file).exists():
            continue
        readout = float(json.loads((run / "setup.json").read_text())["readout_rate"])
        for memory_rate, errors in run_cells(folder, run.name, kept, truths, scored, forecasts_file).items():
            found[f"readout {readout:g}, memory {memory_rate:g}"] = errors
    return found


def best_pair(pairs: dict[str, np.ndarray]) -> str:
    return min(pairs, key=lambda k: float(np.nanmean(pairs[k])))


def pairs_of(folder: Path, pattern: str, kept: list[str], truths: dict[str, np.ndarray], scored: dict[str, np.ndarray],
             forecasts_file: str = "forecasts.npy") -> dict[str, np.ndarray]:
    found = {}
    for run in sorted((folder / "runs").glob(pattern)):
        if not (run / forecasts_file).exists():
            continue
        readout = float(json.loads((run / "setup.json").read_text())["readout_rate"])
        for memory_rate, errors in run_cells(folder, run.name, kept, truths, scored, forecasts_file).items():
            found[f"readout {readout:g}, memory {memory_rate:g}"] = errors
    return found


def interval(candidate: np.ndarray, opponent: np.ndarray) -> dict[str, object]:
    return compared(candidate, opponent, ["streams"] * len(candidate), 0.95, DRAWS, 0)


def best_cells(cells: dict[float, np.ndarray]) -> np.ndarray:
    return cells[best_rate(cells, np.ones(len(next(iter(cells.values()))), dtype=bool))]


def tries_report(folder: Path, old: Path) -> dict[str, object]:
    kept, truths, scored = event_inputs(folder, old, EVENTS[1])
    raw = raw_grid(folder, kept, truths, scored)
    plain = plain_cells(kept, truths, scored)
    opponents = {"plain_rate": best_cells(plain), "numbers_alone": best_cells(raw[1]), "numbers_32s": best_cells(raw[32])}
    out: dict[str, object] = {"streams": kept}
    pairs = pairs_of(folder, f"{EVENTS[1]}-memory-chrono-r*", kept, truths, scored)
    if pairs and (folder / "runs" / f"{EVENTS[1]}-memory-chrono-untrained" / "forecasts.npy").exists():
        chosen = best_pair(pairs)
        untrained = run_cells(folder, f"{EVENTS[1]}-memory-chrono-untrained", kept, truths, scored)
        fresh = pairs_of(folder, f"{EVENTS[1]}-memory-chrono-r*", kept, truths, scored, "fresh.npy")
        out["try_1"] = {"brier": {k: float(np.nanmean(v)) for k, v in pairs.items()}, "fresh_brier": {k: float(np.nanmean(v)) for k, v in fresh.items()},
                        "untrained": mean_of(untrained), "best": chosen,
                        "against": {**{o: interval(pairs[chosen], v) for o, v in opponents.items()}, "untrained": interval(pairs[chosen], best_cells(untrained))}}
    jepa = {v: run_cells(folder, f"{EVENTS[1]}-jepa-{v}", kept, truths, scored) for v in JEPA_VARIANTS if (folder / "runs" / f"{EVENTS[1]}-jepa-{v}" / "forecasts.npy").exists()}
    if "candidate" in jepa:
        grids = {"plain_rate": plain, "numbers_alone": raw[1], "numbers_32s": raw[32], **({"untrained_frozen": jepa["frozen"]} if "frozen" in jepa else {})}
        out["try_2"] = {"brier": {v: mean_of(c) for v, c in jepa.items()},
                        "candidate": {o: against(jepa["candidate"], g, DRAWS, 0) for o, g in grids.items()},
                        **({"labels": {o: against(jepa["labels"], g, DRAWS, 0) for o, g in grids.items()}} if "labels" in jepa else {})}
    return out


def checks_report(folder: Path, old: Path) -> dict[str, object]:
    kept, truths, scored = event_inputs(folder, old, EVENTS[1])
    raw = raw_grid(folder, kept, truths, scored)
    oracle = run_cells(folder, f"{run_name(EVENTS[1], 1)}-oracle", kept, truths, scored)
    plain = plain_cells(kept, truths, scored)
    out: dict[str, object] = {"streams": kept, "oracle": mean_of(oracle), "numbers_alone": mean_of(raw[1]), "numbers_32s": mean_of(raw[32]),
                              "plain_rate": float(np.nanmean(plain[0.0])), "oracle_vs_numbers_32s": against(oracle, raw[32], DRAWS, 0),
                              "oracle_vs_numbers_alone": against(oracle, raw[1], DRAWS, 0)}
    for file in ("forecasts.npy", "fresh.npy"):
        pairs = labels_pairs(folder, kept, truths, scored, file)
        if not pairs:
            continue
        chosen = best_pair(pairs)
        opponent = raw[32][best_rate(raw[32], np.ones(len(kept), dtype=bool))]
        out[f"labels_{file.split('.')[0]}"] = {"brier": {k: float(np.nanmean(v)) for k, v in pairs.items()}, "best": chosen,
                                              "vs_numbers_32s": compared(pairs[chosen], opponent, ["streams"] * len(kept), 0.95, DRAWS, 0),
                                              "vs_numbers_alone": compared(pairs[chosen], raw[1][best_rate(raw[1], np.ones(len(kept), dtype=bool))],
                                                                           ["streams"] * len(kept), 0.95, DRAWS, 0)}
    return out


def main() -> None:
    cli = argparse.ArgumentParser(description="Step 1: does a longer past help raw learning live on two events")
    cli.add_argument("--step", choices=("streams", "run", "score", "lower", "memory", "score-two", "closed", "oracle", "labels", "score-checks", "chrono",
                                        "chrono-untrained", "jepa", "score-tries"), required=True)
    cli.add_argument("--jepa", choices=tuple(JEPA_VARIANTS), default="candidate")
    cli.add_argument("--readout-rate", type=float, default=3e-4)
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
    elif args.step == "closed":
        result = closed_step(args.recordings, args.folder)
    elif args.step == "oracle":
        result = run_step(args.folder, args.old, EVENTS[1], 1, args.budget, f"{run_name(EVENTS[1], 1)}-oracle", kept_starts(args.folder, GRID), oracle=True)
    elif args.step == "labels":
        result = labels_step(args.folder, args.old, args.readout_rate, args.budget)
    elif args.step == "chrono":
        result = labels_step(args.folder, args.old, args.readout_rate, args.budget, chrono=True)
    elif args.step == "chrono-untrained":
        result = chrono_untrained_step(args.folder, args.old, args.budget)
    elif args.step == "jepa":
        result = jepa_step(args.folder, args.old, args.jepa, args.budget)
    elif args.step == "score-tries":
        result = tries_report(args.folder, args.old)
        (args.folder / "tries.json").write_text(json.dumps(result, indent=1) + "\n")
    elif args.step == "score-checks":
        result = checks_report(args.folder, args.old)
        (args.folder / "checks.json").write_text(json.dumps(result, indent=1) + "\n")
    elif args.step == "score-two":
        result = step_two_report(args.folder, args.old)
        (args.folder / "step-two.json").write_text(json.dumps(result, indent=1) + "\n")
    else:
        result = {event: event_report(args.folder, args.old, event) for event in EVENTS}
        (args.folder / "step-one.json").write_text(json.dumps(result, indent=1) + "\n")
    print(json.dumps(result, indent=1))


if __name__ == "__main__":
    main()
