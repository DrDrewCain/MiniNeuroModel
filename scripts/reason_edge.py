"""Local speech, language, trajectory search and verified feedback. No actuator interface."""
from __future__ import annotations

import argparse
import json
import time
from importlib import import_module
from pathlib import Path

import torch

from scripts.adapt_world import QUESTIONS, stream
from scripts.edge_demo import BPETokenizer, OnlineWorld, checkpoint_files, restore, sha256
from scripts.voice_activity import boundaries, wav_frames
from scripts.train_reader import read_route
from src.continual.guarded import MAX_TICKS, SimulationGuard, commands, waypoints
from src.data.motion import simulate
from src.model.policy import controls, features, student

GRAMMAR = """#JSGF V1.0;
grammar routes;
public <order> = stop | cancel | <move> (then <move>)*;
<move> = (move | go) (left | right | up | down | home);
"""


def listen(path: Path) -> tuple[str, dict[str, object]]:
    if path.stat().st_size > 1_000_000:
        raise ValueError("Use a recording of 30 seconds or less")
    frames = list(wav_frames(path))
    if len(frames) > 1500:
        raise ValueError("Audio is too long")
    events = list(boundaries(frames, import_module("webrtcvad").Vad(2)))
    record: dict[str, object] = {"sha256": sha256(path), "frames": len(frames), "events": events}
    if not events:
        return "", record
    decoder = import_module("pocketsphinx").Decoder(lm=None, loglevel="ERROR")
    decoder.add_jsgf_string("routes", GRAMMAR)
    decoder.activate_search("routes")
    decoder.start_utt()
    decoder.process_raw(b"".join(frames), False, True)
    decoder.end_utt()
    hypothesis = decoder.hyp()
    return str(hypothesis.hypstr) if hypothesis else "", record


def authorize_request(typed: str | None, heard: str | None) -> tuple[str, tuple[str, ...]]:
    if heard is not None:
        if not heard:
            return "no_speech", ()
        proposed = commands(heard)
        if not proposed:
            return "stopped", ()
        if typed is None:
            return "confirmation_required", ()
        confirmed = commands(typed)
        if not confirmed:
            return "stopped", ()
        if proposed != confirmed:
            return "confirmation_mismatch", ()
        return "accepted", confirmed
    if typed is None:
        return "text_only", ()
    route = commands(typed)
    return ("accepted" if route else "stopped"), route


@torch.no_grad()
def language(agent: OnlineWorld, tok: BPETokenizer, prompt: str) -> dict[str, object]:
    if not 1 <= len(prompt.strip()) <= 1024:
        raise ValueError("Use a nonempty prompt up to 1024 characters")
    ids = torch.tensor([tok.encode(prompt)])
    lm = agent.model.language
    results: dict[str, object] = {"prompt": prompt}
    for name, width, cost in (("greedy", 1, 0.), ("search", 4, 2.)):
        start = time.perf_counter_ns()
        plan = lm.plan(ids, width=width, horizon=32, eos_token_id=tok.eos_token_id, repeat_cost=cost)
        results[name] = {**plan.record(), "width": width, "repeat_cost": cost,
                         "elapsed_ms": (time.perf_counter_ns() - start) / 1e6,
                         "completion": tok.decode(plan.paths[0, 0].tolist())}
    return results


def simulate_route(agent: OnlineWorld, tok: BPETokenizer, route: tuple[str, ...], ticks: int,
                   policy: torch.nn.Module | None = None) -> dict[str, object]:
    guard = SimulationGuard(agent, ticks)
    if not route:
        raise ValueError("No authorized route")
    seed = 971200
    history, prior, _, _, conditions = stream(1, .2, seed)
    h, past = history[0], prior[0]
    # Center a free-motion episode without changing observed accelerations.
    if (h[:, :2].abs() >= 1).any():
        raise RuntimeError("Expected a free-motion simulation seed")
    h[:, :2] -= h[-1, :2].clone()
    goals = waypoints(h[-1, :2], route)
    options = controls()
    first_revision = agent.revision
    events = []
    segment = 0
    status = "budget_reached"
    for tick in range(ticks):
        while segment < len(goals) and (goals[segment] - h[-1, :2]).norm() < .045:
            segment += 1
        if segment == len(goals):
            status = "reached"
            break
        goal = goals[segment]
        task = int((goal - h[-1, :2]).abs().argmax())
        prompt = torch.tensor([tok.encode(QUESTIONS[task][0])])
        started = time.perf_counter_ns()
        if policy is None:
            action = agent.act(h, past, options, goal, prompt, task, width=6, horizon=6)
            assert action.plan is not None
            ranking = action.plan.record()
        else:
            with torch.no_grad():
                logits = policy(features(h[None], past[None], goal[None], agent.lag))[0]
                costs, indices = (-logits.log_softmax(-1)).sort()
                ranking = {"selected": 0, "candidates": [{"ids": [int(i)], "cost": float(c)}
                           for i, c in zip(indices, costs, strict=True)]}
            action = agent.act(h, past, options[indices[:1]], goal, prompt, task)
        guard.authorize(action)
        chosen = time.perf_counter_ns()
        applied = action.command.lerp(past[-1], .2)
        measured = simulate(h[-1:], applied[None, None], conditions)[0, 0]
        losses = guard.feedback(action, measured, first_revision + tick)
        events.append({"revision": action.revision, "next_revision": agent.revision,
                       "segment": segment, "before": h[-1].tolist(), "goal": goal.tolist(),
                       "ranking": ranking, "command": action.command.tolist(), "prediction": action.predicted.tolist(),
                       "word": tok.decode([action.word]), "measured": measured.tolist(),
                       "prediction_error": (measured[:2] - action.predicted[:2]).norm().item(),
                       "motion_loss": losses[0], "word_loss": losses[1],
                       "decision_ms": (chosen - started) / 1e6,
                       "feedback_ms": (time.perf_counter_ns() - chosen) / 1e6})
        h = torch.cat((h[1:], measured[None]))
        past = torch.cat((past[1:], action.command[None]))
    if segment == len(goals) - 1 and (goals[-1] - h[-1, :2]).norm() < .045:
        status = "reached"
    return {"simulation_only": True, "seed": seed, "steps": ticks, "status": status,
            "policy": "planner" if policy is None else "student", "waypoints": [g.tolist() for g in goals],
            "controls": options.tolist(), "events": events, "initial_revision": first_revision,
            "final_revision": agent.revision, "final_position": h[-1, :2].tolist(),
            "terminal_error": (h[-1, :2] - goals[-1]).norm().item()}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run")
    parser.add_argument("--tokenizer", type=Path, default=Path("data/tokenizer"))
    parser.add_argument("--record", type=Path, required=True)
    parser.add_argument("--instruction")
    parser.add_argument("--inventory", help="Optional text-only red/blue inventory question")
    parser.add_argument("--voice", type=Path)
    parser.add_argument("--prompt", default="When the battery of a robot runs low,")
    parser.add_argument("--ticks", type=int, default=36)
    parser.add_argument("--student", action="store_true")
    parser.add_argument("--save", type=Path, help="Optional new file for the adapted simulator state")
    args = parser.parse_args()
    if args.record.exists() or (args.save and (args.save.exists() or args.save.resolve() == args.record.resolve())):
        parser.error("Choose new, distinct output files")
    if not 1 <= args.ticks <= MAX_TICKS:
        parser.error("Use between 1 and 48 ticks")
    torch.set_num_threads(4)
    root = Path(__file__).resolve().parents[1]
    run = root / "checkpoints" / (args.run or (root / "edge-run.txt").read_text().strip())
    report: dict[str, object] = {"format": 1, "simulation_only": True, "run": run.name,
                                 "instruction": args.instruction}
    heard = None
    if args.voice:
        heard, details = listen(args.voice)
        report["speech"] = {**details, "transcript": heard}
    try:
        status, route = authorize_request(args.instruction, heard)
    except ValueError:
        status, route = "unsupported", ()
    report["authorization"] = status
    if route or status == "text_only":
        files = checkpoint_files(root, run)
        agent, tok = restore(files, args.tokenizer)
        report["model_sha256"] = sha256(files["model.pt"])
        report["language"] = language(agent, tok, args.prompt)
        if route or args.inventory:
            reader = run / "reader" / "reader.pt"
            signature = json.loads(reader.with_name("metrics.json").read_text())
            if (signature["model_sha256"] != sha256(reader)
                    or signature["parent_sha256"] != sha256(files["learned.pt"])):
                raise ValueError("Reader failed integrity check")
            report["reader_sha256"] = signature["model_sha256"]
            if args.inventory:
                report["inventory"] = read_route(agent, tok, reader, args.inventory, inventory=True)
        if route:
            # Language estimates are diagnostic only. Commands come from the independent allowlist.
            report["interpreted_route"] = read_route(agent, tok, reader, args.instruction)
            policy = None
            if args.student:
                location = run / "policy"
                metrics = json.loads((location / "metrics.json").read_text())
                path = location / "student.pt"
                if (sha256(path) != metrics["student_sha256"]
                        or metrics["parent_sha256"] != sha256(files["learned.pt"])):
                    raise ValueError("Policy failed integrity check")
                policy = student().eval()
                policy.load_state_dict(torch.load(path, weights_only=True, map_location="cpu"))
                report["policy_sha256"] = metrics["student_sha256"]
            report["motion"] = simulate_route(agent, tok, route, args.ticks, policy)
            if args.save:
                agent.save(args.save)
    with args.record.open("x") as out:
        out.write(json.dumps(report, indent=2, allow_nan=False) + "\n")
    print(status, args.record)


if __name__ == "__main__":
    main()
