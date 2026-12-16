"""Run a feedback-driven, single-robot experiment. No hardware or network is accessed."""
from __future__ import annotations

import argparse
import json
import math
import random
import statistics
import time
from pathlib import Path

import torch

from scripts.continue_local import evaluate, sample
from scripts.ground_world import QUESTIONS, BPETokenizer, features, load, sha256
from src.continual.online_world import OnlineWorld
from src.data.motion import episodes, simulate


def clock_ms() -> float:
    return time.perf_counter_ns() / 1e6


def latency(values: list[float]) -> dict[str, float]:
    ordered = sorted(values)
    return {"median": statistics.median(values), "p95": ordered[math.ceil(len(values) * .95) - 1],
            "max": max(values)}


def stream(count: int, delay: float, seed: int) -> tuple[torch.Tensor, ...]:
    """The learner sees only commanded inputs and measured state. Lag stays in the simulator."""
    e = episodes(count, seed)
    actions = torch.cat((e.past, e.plan), dim=1)
    effective = actions.lerp(torch.cat((actions[:, :1], actions[:, :-1]), dim=1), delay)
    states = torch.cat((e.history[:, :1], simulate(e.history[:, 0], effective, e.conditions)), dim=1)
    return states[:, :11], e.past, e.plan, states[:, 11:], e.conditions


@torch.no_grad()
def measure(learner: OnlineWorld, tok: BPETokenizer, delay: float, seed: int,
            wordings: dict[str, tuple[str, ...]] | None = None) -> dict[str, object]:
    h, a, plan, actual, _ = stream(1024, delay, seed)
    goal = 2 * torch.rand(1024, 2, generator=torch.Generator().manual_seed(seed + 10)) - 1
    start = h[:, -1]
    pred = learner.forecast(h, a, plan)
    error = (pred[:, :, :2] - actual[:, :, :2]).norm(dim=-1)
    delta = actual[:, 0, :2] - start[:, :2]
    closing = (goal - start[:, :2]).norm(dim=1) - (goal - actual[:, 0, :2]).norm(dim=1)
    direction = torch.cat((delta, closing[:, None]), dim=1)
    scores = {}
    if wordings is None:
        wordings = {name: tuple(group[index] for group in QUESTIONS) for name, index in
                    (("familiar", 0), ("feedback_phrasing", -4), ("withheld_phrasing", -3))}
    for name, questions in wordings.items():
        correct = []
        for task in range(3):
            query = torch.tensor([tok.encode(questions[task])])
            hidden = learner.encode(query).expand(len(start), -1, -1)
            logits = learner.model.readout(hidden, start, pred[:, 0], goal, short_horizon=True)
            expected = learner.words[task, (direction[:, task] > 0).long()]
            correct.append(logits.argmax(dim=1).eq(expected))
        valid = direction.abs() > 1e-5
        scores[name] = torch.stack(correct, dim=1)[valid].float().mean().item()
    return {"revision": learner.revision, "estimated_lag": learner.lag.tolist(),
            "error_one": error[:, 0].mean().item(), "error_12": error[:, -1].mean().item(),
            "word_accuracy": scores, "words_scored": int(valid.sum())}


def build(language: Path, world: Path, adapter: Path, tok: BPETokenizer, replay_size: int = 32) -> OnlineWorld:
    model = load(language, world, "cpu")
    model.adapter.load_state_dict(torch.load(adapter, weights_only=True, map_location="cpu"))
    _, words = features(model, tok, "cpu")
    return OnlineWorld(model, words, replay_size=replay_size)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--language", type=Path, required=True)
    parser.add_argument("--world", type=Path, required=True)
    parser.add_argument("--adapter", type=Path, required=True)
    parser.add_argument("--recall", type=Path, help="Include optional prompt recall in the edge manifest")
    parser.add_argument("--tokenizer", type=Path, required=True)
    parser.add_argument("--data", type=Path, required=True, nargs="+")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--ticks", type=int, default=160)
    parser.add_argument("--replay-size", type=int, default=32)
    parser.add_argument("--export-language", action="store_true")
    args = parser.parse_args()
    if args.ticks < 3:
        parser.error("Each phase needs at least three ticks")
    torch.set_num_threads(4)
    torch.manual_seed(42)
    rng = random.Random(42)
    tok = BPETokenizer.load(str(args.tokenizer))
    learner = build(args.language, args.world, args.adapter, tok, args.replay_size)
    args.output.mkdir(parents=True, exist_ok=False)
    heldout = {p.name: sample(p, tok, p.stat().st_size * 9 // 10, p.stat().st_size, 32, 256) for p in args.data}
    baseline = evaluate(learner.model.language, heldout)
    original = {name: p.detach().clone() for name, p in learner.named_parameters() if p.requires_grad}
    selection, updates, next_decision = [], [], []
    phases = []
    previous_update = None
    history, past, _, _, conditions = stream(1, 0.60, 700000)
    history, past = history[0], past[0]
    goal = torch.zeros(2)
    measures = args.output / "stream.jsonl"
    with measures.open("x") as log:
        for index, delay in enumerate((0.60, 0.20)):
            seed = 700010 + 100 * index
            before = measure(learner, tok, delay, seed)
            previous_update = None
            for tick in range(args.ticks):
                if tick % 9 == 0:
                    goal = 2 * torch.rand(2) - 1
                task = tick % 3
                wording = rng.choice((*range(11), -4, -4, -4, -4))
                query = torch.tensor([tok.encode(QUESTIONS[task][wording])])
                candidates = torch.rand(8, 2) * 2 - 1
                begin = clock_ms()
                action = learner.act(history, past, candidates, goal, query, task)
                chosen = clock_ms()
                selection.append(chosen - begin)
                if previous_update is not None:
                    next_decision.append(chosen - previous_update)
                applied = action.command.lerp(past[-1], delay)
                observed = simulate(history[-1:], applied[None, None], conditions)[0, 0]
                previous_update = clock_ms()
                motion_loss, word_loss = learner.observe(action, observed)
                updates.append(clock_ms() - previous_update)
                log.write(json.dumps({"revision": learner.revision, "action": action.command.tolist(),
                                      "predicted": action.predicted.tolist(), "observed": observed.tolist(),
                                      "query": QUESTIONS[task][wording], "word": tok.decode([action.word]),
                                      "motion_loss": motion_loss, "word_loss": word_loss,
                                      "goal": goal.tolist(), "lag_estimate": learner.lag.detach().tolist(),
                                      "update_ms": updates[-1]}, allow_nan=False) + "\n")
                history = torch.cat((history[1:], observed[None]))
                past = torch.cat((past[1:], action.command[None]))
            after = measure(learner, tok, delay, seed)
            phases.append({"actual_lag": delay, "before": before, "after": after})
            print(phases[-1], flush=True)
    state = args.output / "learned.pt"
    learner.save(state)
    changes = {name: int(p.detach().ne(original[name]).sum()) for name, p in learner.named_parameters()
               if name in original}
    # Start from pristine files. Neither the last episode nor a prompt cache is carried across.
    del learner
    resumed = build(args.language, args.world, args.adapter, tok)
    resumed.restore(state)
    verified = measure(resumed, tok, delay, seed)
    if verified != after:
        raise RuntimeError("Reload did not reproduce the learned behavior")
    language_after = evaluate(resumed.model.language, heldout)
    if args.export_language:
        torch.save({"config": vars(resumed.model.language.config),
                    "model_state_dict": resumed.model.language.state_dict()}, args.output / "model.pt")
    # Remove only language-backbone learning to isolate its contribution.
    with torch.no_grad():
        for name, p in resumed.named_parameters():
            if name in original and name.startswith("model.language."):
                p.copy_(original[name])
    ablated = measure(resumed, tok, delay, seed)
    paths = [args.language, args.world / "dynamics.pt", args.adapter, state]
    if args.recall:
        paths.append(args.recall)
    report = {"parameters_changed": changes, "phases": phases, "same_state_after_reload": True,
              "replay_size": args.replay_size, "updates": resumed.revision,
              "with_initial_language_weights": ablated,
              "general_language": {"before": baseline, "after": language_after},
              "decision_ms": latency(selection), "update_ms": latency(updates),
              "feedback_to_next_decision_ms": latency(next_decision),
              "measurements": len(next_decision), "checkpoints": {str(p): sha256(p) for p in paths}}
    (args.output / "metrics.json").write_text(json.dumps(report, indent=2, allow_nan=False) + "\n")
    print(changes, report["feedback_to_next_decision_ms"])


if __name__ == "__main__":
    main()
