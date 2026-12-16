"""Score local checkpoints against an identical set of next-token targets."""
from __future__ import annotations

import argparse
import json
import sys
from contextlib import redirect_stdout
from pathlib import Path

import torch

from scripts.continue_local import evaluate, sample
from src.model.llm import ContinualLLM, ModelConfig
from src.tokenization.bpe_tokenizer import BPETokenizer


def score(path: Path, batches: dict[str, torch.Tensor], vocab_size: int) -> dict[str, object]:
    saved = torch.load(path, weights_only=True, mmap=True, map_location="cpu")
    config = ModelConfig(**saved["config"])
    if config.vocab_size != vocab_size or any(batch.shape[1] - 1 > config.max_seq_len for batch in batches.values()):
        raise ValueError(f"Incompatible vocabulary or sequence length in {path}")
    model = ContinualLLM(config)
    model.load_state_dict(saved["model_state_dict"], strict=True)
    return evaluate(model, batches)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tokenizer", type=Path, required=True)
    parser.add_argument("--data", type=Path, required=True, nargs="+")
    parser.add_argument("--checkpoints", type=Path, required=True, nargs="+")
    parser.add_argument("--rows", type=int, default=32)
    parser.add_argument("--length", type=int, default=256)
    args = parser.parse_args()
    if min(args.rows, args.length) < 1 or len({path.name for path in args.data}) != len(args.data):
        parser.error("use positive dimensions and distinct input filenames")
    torch.set_num_threads(min(4, torch.get_num_threads()))
    torch.manual_seed(42)
    # Keep the tokenizer's load message out of the JSON stream.
    with redirect_stdout(sys.stderr):
        tokenizer = BPETokenizer.load(str(args.tokenizer))
    batches = {path.name: sample(path, tokenizer, 0, path.stat().st_size, args.rows, args.length)
               for path in args.data}
    scores = {str(path): score(path, batches, len(tokenizer)) for path in args.checkpoints}
    print(json.dumps({"rows_per_source": args.rows, "length": args.length, "results": scores},
                     indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
