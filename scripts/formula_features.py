"""Build cached training features from MiniMac 07 without modifying its embeddings."""
from __future__ import annotations

import argparse
from pathlib import Path

import torch
from torch.nn import functional as F

from scripts.language_runtime import BPETokenizer, ContinualLLM, load_base, predict, sha256, tokenizer_hashes


@torch.no_grad()
def encode(model: ContinualLLM, tok: BPETokenizer, prompts: list[str]) -> tuple[torch.Tensor, torch.Tensor]:
    ids = [torch.tensor(tok.encode(p), dtype=torch.long) for p in prompts]
    lengths = torch.tensor([len(row) for row in ids])
    if not len(ids) or lengths.min() < 1 or lengths.max() > 80:
        raise ValueError("Use 1 to 80 input tokens")
    features = torch.zeros(len(ids), int(lengths.max()), 2 * model.config.d_model, dtype=torch.float16)
    order = lengths.argsort()
    for step, ix in enumerate(order.split(24)):
        batch = torch.nn.utils.rnn.pad_sequence([ids[int(i)] for i in ix], batch_first=True)
        _, last = predict(model, batch)
        embed = model.token_embedding(batch)
        mixed = torch.cat((F.layer_norm(embed, (embed.size(-1),)),
                           .35 * F.layer_norm(last, (last.size(-1),))), -1)
        features[ix, :batch.size(1)] = mixed.half()
        if step and step % 16 == 0:
            print("Encoded", 24*step, "of", len(ids), flush=True)
    mask = torch.arange(features.size(1))[None] < lengths[:, None]
    features.masked_fill_(~mask[:, :, None], 0.)
    return features, lengths


def main() -> None:
    from scripts.formula_tasks import tasks, fingerprint
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", type=Path, required=True)
    parser.add_argument("--tokenizer", type=Path, required=True)
    parser.add_argument("--cache", type=Path, required=True)
    parser.add_argument("--expanded", action="store_true")
    args = parser.parse_args()
    torch.set_num_threads(4)
    groups = tasks(args.expanded)
    tok = BPETokenizer.load(str(args.tokenizer))
    model = load_base(args.model, tok)
    if tok.eos_token_id is None:
        raise ValueError("Missing EOS")
    data = {}
    for split in ("validation", "train"):
        group = groups[split]
        features, lengths = encode(model, tok, [t.prompt for t in group])
        data[split] = {"features": features, "lengths": lengths, "hash": fingerprint(group),
                       "answers": [tok.encode(t.source) + [tok.eos_token_id] for t in group]}
    with args.cache.open("xb") as out:
        torch.save({"model_sha256": sha256(args.model), "tokenizer": tokenizer_hashes(args.tokenizer),
                    "expanded": args.expanded,
                    "eos": tok.eos_token_id, "data": data}, out)
    print("Saved", args.cache, flush=True)


if __name__ == "__main__":
    main()
