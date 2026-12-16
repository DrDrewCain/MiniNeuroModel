"""Pack the exact MiniMac-13 sparse architecture into independently verifiable Q8 shards."""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import subprocess

import torch

from src.tokenization.bpe_tokenizer import BPETokenizer

ROOT = Path(__file__).resolve().parents[1]
CHECKPOINT = "5401ef50dd1797ad44526626941029282ef947b6a0bb084ecf40d4f41b082367"


def floats(tensor: torch.Tensor) -> bytes:
    if not torch.isfinite(tensor).all():
        raise ValueError("Nonfinite weights")
    return bytes(tensor.detach().numpy().astype("<f4", copy=False))


def quantize(weight: torch.Tensor) -> bytes:
    scale = weight.abs().amax(1).clamp_min(1e-12) / 127
    values = torch.round(weight / scale[:, None]).clamp(-127, 127).to(torch.int8)
    return floats(scale) + bytes(values.numpy())


def export(directory: Path, output: Path) -> None:
    torch.set_num_threads(2)
    path = directory / "model.pt"
    with path.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != CHECKPOINT:
            raise ValueError("Expected the MiniMac-13 checkpoint")
    model = torch.load(path, map_location="cpu", weights_only=True, mmap=True)
    state = model["model_state_dict"]
    counts = model["config"]["expert_counts"]
    if not torch.equal(state.pop("lm_head.weight"), state["token_embedding.weight"]):
        raise ValueError("Expected tied embeddings")
    parameters = sum(v.numel() for v in state.values())
    if parameters != 1_009_661_184:
        raise ValueError("Unexpected model size")
    output.mkdir(exist_ok=True, parents=True)
    manifest: dict[str, str] = {}

    def save(name: str, data: bytes) -> None:
        (output / name).write_bytes(data)
        manifest[name] = hashlib.sha256(data).hexdigest()

    subprocess.run(["rustc", "--edition=2021", "--crate-type=cdylib", "--target=wasm32-unknown-unknown",
                    "-C", "target-feature=+simd128", "-C", "opt-level=3", "-C", "panic=abort",
                    "-C", "strip=symbols", str(ROOT / "scripts/minimac_kernel.rs"),
                    "-o", str(output / "dot.wasm")], check=True)
    save("dot.wasm", (output / "dot.wasm").read_bytes())
    tok = BPETokenizer.load(str(directory / "tokenizer"))
    merges = [[tok.vocab[a], tok.vocab[b], tok.vocab[tok.merges[a, b]]]
              for (a, b), _ in sorted(tok.merge_ranks.items(), key=lambda pair: pair[1])]
    save("bpe.json", json.dumps(dict(octets=[tok.vocab[tok.byte_encoder[b]] for b in range(256)],
                                    merges=merges), separators=(",", ":")).encode())
    save("vocab.bin", floats(state.pop("norm.weight")) + quantize(state.pop("token_embedding.weight")))
    for i, count in enumerate(counts):
        def take(key: str) -> torch.Tensor:
            return state.pop(f"layers.{i}.{key}.weight")
        data = floats(take("attention_norm")) + floats(take("ffn_norm")) + floats(take("feed_forward.router"))
        data += b"".join(quantize(take("attention." + name + "_proj")) for name in "qkvo")
        save(f"layer-{i}.bin", data)
        for j in range(count):
            save(f"expert-{i}-{j}.bin", b"".join(quantize(take(f"feed_forward.experts.{j}.w{k}")) for k in (1, 3, 2)))
        print(f"Packed layer {i + 1}/16", flush=True)
    if state:
        raise ValueError(f"Unused parameters {list(state)}")
    save("manifest.json", json.dumps(dict(format="minimac-13-q8-v1", parameters=parameters,
                                          checkpoint=CHECKPOINT, experts=counts, files=manifest),
                                     separators=(",", ":")).encode())
    print("Manifest", manifest["manifest.json"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=ROOT / "checkpoints/minimac-13")
    parser.add_argument("--output", type=Path, default=ROOT / "checkpoints/minimac-web")
    args = parser.parse_args()
    export(args.source, args.output)
