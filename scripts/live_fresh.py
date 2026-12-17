from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import subprocess
import time
from collections.abc import Sequence
from dataclasses import asdict, replace
from pathlib import Path

import numpy as np
import torch

from scripts.live_stage_one import Start, device_now, read_stream, seed_of
from src.world.live_learner import Config, Learner, create_learner, final_weights, load_learner, save_learner, stream_set, watch_until
from src.world.live_scores import compared, waits_in
from src.world.live_streams import EVENTS, SECONDS, Stream, episode_closed, episode_events, episode_stream
from src.world.live_tuning import (CROSSING, FIRST_MOMENT, TUNING_WINDOW, cells_in, count_table, kept_streams, pick_early, plain_cells, scored_of,
                                   stream_groups)
from src.world.motion import load_motion
from src.world.trips import Matrix

KEPT_CITIES = ("amsterdam", "bangkok", "barcelona", "berlin", "chicago-downtown", "hong-kong", "las-vegas", "los-angeles", "miami", "new-york", "rome", "san-diego",
               "san-francisco", "san-jose", "seattle", "shanghai", "toronto", "vancouver", "washington")
FRESH = tuple((city, 31) for city in KEPT_CITIES) + (("dubai", 1), ("istanbul", 1), ("london", 1))
CODE_FILES = ("src/world/live_learner.py", "src/world/live_streams.py", "src/world/live_tuning.py", "scripts/live_fresh.py")
SELECTION_WINDOW = (60, 1800)
READOUT_RATES = (1e-4, 3e-4, 1e-3, 3e-3)
ENCODER_RATES = (3e-5, 1e-4, 3e-4)
FIXED_ENCODER = 1e-4
TENTS = 12
CONTEXT = 32
DECODE = 0.5
DRAWS = 10000
DISK_LIMIT = 10 ** 9
FREE_FLOOR = 10 * 10 ** 9
GATE = 0.01
GROUPS = {"oracle": 1, "numbers": 1, "raw32": 4, "twin": 2, "candidate": 11}
CONFIGS = {
    "oracle": Config(kind="raw", context=1, frame=97, measures=(CROSSING,), tents=TENTS),
    "numbers": Config(kind="raw", context=1, measures=(CROSSING,), tents=TENTS),
    "raw32": Config(kind="raw", context=CONTEXT, measures=(CROSSING,), tents=TENTS),
    "twin": Config(kind="frozen", context=CONTEXT, watch=False, measures=(CROSSING,), tents=TENTS, scale_latent=True),
    "candidate": Config(kind="latent", context=CONTEXT, measures=(CROSSING,), tents=TENTS, scale_latent=True, decode_now=True),
}


def code_hash() -> dict[str, str]:
    root = Path(__file__).resolve().parents[1]
    commit = subprocess.run(["git", "rev-parse", "HEAD"], cwd=root, capture_output=True, text=True, check=True).stdout.strip()
    return {"commit": commit, "sha256": hashlib.sha256(b"".join((root / f).read_bytes() for f in CODE_FILES)).hexdigest()}


def signal_of_rows(rows: list[Matrix], fields: Sequence[str]) -> np.ndarray:
    column = fields.index("crossing_signal")
    found: np.ndarray = np.stack([table[:SECONDS, column] > 0.5 for table in rows], axis=1)
    return found


def name_of(city: str, episode: int) -> str:
    return f"{city}-{episode}"


def side_path(folder: Path, kind: str, name: str) -> Path:
    return folder / kind / f"{name}.npy"


def streams_step(recordings: Path, folder: Path) -> dict[str, object]:
    built = []
    for kind in ("streams", "events", "closed", "signal"):
        (folder / kind).mkdir(parents=True, exist_ok=True)
    for city, episode in FRESH:
        name = name_of(city, episode)
        if side_path(folder, "signal", name).exists():
            continue
        motion = load_motion([recordings / f"rover-{name}.json.gz"])
        rows = [seq.rows for seq in motion.sequences]
        target = folder / "streams" / f"{name}.npz"
        np.savez(target.with_suffix(".tmp.npz"), **asdict(episode_stream(rows, motion.fields, motion.privileged, SECONDS)))
        target.with_suffix(".tmp.npz").replace(target)
        np.save(side_path(folder, "events", name), episode_events(rows, motion.fields, SECONDS))
        np.save(side_path(folder, "closed", name), episode_closed(rows, motion.fields, SECONDS))
        np.save(side_path(folder, "signal", name), signal_of_rows(rows, motion.fields))
        built.append(name)
    return {"built": built}


def fresh_stream(folder: Path, city: str, episode: int, oracle: bool = False) -> Stream:
    name = name_of(city, episode)
    stream = read_stream(folder, city, episode)
    stream = replace(stream, truths=np.load(side_path(folder, "events", name))[..., [EVENTS.index(CROSSING)]])
    if not oracle:
        return stream
    closed = np.load(side_path(folder, "closed", name)).astype(np.float32)
    return replace(stream, frames=np.concatenate([stream.frames, closed[..., None]], axis=-1))


def kept_step(folder: Path) -> dict[str, object]:
    streams = {name_of(c, e): fresh_stream(folder, c, e) for c, e in FRESH}
    scored = {name: scored_of(s) for name, s in streams.items()}
    kept = kept_streams(CROSSING, scored)
    waits = {name: int(waits_in(found[None], TUNING_WINDOW)[0]) for name, found in scored.items()}
    readback = sorted(kept, key=lambda name: (-waits[name], name))[:2]
    found: dict[str, object] = {"kept": kept, "waits": waits, "left_out": [n for n in streams if n not in kept], "readback": readback}
    (folder / "kept.json").write_text(json.dumps(found, indent=1) + "\n")
    return found


def kept_of(folder: Path) -> list[tuple[str, int]]:
    names = json.loads((folder / "kept.json").read_text())["kept"]
    return [(c, e) for c, e in FRESH if name_of(c, e) in names]


def starts_of(variant: str, streams: list[tuple[str, int]]) -> tuple[list[Start], list[float]]:
    pairs = [(e, r) for e in ENCODER_RATES for r in READOUT_RATES] if variant == "candidate" else [(r, r) for r in READOUT_RATES]
    decode = DECODE if variant == "candidate" else 0.0
    starts = [Start(f"{name_of(c, e)}-e{enc:g}-r{read:g}", c, e, "", seed_of(c, e), enc, decode) for enc, read in pairs for c, e in streams]
    return starts, [read for _, read in pairs for _ in streams]


def folder_bytes(folder: Path) -> int:
    return sum(f.stat().st_size for f in folder.rglob("*") if f.is_file())


def state_bytes(learner: Learner) -> int:
    return sum(3 * v.numel() * v.element_size() for v in learner.params.values()) + sum(v.numel() * v.element_size() for v in learner.fixed.values())


def free_bytes(folder: Path) -> int:
    return shutil.disk_usage(folder).free


def run_step(folder: Path, variant: str, group: int, budget: float) -> dict[str, object]:
    began = time.monotonic()
    if free_bytes(folder) < FREE_FLOOR:
        return {"stopped": "less than 10 GB free on the disk", "free": free_bytes(folder)}
    groups = stream_groups([name_of(c, e) for c, e in kept_of(folder)], GROUPS[variant])
    members = [(c, e) for c, e in kept_of(folder) if name_of(c, e) in groups[group]]
    place = folder / "runs" / variant / f"group-{group}-of-{len(groups)}"
    if (place / "forecasts.npy").exists():
        return {"name": place.name, "done": True, "skipped": True}
    starts, readout_rates = starts_of(variant, members)
    config = CONFIGS[variant]
    data = stream_set([fresh_stream(folder, s.city, s.episode, variant == "oracle") for s in starts], torch.float32, device_now(), (CROSSING,), FIRST_MOMENT)
    partial = place.parent / "partial" / place.name
    if (partial / "state.pt").exists():
        learner = load_learner(partial, data)
    else:
        learner = create_learner(config, data, [s.seed for s in starts], [s.rate for s in starts], [s.decode for s in starts], readout_rates)
    first = learner.next_second
    watch_until(learner, data, SECONDS, budget - (time.monotonic() - began) - 15)
    spent = time.monotonic() - began
    report = {"name": f"{variant}/{place.name}", "from": first, "to": learner.next_second, "done": learner.next_second >= SECONDS, "seconds": round(spent, 1),
              "per_step_ms": round(1000 * spent / max(learner.next_second - first, 1), 1), "starts": len(starts)}
    if learner.next_second < SECONDS:
        if folder_bytes(folder) + state_bytes(learner) > DISK_LIMIT:
            return {**report, "kept": "nothing, its state would pass 1 GB"}
        save_learner(learner, partial)
        return report
    place.mkdir(parents=True, exist_ok=True)
    readback = json.loads((folder / "kept.json").read_text())["readback"]
    picked = [k for k, s in enumerate(starts) if name_of(s.city, s.episode) in readback]
    if picked:
        torch.save(final_weights(learner, picked), place / "weights.pt")
    (place / "setup.json").write_text(json.dumps({"config": asdict(config), "starts": [asdict(s) for s in starts], "readout_rates": readout_rates,
                                                  "code": code_hash(), "weights_for": [starts[k].name for k in picked]}, indent=1) + "\n")
    np.save(place / "forecasts.npy", learner.forecasts)
    if partial.exists():
        shutil.rmtree(partial)
    return report


def inputs_of(folder: Path) -> tuple[list[str], dict[str, np.ndarray], dict[str, np.ndarray]]:
    kept = kept_of(folder)
    streams = {name_of(c, e): fresh_stream(folder, c, e) for c, e in kept}
    return list(streams), {n: s.truths for n, s in streams.items()}, {n: scored_of(s) for n, s in streams.items()}


def variant_cells(folder: Path, variant: str, names: list[str], truths: dict[str, np.ndarray], scored: dict[str, np.ndarray],
                  window: tuple[int, int]) -> dict[tuple[float, float], np.ndarray]:
    groups = [g for g in sorted((folder / "runs" / variant).glob("group-*")) if (g / "forecasts.npy").exists()]
    if len(groups) != len(stream_groups(names, GROUPS[variant])):
        return {}
    setups = [json.loads((g / "setup.json").read_text()) for g in groups]
    forecasts = np.concatenate([np.load(g / "forecasts.npy").astype(np.float64) for g in groups])
    starts = [(Start(**s), r) for setup in setups for s, r in zip(setup["starts"], setup["readout_rates"], strict=True)]
    return cells_in(forecasts, [(name_of(s.city, s.episode), (s.rate, r)) for s, r in starts], names, truths, scored, window)


def table_cells(folder: Path, names: list[str], truths: dict[str, np.ndarray], scored: dict[str, np.ndarray], window: tuple[int, int]) -> np.ndarray:
    found = [count_table(np.load(side_path(folder, "closed", n)), np.load(side_path(folder, "signal", n)), np.nan_to_num(truths[n][..., 0]), scored[n]) for n in names]
    return cells_in(np.stack(found)[..., None], [(n, 0.0) for n in names], names, truths, scored, window)[0.0]


def chosen(early: dict[tuple[float, float], np.ndarray], late: dict[tuple[float, float], np.ndarray]) -> tuple[str, np.ndarray]:
    key = pick_early(early)
    return str(key), late[key]


def versus(candidate: np.ndarray, opponent: np.ndarray) -> dict[str, object]:
    return compared(candidate, opponent, ["streams"] * len(candidate), 0.95, DRAWS, 0)


def score_step(folder: Path) -> dict[str, object]:
    names, truths, scored = inputs_of(folder)
    table = table_cells(folder, names, truths, scored, TUNING_WINDOW)
    plain = plain_cells(names, truths, scored)[0.0]
    out: dict[str, object] = {"streams": names, "table": float(np.mean(table)), "plain_rate": float(np.mean(plain))}
    picked: dict[str, np.ndarray] = {}
    for variant in CONFIGS:
        early = variant_cells(folder, variant, names, truths, scored, SELECTION_WINDOW)
        late = variant_cells(folder, variant, names, truths, scored, TUNING_WINDOW)
        if not late:
            continue
        key, errors = chosen(early, late)
        picked[variant] = errors
        out[variant] = {"picked": key, "brier": float(np.mean(errors)), "late_by_key": {str(k): float(np.mean(v)) for k, v in late.items()},
                        "early_by_key": {str(k): float(np.mean(v)) for k, v in early.items()}}
    if "oracle" in picked:
        gate = versus(picked["oracle"], table)
        out["gate"] = {**gate, "passes": bool(float(np.mean(table)) - float(np.mean(picked["oracle"])) >= -GATE)}
    if "candidate" in picked:
        opponents = {"twin": picked.get("twin"), "numbers_alone": picked.get("numbers"), "plain_rate": plain, "raw_32s": picked.get("raw32"), "table": table}
        out["candidate_against"] = {k: versus(picked["candidate"], v) for k, v in opponents.items() if v is not None}
        early = variant_cells(folder, "candidate", names, truths, scored, SELECTION_WINDOW)
        late = variant_cells(folder, "candidate", names, truths, scored, TUNING_WINDOW)
        fixed_early = {k: v for k, v in early.items() if k[0] == FIXED_ENCODER}
        fixed_late = {k: v for k, v in late.items() if k[0] == FIXED_ENCODER}
        key, errors = chosen(fixed_early, fixed_late)
        out["candidate_encoder_1e-4"] = {"picked": key, "brier": float(np.mean(errors)),
                                         "against": {k: versus(errors, v) for k, v in opponents.items() if v is not None}}
    return out


def main() -> None:
    cli = argparse.ArgumentParser(description="The next version on fresh tuning streams: streams, the gate and the learners")
    cli.add_argument("--step", choices=("streams", "kept", "run", "score"), required=True)
    cli.add_argument("--variant", choices=tuple(CONFIGS), default="oracle")
    cli.add_argument("--group", type=int, default=0)
    cli.add_argument("--budget", type=float, default=200.0)
    cli.add_argument("--folder", type=Path, default=Path("data/live-03"))
    cli.add_argument("--recordings", type=Path, default=Path("data/motion-02"))
    args = cli.parse_args()
    if args.step == "streams":
        result = streams_step(args.recordings, args.folder)
    elif args.step == "kept":
        result = kept_step(args.folder)
    elif args.step == "run":
        result = run_step(args.folder, args.variant, args.group, args.budget)
    else:
        result = score_step(args.folder)
        (args.folder / "score.json").write_text(json.dumps(result, indent=1) + "\n")
    print(json.dumps(result, indent=1))


if __name__ == "__main__":
    main()
