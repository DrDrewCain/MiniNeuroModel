"""Fail-closed controls for a bounded, non-actuating simulation."""
from __future__ import annotations

import re
from dataclasses import dataclass

import torch

from src.continual.online_world import Decision, OnlineWorld


DIRECTIONS = {"left": (-1, 0), "right": (1, 0), "up": (0, 1), "down": (0, -1), "home": (0, 0)}
MAX_TICKS = 48
STEP = 0.18


def commands(text: str) -> tuple[str, ...]:
    """Only an explicit finite command language can enqueue simulated waypoints."""
    if not isinstance(text, str) or not text.isascii() or len(text) > 160:
        raise ValueError("Invalid command")
    normalized = " ".join(text.lower().split())
    if re.search(r"\b(stop|cancel|halt)\b", normalized):
        return ()
    clauses = normalized.split(" then ")
    if not 1 <= len(clauses) <= 6:
        raise ValueError("Use one to six commands")
    route = []
    for clause in clauses:
        verb, _, direction = clause.partition(" ")
        if verb not in ("move", "go") or direction not in DIRECTIONS:
            raise ValueError("Unsupported command")
        route.append(direction)
    return tuple(route)


def waypoints(start: torch.Tensor, route: tuple[str, ...]) -> list[torch.Tensor]:
    if (start.shape != (2,) or not torch.isfinite(start).all() or start.abs().max() > .9
            or len(route) > 6 or any(word not in DIRECTIONS for word in route)):
        raise ValueError("Invalid route")
    points = []
    position = start
    for word in route:
        offset = start.new_tensor(DIRECTIONS[word]) * STEP
        position = torch.zeros_like(start) if word == "home" else position + offset
        if position.abs().max() > .9:
            raise ValueError("Route leaves the simulated workspace")
        points.append(position)
    return points


@dataclass
class SimulationGuard:
    learner: OnlineWorld
    budget: int
    used: int = 0
    stopped: bool = False

    def __post_init__(self) -> None:
        if type(self.budget) is not int or not 1 <= self.budget <= MAX_TICKS:
            raise ValueError("Use 1 to 48 simulated ticks")

    def stop(self) -> None:
        self.stopped = True
        if self.learner.pending is not None:
            self.learner.discard(self.learner.pending[0])

    def authorize(self, decision: Decision) -> None:
        if (self.stopped or self.used >= self.budget or self.learner.pending is None
                or self.learner.pending[0] is not decision or decision.revision != self.learner.revision
                or not decision.command.isfinite().all() or decision.command.abs().max() > .8
                or not decision.predicted.isfinite().all() or decision.predicted[:2].abs().max() > .98):
            self.stop()
            raise ValueError("Simulation rejected the proposed action")

    def feedback(self, decision: Decision, measurement: torch.Tensor, revision: int) -> tuple[float, float]:
        self.authorize(decision)
        pending = self.learner.pending
        if (pending is None or type(revision) is not int or revision != decision.revision
                or measurement.shape != (4,) or not measurement.isfinite().all()
                or measurement.abs().max() > 1 or measurement[:2].abs().max() > .98
                or (measurement[:2] - pending[1][-1, :2]).abs().max() > .10001
                or not torch.allclose(measurement[:2], pending[1][-1, :2] + .1 * measurement[2:], atol=1e-5)):
            self.stop()
            raise ValueError("Stale or inconsistent simulated feedback")
        try:
            losses = self.learner.observe(decision, measurement)
        except (ValueError, RuntimeError):
            self.stop()
            raise
        self.used += 1
        return losses
