"""Shared CPU loading and hidden-state extraction for local MiniMac add-ons."""
from __future__ import annotations

from pathlib import Path

import torch

from scripts.refine_local import BPETokenizer, ContinualLLM, ModelConfig, sha256
from src.model.embeddings import RotaryPositionEmbedding


def bind(config: ModelConfig, state: dict[str, torch.Tensor]) -> ContinualLLM:
    """Map checkpoints without a second full copy and restore tied parameters."""
    with torch.device("meta"):
        model = ContinualLLM(config)
    model.load_state_dict(state, strict=True, assign=True)
    if config.tie_embeddings:
        if not torch.equal(state["lm_head.weight"], state["token_embedding.weight"]):
            raise ValueError("Inconsistent tied embedding weights")
        model.lm_head.weight = model.token_embedding.weight
    model.rope = RotaryPositionEmbedding(config.head_dim, config.max_seq_len, config.rope_base)
    model.eval()
    return model


def tokenizer_hashes(path: Path) -> dict[str, str]:
    return {name: sha256(path / name) for name in ("config.json", "vocab.json", "merges.json")}


def load_base(path: Path, tokenizer: BPETokenizer) -> ContinualLLM:
    saved = torch.load(path, map_location="cpu", weights_only=True, mmap=True)
    config = ModelConfig(**saved["config"])
    if config.vocab_size != len(tokenizer) or config.max_seq_len < 256:
        raise ValueError("Incompatible tokenizer or context size")
    return bind(config, saved["model_state_dict"])


@torch.no_grad()
def predict(model: ContinualLLM, inputs: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor]:
    logits, _, states = model(inputs, output_hidden_states=True)
    if states is None:
        raise RuntimeError("Expected hidden states")
    return logits, states[-1]
