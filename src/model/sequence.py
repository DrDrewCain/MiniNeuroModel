"""Shared recurrent state for compositional language questions and route descriptions."""
from __future__ import annotations

import torch
from torch import nn
from torch.nn import functional as F


class StateReader(nn.Module):
    """Infer a state transition per clause, compose in order and read through the LM vocabulary."""

    def __init__(self, dim: int):
        super().__init__()
        self.operation = nn.Sequential(nn.LayerNorm(dim), nn.Linear(dim, 64), nn.SiLU(), nn.Linear(64, 5))
        self.answer = nn.Sequential(nn.Linear(4, 32), nn.SiLU(), nn.Linear(32, 32), nn.SiLU(), nn.Linear(32, 7))

    def forward(self, clauses: torch.Tensor, query: torch.Tensor,
                vocabulary: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor]:
        if (clauses.ndim != 3 or not 1 <= clauses.size(1) <= 12 or query.shape != (len(clauses),)
                or query.min() < 0 or query.max() > 3):
            raise ValueError("Expected 1 to 12 clauses and an axis or inventory query")
        operations = self.operation(clauses)
        state = clauses.new_zeros(len(clauses), 2)
        for probs in operations.softmax(-1).unbind(dim=1):
            offset = probs[:, 1:4:2] - probs[:, :4:2]
            state = (1 - probs[:, 4:]) * state + offset
        value = state.gather(1, (query % 2)[:, None])
        task = F.one_hot(query.clamp_max(2), 3).to(value)
        coefficients = self.answer(torch.cat((value, task), dim=1))
        return coefficients @ vocabulary, state, operations
