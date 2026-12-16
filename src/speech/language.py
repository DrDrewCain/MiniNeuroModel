"""The frozen MiniMac language model as a scorer of heard candidates and as the source of short replies."""
from __future__ import annotations

from pathlib import Path

import torch

from src.model.embeddings import RotaryPositionEmbedding
from src.model.llm import ContinualLLM, ModelConfig


def load_language(path: Path, vocab_size: int) -> ContinualLLM:
    saved = torch.load(path, map_location="cpu", weights_only=True, mmap=True)
    if not isinstance(saved, dict) or not isinstance(saved.get("config"), dict):
        raise TypeError(f"{path} is not a MiniMac language model checkpoint")
    state = saved.get("model_state_dict")
    if not isinstance(state, dict):
        raise TypeError(f"{path} has no model weights")
    config = ModelConfig(**saved["config"])
    if config.vocab_size != vocab_size:
        raise ValueError("The language model and tokenizer disagree on vocabulary size")
    with torch.device("meta"):
        model = ContinualLLM(config)
    model.load_state_dict(state, strict=True, assign=True)
    if config.tie_embeddings:
        if not torch.equal(state["lm_head.weight"], state["token_embedding.weight"]):
            raise ValueError("Inconsistent tied embedding weights")
        model.lm_head.weight = model.token_embedding.weight
    model.rope = RotaryPositionEmbedding(config.head_dim, config.max_seq_len, config.rope_base)
    for parameter in model.parameters():
        parameter.requires_grad_(False)
    model.eval()
    return model


@torch.no_grad()
def sequence_logprobs(model: ContinualLLM, sequences: list[list[int]], start: int, end: int | None = None) -> list[float]:
    if not sequences:
        return []
    rows = [[start] + seq + ([end] if end is not None else []) for seq in sequences]
    width = max(len(r) for r in rows)
    ids = torch.full((len(rows), width), start, dtype=torch.long)
    mask = torch.zeros(len(rows), width, dtype=torch.bool)
    for i, row in enumerate(rows):
        ids[i, :len(row)] = torch.tensor(row)
        mask[i, :len(row)] = True
    logits, _, _ = model(ids)
    logp = logits[:, :-1].float().log_softmax(-1).gather(-1, ids[:, 1:].unsqueeze(-1)).squeeze(-1)
    totals: list[float] = (logp * mask[:, 1:]).sum(-1).tolist()
    return totals


@torch.no_grad()
def reply(model: ContinualLLM, prompt: list[int], end: int, newline: list[int], limit: int = 40) -> list[int]:
    ids = torch.tensor([prompt], dtype=torch.long)
    generated = model.generate(ids, max_new_tokens=limit, do_sample=False, repetition_penalty=1.3, eos_token_id=end)
    continuation = generated[0, len(prompt):].tolist()
    words: list[int] = []
    for token in continuation:
        if token == end or (token in newline and words):
            break
        if token not in newline:
            words.append(int(token))
    return words
