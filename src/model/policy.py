"""Small action policy trained on verified local planner choices in simulation."""
from __future__ import annotations

import torch
from torch import nn

from src.model.reasoning import Plan, plan_motion
from src.model.world import MotionWorld


def controls() -> torch.Tensor:
    axis = torch.tensor([-0.8, 0., 0.8])
    return torch.cartesian_prod(axis, axis)


def features(history: torch.Tensor, past: torch.Tensor, goals: torch.Tensor, lag: torch.Tensor) -> torch.Tensor:
    now = history[:, -1]
    return torch.cat((now, goals - now[:, :2], past[:, -1], lag.expand(len(history), -1),
                      history[:, -1, 2:] - history[:, -2, 2:]), dim=1)


def student() -> nn.Module:
    return nn.Sequential(nn.Linear(12, 64), nn.SiLU(), nn.Linear(64, 64), nn.SiLU(), nn.Linear(64, 9))


def teacher(world: MotionWorld, lag: torch.Tensor, history: torch.Tensor, past: torch.Tensor,
            goals: torch.Tensor, *, width: int = 6, horizon: int = 6) -> Plan:
    choices = controls().to(history).expand(len(history), -1, -1)
    result: Plan = plan_motion(world, lag, history, past, choices, goals, width, horizon)
    return result
