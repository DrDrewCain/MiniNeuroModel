"""Learn when an observed continuation is more useful than a fresh prediction."""
from __future__ import annotations

from dataclasses import dataclass

import torch
from torch import nn
from torch.nn import functional as F


def suffixes(tokens: torch.Tensor) -> torch.Tensor:
    """Current token first. Negative padding can never count as a match."""
    return F.pad(tokens, (3, 0), value=-1).unfold(1, 4, 1).flip(-1)


@dataclass(frozen=True)
class Observations:
    """Key j describes the prefix ending at j. Its value was observed at j+1."""

    keys: torch.Tensor
    values: torch.Tensor
    log_probability: torch.Tensor
    endings: torch.Tensor
    documents: torch.Tensor

    @classmethod
    def read(cls, tokens: torch.Tensor, logits: torch.Tensor, hidden: torch.Tensor,
             eos: int) -> Observations:
        values = tokens[:, 1:]
        observed = logits[:, :-1].float().log_softmax(-1).gather(-1, values.unsqueeze(-1))
        return cls(F.normalize(hidden[:, :-1].float(), dim=-1), values, observed.squeeze(-1),
                   suffixes(tokens)[:, :-1], tokens.eq(eos).long().cumsum(1)[:, :-1])


class PrefixRecall(nn.Module):
    """Mix base probabilities with a learned distribution over past positions."""

    def __init__(self, eos: int) -> None:
        super().__init__()
        self.eos = eos
        self.scorer = nn.Sequential(nn.Linear(9, 16), nn.SiLU(), nn.Linear(16, 1))

    def weights(self, memory: Observations, tokens: torch.Tensor, logits: torch.Tensor,
                hidden: torch.Tensor, window: int) -> torch.Tensor:
        """Score all input positions or just a cached suffix, without using target labels."""
        size = logits.size(1)
        start = tokens.size(1) - size
        positions = torch.arange(start, tokens.size(1), device=tokens.device)
        indices = torch.arange(memory.values.size(1), device=tokens.device)
        distance = positions[:, None] - indices
        document = tokens.eq(self.eos).long().cumsum(1)[:, start:]
        allowed = (distance > 0) & (distance < window)
        allowed = allowed & document.unsqueeze(-1).eq(memory.documents[:, None])
        allowed = allowed & memory.values[:, None].ne(self.eos)
        logits = logits.float().log_softmax(-1)
        lookup = logits.gather(-1, memory.values[:, None].expand(-1, size, -1))
        similarity = F.normalize(hidden.float(), dim=-1) @ memory.keys.transpose(-1, -2)
        features = [similarity, lookup / 5, memory.log_probability[:, None].expand_as(lookup) / 5,
                    logits.amax(-1, keepdim=True).expand_as(lookup) / 3,
                    distance.clamp_min(1).float().log().expand_as(lookup) / 5]
        query = suffixes(tokens)[:, start:]
        match = allowed
        for offset in range(4):
            previous = memory.endings[:, None, :, offset]
            match = match & previous.ge(0) & previous.ne(self.eos) & query[:, :, offset, None].eq(previous)
            features.append(match.float())
        copy_scores = self.scorer(torch.stack(features, dim=-1)).squeeze(-1) - 8
        # A fixed logit of zero always leaves the model an option to generate.
        scores = F.pad(copy_scores.masked_fill(~allowed, -torch.inf), (1, 0))
        return scores.softmax(-1)

    def forward(self, memory: Observations, tokens: torch.Tensor, logits: torch.Tensor,
                hidden: torch.Tensor, window: int) -> torch.Tensor:
        weights = self.weights(memory, tokens, logits, hidden, window)
        base = logits.float().softmax(-1) * weights[:, :, :1]
        index = memory.values[:, None].expand(-1, logits.size(1), -1)
        return base.scatter_add(-1, index, weights[:, :, 1:])

    def loss(self, tokens: torch.Tensor, logits: torch.Tensor, hidden: torch.Tensor,
             targets: torch.Tensor) -> torch.Tensor:
        """Compute only the observed token's mass, avoiding a second vocabulary-sized tensor."""
        memory = Observations.read(tokens, logits, hidden, self.eos)
        weights = self.weights(memory, tokens, logits, hidden, tokens.size(1))
        base = logits.float().softmax(-1).gather(-1, targets.unsqueeze(-1)).squeeze(-1)
        matches = targets.unsqueeze(-1).eq(memory.values[:, None])
        mass = weights[:, :, 0] * base + (weights[:, :, 1:] * matches).sum(-1)
        return -mass.clamp_min(1e-30).log().mean()
