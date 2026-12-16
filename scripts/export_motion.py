"""Build the browser motion package from a matched, local MiniMac checkpoint set."""
from __future__ import annotations

import argparse
import hashlib
from pathlib import Path

import torch

from src.model.policy import student
from src.model.world import MotionWorld

ROOT = Path(__file__).resolve().parents[1]
POLICY = "ebff5f9ca5bf7a16bf3bef51d9847b4844c3e2aa46481a08ff5f7027b942e787"
DYNAMICS = "bfcf7300f3e1da20b8dd00eeb8a664e15a58783eb5391861885d484bc1d032b5"
ONLINE = "63a9f8abb20b04159bc8dfc347f149a9ede4a55132bd4a60e676d307b4157644"


def weights(path: Path, digest: str) -> dict:
    if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        raise ValueError(f"Unexpected checkpoint {path}")
    saved = torch.load(path, map_location="cpu", weights_only=True)
    if not isinstance(saved, dict):
        raise ValueError("Expected a state dictionary")
    return saved


def bundle(directory: Path) -> bytes:
    policy = student()
    policy.load_state_dict(weights(directory / "planner-06/student.pt", POLICY), strict=True)
    state = weights(directory / "world-02/dynamics.pt", DYNAMICS)
    online = weights(directory / "online-language-06/learned.pt", ONLINE)["weights"]
    for key in ("transition.4.weight", "transition.4.bias"):
        state[key] = online["model.world." + key]
    world = MotionWorld(local_fit=True)
    world.load_state_dict(state, strict=True)
    # Fixed, little-endian layout. Never serialize optimizer, language weights or replay data.
    tensors = [online["lag"], *policy.parameters(), *world.encoder.parameters(), *world.transition.parameters()]
    data = torch.cat([v.detach().flatten() for v in tensors])
    if not torch.isfinite(data).all() or len(data) != 2 + 5577 + 11410:
        raise ValueError("Incompatible motion model")
    return b"MM06" + bytes(data.numpy().astype("<f4"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkpoints", type=Path, default=ROOT / "checkpoints")
    parser.add_argument("--output", type=Path, default=ROOT / "checkpoints/flight-06/motion.bin")
    args = parser.parse_args()
    payload = bundle(args.checkpoints)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    temporary = args.output.with_suffix(".partial")
    temporary.write_bytes(payload)
    temporary.replace(args.output)
    print(args.output, len(payload), hashlib.sha256(payload).hexdigest())
