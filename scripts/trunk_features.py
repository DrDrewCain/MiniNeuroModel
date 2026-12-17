from __future__ import annotations

import argparse
import hashlib
import json
import time
from collections.abc import Sequence
from pathlib import Path

import torch

from scripts.language_runtime import load_base
from scripts.refine_local import BPETokenizer, ContinualLLM
from src.world.trips import Trip, load_trips
from src.world.trunk_text import situation_text


def parser() -> argparse.ArgumentParser:
    cli = argparse.ArgumentParser(description="Cache MiniMac hidden states for each trip's situation, read as text")
    cli.add_argument("--data", type=Path, default=Path("data/trips-01"))
    cli.add_argument("--checkpoint", type=Path, default=Path("checkpoints/minimac-13/model.pt"))
    cli.add_argument("--out", type=Path, default=Path("data/trunk-13"))
    cli.add_argument("--shard-rows", type=int, default=256)
    cli.add_argument("--batch", type=int, default=16)
    cli.add_argument("--budget", type=float, default=200.0)
    cli.add_argument("--device", default="mps" if torch.backends.mps.is_available() else "cpu")
    cli.add_argument("--limit-drones", type=int, default=0)
    cli.add_argument("--machine", choices=("drone", "rover", "all"), default="all")
    return cli


def trip_key(trip: Trip) -> str:
    return f"{trip.machine}:{trip.place}:{trip.seed}:{trip.row['id']}"


def chosen(trips: Sequence[Trip], limit_drones: int) -> list[Trip]:
    ordered = sorted(trips, key=trip_key)
    if limit_drones <= 0:
        return ordered
    drones = [t for t in ordered if t.machine == "drone"]
    step = max(1, len(drones) // limit_drones)
    keep = {trip_key(t) for t in drones[::step][:limit_drones]}
    return [t for t in ordered if t.machine != "drone" or trip_key(t) in keep]


@torch.no_grad()
def hidden_states(model: ContinualLLM, rows: list[list[int]], device: torch.device) -> tuple[torch.Tensor, torch.Tensor]:
    width = max(len(r) for r in rows)
    ids = torch.zeros(len(rows), width, dtype=torch.long)
    for k, row in enumerate(rows):
        ids[k, :len(row)] = torch.tensor(row)
    _, _, states = model(ids.to(device), output_hidden_states=True)
    if states is None:
        raise RuntimeError("Expected hidden states")
    final = states[-1].float().cpu()
    lengths = torch.tensor([len(r) for r in rows])
    last = final[torch.arange(len(rows)), lengths - 1]
    mask = (torch.arange(width)[None, :] < lengths[:, None]).float()[..., None]
    mean = (final * mask).sum(1) / lengths[:, None].float()
    return last, mean


def shard(model: ContinualLLM, tokenizer: BPETokenizer, trips: list[Trip], batch: int, device: torch.device) -> dict[str, object]:
    texts = [situation_text(t) for t in trips]
    rows = [tokenizer.encode(text) for text in texts]
    lasts, means = [], []
    for start in range(0, len(rows), batch):
        last, mean = hidden_states(model, rows[start:start + batch], device)
        lasts.append(last)
        means.append(mean)
    return {"keys": [trip_key(t) for t in trips], "last": torch.cat(lasts), "mean": torch.cat(means),
            "tokens": [len(r) for r in rows], "texts_sha256": hashlib.sha256("\n".join(texts).encode()).hexdigest(),
            "example": texts[0]}


def main() -> None:
    args = parser().parse_args()
    torch.set_num_threads(3)
    began = time.monotonic()
    pattern = "*.json.gz" if args.machine == "all" else f"{args.machine}-*.json.gz"
    trips = chosen(load_trips(args.data.glob(pattern)), args.limit_drones)
    args.out.mkdir(parents=True, exist_ok=True)
    keys = [trip_key(t) for t in trips]
    listing = args.out / "keys.json"
    if listing.exists() and json.loads(listing.read_text()) != keys:
        raise SystemExit(f"The trips under {args.data} changed since {args.out} was started; write to a new --out")
    listing.write_text(json.dumps(keys))
    pending = [k for k in range(0, len(trips), args.shard_rows) if not (args.out / f"shard-{k // args.shard_rows:04d}.pt").exists()]
    if not pending:
        print(json.dumps({"rows": len(trips), "pending": 0}))
        return
    tokenizer = BPETokenizer.load(str(args.checkpoint.parent / "tokenizer"))
    device = torch.device(args.device)
    model = load_base(args.checkpoint, tokenizer)
    if device.type != "cpu":
        model = model.to(device=device, dtype=torch.float16)
    loaded = time.monotonic() - began
    done = 0
    for start in pending:
        if time.monotonic() - began > args.budget:
            break
        part = shard(model, tokenizer, trips[start:start + args.shard_rows], args.batch, device)
        path = args.out / f"shard-{start // args.shard_rows:04d}.pt"
        torch.save(part, path.with_suffix(".tmp"))
        path.with_suffix(".tmp").replace(path)
        done += 1
    print(json.dumps({"rows": len(trips), "shards_written": done, "shards_left": len(pending) - done, "load_seconds": round(loaded, 1),
                      "seconds": round(time.monotonic() - began, 1), "device": str(device)}))


if __name__ == "__main__":
    main()
