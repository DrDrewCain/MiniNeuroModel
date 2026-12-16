from __future__ import annotations

from collections.abc import Iterator, Mapping
import copy
from dataclasses import dataclass, field
import math
from typing import Protocol

import torch
from torch import nn

from .feedforward import SwiGLU


class GrowthConfig(Protocol):
    d_model: int
    d_ff: int
    ff_type: str
    bias: bool
    dropout: float
    expert_counts: tuple[int, ...]


class GrowableModel(Protocol):
    @property
    def config(self) -> GrowthConfig: ...

    @property
    def layers(self) -> nn.ModuleList: ...

    @property
    def training(self) -> bool: ...

    def parameters(self, recurse: bool = True) -> Iterator[nn.Parameter]: ...


class RoutedSwiGLU(nn.Module):
    def __init__(self, width: int, hidden: int, count: int):
        super().__init__()
        self.router = nn.Linear(width, count, bias=False)
        self.experts = nn.ModuleList(SwiGLU(width, hidden) for _ in range(count))
        self.last_counts: list[int] = []
        self.balance: torch.Tensor | None = None
        self.redirect: dict[int, int] = {}

    def rerouted(self, selected: torch.Tensor) -> torch.Tensor:
        count = len(self.experts)
        for source, target in self.redirect.items():
            if not (0 <= source < count and 0 <= target < count) or source == target:
                raise ValueError(f"Redirect {source} -> {target} must join two different experts of {count}")
            if target in self.redirect:
                raise ValueError("Redirect targets must not themselves be redirected")
        table = torch.arange(count, device=selected.device)
        table[torch.tensor(list(self.redirect), device=selected.device)] = torch.tensor(
            list(self.redirect.values()), device=selected.device)
        return table[selected]

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        flat = x.reshape(-1, x.shape[-1])
        scores = self.router(flat)
        selected = scores.argmax(1)
        if self.redirect and not self.training:
            selected = self.rerouted(selected)
        result = torch.empty_like(flat)
        self.last_counts = []
        self.balance = None
        for i, expert in enumerate(self.experts):
            indices = torch.where(selected == i)[0]
            self.last_counts.append(indices.numel())
            if indices.numel():
                values = expert(flat.index_select(0, indices))
                result.index_copy_(0, indices, values.to(result.dtype))
        if self.training and torch.is_grad_enabled():
            probs = scores.float().softmax(-1)
            freq = probs.new_tensor(self.last_counts) / max(1, len(flat))
            self.balance = len(self.experts) * (freq * probs.mean(0)).sum()
            gate = probs.gather(1, selected[:, None])
            result = result * (1 + (gate - gate.detach())).to(result.dtype)
        return result.view_as(x)


def capacity(model: GrowableModel) -> dict[str, int]:
    total = sum(p.numel() for p in model.parameters())
    routed = [block.feed_forward for block in model.layers if isinstance(block.feed_forward, RoutedSwiGLU)]
    per_expert = 3 * model.config.d_model * model.config.d_ff
    inactive = sum((len(ff.experts) - 1) * per_expert for ff in routed)
    return dict(total=total, active_per_token=total - inactive,
                experts=len(model.layers) + inactive // per_expert, selected_per_token=len(model.layers))


SPLITS = ("principal", "copy")
TWO_MEANS_ROUNDS = 10


@dataclass(frozen=True)
class Split:
    layer: int
    expert: int
    donor: int
    division: str = field(default="copy", compare=False)


@torch.no_grad()
def two_means(inputs: torch.Tensor) -> torch.Tensor | None:
    if len(inputs) < 2:
        return None
    unit = torch.nn.functional.normalize(inputs.double(), dim=1)
    centered = unit - unit.mean(0)
    if not bool(centered.abs().max() > 0):
        return None
    side = centered @ torch.linalg.svd(centered, full_matrices=False).Vh[0] > 0
    direction = None
    for _ in range(TWO_MEANS_ROUNDS):
        if bool(side.all()) or not bool(side.any()):
            return None
        first, second = (torch.nn.functional.normalize(unit[mask].sum(0), dim=0) for mask in (~side, side))
        direction = second - first
        updated = unit @ direction > 0
        if torch.equal(updated, side):
            break
        side = updated
    if direction is None or bool(side.all()) or not bool(side.any()):
        return None
    return direction


@torch.no_grad()
def divide(router: torch.Tensor, donor: int, expert: int, inputs: torch.Tensor, scale: float) -> bool:
    direction = two_means(inputs[router[:expert].matmul(inputs.T.to(router.dtype)).argmax(0) == donor]
                          if expert > 1 else inputs)
    if direction is None:
        return False
    step = direction.to(router.dtype)
    if expert == 1:
        router[0] = -scale * step / 2
        router[1] = scale * step / 2
        return True
    scores = inputs.to(router.dtype) @ router[:expert].T
    others = scores.argmax(1) != donor
    reach = (inputs.to(router.dtype) @ step).abs()
    bound = float(router[donor].norm() / step.norm())
    if bool(others.any()):
        margin = scores[others].max(1).values - scores[others, donor]
        bound = min(bound, float((margin / reach[others].clamp_min(1e-30)).min()))
    if not bound > 0:
        return False
    router[expert] = router[donor] + bound * step / 2
    router[donor] -= bound * step / 2
    return True


def layout(model: GrowableModel) -> list[int]:
    return list(model.config.expert_counts or [1] * len(model.layers))


def ranking(counts: list[int]) -> list[int]:
    return sorted(range(len(counts)), key=lambda i: (counts[i], i))


def allocation(model: GrowableModel, additions: int, offset: int = 0) -> list[int]:
    if type(additions) is not int or additions < 1:
        raise ValueError("Growth adds a positive whole number of experts")
    if type(offset) is not int or offset < 0:
        raise ValueError("The proposal offset is a nonnegative whole number")
    counts = layout(model)
    for _ in range(additions):
        order = ranking(counts)
        counts[order[offset % len(order)]] += 1
    return counts


@torch.no_grad()
def expand(model: GrowableModel, additions: int = 1, offset: int = 0, kind: str = "copy",
           inputs: Mapping[int, torch.Tensor] | None = None) -> list[Split]:
    config = model.config
    if config.ff_type != "swiglu" or config.bias or config.dropout:
        raise ValueError("Sparse growth requires bias-free SwiGLU and zero dropout")
    if kind not in SPLITS:
        raise ValueError(f"The split kind must be one of {', '.join(SPLITS)}")
    if kind == "principal" and inputs is None:
        raise ValueError("A principal split needs the donor layer's inputs")
    counts = allocation(model, additions, offset)
    turn = offset // len(counts)
    splits = []
    for layer, (block, count) in enumerate(zip(model.layers, counts, strict=True)):
        old = block.feed_forward
        source: list[nn.Module]
        if isinstance(old, RoutedSwiGLU):
            source, routed = list(old.experts), old
        elif isinstance(old, SwiGLU):
            source, routed = [old], None
        else:
            raise ValueError("Sparse growth requires SwiGLU feed-forward layers")
        current = len(source)
        if count == current:
            continue
        ref = next(old.parameters())
        with torch.device("meta"):
            new = RoutedSwiGLU(config.d_model, config.d_ff, count)
        new.router = nn.Linear(config.d_model, count, bias=False, device=ref.device, dtype=ref.dtype)
        if routed is not None:
            new.router.weight[:current].copy_(routed.router.weight)
        order = list(range(current))
        if routed is not None and routed.last_counts:
            busy = routed.last_counts
            order.sort(key=lambda i: -busy[i])
        scale = float(new.router.weight.norm(dim=1).mean())
        for i in range(count):
            if i < current:
                new.experts[i] = source[i]
                continue
            donor = order[(i - current + turn) % current]
            new.experts[i] = copy.deepcopy(source[donor])
            seen = inputs.get(layer) if inputs is not None else None
            if kind == "principal" and seen is not None and divide(new.router.weight, donor, i, seen, scale):
                splits.append(Split(layer, i, donor, "principal"))
                continue
            splits.append(Split(layer, i, donor, "copy" if kind == "copy" else "copy: no principal division"))
            if routed is not None:
                new.router.weight[i].mul_(.001).add_(routed.router.weight[donor])
        block.feed_forward = new.train(model.training)
    config.expert_counts = tuple(counts)
    return splits


def stalled(losses: list[float], patience: int = 2, min_gain: float = .001) -> bool:
    if patience < 1 or min_gain < 0 or not math.isfinite(min_gain):
        raise ValueError("Invalid growth policy")
    if any(not math.isfinite(x) or x < 0 for x in losses):
        raise ValueError("Invalid validation loss")
    if len(losses) <= patience:
        return False
    previous = min(losses[:-patience])
    return min(losses[-patience:]) >= previous - min_gain and losses[-1] <= previous * 1.01
