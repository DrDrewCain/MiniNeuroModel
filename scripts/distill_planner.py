"""Local hard-label distillation. No remote model, credentials, prompts or service logs."""
from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import torch
from torch.nn import functional as F

from scripts.adapt_world import stream
from scripts.edge_demo import checkpoint_files, restore, sha256
from src.continual.online_world import OnlineWorld
from src.data.motion import simulate
from src.model.policy import controls, features, student, teacher


def scenes(size: int, seed: int):
    history, prior, _, _, conditions = stream(size, 0.2, seed)
    goals = 1.4 * torch.rand(size, 2, generator=torch.Generator().manual_seed(seed + 7)) - 0.7
    return history, prior, goals, conditions


@torch.no_grad()
def examples(agent: OnlineWorld, size: int, seed: int):
    h, a, goals, _ = scenes(size, seed)
    x = features(h, a, goals, agent.lag)
    labels = []
    for start in range(0, size, 128):
        end = start + 128
        plan = teacher(agent.model.world, agent.lag, h[start:end], a[start:end], goals[start:end])
        labels.append(plan.paths[:, 0, 0])
    y = torch.cat(labels)
    if not x.isfinite().all() or y.min() < 0 or y.max() >= len(controls()) or len(x.unique(dim=0)) != size:
        raise ValueError("Invalid or duplicate training examples")
    return x, y


@torch.no_grad()
def rollout(agent: OnlineWorld, policy: torch.nn.Module, mode: str, size: int, seed: int) -> dict[str, object]:
    history, prior, goals, conditions = scenes(size, seed)
    choices = controls()
    initial = history[:, -1, :2]
    path = []
    times = []
    for _ in range(24):
        begin = time.perf_counter_ns()
        if mode == "student":
            selected = policy(features(history, prior, goals, agent.lag)).argmax(-1)
        else:
            depth = 1 if mode == "greedy" else 6
            selected = teacher(agent.model.world, agent.lag, history, prior, goals,
                               width=depth, horizon=depth).paths[:, 0, 0]
        times.append((time.perf_counter_ns() - begin) / 1e6)
        action = choices[selected]
        outcome = simulate(history[:, -1], action.lerp(prior[:, -1], 0.2)[:, None], conditions)[:, 0]
        history = torch.cat((history[:, 1:], outcome[:, None]), dim=1)
        prior = torch.cat((prior[:, 1:], action[:, None]), dim=1)
        path.append(selected.tolist())
    final = history[:, -1, :2]
    errors = (final - goals).norm(dim=1)
    return {"initial_positions": initial.tolist(), "goals": goals.tolist(), "actions": path,
            "final_positions": final.tolist(), "terminal_error": errors.mean().item(),
            "within_0.1": (errors < .1).float().mean().item(), "batch_ms": times}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run", required=True)
    parser.add_argument("--tokenizer", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    run = root / "checkpoints" / args.run
    torch.set_num_threads(4)
    torch.manual_seed(701)
    agent, _ = restore(checkpoint_files(root, run), args.tokenizer)
    args.output.mkdir(parents=True, exist_ok=False)
    policy = student()
    xt, yt = examples(agent, 192, 960001)
    baseline = policy(xt).argmax(1)
    print("Pretraining agreement", (baseline == yt).float().mean().item(), flush=True)
    x, y = examples(agent, 12288, 960100)
    if len(torch.cat((xt, x)).unique(dim=0)) != len(xt) + len(x):
        raise ValueError("Train/test overlap")
    dataset = args.output / "examples.jsonl"
    with dataset.open("x") as out:
        for row, label in zip(x.tolist(), y.tolist(), strict=True):
            out.write(json.dumps({"observation": row, "action": label}, allow_nan=False) + "\n")
    opt = torch.optim.AdamW(policy.parameters(), lr=0.004)
    for _ in range(24):
        for ix in torch.randperm(len(x)).split(256):
            opt.zero_grad(set_to_none=True)
            loss = F.cross_entropy(policy(x[ix]), y[ix])
            loss.backward()
            torch.nn.utils.clip_grad_norm_(policy.parameters(), 1.0, error_if_nonfinite=True)
            opt.step()
    path = args.output / "student.pt"
    torch.save(policy.state_dict(), path)
    reloaded = student().eval()
    reloaded.load_state_dict(torch.load(path, weights_only=True, map_location="cpu"))
    output = reloaded(xt).argmax(1)
    torch.testing.assert_close(reloaded(xt), policy(xt))
    report = {"source": "local simulated six-step beam planner", "parent": run.name,
              "parent_sha256": sha256(run / "learned.pt"), "training_examples": len(x),
              "training_seed": 960100, "test_seed": 960001, "rollout_seed": 960500,
              "controls": controls().tolist(), "data_sha256": sha256(dataset), "student_sha256": sha256(path),
              "parameters": sum(p.numel() for p in policy.parameters()), "test_inputs": xt.tolist(),
              "teacher": yt.tolist(), "before": baseline.tolist(), "after": output.tolist(),
              "agreement_before": baseline.eq(yt).float().mean().item(),
              "agreement_after": output.eq(yt).float().mean().item(), "rollouts": {}}
    print("Trained agreement", report["agreement_after"], flush=True)
    rollouts = {}
    for mode in ("greedy", "planner", "student"):
        rollouts[mode] = rollout(agent, reloaded, mode, 192, 960500)
        print(mode, rollouts[mode]["terminal_error"], rollouts[mode]["within_0.1"], flush=True)
    report["rollouts"] = rollouts
    (args.output / "metrics.json").write_text(json.dumps(report, indent=2, allow_nan=False) + "\n")


if __name__ == "__main__":
    main()
