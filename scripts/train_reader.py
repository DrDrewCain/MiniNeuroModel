"""Train and verify a shared state reader with local symbolic supervision."""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import torch
from torch.nn import functional as F

from scripts.edge_demo import BPETokenizer, OnlineWorld, checkpoint_files, restore, sha256
from src.model.sequence import StateReader

WORDS = (" left", " right", " down", " up", " less", " more", " same")
DIRECTIONS = ("left", "right", "down", "up", "home")
TRAIN = ("go {}", "move {}", "step {}", "please move {}", "the robot goes {}", "travel {}")
TEST = ("now move {}", "please go {}", "the rover moves {}")
ITEMS = ("remove red", "add red", "remove blue", "add blue", "clear both")
COUNTS = ("{}", "please {}", "now {}", "you should {}", "then {}", "we can {}")
HELD = ("you can {}", "next please {}", "we should {}")


@torch.no_grad()
def encode(agent: OnlineWorld, tok: BPETokenizer, clause: str) -> torch.Tensor:
    ids = torch.tensor([tok.encode(clause)])
    hidden = agent.encode(ids)[0]
    return torch.cat((F.layer_norm(hidden[0], (hidden.size(-1),)) * .15, hidden[1]))


def clauses(held: bool) -> list[list[list[str]]]:
    return [[[frame.format(label) for label in labels] for frame in frames]
            for labels, frames in ((DIRECTIONS, TEST if held else TRAIN), (ITEMS, HELD if held else COUNTS))]


@torch.no_grad()
def vocabulary(agent: OnlineWorld, tok: BPETokenizer) -> tuple[torch.Tensor, torch.Tensor]:
    encoded = [tok.encode(w) for w in WORDS]
    if any(len(row) != 1 for row in encoded):
        raise ValueError("Expected single-token answers")
    ids = torch.tensor([row[0] for row in encoded])
    projection = agent.model.language.lm_head.weight.detach()
    return ids, F.normalize(projection[ids]) @ F.normalize(projection).T


def labels(domain: torch.Tensor, axis: torch.Tensor, operations: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor]:
    # Integer oracle used only to generate supervision and check predictions.
    state = torch.zeros(len(domain), 2, dtype=torch.long)
    for index, ops in enumerate(operations.T):
        state[ops == 4] = 0
        for coordinate in (0, 1):
            state[:, coordinate] += (ops == 2 * coordinate + 1).long() - (ops == 2 * coordinate).long()
    value = state[torch.arange(len(axis)), axis]
    offsets = torch.where(domain == 1, 4, axis * 2)
    answer = torch.where(value == 0, 6, offsets + (value > 0).long())
    return state, answer


def batch(table: torch.Tensor, size: int, length: int, generator: torch.Generator):
    domain = torch.arange(size) % 2
    axis = torch.randint(2, (size,), generator=generator)
    ops = torch.randint(5, (size, length), generator=generator)
    frame = torch.randint(table.size(1), ops.shape, generator=generator)
    encoded = table[domain[:, None], frame, ops]
    state, answers = labels(domain, axis, ops)
    return encoded, domain * 2 + axis, ops, state, answers, frame


def read_route(agent: OnlineWorld, tok: BPETokenizer, path: Path, text: str, inventory: bool = False) -> dict[str, object]:
    reader = StateReader(agent.model.language.config.d_model * 2)
    reader.load_state_dict(torch.load(path, map_location="cpu", weights_only=True), strict=True)
    parts = text.lower().split(" then ")
    if len(parts) > 12 or not all(0 < len(p) < 64 for p in parts):
        raise ValueError("Expected short clauses separated by then")
    features = torch.stack([encode(agent, tok, part) for part in parts])
    _, vocab = vocabulary(agent, tok)
    with torch.no_grad():
        scores, state, _ = reader(features[None].expand(2, -1, -1),
                                  torch.arange(2) + 2 * int(inventory), vocab)
    return {"domain": "inventory" if inventory else "motion", "clauses": parts,
            "estimate": state[0].tolist(), "answers": [tok.decode([i]).strip() for i in scores.argmax(-1).tolist()]}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run", required=True)
    parser.add_argument("--tokenizer", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    run = root / "checkpoints" / args.run
    torch.manual_seed(202)
    torch.set_num_threads(4)
    agent, tok = restore(checkpoint_files(root, run), args.tokenizer)
    ids, vocab = vocabulary(agent, tok)

    def table(held: bool):
        return torch.stack([torch.stack([torch.stack([encode(agent, tok, word) for word in row])
                                         for row in group]) for group in clauses(held)])

    train = table(False)
    model = StateReader(train.size(-1))
    opt = torch.optim.AdamW(model.parameters(), lr=.006)
    rng = torch.Generator().manual_seed(6508)
    for step in range(640):
        x, query, ops, state, answers, _ = batch(train, 96, step % 5 + 1, rng)
        scores, prediction, op_logits = model(x, query, vocab)
        loss = (F.cross_entropy(scores, ids[answers]) + .5 * F.mse_loss(prediction, state.float())
                + F.cross_entropy(op_logits.flatten(0, 1), ops.flatten()))
        opt.zero_grad(set_to_none=True)
        loss.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0, error_if_nonfinite=True)
        opt.step()
    args.output.mkdir(parents=True, exist_ok=False)
    path = args.output / "reader.pt"
    torch.save(model.state_dict(), path)
    model.load_state_dict(torch.load(path, map_location="cpu", weights_only=True), strict=True)
    with torch.no_grad():
        x, query, ops, state, answers, frames = batch(table(True), 240, 7, torch.Generator().manual_seed(7510))
        predicted = model(x, query, vocab)[0].argmax(-1)
        last = model(x[:, -1:], query, vocab)[0].argmax(-1)
    report = {"source": "generated clauses and integer state transitions", "train_examples": 640 * 96,
              "train_lengths": [1, 2, 3, 4, 5], "test_length": 7, "test_seed": 7510,
              "vocabulary_size": len(tok), "word_ids": ids.tolist(), "words": WORDS, "held_templates": clauses(True),
              "model_sha256": sha256(path), "parent_sha256": sha256(run / "learned.pt"),
              "query": query.tolist(), "frames": frames.tolist(), "operations": ops.tolist(),
              "expected": ids[answers].tolist(), "prediction": predicted.tolist(), "last_clause": last.tolist(),
              "accuracy": predicted.eq(ids[answers]).float().mean().item(),
              "last_clause_accuracy": last.eq(ids[answers]).float().mean().item()}
    (args.output / "metrics.json").write_text(json.dumps(report, allow_nan=False) + "\n")
    print(report["accuracy"], report["last_clause_accuracy"])


if __name__ == "__main__":
    main()
