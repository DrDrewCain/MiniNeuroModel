"""Condition the language model's vocabulary on a proposed trajectory."""
from __future__ import annotations

import torch
from torch import nn

from src.model.llm import ContinualLLM
from src.model.world import MotionWorld


class GroundingAdapter(nn.Module):
    def __init__(self, dim: int) -> None:
        super().__init__()
        self.query = nn.Sequential(nn.Linear(dim, 32), nn.Tanh())
        self.project = nn.Sequential(nn.Linear(32 + 7, 96), nn.SiLU(), nn.Linear(96, 96), nn.SiLU(),
                                     nn.Linear(96, dim))

    def forward(self, hidden: torch.Tensor, start: torch.Tensor, end: torch.Tensor, goal: torch.Tensor,
                *, short_horizon: bool = False) -> torch.Tensor:
        # Features use only the proposed trajectory and the caller's goal.
        shift = end[:, :2] - start[:, :2]
        before, after = goal - start[:, :2], goal - end[:, :2]
        change = before.norm(dim=-1, keepdim=True) - after.norm(dim=-1, keepdim=True)
        # A single tick typically covers about a tenth of a training rollout.
        scale = 10 if short_horizon else 1
        geometry = torch.cat((scale * shift, scale * change, before, after), dim=1)
        last, pooled = hidden.unbind(dim=1)
        adjustment = self.project(torch.cat((self.query(pooled), geometry * 5), dim=1))
        output: torch.Tensor = last + adjustment
        return output


class GroundedModel(nn.Module):
    """Predict trajectories and supply one grounded word to a language prompt."""

    def __init__(self, world: MotionWorld, language: ContinualLLM) -> None:
        super().__init__()
        self.world = world.requires_grad_(False).eval()
        self.language = language.requires_grad_(False).eval()
        self.adapter = GroundingAdapter(language.config.d_model)

    def prompt(self, tokens: torch.Tensor) -> torch.Tensor:
        _, _, states = self.language(tokens, output_hidden_states=True)
        if states is None:
            raise RuntimeError("Language backbone did not return a hidden state")
        # Keep the normal next-word representation for scoring. Pool the question
        # separately so a shared ending such as "the robot goes" cannot hide the axis.
        pooled = self.language.token_embedding(tokens).mean(dim=1)
        pooled = torch.nn.functional.layer_norm(pooled, (pooled.size(-1),))
        return torch.stack((states[-1][:, -1], pooled), dim=1)

    def readout(self, hidden: torch.Tensor, start: torch.Tensor, end: torch.Tensor, goal: torch.Tensor,
                *, short_horizon: bool = False) -> torch.Tensor:
        adapted = self.adapter(hidden, start, end, goal, short_horizon=short_horizon)
        logits: torch.Tensor = self.language.lm_head(adapted)
        return logits

    def forward(self, tokens: torch.Tensor, history: torch.Tensor, past: torch.Tensor,
                plan: torch.Tensor, goal: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor]:
        trajectory = self.world(history, past, plan)
        logits = self.readout(self.prompt(tokens), history[:, -1], trajectory[:, -1], goal,
                              short_horizon=plan.size(1) == 1)
        return trajectory, logits
