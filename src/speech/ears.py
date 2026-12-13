"""MiniMac's ears: a small causal audio encoder scored against the language model's frozen token embeddings with CTC."""
from __future__ import annotations

import hashlib
import math
import os
from dataclasses import asdict, dataclass
from pathlib import Path

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F

from src.speech.audio import MELS, StreamingFeatures, log_mel


@dataclass(frozen=True)
class EarsConfig:
    width: int = 256
    layers: int = 3
    stack: int = 4
    kernel: int = 5
    lookahead: int = 2
    mels: int = MELS


@dataclass
class EarsState:
    pending: torch.Tensor
    conv: torch.Tensor
    recurrent: torch.Tensor


def load_embedding(path: Path) -> torch.Tensor:
    saved = torch.load(path, map_location="cpu", weights_only=True, mmap=True)
    if not isinstance(saved, dict) or not isinstance(saved.get("model_state_dict"), dict):
        raise TypeError(f"{path} is not a MiniMac language model checkpoint")
    weight = saved["model_state_dict"].get("token_embedding.weight")
    if not isinstance(weight, torch.Tensor) or weight.ndim != 2:
        raise TypeError(f"{path} has no token embedding matrix")
    return weight.detach().float().clone().contiguous()


def tensor_sha256(tensor: torch.Tensor) -> str:
    return hashlib.sha256(tensor.detach().cpu().contiguous().numpy().tobytes()).hexdigest()


class Ears(nn.Module):
    embedding: torch.Tensor

    def __init__(self, config: EarsConfig, embedding: torch.Tensor) -> None:
        super().__init__()
        self.config = config
        self.register_buffer("embedding", embedding.detach().float().clone(), persistent=False)
        self.embedding.requires_grad_(False)
        width = config.width
        model_dim = embedding.shape[1]
        self.inp = nn.Linear(config.stack * config.mels, width)
        self.norm = nn.LayerNorm(width)
        self.depthwise = nn.Conv1d(width, width, config.kernel, groups=width)
        self.pointwise = nn.Linear(width, width)
        self.recurrent = nn.GRU(width, width, num_layers=config.layers, batch_first=True)
        self.out_norm = nn.LayerNorm(width)
        self.project = nn.Linear(width, model_dim)
        self.blank = nn.Parameter(torch.zeros(model_dim))
        self.blank_bias = nn.Parameter(torch.zeros(1))

    @property
    def vocab_size(self) -> int:
        return int(self.embedding.shape[0])

    @property
    def blank_id(self) -> int:
        return self.vocab_size

    def parameter_count(self) -> int:
        return sum(p.numel() for p in self.parameters())

    def output_lengths(self, feature_lengths: torch.Tensor) -> torch.Tensor:
        return torch.div(feature_lengths, self.config.stack, rounding_mode="floor")

    def initial_state(self, batch: int) -> EarsState:
        device = self.blank.device
        width = self.config.width
        return EarsState(torch.zeros(batch, 0, self.config.mels, device=device),
                         torch.zeros(batch, width, self.config.kernel - 1 - self.config.lookahead, device=device),
                         torch.zeros(self.config.layers, batch, width, device=device))

    def score(self, hidden: torch.Tensor) -> torch.Tensor:
        tokens = hidden @ self.embedding.T
        blank = hidden @ self.blank + self.blank_bias
        return torch.cat([tokens, blank.unsqueeze(-1)], dim=-1)

    def forward(self, features: torch.Tensor, state: EarsState | None = None, final: bool = True,
                lengths: torch.Tensor | None = None) -> tuple[torch.Tensor, EarsState]:
        batch = features.shape[0]
        current = state if state is not None else self.initial_state(batch)
        config = self.config
        joined = torch.cat([current.pending, features], dim=1)
        usable = joined.shape[1] // config.stack * config.stack
        pending = joined[:, usable:]
        stacked = joined[:, :usable].reshape(batch, usable // config.stack, config.stack * config.mels)
        hidden = F.gelu(self.norm(self.inp(stacked)))
        if lengths is not None:
            valid = torch.arange(hidden.shape[1], device=hidden.device) < self.output_lengths(lengths)[:, None]
            hidden = hidden * valid.unsqueeze(-1)
        parts = [current.conv, hidden.transpose(1, 2)]
        if final:
            parts.append(hidden.new_zeros(batch, config.width, config.lookahead))
        conv_input = torch.cat(parts, dim=2)
        ready = conv_input.shape[2] - (config.kernel - 1)
        conv_state = conv_input if ready <= 0 else conv_input[:, :, ready:]
        if ready <= 0:
            empty = hidden.new_zeros(batch, 0, self.vocab_size + 1)
            return empty, EarsState(pending, conv_state, current.recurrent)
        offset = config.kernel - 1 - config.lookahead
        centre = conv_input[:, :, offset:offset + ready].transpose(1, 2)
        mixed = centre + self.pointwise(F.gelu(self.depthwise(conv_input).transpose(1, 2)))
        recurrent, recurrent_state = self.recurrent(mixed, current.recurrent)
        logits = self.score(self.project(self.out_norm(recurrent)))
        return logits.log_softmax(-1), EarsState(pending, conv_state, recurrent_state)


def ctc_feasible(target: list[int], frames: int) -> bool:
    repeats = sum(1 for a, b in zip(target, target[1:]) if a == b)
    return frames >= len(target) + repeats


def greedy(log_probs: torch.Tensor, blank: int) -> list[int]:
    best = log_probs.argmax(-1).tolist()
    tokens: list[int] = []
    previous = -1
    for token in best:
        if token != previous and token != blank:
            tokens.append(int(token))
        previous = token
    return tokens


def logadd(a: float, b: float) -> float:
    if a == -math.inf:
        return b
    if b == -math.inf:
        return a
    high = max(a, b)
    return high + math.log1p(math.exp(-abs(a - b)))


def prefix_beam(log_probs: torch.Tensor, blank: int, beam: int = 8, per_frame: int = 8,
                skip_blank: float = 0.999) -> list[tuple[list[int], float]]:
    table = log_probs.detach().float().cpu().numpy()
    beams: dict[tuple[int, ...], tuple[float, float]] = {(): (0.0, -math.inf)}
    skip = math.log(skip_blank)
    for row in table:
        blank_lp = float(row[blank])
        if blank_lp > skip:
            beams = {prefix: (logadd(pb, pnb) + blank_lp, -math.inf) for prefix, (pb, pnb) in beams.items()}
            continue
        count = min(per_frame, len(row) - 1)
        candidates = [int(c) for c in np.argpartition(-row, count)[:count] if int(c) != blank]
        grown: dict[tuple[int, ...], list[float]] = {}

        def slot(prefix: tuple[int, ...]) -> list[float]:
            if prefix not in grown:
                grown[prefix] = [-math.inf, -math.inf]
            return grown[prefix]

        for prefix, (pb, pnb) in beams.items():
            total = logadd(pb, pnb)
            same = slot(prefix)
            same[0] = logadd(same[0], total + blank_lp)
            for token in candidates:
                lp = float(row[token])
                if prefix and prefix[-1] == token:
                    same[1] = logadd(same[1], pnb + lp)
                    extended = slot(prefix + (token,))
                    extended[1] = logadd(extended[1], pb + lp)
                else:
                    extended = slot(prefix + (token,))
                    extended[1] = logadd(extended[1], total + lp)
        ranked = sorted(grown.items(), key=lambda item: logadd(item[1][0], item[1][1]), reverse=True)[:beam]
        beams = {prefix: (scores[0], scores[1]) for prefix, scores in ranked}
    results = [(list(prefix), logadd(pb, pnb)) for prefix, (pb, pnb) in beams.items()]
    return sorted(results, key=lambda item: item[1], reverse=True)


def save_ears(path: Path, model: Ears, extra: dict[str, object]) -> None:
    payload = {"config": asdict(model.config), "state": model.state_dict(),
               "embedding_sha256": tensor_sha256(model.embedding), **extra}
    temporary = path.with_name(path.name + ".tmp")
    torch.save(payload, temporary)
    os.replace(temporary, path)


def read_checkpoint(path: Path) -> dict[str, object]:
    saved = torch.load(path, map_location="cpu", weights_only=True)
    if not isinstance(saved, dict):
        raise TypeError(f"{path} is not an ears checkpoint")
    return {str(key): value for key, value in saved.items()}


def load_ears(path: Path, embedding: torch.Tensor) -> tuple[Ears, dict[str, object]]:
    saved = read_checkpoint(path)
    if saved.get("embedding_sha256") != tensor_sha256(embedding):
        raise ValueError("The ears were trained against a different language model embedding matrix")
    config = saved.get("config")
    state = saved.get("state")
    if not isinstance(config, dict) or not isinstance(state, dict):
        raise TypeError(f"{path} lacks a configuration or weights")
    model = Ears(EarsConfig(**config), embedding)
    model.load_state_dict(state, strict=True)
    return model.eval(), saved


class Listener:
    def __init__(self, model: Ears) -> None:
        self.model = model
        self.features = StreamingFeatures()
        self.state: EarsState | None = None
        self.outputs: list[torch.Tensor] = []

    @torch.no_grad()
    def push(self, samples: torch.Tensor) -> None:
        features = self.features.push(samples)
        if len(features) == 0:
            return
        log_probs, self.state = self.model(features.unsqueeze(0), self.state, final=False)
        if log_probs.shape[1]:
            self.outputs.append(log_probs[0])

    @torch.no_grad()
    def finish(self) -> None:
        if self.state is None:
            return
        log_probs, self.state = self.model(torch.zeros(1, 0, self.model.config.mels), self.state, final=True)
        if log_probs.shape[1]:
            self.outputs.append(log_probs[0])
        self.state = None

    def log_probs(self) -> torch.Tensor:
        if not self.outputs:
            return torch.zeros(0, self.model.vocab_size + 1)
        return torch.cat(self.outputs)

    def tokens(self) -> list[int]:
        return greedy(self.log_probs(), self.model.blank_id)


@torch.no_grad()
def transcribe_log_probs(model: Ears, samples: np.ndarray) -> torch.Tensor:
    features = log_mel(torch.from_numpy(samples))
    if len(features) < model.config.stack:
        return torch.zeros(0, model.vocab_size + 1)
    result: tuple[torch.Tensor, EarsState] = model(features.unsqueeze(0))
    return result[0][0]
