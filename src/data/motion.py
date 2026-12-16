"""Seeded synthetic point-robot episodes. These equations are never called by the predictor."""
from __future__ import annotations

from dataclasses import dataclass

import torch


@dataclass
class Episode:
    history: torch.Tensor
    past: torch.Tensor
    plan: torch.Tensor
    future: torch.Tensor
    conditions: torch.Tensor


def simulate(initial: torch.Tensor, actions: torch.Tensor, conditions: torch.Tensor) -> torch.Tensor:
    position, velocity = initial.chunk(2, dim=-1)
    retention, gain, drift = conditions.unbind(dim=-1)
    result = []
    for action in actions.unbind(dim=1):
        velocity = (retention * velocity + gain * action + drift).clamp(-1, 1)
        candidate = position + 0.1 * velocity
        position = candidate.clamp(-1, 1)
        velocity = torch.where(candidate.abs() > 1, -0.4 * velocity, velocity)
        result.append(torch.cat((position, velocity), dim=-1))
    return torch.stack(result, dim=1)


def episodes(count: int, seed: int, *, past: int = 10, horizon: int = 12, shifted: bool = False,
             device: str = "cpu") -> Episode:
    if min(count, past, horizon) < 1:
        raise ValueError("Use positive batch and sequence lengths")
    generator = torch.Generator().manual_seed(seed)

    def uniform(*shape: int) -> torch.Tensor:
        return torch.rand(count, *shape, generator=generator)

    retention = (0.95 + 0.04 * uniform(2)) if shifted else (0.65 + 0.28 * uniform(2))
    gain = 0.08 + 0.20 * uniform(2)
    drift = (uniform(2) - 0.5) * 0.05
    conditions = torch.stack((retention, gain, drift), dim=-1)
    initial = torch.cat((2 * uniform(2) - 1, uniform(2) - 0.5), dim=-1)
    prior = 2 * uniform(past, 2) - 1
    # A new independent plan begins after the observation history.
    plan = (2 * uniform((horizon + 2) // 3, 2) - 1).repeat_interleave(3, dim=1)[:, :horizon]
    history = torch.cat((initial[:, None], simulate(initial, prior, conditions)), dim=1)
    future = simulate(history[:, -1], plan, conditions)
    return Episode(*(item.to(device) for item in (history, prior, plan, future, conditions)))
