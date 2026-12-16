"""Train a vocabulary adapter on simulated outcomes and check withheld episodes and wording."""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import torch
from torch.nn import functional as F

from scripts.refine_local import BPETokenizer, ContinualLLM, ModelConfig, sha256
from src.data.motion import episodes
from src.model.grounded import GroundedModel
from src.model.world import MotionWorld


# The last four variants in each group are never used for weight updates.
HELD_OUT = 4
QUESTIONS = (
    ("Horizontally the robot moves", "The robot moves horizontally to the", "The horizontal direction is",
     "Look at the horizontal axis. It goes", "In the horizontal direction, the vehicle moves",
     "On the x axis the robot heads", "Left or right? It goes", "Which way along x? It moves",
     "It travels horizontally to the", "Which way horizontally? The answer is", "Horizontal motion takes it",
     "Moving horizontally, the robot goes", "Along the horizontal axis, it travels",
     "Does it head left or right? It heads", "On the x axis, the vehicle goes"),
    ("Vertically the robot moves", "The robot moves vertically", "The vertical direction is",
     "Look at the vertical axis. It goes", "In the vertical direction, the vehicle moves",
     "On the y axis the robot heads", "Up or down? It goes", "Which way along y? It moves",
     "It travels vertically to the", "Which way vertically? The answer is", "Vertical motion takes it",
     "Moving vertically, the robot goes", "Along the vertical axis, it travels",
     "Does it head up or down? It heads", "On the y axis, the vehicle goes"),
    ("The robot gets", "Relative to the goal the robot gets", "The robot ends up",
     "Look at the goal. It gets", "With respect to the goal, the vehicle ends up",
     "The distance to the goal means the robot is", "Closer or further? It gets", "How far from the target? It gets",
     "It travels toward or away from the goal and ends up", "Taking the distance into account, the answer is",
     "Relative to the target it is",
     "Compared with its starting distance from the goal the robot gets", "Measured from the goal, it ends up",
     "Does it get closer or further? It gets", "In terms of distance from the target the vehicle is"),
)
WORDS = ((" left", " right"), (" down", " up"), (" further", " closer"))


def training_questions() -> tuple[tuple[str, ...], ...]:
    """Vary word order and use the same sentence frames for each type of motion."""
    frames = (
        "Choose between {}. My prediction is",
        "Can you tell whether the rover moves {}? It moves",
        "Looking at the path, decide if it goes {}. The answer is",
        "From the last observation, would you say {}? I would say",
        "The choices are {}. The trajectory points",
        "Will this action move the robot {}? It will go",
    )
    groups = []
    for task, (first, second) in enumerate(WORDS):
        alternatives = [f"{a.strip()} or {b.strip()}" for a, b in ((first, second), (second, first))]
        extra = tuple(frame.format(pair) for frame in frames for pair in alternatives)
        groups.append(QUESTIONS[task][:-HELD_OUT] + extra)
    return tuple(groups)


def balanced_questions() -> tuple[tuple[str, ...], ...]:
    """Vary the axis independently of the surrounding words and sentence ending."""
    aspects = (
        ("horizontal motion", "the x axis", "the x coordinate", "left or right", "horizontal direction"),
        ("vertical motion", "the y axis", "the y coordinate", "down or up", "vertical direction"),
        ("distance to the target", "the goal distance", "the gap to the goal", "closer or further",
         "distance from the destination"),
    )
    frames = (
        "Consider {}. The vehicle moves",
        "Based on {}, we would say",
        "Think about {}. The robot goes",
        "Focus on {}. The rover is moving",
        "What happens to {}? My best guess is",
        "Predict the change in {}. It ends up",
        "For {}, the next step takes the robot",
        "Report {} in one word. The answer is",
    )
    return tuple(group + tuple(frame.format(aspect) for frame in frames for aspect in names)
                 for group, names in zip(training_questions(), aspects, strict=True))


@torch.no_grad()
def initialize_query(model: GroundedModel, training: torch.Tensor) -> None:
    """Ridge fit of the pooled question embedding to the three known training tasks."""
    layer = model.adapter.query[0]
    if not isinstance(layer, torch.nn.Linear):
        raise ValueError("Expected a linear projection before tanh")
    tasks, samples = training.shape[:2]
    x = training[:, :, 1].flatten(0, 1).double()
    center = x.mean(0)
    x = x - center
    tags = torch.arange(tasks, device=x.device).repeat_interleave(samples)
    units = torch.arange(layer.out_features, device=x.device) % tasks
    targets = (tags[:, None] == units).double() * 9 - 3
    kernel = x @ x.T + 8 * torch.eye(len(x), device=x.device, dtype=x.dtype)
    weights = x.T @ torch.linalg.solve(kernel, targets)
    layer.weight.copy_(weights.T)
    layer.bias.copy_(-center @ weights)
    # Keep this fit during offline trajectory training. OnlineWorld re-enables feedback.
    layer.requires_grad_(False)


def load(language: Path, world: Path, device: str) -> GroundedModel:
    saved = torch.load(language, weights_only=True, mmap=True, map_location="cpu")
    base = ContinualLLM(ModelConfig(**saved["config"]))
    base.load_state_dict(saved["model_state_dict"], strict=True)
    config = json.loads((world / "metrics.json").read_text())
    dynamics = MotionWorld(local_fit=config.get("local_fit", False))
    dynamics.load_state_dict(torch.load(world / "dynamics.pt", weights_only=True, map_location="cpu"), strict=True)
    model = GroundedModel(dynamics, base)
    model.to(device)
    return model


def features(model: GroundedModel, tok: BPETokenizer, device: str) -> tuple[torch.Tensor, torch.Tensor]:
    prompts = embed_questions(model, tok, device, QUESTIONS)
    words = [[tok.encode(w) for w in pair] for pair in WORDS]
    if any(len(word) != 1 for pair in words for word in pair):
        raise ValueError("Each target must be one token of the checkpoint vocabulary")
    return prompts, torch.tensor(words, device=device).squeeze(-1)


def embed_questions(model: GroundedModel, tok: BPETokenizer, device: str,
                    groups: tuple[tuple[str, ...], ...]) -> torch.Tensor:
    return torch.stack([torch.cat([model.prompt(torch.tensor([tok.encode(q)], device=device))
                                   for q in group]) for group in groups])


@torch.no_grad()
def dataset(model: GroundedModel, words: torch.Tensor, seed: int, count: int,
            device: str) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor]:
    sample = episodes(count, seed, device=device)
    goal = (torch.rand(count, 2, generator=torch.Generator().manual_seed(seed + 1)) * 2 - 1).to(device)
    start = sample.history[:, -1]
    end = sample.future[:, -1]
    distance_change = (goal - start[:, :2]).norm(dim=1) - (goal - end[:, :2]).norm(dim=1)
    delta = torch.cat((end[:, :2] - start[:, :2], distance_change[:, None]), dim=1)
    # Labels come from the simulated outcome. Inputs always come from the prediction.
    target = words[torch.arange(len(WORDS), device=device), (delta > 0).long()]
    predicted = model.world(sample.history, sample.past, sample.plan)
    return start, predicted[:, -1], goal, target


@torch.no_grad()
def assess(model: GroundedModel, prompts: torch.Tensor, words: torch.Tensor, device: str) -> dict[str, object]:
    start, end, goal, targets = dataset(model, words, 600003, 2048, device)
    results: dict[str, object] = {}
    for name, phrasings, future in (("seen_prompt", (0,), end), ("unseen_prompt", (-HELD_OUT,), end),
                                    ("new_phrasings", (-3, -2, -1), end), ("no_motion", (0,), start)):
        rounds = []
        for phrasing in phrasings:
            correct = []
            for task in range(len(WORDS)):
                hidden = prompts[task, phrasing].expand(len(start), -1, -1)
                logits = model.readout(hidden, start, future, goal)
                correct.append(logits.argmax(dim=1).eq(targets[:, task]))
            rounds.append(torch.stack(correct, dim=1))
        scores = torch.cat(rounds)
        results[name] = {"word_accuracy": scores.float().mean().item(),
                         "all_three": scores.all(dim=1).float().mean().item(),
                         "per_phrasing": [s.float().mean().item() for s in rounds],
                         "by_task": scores.float().mean(dim=0).tolist()}
    return results


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--language", type=Path, required=True)
    parser.add_argument("--world", type=Path, required=True)
    parser.add_argument("--tokenizer", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--device", choices=("cpu", "cuda"), default="cpu")
    parser.add_argument("--vary-questions", action="store_true", help="Train on balanced alternatives in both orders")
    parser.add_argument("--balance-axes", action="store_true", help="Also vary subject independently of wording")
    parser.add_argument("--fit-query", action="store_true", help="Learn question type before motion direction")
    args = parser.parse_args()
    torch.manual_seed(42)
    torch.set_num_threads(4)
    model = load(args.language, args.world, args.device)
    tok = BPETokenizer.load(str(args.tokenizer))
    prompts, words = features(model, tok, args.device)
    questions = balanced_questions() if args.balance_axes else training_questions()
    training = (embed_questions(model, tok, args.device, questions)
                if args.vary_questions or args.balance_axes else prompts[:, :-HELD_OUT])
    if args.fit_query:
        initialize_query(model, training)
    start, end, goal, targets = dataset(model, words, 600001, 16384, args.device)
    args.output.mkdir(parents=True, exist_ok=False)
    optimizer = torch.optim.AdamW(model.adapter.parameters(), lr=0.003)
    schedule = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, 1200, eta_min=0.0003)
    for step in range(1200):
        row = torch.randint(len(start), (96,), device=args.device)
        task = torch.randint(len(WORDS), (96,), device=args.device)
        phrasing = torch.randint(training.size(1), (96,), device=args.device)
        logits = model.readout(training[task, phrasing], start[row], end[row], goal[row])
        loss = F.cross_entropy(logits, targets[row, task])
        optimizer.zero_grad(set_to_none=True)
        loss.backward()
        torch.nn.utils.clip_grad_norm_(model.adapter.parameters(), 1.0, error_if_nonfinite=True)
        optimizer.step()
        schedule.step()
        if (step + 1) % 200 == 0:
            print("step", step + 1, "loss", loss.item(), flush=True)
    path = args.output / "language-adapter.pt"
    torch.save(model.adapter.state_dict(), path)
    model.adapter.load_state_dict(torch.load(path, map_location=args.device, weights_only=True), strict=True)
    results = {"tasks": ["horizontal", "vertical", "distance to goal"], "vocabulary": len(tok),
               "episodes": 2048, "language": str(args.language), "world": str(args.world),
               "vary_questions": args.vary_questions or args.balance_axes, "balance_axes": args.balance_axes,
               "training_questions_per_task": training.size(1), "fit_query": args.fit_query,
               "language_sha256": sha256(args.language), "world_sha256": sha256(args.world / "dynamics.pt"),
               "adapter_sha256": sha256(path), "results": assess(model, prompts, words, args.device)}
    report = json.dumps(results, allow_nan=False, indent=2)
    (args.output / "metrics.json").write_text(report + "\n")
    print(report)


if __name__ == "__main__":
    main()
