from __future__ import annotations

import argparse
import json
import time
import zlib
from dataclasses import asdict, dataclass
from pathlib import Path

import numpy as np
import torch

from scripts.readouts_experiment import HELD
from src.world.live_learner import Config, create_learner, load_learner, save_learner, stream_set, watch_until
from src.world.live_scores import first_low_rank, plain_rate, stage_one_report, window_errors
from src.world.live_streams import SECONDS, SWITCH, Stream, episode_stream, switched_stream
from src.world.motion import MOVING_STAGES, load_motion

STARTS = tuple(range(1, 21))
TUNING_CITIES = ("amsterdam", "bangkok", "barcelona", "beijing", "berlin", "cairo", "chicago-downtown", "hong-kong", "las-vegas", "los-angeles", "miami", "moscow")
TUNING_EPISODE = 3
PAIRS = (("boston", "kyiv"), ("kyiv", "mexico-city"), ("mexico-city", "sydney"), ("sydney", "boston"))
TUNING_WINDOW = (1800, 3592)
DRAWS = 10000


@dataclass(frozen=True)
class Start:
    name: str
    city: str
    episode: int
    switched_to: str
    seed: int
    rate: float
    decode: float


def seed_of(city: str, episode: int) -> int:
    return zlib.crc32(f"{city}-{episode}".encode()) % 1_000_000


def stream_path(folder: Path, city: str, episode: int) -> Path:
    return folder / "streams" / f"{city}-{episode}.npz"


def streams_step(recordings: Path, folder: Path, budget: float) -> dict[str, object]:
    began, built = time.monotonic(), []
    wanted = [(city, s) for city in HELD for s in STARTS] + [(city, TUNING_EPISODE) for city in TUNING_CITIES]
    (folder / "streams").mkdir(parents=True, exist_ok=True)
    for city, episode in wanted:
        path = stream_path(folder, city, episode)
        if path.exists():
            continue
        if time.monotonic() - began > budget:
            break
        motion = load_motion([recordings / f"rover-{city}-{episode}.json.gz"])
        stream = episode_stream([seq.rows for seq in motion.sequences], motion.fields, motion.privileged, SECONDS)
        np.savez(path.with_suffix(".tmp.npz"), **asdict(stream))
        path.with_suffix(".tmp.npz").replace(path)
        built.append(path.name)
    missing = [f"{c}-{e}" for c, e in wanted if not stream_path(folder, c, e).exists()]
    return {"built": len(built), "missing": len(missing), "seconds": round(time.monotonic() - began, 1)}


def read_stream(folder: Path, city: str, episode: int) -> Stream:
    with np.load(stream_path(folder, city, episode)) as z:
        return Stream(frames=z["frames"], truths=z["truths"], baselines=z["baselines"], stage=z["stage"], pace=z["pace"], valid=z["valid"])


def held_starts(rate: float, decode: float) -> list[Start]:
    plain = [Start(f"{city}-{s}", city, s, "", seed_of(city, s), rate, decode) for city in HELD for s in STARTS]
    switched = [Start(f"{a}-to-{b}-{s}", a, s, b, seed_of(a, s), rate, decode) for a, b in PAIRS for s in STARTS]
    return plain + switched


def tuning_starts(rates: list[float], decodes: list[float]) -> list[Start]:
    return [Start(f"{city}-{TUNING_EPISODE}-r{rate:g}-m{decode:g}", city, TUNING_EPISODE, "", seed_of(city, TUNING_EPISODE), rate, decode)
            for rate in rates for decode in decodes for city in TUNING_CITIES]


def streams_for(folder: Path, starts: list[Start]) -> list[Stream]:
    found = []
    for start in starts:
        first = read_stream(folder, start.city, start.episode)
        found.append(switched_stream(first, read_stream(folder, start.switched_to, start.episode), SWITCH) if start.switched_to else first)
    return found


def device_now() -> torch.device:
    return torch.device("mps") if torch.backends.mps.is_available() else torch.device("cpu")


def run_step(folder: Path, name: str, starts: list[Start] | None, config: Config | None, budget: float) -> dict[str, object]:
    began = time.monotonic()
    place = folder / "runs" / name
    if (place / "state.pt").exists():
        setup = json.loads((place / "setup.json").read_text())
        starts = [Start(**s) for s in setup["starts"]]
    elif starts is None or config is None:
        raise ValueError(f"{name} has no saved state and no setup was given")
    data = stream_set(streams_for(folder, starts), torch.float32, device_now())
    if (place / "state.pt").exists():
        learner = load_learner(place, data)
    else:
        assert config is not None
        learner = create_learner(config, data, [s.seed for s in starts], [s.rate for s in starts], [s.decode for s in starts])
        place.mkdir(parents=True, exist_ok=True)
        (place / "setup.json").write_text(json.dumps({"config": asdict(config), "starts": [asdict(s) for s in starts]}, indent=1) + "\n")
    first = learner.next_second
    watch_until(learner, data, SECONDS, budget - (time.monotonic() - began) - 15)
    save_learner(learner, place)
    watched = learner.next_second - first
    spent = time.monotonic() - began
    return {"name": name, "from": first, "to": learner.next_second, "done": learner.next_second >= SECONDS, "seconds": round(spent, 1),
            "per_step_ms": round(1000 * spent / max(watched, 1), 1)}


def scored_of(stream_stage: np.ndarray, valid: np.ndarray) -> np.ndarray:
    out: np.ndarray = valid & np.isin(stream_stage, MOVING_STAGES)
    return out


def tuning_score(folder: Path, name: str) -> dict[str, float]:
    place = folder / "runs" / name
    starts = [Start(**s) for s in json.loads((place / "setup.json").read_text())["starts"]]
    streams = streams_for(folder, starts)
    forecasts = np.load(place / "forecasts.npy")
    truths = np.stack([s.truths for s in streams])
    scored = np.stack([scored_of(s.stage, s.valid) for s in streams])
    errors = window_errors(forecasts, truths, scored, *TUNING_WINDOW, 0)
    out: dict[str, list[float]] = {}
    for start, error in zip(starts, errors, strict=True):
        out.setdefault(f"r{start.rate:g}-m{start.decode:g}", []).append(float(error))
    return {k: float(np.mean(v)) for k, v in out.items()}


HELD_RUNS = {"cold": "held-cold-ii", "cold_i": "held-cold-i", "raw": "held-raw", "untrained_frozen": "held-frozen"}


def health_summary(health: list[dict[str, object]], plain: int) -> dict[str, object]:
    first = health[0]["rank"] if health else []
    lows = first_low_rank(health, len(first) if isinstance(first, list) else 0, 16.0)[:plain]
    picked = {}
    for record in health:
        minute = record["minute"]
        ranks, spreads = record["rank"], record["spread"]
        if minute in (1, 2, 5, 10, 30, 60) and isinstance(ranks, list) and isinstance(spreads, list):
            picked[str(minute)] = {"median_rank": float(np.nanmedian(ranks[:plain])), "median_spread": float(np.nanmedian(spreads[:plain]))}
    return {"collapsed_starts": sum(m is not None for m in lows), "first_collapse_minutes": [m for m in lows if m is not None], "by_minute": picked}


def score_step(folder: Path) -> dict[str, object]:
    starts = [Start(**s) for s in json.loads((folder / "runs" / HELD_RUNS["cold"] / "setup.json").read_text())["starts"]]
    streams = streams_for(folder, starts)
    truths = np.stack([s.truths for s in streams])
    scored = np.stack([scored_of(s.stage, s.valid) for s in streams])
    forecasts = {name: np.load(folder / "runs" / run / "forecasts.npy").astype(np.float64) for name, run in HELD_RUNS.items()}
    forecasts["constant_velocity"] = np.stack([s.baselines for s in streams])
    forecasts["plain_rate"] = plain_rate(truths, scored)
    plain = [s for s in starts if not s.switched_to]
    switched = [s for s in starts if s.switched_to]
    partner = [HELD.index(s.switched_to) * len(STARTS) + s.episode - 1 for s in switched]
    report = stage_one_report(forecasts, truths, scored, [s.city for s in plain], [f"{s.city}-to-{s.switched_to}" for s in switched], partner, DRAWS, 0)
    health = {}
    for name in ("cold", "cold_i", "untrained_frozen"):
        state = torch.load(folder / "runs" / HELD_RUNS[name] / "state.pt", weights_only=False)
        health[name] = health_summary(json.loads(state["health"]), len(plain))
    report["health"] = health
    (folder / "stage-one.json").write_text(json.dumps(report, indent=1) + "\n")
    return report


def main() -> None:
    cli = argparse.ArgumentParser(description="Stage one of learning the latent live")
    cli.add_argument("--step", choices=("streams", "run", "tune-score", "score"), required=True)
    cli.add_argument("--folder", type=Path, default=Path("data/live-01"))
    cli.add_argument("--recordings", type=Path, default=Path("data/motion-02"))
    cli.add_argument("--budget", type=float, default=200.0)
    cli.add_argument("--name")
    cli.add_argument("--set", choices=("held", "tuning"), default="held")
    cli.add_argument("--kind", choices=("latent", "raw", "frozen"), default="latent")
    cli.add_argument("--context", type=int, default=4)
    cli.add_argument("--rates", type=float, nargs="+", default=[1e-3])
    cli.add_argument("--decodes", type=float, nargs="+", default=[0.0])
    cli.add_argument("--through", action="store_true")
    cli.add_argument("--no-watch", action="store_true")
    cli.add_argument("--sigreg-batch", type=int, default=0)
    cli.add_argument("--latent", type=int, default=128)
    args = cli.parse_args()
    result: dict[str, object]
    if args.step == "streams":
        result = streams_step(args.recordings, args.folder, args.budget)
    elif args.step == "tune-score":
        result = dict(tuning_score(args.folder, args.name))
    elif args.step == "score":
        result = score_step(args.folder)
    else:
        config = Config(kind=args.kind, context=args.context, latent=args.latent, through=args.through, watch=not args.no_watch, sigreg_batch=args.sigreg_batch)
        starts = tuning_starts(args.rates, args.decodes) if args.set == "tuning" else held_starts(args.rates[0], args.decodes[0])
        result = run_step(args.folder, args.name, starts, config, args.budget)
    print(json.dumps(result, indent=1))


if __name__ == "__main__":
    main()
