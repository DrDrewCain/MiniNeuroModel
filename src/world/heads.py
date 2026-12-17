from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

import numpy as np
import torch
from torch import nn

from .trips import Matrix


@dataclass(frozen=True)
class Scaler:
    mean: Matrix
    scale: Matrix

    def apply(self, values: Matrix) -> Matrix:
        out: Matrix = (values - self.mean) / self.scale
        return out

    def invert(self, values: Matrix) -> Matrix:
        out: Matrix = values * self.scale + self.mean
        return out


def fit_scaler(values: Matrix) -> Scaler:
    spread = values.std(axis=0)
    return Scaler(mean=values.mean(axis=0), scale=np.where(spread > 1e-9, spread, 1.0))


class Head(nn.Module):
    def __init__(self, inputs: int, outputs: int, width: int = 64):
        super().__init__()
        self.net = nn.Sequential(nn.Linear(inputs, width), nn.GELU(), nn.Linear(width, width), nn.GELU(), nn.Linear(width, outputs))

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        out: torch.Tensor = self.net(x)
        return out


@dataclass(frozen=True)
class Fitted:
    head: Head
    inputs: Scaler
    targets: Scaler
    epochs: int

    def predict(self, x: Matrix) -> Matrix:
        self.head.eval()
        with torch.no_grad():
            scaled = self.head(torch.tensor(self.inputs.apply(x), dtype=torch.float32)).double().numpy()
        return self.targets.invert(scaled)


def validation_mask(groups: Sequence[int], every: int = 7) -> np.ndarray:
    return np.array([g % every == 3 for g in groups])


def fit_head(x: Matrix, y: Matrix, groups: Sequence[int], seed: int = 127, epochs: int = 400, weight_decay: float = 1e-3) -> Fitted:
    torch.manual_seed(seed)
    held = validation_mask(groups)
    if held.all() or not held.any():
        held = np.arange(len(x)) % 7 == 3
    inputs, targets = fit_scaler(x[~held]), fit_scaler(y[~held])
    tx, ty = (torch.tensor(a, dtype=torch.float32) for a in (inputs.apply(x), targets.apply(y)))
    head = Head(x.shape[1], y.shape[1])
    optimizer = torch.optim.AdamW(head.parameters(), lr=3e-3, weight_decay=weight_decay)
    train_idx, val_idx = torch.tensor(np.where(~held)[0]), torch.tensor(np.where(held)[0])
    best, best_state, best_epoch = float("inf"), {k: v.clone() for k, v in head.state_dict().items()}, 0
    generator = torch.Generator().manual_seed(seed)
    for epoch in range(epochs):
        head.train()
        for batch in train_idx[torch.randperm(len(train_idx), generator=generator)].split(128):
            loss = (head(tx[batch]) - ty[batch]).abs().mean()
            optimizer.zero_grad()
            loss.backward()
            optimizer.step()
        head.eval()
        with torch.no_grad():
            score = float((head(tx[val_idx]) - ty[val_idx]).abs().mean())
        if score < best:
            best, best_epoch = score, epoch
            best_state = {k: v.clone() for k, v in head.state_dict().items()}
        if epoch - best_epoch > 40:
            break
    head.load_state_dict(best_state)
    return Fitted(head=head, inputs=inputs, targets=targets, epochs=best_epoch + 1)


PENALTIES = (1e-3, 1e-2, 1e-1, 1.0, 10.0, 100.0, 1000.0, 10000.0)


@dataclass(frozen=True)
class Ridge:
    weights: Matrix
    inputs: Scaler
    targets: Scaler
    penalty: float

    def predict(self, x: Matrix) -> Matrix:
        return self.targets.invert(self.inputs.apply(x) @ self.weights)


def ridge_weights(x: Matrix, y: Matrix, penalty: float) -> Matrix:
    solved: Matrix = np.linalg.solve(x.T @ x + penalty * np.eye(x.shape[1]), x.T @ y)
    return solved


def fit_ridge(x: Matrix, y: Matrix, groups: Sequence[int]) -> Ridge:
    held = validation_mask(groups)
    if held.all() or not held.any():
        held = np.arange(len(x)) % 7 == 3
    inputs, targets = fit_scaler(x[~held]), fit_scaler(y[~held])
    sx, sy = inputs.apply(x), targets.apply(y)
    errors = [float(np.abs(sx[held] @ ridge_weights(sx[~held], sy[~held], p) - sy[held]).mean()) for p in PENALTIES]
    penalty = PENALTIES[int(np.argmin(errors))]
    return Ridge(weights=ridge_weights(sx[~held], sy[~held], penalty), inputs=inputs, targets=targets, penalty=penalty)


def mae(predicted: Matrix, measured: Matrix) -> list[float]:
    return [float(v) for v in np.abs(predicted - measured).mean(axis=0)]
