"""Offline edge smoke test and pairwise path preferences. Uses simulated sensor data only."""
from __future__ import annotations

import argparse
import json
import math
import platform
import resource
import sqlite3
import sys
import time
from contextlib import closing
from pathlib import Path

import torch

from scripts.adapt_world import BPETokenizer, OnlineWorld, QUESTIONS, build, sha256, stream
from src.data.motion import simulate
from src.model.recall import PrefixRecall


def checkpoint_files(root: Path, run: Path) -> dict[str, Path]:
    directory = (root / "checkpoints").resolve()
    if run.resolve().parent != directory:
        raise ValueError("Expected a run directory under checkpoints")
    paths = json.loads((run / "metrics.json").read_text())["checkpoints"]
    verified: dict[str, Path] = {}
    required = {"model.pt", "dynamics.pt", "language-adapter.pt", "learned.pt"}
    for name, digest in paths.items():
        path = (root / name).resolve()
        if (not path.is_relative_to(directory) or path.name not in required | {"recall.pt"}
                or path.name in verified or not path.is_file() or sha256(path) != digest):
            raise ValueError(f"Invalid checkpoint in the saved run: {name}")
        verified[path.name] = path
    if not required.issubset(verified) or verified["learned.pt"].parent != run.resolve():
        raise ValueError("Incomplete or mismatched checkpoint set")
    return verified


def restore(paths: dict[str, Path], tokenizer: Path) -> tuple[OnlineWorld, BPETokenizer]:
    tok = BPETokenizer.load(str(tokenizer))
    learner = build(paths["model.pt"], paths["dynamics.pt"].parent, paths["language-adapter.pt"], tok)
    learner.restore(paths["learned.pt"])
    return learner, tok


def reward_weights(votes: list[tuple[float, float]]) -> tuple[float, float]:
    """One regularized pairwise logistic update per recorded choice."""
    goal, effort = 1.0, 0.0
    for progress, saving in votes:
        margin = max(-30.0, min(30.0, goal * progress + effort * saving))
        step = 0.75 / (1 + math.exp(margin))
        goal = 0.995 * goal + step * progress
        effort = 0.995 * effort + step * saving
    return goal, effort


def record(db: sqlite3.Connection, trial: int, options: list[tuple[float, float]], choice: int) -> bool:
    if choice not in (0, 1) or len(options) != 2:
        raise ValueError("Choose A or B")
    preferred, other = options[choice], options[1 - choice]
    with db:
        result = db.execute("INSERT OR IGNORE INTO votes VALUES (?, ?, ?)",
                            (trial, preferred[0] - other[0], preferred[1] - other[1]))
    return result.rowcount == 1


@torch.no_grad()
def compare(learner: OnlineWorld, trial: int) -> list[tuple[float, float]]:
    history, past, _, _, _ = stream(1, 0.2, 800000 + trial)
    start = history[0, -1, :2]
    goal = -0.6 * start
    print("Simulated start", start.tolist(), "goal", goal.tolist())
    direction = torch.nn.functional.normalize(goal - start, dim=0)
    plans = torch.stack((direction * 0.35, direction * 0.95))[:, None].expand(-1, 12, -1)
    if trial % 2:
        plans = plans.flip(0)
    forecast = learner.forecast(history.expand(2, -1, -1), past.expand(2, -1, -1), plans)
    options = []
    for i, name in enumerate(("A", "B")):
        gap = (forecast[i, -1, :2] - goal).norm().item()
        effort = plans[i].square().sum(dim=1).mean().item()
        print(f"  {name}   distance to goal {gap:.3f}   mean squared command {effort:.3f}")
        options.append((-gap, -effort))
    return options


def choose(learner: OnlineWorld, location: Path) -> None:
    with closing(sqlite3.connect(location)) as db:
        db.execute("CREATE TABLE IF NOT EXISTS votes (trial INTEGER PRIMARY KEY, progress REAL, saving REAL)")
        while True:
            votes = db.execute("SELECT progress, saving FROM votes ORDER BY trial").fetchall()
            trial = len(votes)
            goal, effort = reward_weights(votes)
            options = compare(learner, trial)
            scores = [goal * x + effort * y for x, y in options]
            best = "A" if scores[0] >= scores[1] else "B"
            print(f"Suggested path {best} after {trial} choices. Weights for progress {goal:.3f}, effort {effort:.3f}.")
            response = input("Choose A or B, or press Enter to exit without voting. ").strip().upper()
            if not response:
                return
            if response in ("A", "B"):
                record(db, trial, options, int(response == "B"))


def learn(learner: OnlineWorld, tok: BPETokenizer, state: Path, steps: int) -> None:
    """Run a short changed-lag simulation. Keep the delivered snapshot immutable."""
    if state.exists():
        learner.restore(state)
    seed = 900000 + learner.revision
    generator = torch.Generator().manual_seed(seed)
    history, commands, _, _, conditions = stream(1, 0.45, seed)
    h, past = history[0], commands[0]
    elapsed = []
    goal = torch.zeros(2)
    for step in range(steps):
        if step % 9 == 0:
            goal = torch.rand(2, generator=generator) * 2 - 1
        task = step % 3
        prompt = torch.tensor([tok.encode(QUESTIONS[task][0])])
        candidates = torch.rand(8, 2, generator=generator) * 2 - 1
        decision = learner.act(h, past, candidates, goal, prompt, task)
        applied = decision.command.lerp(past[-1], 0.45)
        measured = simulate(h[-1:], applied[None, None], conditions)[0, 0]
        begin = time.perf_counter()
        learner.observe(decision, measured)
        elapsed.append((time.perf_counter() - begin) * 1000)
        past = torch.cat((past[1:], decision.command[None]))
        h = torch.cat((h[1:], measured[None]))
    learner.save(state)
    print(json.dumps({"revision": learner.revision, "estimated_lag": learner.lag.detach().tolist(),
                      "actual_simulated_lag": 0.45, "max_update_ms": max(elapsed)}))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tokenizer", type=Path, default=Path("data/tokenizer"))
    parser.add_argument("--run", help="Name of a saved online run under checkpoints")
    parser.add_argument("--prompt", default="The history of science")
    decoder = parser.add_mutually_exclusive_group()
    decoder.add_argument("--recall", action="store_true", help="Use prompt recall for language generation")
    decoder.add_argument("--greedy", action="store_true", help="Use the unmodified top token at each step")
    parser.add_argument("--vote", action="store_true", help="Ask for path choices and store them locally")
    parser.add_argument("--report", type=Path)
    parser.add_argument("--learn", type=int, default=0, metavar="STEPS", help="Continue learning in the simulator")
    args = parser.parse_args()
    if not 0 <= args.learn <= 10000:
        parser.error("Use a step count between zero and 10000")
    if args.report and args.report.exists():
        parser.error("Choose a new report file")
    torch.set_num_threads(min(4, torch.get_num_threads()))
    root = Path(__file__).resolve().parents[1]
    started = time.perf_counter()
    packaged = root / "edge-run.txt"
    name = args.run or (packaged.read_text().strip() if packaged.exists() else "online-replay-1")
    run = root / "checkpoints" / name
    files = checkpoint_files(root, run)
    learner, tok = restore(files, args.tokenizer)
    recall = None
    if args.recall:
        if "recall.pt" not in files or tok.eos_token_id is None:
            parser.error("This run does not include prefix recall")
        recall = PrefixRecall(tok.eos_token_id)
        recall.load_state_dict(torch.load(files["recall.pt"], weights_only=True, map_location="cpu"))
        recall.eval()
    load_seconds = time.perf_counter() - started
    history, past, _, _, _ = stream(1, 0.2, 800000)
    ids = torch.tensor([tok.encode("Horizontally the robot moves")])
    action = learner.act(history[0], past[0], torch.tensor([[0.8, 0.0], [-0.8, 0.0]]),
                         torch.tensor([0.5, 0.0]), ids, 0)
    learner.discard(action)
    if not args.prompt.strip():
        parser.error("Use a nonempty prompt")
    prompt = torch.tensor([tok.encode(args.prompt)])
    if not prompt.numel() or prompt.size(1) + 31 > learner.model.language.config.max_seq_len:
        parser.error("Prompt must leave room for the 32-token continuation")
    begin = time.perf_counter()
    if args.greedy or args.recall:
        mode = "recall" if args.recall else "greedy"
        generated = learner.model.language.generate(prompt, max_new_tokens=32, do_sample=False,
                                                    eos_token_id=tok.eos_token_id, recall=recall)
    else:
        mode = "search"
        plan = learner.model.language.plan(prompt, width=4, horizon=32, repeat_cost=2., eos_token_id=tok.eos_token_id)
        new_ids = plan.paths[0, 0].tolist()
        if tok.eos_token_id in new_ids:
            new_ids = new_ids[:new_ids.index(tok.eos_token_id) + 1]
        generated = torch.cat((prompt, prompt.new_tensor([new_ids])), dim=1)
    elapsed = time.perf_counter() - begin
    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    result = {"platform": platform.system(), "machine": platform.machine(), "torch": str(torch.__version__),
              "revision": learner.revision, "run": run.name, "recall": args.recall, "decoder": mode,
              "load_seconds": load_seconds,
              "simulated_prediction": action.predicted.tolist(), "motion_word": tok.decode([action.word]),
              "peak_rss_mib": peak / (1024**2 if sys.platform == "darwin" else 1024),
              "tokens_per_second": (generated.size(1) - prompt.size(1)) / elapsed,
              "sample": tok.decode(generated[0].tolist())}
    report = json.dumps(result, indent=2, allow_nan=False)
    print(report)
    if args.report:
        with args.report.open("x") as out:
            out.write(report + "\n")
    if args.learn:
        # Preserve the original kit's save location. New runs must never pick up its optimizer.
        location = run.parent if run.name == "online-replay-1" else run
        learn(learner, tok, location / "local-learning.pt", args.learn)
    if args.vote:
        choose(learner, root / "checkpoints" / "preferences.sqlite")


if __name__ == "__main__":
    main()
