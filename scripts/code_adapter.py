"""Opt-in low-rank correction to MiniMac's output layer for local programming examples."""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import torch
from torch import nn

from scripts.fit_recall import BPETokenizer, load_base, sha256
from scripts.language_runtime import tokenizer_hashes

RANK = 64


def adapter(dim: int, vocab: int) -> nn.Sequential:
    head = nn.Sequential(nn.Linear(dim, RANK, bias=False), nn.Linear(RANK, vocab))
    nn.init.zeros_(head[1].weight)
    nn.init.zeros_(head[1].bias)
    return head


def attach(output: nn.Linear, head: nn.Sequential) -> nn.Linear:
    """Create an untied output layer so token embeddings are never modified."""
    result = nn.Linear(output.in_features, output.out_features, device=output.weight.device,
                       dtype=output.weight.dtype)
    with torch.no_grad():
        result.weight.copy_(output.weight + head[1].weight @ head[0].weight)
        result.bias.copy_(head[1].bias)
        if output.bias is not None:
            result.bias.add_(output.bias)
    return result.eval()


def load_head(path: Path, dim: int, vocab: int) -> nn.Sequential:
    head = adapter(dim, vocab)
    head.load_state_dict(torch.load(path, weights_only=True, map_location="cpu"), strict=True)
    if not all(p.isfinite().all() for p in head.parameters()):
        raise ValueError("Non-finite adapter weights")
    return head.eval()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", type=Path, required=True)
    parser.add_argument("--tokenizer", type=Path, required=True)
    parser.add_argument("--adapter", type=Path, required=True)
    parser.add_argument("--instruction", required=True)
    parser.add_argument("--input", default="")
    parser.add_argument("--prefix", default="", help="Existing answer text to continue")
    parser.add_argument("--tokens", type=int, default=8)
    args = parser.parse_args()
    if (not 1 <= args.tokens <= 128 or not args.instruction.strip()
            or len(args.instruction) + len(args.input) + len(args.prefix) > 2048):
        parser.error("Use a nonempty request of up to 2048 characters and 1 to 128 tokens")
    torch.set_num_threads(4)
    report = json.loads((args.adapter / "metrics.json").read_text())
    path = args.adapter / "head.pt"
    if (sha256(args.model) != report["base_sha256"] or sha256(path) != report["adapter_sha256"]
            or tokenizer_hashes(args.tokenizer) != report["tokenizer"]):
        raise ValueError("Backbone, tokenizer or adapter does not match the recorded run")
    tok = BPETokenizer.load(str(args.tokenizer))
    model = load_base(args.model, tok)
    head = load_head(path, model.config.d_model, len(tok))
    model.lm_head = attach(model.lm_head, head)
    prompt = f"### Instruction:\n{args.instruction}\n\n### Input:\n{args.input}\n\n### Output:\n"
    prefix = tok.encode(args.prefix)
    if len(prefix) + args.tokens > report["answer_limit"]:
        parser.error("Keep the combined answer prefix and continuation within 128 tokens")
    ids = torch.tensor([tok.encode(prompt)[-report["context_tokens"]:] + prefix])
    result = model.generate(ids, max_new_tokens=args.tokens, do_sample=False, eos_token_id=tok.eos_token_id)
    suffix = tok.decode(result[0, ids.size(1):].tolist())
    # Quote control characters. A completion is untrusted text, even in a terminal.
    print(json.dumps({"suggestion": suffix}, ensure_ascii=True))


if __name__ == "__main__":
    main()
