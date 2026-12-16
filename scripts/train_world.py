"""Train on transitions and evaluate counterfactual rollouts without teacher forcing."""
from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import torch
from torch import nn

from src.data.motion import Episode, episodes, simulate
from src.model.world import MotionWorld


def distances(pred: torch.Tensor, future: torch.Tensor) -> torch.Tensor:
    error: torch.Tensor = torch.linalg.vector_norm(pred[..., :2] - future[..., :2], dim=-1)
    return error


def horizons(error: torch.Tensor) -> dict[str, float]:
    return {str(n): error[:, n - 1].mean().item() for n in (1, 6, 12)}


@torch.no_grad()
def benchmark(model: MotionWorld, sample: Episode) -> dict[str, object]:
    model.eval()
    h, a, plan, truth = sample.history, sample.past, sample.plan, sample.future
    x = h[:, -1]
    context = model.infer(h, a)
    pred = model.rollout(x, context, plan)
    steps = torch.arange(1, 13, device=x.device)[None, :, None]
    ballistic = (x[:, None, :2] + 0.1 * steps * x[:, None, 2:]).clamp(-1, 1)
    opposite = simulate(x, -plan, sample.conditions)
    alt = model.rollout(x, context, -plan)
    actual_effect = truth[:, -1, :2] - opposite[:, -1, :2]
    effect = pred[:, -1, :2] - alt[:, -1, :2]
    meaningful = actual_effect.norm(dim=-1) > 0.1
    correct = (effect * actual_effect).sum(dim=-1) > 0
    contact = truth[:, :, :2].abs().eq(1).any(dim=-1).any(dim=-1)
    err = distances(pred, truth)
    return {
        "episodes": len(h), "mean_position_error": horizons(err),
        "stationary": horizons(distances(x[:, None], truth)),
        "constant_velocity": horizons(distances(ballistic, truth)),
        "wrong_action": horizons(distances(alt, truth)),
        "shuffled_context": horizons(distances(model.rollout(x, context.roll(1, 0), plan), truth)),
        "counterfactual_effect_error": (actual_effect - effect).norm(dim=-1).mean().item(),
        "counterfactual_direction": correct[meaningful].float().mean().item() if meaningful.any() else None,
        "counterfactual_count": int(meaningful.sum()), "episodes_with_contact": int(contact.sum()),
        "contact_error_12": err[contact, -1].mean().item() if contact.any() else None,
        "no_contact_error_12": err[~contact, -1].mean().item() if (~contact).any() else None,
    }


@torch.no_grad()
def planning(model: MotionWorld, sample: Episode, seed: int, candidates: int = 16) -> dict[str, float]:
    """Select a plan using predictions only. Reveal simulator outcomes after selection."""
    generator = torch.Generator().manual_seed(seed)
    batch = len(sample.history)
    goal = torch.rand(batch, 2, generator=generator) * 2 - 1
    plans = (2 * torch.rand(batch * candidates, 4, 2, generator=generator) - 1).repeat_interleave(3, dim=1)
    context = model.infer(sample.history, sample.past).repeat_interleave(candidates, dim=0)
    start = sample.history[:, -1].repeat_interleave(candidates, dim=0)
    predicted = model.rollout(start, context, plans)
    choice = distances(predicted[:, -1].reshape(batch, candidates, 4), goal[:, None]).argmin(dim=1)
    actual = simulate(start, plans, sample.conditions.repeat_interleave(candidates, dim=0))
    errors = distances(actual[:, -1].reshape(batch, candidates, 4), goal[:, None])
    return {"candidates": candidates, "random_mean": errors.mean().item(),
            "chosen_mean": errors.gather(1, choice[:, None]).mean().item(),
            "oracle_mean": errors.min(dim=1).values.mean().item()}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--device", choices=["cpu", "cuda"], default="cpu")
    parser.add_argument("--local-fit", action="store_true")
    parser.add_argument("--steps", type=int, default=2400)
    parser.add_argument("--batch", type=int, default=256)
    args = parser.parse_args()
    if not 1 <= args.steps <= 100000 or args.batch < 1:
        parser.error("invalid training size")
    torch.set_num_threads(3)
    torch.manual_seed(42)
    model = MotionWorld(local_fit=args.local_fit).to(args.device)
    dev = episodes(1024, 500001, device=args.device)
    args.output.mkdir(parents=True, exist_ok=False)
    optimizer = torch.optim.AdamW(model.parameters(), lr=0.003)
    schedule = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, args.steps, eta_min=0.00015)
    best = float("inf")
    chosen = 0
    started = time.perf_counter()
    for step in range(1, args.steps + 1):
        model.train()
        batch = episodes(args.batch, step, device=args.device)
        prediction = model(batch.history, batch.past, batch.plan)
        delta = prediction - batch.future
        # Score the whole open-loop trajectory, with less weight on velocity than position.
        loss = delta[:, :, :2].abs().mean() + 0.2 * delta[:, :, 2:].abs().mean()
        optimizer.zero_grad(set_to_none=True)
        loss.backward()
        nn.utils.clip_grad_norm_(model.parameters(), 1.0, error_if_nonfinite=True)
        optimizer.step()
        schedule.step()
        if step == 1 or step % 200 == 0 or step == args.steps:
            with torch.no_grad():
                model.eval()
                pred = model(dev.history, dev.past, dev.plan)
                error = distances(pred, dev.future).mean().item()
                print("step", step, "validation mean distance", round(error, 5), flush=True)
                if error < best:
                    best, chosen = error, step
                    torch.save(model.state_dict(), args.output / "candidate.pt")
                    (args.output / "candidate.pt").replace(args.output / "dynamics.pt")
    model.cpu().load_state_dict(torch.load(args.output / "dynamics.pt", weights_only=True, map_location="cpu"))
    test = episodes(4096, 500002)
    shifted = episodes(4096, 500003, shifted=True)
    result = {"device": args.device, "local_fit": args.local_fit, "elapsed_seconds": time.perf_counter() - started,
              "training_episodes": args.steps * args.batch, "steps": args.steps, "selected": chosen,
              "weights": sum(p.numel() for p in model.parameters()), "test": benchmark(model, test),
              "lower_friction": benchmark(model, shifted), "planning": planning(model, episodes(1024, 500004), 500005)}
    report = json.dumps(result, allow_nan=False, indent=2)
    (args.output / "metrics.json").write_text(report + "\n")
    print(report)


if __name__ == "__main__":
    main()
