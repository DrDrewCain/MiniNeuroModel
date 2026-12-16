"""Recalculate observable performance metrics, rejecting inconsistent experiment records."""
from __future__ import annotations

import argparse
import json
import math
import statistics
from pathlib import Path

import torch

from scripts.adapt_world import measure, stream
from scripts.reason_edge import authorize_request, simulate_route
from scripts.edge_demo import checkpoint_files, restore, sha256
from scripts.train_reader import StateReader, clauses, encode, labels, vocabulary
from src.continual.guarded import MAX_TICKS, waypoints
from src.data.motion import simulate
from src.model.policy import controls, features, student, teacher


def check(condition: bool, message: str) -> None:
    if not condition:
        raise ValueError(message)


def equal(a: float, b: float, field: str) -> None:
    check(math.isfinite(a) and math.isfinite(b) and math.isclose(a, b, abs_tol=1e-6, rel_tol=1e-6),
          f"Mismatch in {field}")


def selected(record: dict, limit: int) -> list[int]:
    candidates = record["candidates"]
    check(1 <= len(candidates) <= 16 and record["selected"] == 0, "Invalid selection")
    costs = [c["cost"] for c in candidates]
    check(all(math.isfinite(c) and c >= 0 for c in costs) and costs == sorted(costs), "Inconsistent costs")
    for entry in candidates:
        check(1 <= len(entry["ids"]) <= 128 and all(type(i) is int and 0 <= i < limit for i in entry["ids"]),
              "Invalid candidate IDs")
    chosen_ids: list[int] = candidates[0]["ids"]
    return chosen_ids


def verify_demo(report: dict) -> None:
    check(report["simulation_only"] is True, "Only simulation records are supported")
    try:
        status, route = authorize_request(report["instruction"], report.get("speech", {}).get("transcript"))
    except ValueError:
        status, route = "unsupported", ()
    check(status == report["authorization"], "Command authorization mismatch")
    if "language" in report:
        for name in ("greedy", "search"):
            selected(report["language"][name], 8000)
    if not route:
        check("motion" not in report, "Action without authorization")
        return
    motion = report["motion"]
    events = motion["events"]
    check(motion["simulation_only"] is True and type(motion["steps"]) is int
          and 1 <= motion["steps"] <= MAX_TICKS and len(events) <= motion["steps"], "Invalid budget")
    check(motion["controls"] == controls().tolist(), "Modified action set")
    history, prior, _, _, condition = stream(1, .2, motion["seed"])
    current = history[0, -1].clone()
    current[:2] = 0
    last = prior[0, -1]
    points = waypoints(current[:2], route)
    check(motion["waypoints"] == [p.tolist() for p in points], "Waypoints differ from confirmed commands")
    rev = motion["initial_revision"]
    segment = 0
    for event in events:
        check(event["revision"] == rev and event["next_revision"] == rev + 1, "Stale or duplicate feedback")
        while segment < len(points) and (current[:2] - points[segment]).norm() < .045:
            segment += 1
        check(segment < len(points) and event["segment"] == segment and event["goal"] == points[segment].tolist(),
              "Invalid active goal")
        choice = selected(event["ranking"], len(controls()))[0]
        action = controls()[choice]
        check(action.tolist() == event["command"] and current.tolist() == event["before"], "Action mismatch")
        current = simulate(current[None], action.lerp(last, .2)[None, None], condition)[0, 0]
        check(torch.allclose(current, torch.tensor(event["measured"]), atol=1e-6), "Outcome mismatch")
        error = (current[:2] - torch.tensor(event["prediction"])[:2]).norm().item()
        equal(event["prediction_error"], error, "prediction error")
        check(all(math.isfinite(event[k]) and event[k] >= 0 for k in
                  ("feedback_ms", "decision_ms", "word_loss", "motion_loss")), "Invalid measurement")
        last = action
        rev += 1
    check(motion["final_revision"] == rev and motion["final_position"] == current[:2].tolist(), "Final state mismatch")
    distance = (current[:2] - points[-1]).norm().item()
    equal(motion["terminal_error"], distance, "terminal distance")
    while segment < len(points) and (current[:2] - points[segment]).norm() < .045:
        segment += 1
    check(motion["status"] == ("reached" if segment == len(points) else "budget_reached"), "Invalid status")
    check(segment == len(points) or len(events) == motion["steps"], "Incomplete attempt")


def verify_policy(report: dict) -> None:
    expected = report["teacher"]
    check(len(report["test_inputs"]) == len(expected) == 192, "Unexpected test size")
    for name in ("before", "after"):
        correct = sum(a == b for a, b in zip(expected, report[name], strict=True))
        equal(correct / len(expected), report["agreement_" + name], "teacher agreement")
    check(report["controls"] == controls().tolist(), "Unexpected control mapping")
    seed = report["rollout_seed"]
    history, prior, _, _, conditions = stream(192, .2, seed)
    goals = 1.4 * torch.rand(192, 2, generator=torch.Generator().manual_seed(seed + 7)) - .7
    for name in ("greedy", "planner", "student"):
        run = report["rollouts"][name]
        state, last = history[:, -1], prior[:, -1]
        check(run["initial_positions"] == state[:, :2].tolist() and run["goals"] == goals.tolist(), "Scene mismatch")
        check(len(run["actions"]) == len(run["batch_ms"]) == 24, "Incomplete rollout")
        for indices in run["actions"]:
            check(len(indices) == 192 and all(type(i) is int and 0 <= i < 9 for i in indices), "Invalid action")
            action = controls()[indices]
            state = simulate(state, action.lerp(last, .2)[:, None], conditions)[:, 0]
            last = action
        check(torch.allclose(state[:, :2], torch.tensor(run["final_positions"]), atol=1e-6), "Trajectory mismatch")
        errors = (state[:, :2] - goals).norm(dim=1)
        equal(errors.mean().item(), run["terminal_error"], "rollout distance")
        equal((errors < .1).float().mean().item(), run["within_0.1"], "arrival rate")


def verify_training(audit: dict) -> None:
    stages = [audit["training"]]
    if audit["intermediate"]:
        stages.insert(0, audit["intermediate"]["training"])
    for index, (stage, source) in enumerate(zip(stages, audit["streams"], strict=True)):
        check(stage["stream_sha256"] == source["sha256"], "Mismatched training data")
        check(stage["processed_targets"] == source["targets"] == stage["steps"] * 2048, "Training counts differ")
        if index:
            check(stage["parent_sha256"] == stages[index-1]["model_sha256"], "Wrong previous checkpoint")
            check(source["parent_stream"] == audit["streams"][index-1]["sha256"], "Wrong previous stream")
        best = min(stage["history"], key=lambda row: row["validation"]["loss"])
        check(best["validation"]["loss"] < stage["validation_before"]["loss"]
              and best["step"] == stage["best_step"] and stage["selected_targets"] == best["step"] * 2048,
              "Incorrect checkpoint selection")
    hashes = audit["language"]["sha256"].values()
    check(stages[-1]["model_sha256"] in hashes and stages[0]["parent_sha256"] in hashes,
          "Language evaluation uses different weights")
    files = audit["feedback"]["checkpoints"]
    check(stages[-1]["model_sha256"] in files.values()
          and audit["grounding"]["adapter_sha256"] in files.values(), "Incorrect feedback model")
    parent = files[f"checkpoints/{audit['run']}/learned.pt"]
    check(audit["distillation"]["parent_sha256"] == audit["state_reader"]["parent_sha256"] == parent,
          "Incorrect online model")


def verify_observations(audit: dict) -> None:
    history, prior, _, _, conditions = stream(1, .6, 700000)
    state, last = history[:, -1], prior[:, -1]
    steps = audit["observations"]
    metrics = audit["feedback"]
    check(len(steps) == metrics["updates"] == 320, "Missing feedback")
    for revision, item in enumerate(steps, start=1):
        check(item["revision"] == revision, "Duplicate or missing revision")
        action = torch.tensor([item["action"]])
        check(action.shape == (1, 2) and action.abs().max().item() <= 1, "Invalid feedback action")
        applied = action.lerp(last, .6 if revision <= 160 else .2)
        state = simulate(state, applied[:, None], conditions)[:, 0]
        check(state[0].tolist() == item["observed"], "Simulated feedback does not match the action")
        last = action
    equal(statistics.median(item["update_ms"] for item in steps), metrics["update_ms"]["median"], "update time")
    equal(metrics["general_language"]["before"]["accuracy"], audit["language"]["results"]["heldout"]["after"]["accuracy"],
          "Prior language score")
    for data in audit["wording"]["runs"].values():
        for split in data.values():
            equal(statistics.mean(split["by_wording"].values()), split["mean"], "wording mean")


def verify_rows(group: dict) -> None:
    rows = group["rows"]
    check(rows.keys() == group["by_source"].keys(), "Mismatched sources")
    for source, pair in rows.items():
        for mode in ("before", "after"):
            data = pair[mode]
            check(len(data) * len(rows) * 256 == group["targets"], "Incorrect token count")
            for offset, prefix in ((0, ""), (2, "recall_")):
                check(all(len(r) == 4 and 0 <= r[offset] <= 256 and int(r[offset]) == r[offset]
                          and r[offset+1] >= 0 for r in data), "Invalid per-row statistics")
                score = group["by_source"][source][mode]
                equal(statistics.mean(r[offset] for r in data) / 256, score[prefix + "accuracy"], "row accuracy")
                equal(math.exp(statistics.mean(r[offset+1] for r in data) / 256),
                      score[prefix + "perplexity"], "row perplexity")


def verify_audit(audit: dict) -> None:
    check(audit["schema"] == "minimac.edge.v1" and audit["simulation_only"] is True, "Unexpected experiment")
    verify_training(audit)
    verify_observations(audit)
    for run in ("planner", "student"):
        demo = audit["demonstrations"][run]
        check(demo["motion"]["policy"] == run and demo["run"] == audit["run"]
              and demo["model_sha256"] == audit["training"]["model_sha256"]
              and demo["reader_sha256"] == audit["state_reader"]["model_sha256"], "Incorrect demo model")
        check(demo["motion"]["initial_revision"] == audit["feedback"]["updates"], "Wrong starting revision")
        if run == "student":
            check(demo["policy_sha256"] == audit["distillation"]["student_sha256"], "Incorrect student model")
        verify_demo(demo)
    verify_policy(audit["distillation"])
    reader = audit["state_reader"]
    query = torch.tensor(reader["query"])
    check(query.shape == (240,) and len(reader["expected"]) == 240, "Wrong reader test size")
    _, answer = labels(query // 2, query % 2, torch.tensor(reader["operations"]))
    ids = torch.tensor(reader["word_ids"])[answer]
    check(ids.tolist() == reader["expected"], "Wrong reference labels")
    for name, key in (("prediction", "accuracy"), ("last_clause", "last_clause_accuracy")):
        equal(torch.tensor(reader[name]).eq(ids).float().mean().item(), reader[key], "reader score")
    for group in audit["language"]["results"].values():
        if "rows" in group:
            verify_rows(group)
        for when in ("before", "after"):
            values = [v[when] for v in group["by_source"].values()]
            for prefix in ("", "recall_"):
                equal(statistics.mean(v[prefix + "accuracy"] for v in values),
                      group[when][prefix + "accuracy"], "accuracy")
                equal(math.exp(statistics.mean(math.log(v[prefix + "perplexity"]) for v in values)),
                      group[when][prefix + "perplexity"], "perplexity")
        equal(100 * (group["after"]["accuracy"] - group["before"]["accuracy"]),
              group["weights_vs_baseline"]["delta_points"], "paired improvement")
    for item in audit["generation"].values():
        for entry in item["observations"]:
            if "ids" in entry:
                ids = entry["ids"]
                grams = [tuple(ids[i:i+4]) for i in range(len(ids)-3)]
                check(len(grams) == entry["spans"] and len(grams) - len(set(grams)) == entry["repeated"]
                      and len(ids) == entry["tokens"], "Incorrect generation statistics")
        repetitions = sum(v["repeated"] for v in item["observations"])
        total = sum(v["spans"] for v in item["observations"])
        check(repetitions == item["repeated"] and total == item["spans"], "Incorrect span totals")
        equal(repetitions / total, item["fraction"], "four-token repetition")


@torch.no_grad()
def replay_models(audit: dict, run: Path, tokenizer: Path) -> None:
    """Recompute model decisions from trusted local files, ignoring paths in the audit."""
    root = Path(__file__).resolve().parents[1]
    files = checkpoint_files(root, run)
    check(sha256(files["model.pt"]) == audit["training"]["model_sha256"], "Incorrect backbone")
    agent, tok = restore(files, tokenizer)
    check(audit["run"] == run.name and agent.revision == audit["feedback"]["updates"], "Incorrect run")
    for group, split in audit["wording"]["runs"][run.name].items():
        metrics = measure(agent, tok, .2, split["seed"], audit["wording"][group])
        check(metrics["words_scored"] == split["words_per_wording"], "Incorrect question count")
        actual_scores = metrics["word_accuracy"]
        error = metrics["error_12"]
        if not isinstance(actual_scores, dict) or not isinstance(error, float):
            raise ValueError("Missing model measurements")
        check(actual_scores.keys() == split["by_wording"].keys(), "Incorrect question set")
        for frame, expected_score in split["by_wording"].items():
            equal(actual_scores[frame], expected_score, "question score")
        equal(error, split["position_error_12"], "forecast error")
    policy = audit["distillation"]
    seed = policy["test_seed"]
    history, prior, _, _, _ = stream(192, .2, seed)
    goals = 1.4 * torch.rand(192, 2, generator=torch.Generator().manual_seed(seed + 7)) - .7
    expected = teacher(agent.model.world, agent.lag, history, prior, goals).paths[:, 0, 0]
    check(expected.tolist() == policy["teacher"], "Teacher labels do not reproduce")
    x = features(history, prior, goals, agent.lag)
    check(x.tolist() == policy["test_inputs"], "Policy test inputs differ")
    policy_path = run / "policy/student.pt"
    check(sha256(policy_path) == policy["student_sha256"], "Incorrect student")
    network = student().eval()
    network.load_state_dict(torch.load(policy_path, weights_only=True, map_location="cpu"))
    check(network(x).argmax(-1).tolist() == policy["after"], "Student predictions differ")
    data = audit["state_reader"]
    reader_path = run / "reader/reader.pt"
    check(sha256(reader_path) == data["model_sha256"], "Incorrect reader")
    reader = StateReader(2 * agent.model.language.config.d_model)
    reader.load_state_dict(torch.load(reader_path, weights_only=True, map_location="cpu"))
    table = torch.stack([torch.stack([torch.stack([encode(agent, tok, word) for word in frame])
                         for frame in domain]) for domain in clauses(True)])
    query = torch.tensor(data["query"])
    inputs = table[(query // 2)[:, None], torch.tensor(data["frames"]), torch.tensor(data["operations"])]
    ids, vocab = vocabulary(agent, tok)
    check(data["word_ids"] == ids.tolist() and data["held_templates"] == json.loads(json.dumps(clauses(True))),
          "Unexpected reader vocabulary")
    check(reader(inputs, query, vocab)[0].argmax(-1).tolist() == data["prediction"], "Reader predictions differ")
    check(reader(inputs[:, -1:], query, vocab)[0].argmax(-1).tolist() == data["last_clause"], "Ablation differs")
    for mode_name, demonstration in audit["demonstrations"].items():
        agent.restore(files["learned.pt"])
        answers = demonstration["language"]
        prompt = torch.tensor([tok.encode(answers["prompt"])])
        for mode in ("greedy", "search"):
            record = answers[mode]
            plan = agent.model.language.plan(prompt, width=record["width"], horizon=32,
                                              repeat_cost=record["repeat_cost"], eos_token_id=tok.eos_token_id)
            check(plan.paths[0].tolist() == [c["ids"] for c in record["candidates"]], "Text candidates differ")
            for actual, candidate in zip(plan.costs[0].tolist(), record["candidates"], strict=True):
                equal(actual, candidate["cost"], "candidate cost")
            check(tok.decode(plan.paths[0, 0].tolist()) == record["completion"], "Text completion differs")
        route = authorize_request(demonstration["instruction"], demonstration["speech"]["transcript"])[1]
        with torch.enable_grad():
            motion = simulate_route(agent, tok, route, demonstration["motion"]["steps"],
                                    network if mode_name == "student" else None)
        events = motion["events"]
        if not isinstance(events, list):
            raise ValueError("Expected motion events")
        for live, saved in zip(events, demonstration["motion"]["events"], strict=True):
            check(live["word"] == saved["word"] and live["command"] == saved["command"], "Online decision differs")
            for field in ("word_loss", "motion_loss", "prediction_error"):
                equal(live[field], saved[field], field)
            for left, right in zip(live["ranking"]["candidates"], saved["ranking"]["candidates"], strict=True):
                check(left["ids"] == right["ids"], "Motion candidates differ")
                equal(left["cost"], right["cost"], "motion cost")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("record", type=Path)
    parser.add_argument("--replay-run", help="Recompute saved model decisions under checkpoints")
    parser.add_argument("--tokenizer", type=Path, default=Path("data/tokenizer"))
    args = parser.parse_args()
    data = json.loads(args.record.read_text())
    if "demonstrations" in data:
        verify_audit(data)
        if args.replay_run:
            torch.set_num_threads(4)
            replay_models(data, Path(__file__).resolve().parents[1] / "checkpoints" / args.replay_run,
                          args.tokenizer)
    else:
        if args.replay_run:
            parser.error("Model replay requires the combined experiment record")
        verify_demo(data)
    print("Verified", args.record)
