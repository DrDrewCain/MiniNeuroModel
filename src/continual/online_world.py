"""Action, observation and immediate, persistent model updates for a simulated robot."""
from __future__ import annotations

from collections import deque
from dataclasses import dataclass
from pathlib import Path

import torch
from torch import nn
from torch.nn import functional as F

from src.model.attention import create_causal_mask
from src.model.grounded import GroundedModel
from src.model.reasoning import Plan, plan_motion


@dataclass(frozen=True)
class Decision:
    revision: int
    command: torch.Tensor
    predicted: torch.Tensor
    word: int
    plan: Plan | None = None


class OnlineWorld(nn.Module):
    """Predict from past measurements, learn only when the selected action returns feedback."""

    words: torch.Tensor

    def __init__(self, model: GroundedModel, words: torch.Tensor, *, replay_size: int = 32) -> None:
        super().__init__()
        if not 0 <= replay_size <= 4096:
            raise ValueError("Replay size must be between zero and 4096")
        self.model = model
        self.model.eval()
        self.register_buffer("words", words)
        self.lag = nn.Parameter(torch.zeros(2, device=words.device))
        self.revision = 0
        self.pending: tuple[Decision, torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor, int] | None = None
        self.replay: deque[torch.Tensor] = deque(maxlen=replay_size)
        self.prefixes: dict[tuple[int, ...], tuple[torch.Tensor, torch.Tensor]] = {}
        # Cache only the layers that are invariant across online updates.
        model.requires_grad_(False)
        language = model.language
        blocks: list[nn.Module] = [language.layers[-1].get_submodule("attention.o_proj"), language.norm,
                                   model.adapter, model.world.transition[-1]]
        for module in blocks:
            module.requires_grad_(True)
        self.optimizer = torch.optim.Adam([
            {"params": [self.lag], "lr": 0.018},
            {"params": blocks[0].parameters(), "lr": 0.000025},
            {"params": blocks[1].parameters(), "lr": 0.00005},
            {"params": blocks[2].parameters(), "lr": 0.00015},
            {"params": blocks[3].parameters(), "lr": 0.00001},
        ])

    def encode(self, tokens: torch.Tensor) -> torch.Tensor:
        """Replay the trainable transformer block even for a previously asked question."""
        if tokens.ndim != 2 or tokens.size(0) != 1 or not tokens.numel():
            raise ValueError("Expected one nonempty prompt")
        key = tuple(tokens[0].tolist())
        lm = self.model.language
        if key not in self.prefixes:
            with torch.no_grad():
                _, _, states = lm(tokens, output_hidden_states=True)
                if states is None:
                    raise RuntimeError("No prefix states")
                mean = lm.token_embedding(tokens).mean(dim=1)
                if len(self.prefixes) >= 64:
                    self.prefixes.pop(next(iter(self.prefixes)))
                self.prefixes[key] = states[-2].clone(), F.layer_norm(mean, (mean.size(-1),))
        prefix, pooled = self.prefixes[key]
        cos, sin = lm.rope(tokens.size(1), device=tokens.device)
        last, _ = lm.layers[-1](prefix, cos=cos, sin=sin, mask=create_causal_mask(tokens.size(1), tokens.device))
        return torch.stack((lm.norm(last)[:, -1], pooled), dim=1)

    def forecast(self, history: torch.Tensor, past: torch.Tensor, plan: torch.Tensor) -> torch.Tensor:
        """Infer the control response from past actions only. The first prior command has no predecessor."""
        if past.size(1) < 2 or history.size(1) != past.size(1) + 1:
            raise ValueError("Need at least two prior actions and matching history")
        actions = torch.cat((past, plan), dim=1)
        effective = actions[:, 1:] + self.lag * (actions[:, :-1] - actions[:, 1:])
        cut = past.size(1) - 1
        result: torch.Tensor = self.model.world(history[:, 1:], effective[:, :cut], effective[:, cut:])
        return result

    @torch.no_grad()
    def act(self, history: torch.Tensor, past: torch.Tensor, candidates: torch.Tensor, goal: torch.Tensor,
            tokens: torch.Tensor, task: int, *, width: int = 1, horizon: int = 1,
            effort: float = 0.0) -> Decision:
        if self.pending is not None:
            raise RuntimeError("Resolve the previous action before deciding again")
        if (history.ndim != 2 or history.size(-1) != 4 or past.ndim != 2 or past.size(-1) != 2
                or candidates.ndim != 2 or candidates.size(-1) != 2 or not candidates.numel()
                or goal.shape != (2,) or task not in (0, 1, 2)):
            raise ValueError("Invalid two-axis action request")
        if any(not t.isfinite().all() or t.abs().max() > 1 for t in (history, past, candidates, goal)):
            raise ValueError("Expected finite normalized readings")
        n = len(candidates)
        future = self.forecast(history.expand(n, -1, -1), past.expand(n, -1, -1), candidates[:, None])[:, 0]
        plan = None
        if width == 1 and horizon == 1 and effort == 0:
            idx = (future[:, :2] - goal).norm(dim=1).argmin()
        else:
            plan = plan_motion(self.model.world, self.lag, history[None], past[None], candidates[None],
                               goal[None], width, horizon, effort)
            idx = plan.paths[0, 0, 0]
        predicted = future[idx]
        logits = self.model.readout(self.encode(tokens), history[-1:], predicted[None], goal[None], short_horizon=True)
        decision = Decision(self.revision, candidates[idx].clone(), predicted.clone(), int(logits.argmax()), plan)
        self.pending = (decision, history.clone(), past.clone(), goal.clone(), tokens.clone(), task)
        return decision

    def observe(self, decision: Decision, observation: torch.Tensor) -> tuple[float, float]:
        if self.pending is None or self.pending[0] is not decision:
            raise ValueError("Unknown or already consumed decision")
        if observation.shape != (4,) or not observation.isfinite().all() or observation.abs().max() > 1:
            raise ValueError("A finite measured state in range is required")
        _, history, past, goal, tokens, task = self.pending
        start = history[-1]
        actual = observation.detach()
        trajectory = self.forecast(history[None], past[None], decision.command[None, None])
        dynamics_loss = F.smooth_l1_loss(trajectory[0, 0], actual, beta=0.02)
        # Rehearse verified outcomes instead of reinforcing earlier forecast errors.
        row = torch.cat((start, decision.predicted, goal, actual))
        replay = torch.stack([*self.replay, row])
        initial, _, goals, final = replay.split((4, 4, 2, 4), dim=1)
        motion = final[:, :2] - initial[:, :2]
        closing = (goals - initial[:, :2]).norm(dim=1) - (goals - final[:, :2]).norm(dim=1)
        signal = torch.cat((motion, closing[:, None]), dim=1)[:, task]
        hidden = self.encode(tokens).expand(len(replay), -1, -1)
        logits = self.model.readout(hidden, initial, final, goals, short_horizon=True)
        target = self.words[task, (signal > 0).long()]
        reliable = signal.abs() > 1e-5
        language_loss = (F.cross_entropy(logits[reliable], target[reliable]) if reliable.any()
                         else logits.new_zeros(()))
        self.optimizer.zero_grad(set_to_none=True)
        (dynamics_loss + language_loss).backward()
        for group in self.optimizer.param_groups:
            nn.utils.clip_grad_norm_(group["params"], 1.0, error_if_nonfinite=True)
        self.optimizer.step()
        with torch.no_grad():
            self.lag.clamp_(0, 0.95)
        self.replay.append(row)
        self.revision += 1
        self.pending = None
        return dynamics_loss.item(), language_loss.item()

    def discard(self, decision: Decision) -> None:
        """A dropped observation advances neither the optimizer nor the model revision."""
        if self.pending is None or self.pending[0] is not decision:
            raise ValueError("Unknown or already consumed decision")
        self.pending = None

    def save(self, path: Path) -> None:
        if self.pending is not None:
            raise RuntimeError("Finish or discard the pending action before saving")
        state = {name: p.detach() for name, p in self.named_parameters() if p.requires_grad}
        temporary = path.with_suffix(".partial")
        torch.save({"revision": self.revision, "weights": state, "optimizer": self.optimizer.state_dict(),
                    "replay_size": self.replay.maxlen,
                    "replay": list(self.replay)}, temporary)
        temporary.replace(path)

    def restore(self, path: Path) -> None:
        if self.pending is not None:
            raise RuntimeError("Cannot replace a model mid-action")
        data = torch.load(path, map_location=self.lag.device, weights_only=True)
        trainable = {name: p for name, p in self.named_parameters() if p.requires_grad}
        if (data["weights"].keys() != trainable.keys() or
                any(data["weights"][name].shape != p.shape or not data["weights"][name].isfinite().all()
                    for name, p in trainable.items())):
            raise ValueError("Incompatible trainable parameters")
        with torch.no_grad():
            for name, p in trainable.items():
                p.copy_(data["weights"][name])
        self.optimizer.load_state_dict(data["optimizer"])
        self.revision = data["revision"]
        self.replay = deque(data["replay"], maxlen=data.get("replay_size", 32))
        self.prefixes.clear()
