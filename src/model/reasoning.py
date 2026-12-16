"""Bounded search over alternative text completions or predicted physical trajectories."""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import Protocol

import torch
from torch.nn import functional as F

from src.model.attention import AttentionCache
from src.model.world import MotionWorld


class ContextWindow(Protocol):
    max_seq_len: int


class TextModel(Protocol):
    @property
    def config(self) -> ContextWindow: ...

    def eval(self) -> torch.nn.Module: ...

    def __call__(self, input_ids: torch.Tensor, attention_mask: torch.Tensor | None = None,
                 past_key_values: list[AttentionCache] | None = None, use_cache: bool = False,
                 output_hidden_states: bool = False,
                 ) -> tuple[torch.Tensor, list[AttentionCache] | None, list[torch.Tensor] | None]: ...


@dataclass(frozen=True)
class Plan:
    paths: torch.Tensor
    costs: torch.Tensor

    def record(self, row: int = 0) -> dict[str, object]:
        return {"selected": 0, "candidates": [
            {"ids": path, "cost": cost} for path, cost in
            zip(self.paths[row].tolist(), self.costs[row].tolist(), strict=True)
        ]}


def search(start: torch.Tensor, expand: Callable[[torch.Tensor, torch.Tensor], torch.Tensor],
           width: int, horizon: int, stop: int | None = None) -> Plan:
    """Keep the lowest cumulative cost paths. Parent indices align incremental model state."""
    if not 1 <= width <= 16 or not 1 <= horizon <= 128 or start.ndim < 1 or not len(start):
        raise ValueError("Expected a nonempty batch, width 1..16 and horizon 1..128")
    size = len(start)
    paths = torch.empty(size, 1, 0, device=start.device, dtype=torch.long)
    parents = torch.zeros(size, 1, device=start.device, dtype=torch.long)
    costs = torch.zeros(size, 1, device=start.device)
    lengths = torch.zeros_like(costs)
    for _ in range(horizon):
        increment = expand(paths, parents)
        if (increment.ndim != 3 or increment.shape[:2] != costs.shape or not increment.size(-1)
                or not torch.isfinite(increment).all()):
            raise ValueError("Invalid candidate costs")
        options = increment.size(-1)
        finished = paths[:, :, -1].eq(stop) if stop is not None and paths.size(-1) else torch.zeros_like(
            costs, dtype=torch.bool)
        if stop is not None:
            if not 0 <= stop < options:
                raise ValueError("Invalid terminal token")
            padding = torch.arange(options, device=start.device).ne(stop)
            increment = torch.where(finished[:, :, None], torch.where(padding, torch.inf, 0.), increment)
        lengths = lengths + (~finished).float()
        totals = costs.unsqueeze(-1) + increment
        k = min(width, totals.size(1) * options)
        ranks = totals / lengths.unsqueeze(-1) if stop is not None else totals
        _, chosen = ranks.flatten(1).topk(k, largest=False, sorted=True)
        parents = chosen // options
        costs = totals.flatten(1).gather(1, chosen)
        lengths = lengths.gather(1, parents)
        previous = paths.gather(1, parents.unsqueeze(-1).expand(-1, -1, paths.size(-1)))
        paths = torch.cat((previous, chosen.remainder(options).unsqueeze(-1)), dim=-1)
        if stop is not None and paths[:, :, -1].eq(stop).all():
            break
    return Plan(paths, costs / lengths if stop is not None else costs)


@torch.no_grad()
def plan_text(model: TextModel, prompt: torch.Tensor, width: int, horizon: int,
              eos: int | None, repeat_cost: float) -> Plan:
    """Score actual model continuations. Penalize repeated generated four-grams."""
    if (prompt.ndim != 2 or not prompt.numel() or prompt.size(1) + horizon - 1 > model.config.max_seq_len
            or not 0 <= repeat_cost <= 100):
        raise ValueError("Invalid text planning context or repetition cost")
    model.eval()
    cache: list[AttentionCache] | None = None

    def expand(paths: torch.Tensor, parents: torch.Tensor) -> torch.Tensor:
        nonlocal cache
        batch, beams, depth = paths.shape
        if cache is None:
            tokens = prompt
        else:
            prior_width = cache[0].key.size(0) // batch
            take = (parents + torch.arange(batch, device=prompt.device)[:, None] * prior_width).flatten()
            cache = [AttentionCache(layer.key.index_select(0, take), layer.value.index_select(0, take))
                     for layer in cache]
            tokens = paths[:, :, -1].reshape(-1, 1)
        logits, cache, _ = model(tokens, past_key_values=cache, use_cache=True)
        costs = -F.log_softmax(logits[:, -1].float(), -1).reshape(batch, beams, -1)
        if depth >= 4 and repeat_cost:
            grams = paths.unfold(-1, 4, 1)
            matched = (grams[..., :3] == paths[:, :, None, -3:]).all(-1)
            costs.scatter_add_(-1, grams[..., -1], repeat_cost * matched.float())
        return costs

    return search(prompt, expand, width, horizon, eos)


@torch.no_grad()
def plan_motion(world: MotionWorld, lag: torch.Tensor, histories: torch.Tensor, past: torch.Tensor,
                controls: torch.Tensor, goals: torch.Tensor, width: int, horizon: int,
                effort: float = 0.0) -> Plan:
    """Model predictive control. Only observed history enters the dynamics fit."""
    if histories.ndim != 3 or past.ndim != 3 or controls.ndim != 3 or goals.ndim != 2:
        raise ValueError("Expected batched history, actions, controls and goals")
    batch, choices, axes = controls.shape
    if (not 1 <= horizon <= 12 or not 1 <= choices <= 64 or axes != 2 or not 0 <= effort <= 1
            or past.shape[1] < 2 or past.shape != (batch, histories.size(1) - 1, axes)
            or histories.shape != (batch, past.size(1) + 1, 4) or goals.shape != (batch, 2)
            or lag.shape != (2,) or lag.min() < 0 or lag.max() > 1):
        raise ValueError("Inconsistent dimensions or motion planning budget")
    if any(not t.isfinite().all() or t.abs().max() > 1 for t in (histories, past, controls, goals, lag)):
        raise ValueError("Expected normalized finite observations and controls")
    effective = past[:, 1:] + lag * (past[:, :-1] - past[:, 1:])
    context = world.infer(histories[:, 1:], effective)
    states = histories[:, -1:, :]
    last = past[:, -1:, :]
    rows = torch.arange(batch, device=controls.device)[:, None]

    def expand(paths: torch.Tensor, parents: torch.Tensor) -> torch.Tensor:
        nonlocal states, last
        beams, depth = paths.size(1), paths.size(2)
        if depth:
            selected = paths[:, :, -1]
            states = states[rows, parents, selected]
            last = controls[rows, selected]
        action = controls[:, None] + lag * (last[:, :, None] - controls[:, None])
        initial = states[:, :, None].expand(-1, -1, choices, -1).reshape(-1, 4)
        latent = context[:, None, None].expand(-1, beams, choices, -1, -1).reshape(-1, 2, context.size(-1))
        states = world.rollout(initial, latent, action.reshape(-1, 1, 2)).reshape(batch, beams, choices, 4)
        distance = (states[..., :2] - goals[:, None, None]).square().sum(-1)
        terminal = 0.02 * states[..., 2:].square().sum(-1) if depth + 1 == horizon and horizon > 1 else 0.
        result: torch.Tensor = distance + terminal + effort * controls.square().sum(-1)[:, None]
        return result

    return search(histories, expand, width, horizon)
