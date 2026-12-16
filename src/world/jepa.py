from __future__ import annotations

import copy
import math

import torch
from torch import nn

SIGREG_POINTS = torch.linspace(-5.0, 5.0, 17)


def unit_directions(width: int, count: int, generator: torch.Generator) -> torch.Tensor:
    directions = torch.randn(width, count, generator=generator)
    unit: torch.Tensor = directions / directions.norm(dim=0, keepdim=True)
    return unit


def sigreg(z: torch.Tensor, directions: torch.Tensor) -> torch.Tensor:
    t = SIGREG_POINTS.to(z)
    gaussian = torch.exp(-0.5 * t ** 2)
    projected = (z @ directions).unsqueeze(2) * t
    real, imaginary = torch.cos(projected).mean(0), torch.sin(projected).mean(0)
    error = ((real - gaussian) ** 2 + imaginary ** 2) * gaussian
    statistic = torch.trapezoid(error, t, dim=1) * z.size(0)
    return statistic.mean()


def gaussian_quantiles(count: int) -> torch.Tensor:
    levels = torch.arange(1, count + 1, dtype=torch.float64) / (count + 1)
    return (math.sqrt(2.0) * torch.erfinv(2 * levels - 1)).float()


def visreg(z: torch.Tensor, directions: torch.Tensor, eps: float = 1e-4) -> torch.Tensor:
    centred = z - z.mean(0)
    spread = z.std(0)
    scale = ((1 - spread) ** 2).mean()
    shaped = centred / (spread.detach() + eps)
    sorted_projections = torch.sort(shaped @ directions, dim=0).values
    shape = ((sorted_projections - gaussian_quantiles(z.size(0)).to(z)[:, None]) ** 2).mean()
    centre = (z.mean(0) ** 2).sum()
    return scale + shape + centre


@torch.no_grad()
def ema_update(target: nn.Module, online: nn.Module, momentum: float) -> None:
    for kept, moving in zip(target.parameters(), online.parameters(), strict=True):
        kept.mul_(momentum).add_(moving.detach(), alpha=1 - momentum)


def effective_rank(z: torch.Tensor) -> float:
    centred = z - z.mean(0)
    values = torch.linalg.svdvals(centred.double())
    if float(values.sum()) <= 1e-12:
        return 0.0
    weights = values / values.sum()
    weights = weights[weights > 0]
    return float(torch.exp(-(weights * weights.log()).sum()))


class Encoder(nn.Module):
    def __init__(self, inputs: int, latent: int = 64, width: int = 256):
        super().__init__()
        self.net = nn.Sequential(nn.Linear(inputs, width), nn.GELU(), nn.Linear(width, width), nn.GELU(), nn.Linear(width, latent))

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        out: torch.Tensor = self.net(x)
        return out


class Predictor(nn.Module):
    def __init__(self, latent: int = 64, actions: int = 3, width: int = 256):
        super().__init__()
        self.net = nn.Sequential(nn.Linear(latent + actions, width), nn.GELU(), nn.Linear(width, width), nn.GELU(), nn.Linear(width, latent))

    def forward(self, z: torch.Tensor, action: torch.Tensor) -> torch.Tensor:
        out: torch.Tensor = z + self.net(torch.cat([z, action], dim=-1))
        return out


def frozen_copy(module: nn.Module) -> nn.Module:
    twin = copy.deepcopy(module)
    for parameter in twin.parameters():
        parameter.requires_grad_(False)
    return twin
