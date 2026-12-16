"""A small autoregressive decoder conditioned on MiniMac's contextual prompt features."""
from __future__ import annotations

import torch
from torch import nn

from src.model.reasoning import Plan, search


class FormulaDecoder(nn.Module):
    """Generate every output token, including indentation, identifiers and end of text."""

    def __init__(self, dim: int, symbols: int):
        super().__init__()
        self.project = nn.Sequential(nn.Linear(dim, 96), nn.LayerNorm(96), nn.GELU())
        self.local = nn.Conv1d(96, 96, 3, padding=1)
        self.focus = nn.Linear(96, 6)
        self.condition = nn.Sequential(nn.Linear(6 * 96, 128), nn.LayerNorm(128), nn.Tanh())
        self.embedding = nn.Embedding(symbols + 1, 48)
        self.decoder = nn.GRU(48 + 128, 128, batch_first=True)
        self.readout = nn.Linear(128, symbols)
        self.start = symbols

    def context(self, inputs: torch.Tensor, lengths: torch.Tensor) -> torch.Tensor:
        if (inputs.ndim != 3 or lengths.shape != (len(inputs),) or not len(inputs)
                or lengths.min() < 1 or lengths.max() > inputs.size(1) or not inputs.isfinite().all()):
            raise ValueError("Invalid prompt features")
        valid = torch.arange(inputs.size(1), device=inputs.device)[None] < lengths[:, None]
        hidden = self.project(inputs.float()).masked_fill(~valid[:, :, None], 0.)
        hidden = hidden + torch.tanh(self.local(hidden.transpose(1, 2)).transpose(1, 2))
        logits = self.focus(hidden).masked_fill(~valid[:, :, None], -torch.inf)
        pooled = logits.softmax(1).transpose(1, 2) @ hidden
        value: torch.Tensor = self.condition(pooled.flatten(1))
        return value

    def forward(self, inputs: torch.Tensor, lengths: torch.Tensor, targets: torch.Tensor) -> torch.Tensor:
        context = self.context(inputs, lengths)
        start = targets.new_full((len(inputs), 1), self.start)
        prefix = torch.cat((start, targets[:, :-1].clamp_min(0)), dim=1)
        enc = torch.cat((self.embedding(prefix), context[:, None].expand(-1, prefix.size(1), -1)), -1)
        states, _ = self.decoder(enc, context[None])
        scores: torch.Tensor = self.readout(states)
        return scores

    @torch.no_grad()
    def plan(self, inputs: torch.Tensor, lengths: torch.Tensor, eos: int, width: int, limit: int = 40) -> Plan:
        if not 0 <= eos < self.start or not 1 <= limit <= 64:
            raise ValueError("Invalid end token or decoding limit")
        context = self.context(inputs, lengths)
        state = context[:, None]

        def expand(paths: torch.Tensor, parents: torch.Tensor) -> torch.Tensor:
            nonlocal state
            size, count, depth = paths.shape
            token = paths[:, :, -1] if depth else parents.new_full((size, count), self.start)
            previous = state.gather(1, parents[:, :, None].expand(-1, -1, state.size(-1)))
            row = torch.cat((self.embedding(token), context[:, None].expand(-1, count, -1)), -1)
            result, _ = self.decoder(row.reshape(size*count, 1, -1), previous.reshape(1, size*count, -1))
            state = result.reshape(size, count, -1)
            costs: torch.Tensor = -self.readout(state).log_softmax(-1)
            return costs

        return search(inputs, expand, width, limit, eos)

    def generate(self, inputs: torch.Tensor, lengths: torch.Tensor, eos: int,
                 limit: int = 40) -> tuple[torch.Tensor, torch.Tensor]:
        plan = self.plan(inputs, lengths, eos, 1, limit)
        return plan.paths[:, 0], plan.costs[:, 0]
