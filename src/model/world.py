"""An action-conditioned transition model for continuous position and velocity observations."""
from __future__ import annotations

import torch
from torch import nn


class MotionWorld(nn.Module):
    """Infer hidden motion conditions from history, then roll out proposed actions.

    The same transition is used along each axis. Observations concatenate
    position and measured velocity. Actions are normalized control inputs.
    No simulator parameters or future measurements enter the model.
    """

    def __init__(self, width: int = 64, latent: int = 16, *, local_fit: bool = False) -> None:
        super().__init__()
        self.local_fit = local_fit
        self.encoder = nn.Sequential(
            nn.Linear(7, width), nn.SiLU(), nn.Linear(width, width), nn.SiLU(), nn.Linear(width, latent),
        )
        self.transition = nn.Sequential(
            nn.Linear(latent + 5, width), nn.SiLU(), nn.Linear(width, width), nn.SiLU(),
            nn.Linear(width, 2),
        )

    def infer(self, history: torch.Tensor, actions: torch.Tensor) -> torch.Tensor:
        if (history.ndim != 3 or actions.ndim != 3 or history.size(1) < 2
                or history.shape != (actions.size(0), actions.size(1) + 1, 2 * actions.size(2))):
            raise ValueError("Need one observation before each action and one final observation")
        p, v = history.chunk(2, dim=-1)
        dv = v[:, 1:] - v[:, :-1]
        features = torch.stack((p[:, :-1], v[:, :-1], actions, dv, dv * actions,
                                dv * v[:, :-1], p[:, 1:] - p[:, :-1]), dim=-1)
        encoded: torch.Tensor = self.encoder(features).mean(dim=1)
        if not self.local_fit:
            return encoded
        # Estimate local velocity changes from observed free motion. Contact
        # and saturated sensors would bias the fit. A ridge handles little excitation.
        design = torch.stack((v[:, :-1], actions, torch.ones_like(actions)), dim=-1).transpose(1, 2)
        usable = (p[:, 1:].abs() < 1) & (v[:, 1:].abs() < 1)
        design = design * usable.transpose(1, 2).unsqueeze(-1)
        t = design.transpose(-1, -2)
        ridge = 0.001 * torch.eye(3, device=v.device, dtype=v.dtype)
        coefficients = torch.linalg.solve(t @ design + ridge, t @ dv.transpose(1, 2).unsqueeze(-1))
        return torch.cat((encoded, coefficients.squeeze(-1)), dim=-1)

    def rollout(self, initial: torch.Tensor, context: torch.Tensor, plan: torch.Tensor) -> torch.Tensor:
        if (plan.ndim != 3 or not plan.size(1) or initial.shape != (plan.size(0), 2 * plan.size(2))
                or context.shape[:2] != (plan.size(0), plan.size(2))):
            raise ValueError("Plans must match the batch and observed axes")
        position, velocity = initial.chunk(2, dim=-1)
        coefficients = context[..., -3:] if self.local_fit else None
        if coefficients is not None:
            context = context[..., :-3]
        predictions = []
        for action in plan.unbind(dim=1):
            free = velocity
            if coefficients is not None:
                free = (velocity + coefficients[..., 0] * velocity + coefficients[..., 1] * action
                        + coefficients[..., 2]).clamp(-1, 1)
            features = torch.stack((position, free, action, torch.relu(free - (1 - position) * 10),
                                    torch.relu(-free - (1 + position) * 10)), dim=-1)
            output = self.transition(torch.cat((features, context), dim=-1))
            displacement, change = output.unbind(dim=-1)
            position = (position + 0.1 * (free + displacement)).clamp(-1, 1)
            velocity = (free + change).clamp(-1, 1)
            predictions.append(torch.cat((position, velocity), dim=-1))
        return torch.stack(predictions, dim=1)

    def forward(self, history: torch.Tensor, past: torch.Tensor, plan: torch.Tensor) -> torch.Tensor:
        return self.rollout(history[:, -1], self.infer(history, past), plan)
