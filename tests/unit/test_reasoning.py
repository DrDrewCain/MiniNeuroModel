import copy
import itertools
from types import SimpleNamespace

import pytest
import torch

from scripts.adapt_world import stream
from scripts.reason_edge import authorize_request, simulate_route
from scripts.train_reader import clauses, labels
from scripts.verify_edge import verify_demo, verify_rows
from scripts.ground_world import initialize_query
from scripts.score_language import paired_results
from src.continual.guarded import SimulationGuard, commands, waypoints
from src.continual.online_world import OnlineWorld
from src.model.grounded import GroundedModel
from src.model.llm import ContinualLLM, ModelConfig
from src.model.policy import controls
from src.model.reasoning import search
from src.model.world import MotionWorld


def learner():
    torch.manual_seed(70)
    language = ContinualLLM(ModelConfig(vocab_size=64, num_layers=2, num_query_heads=4, num_kv_heads=2,
                                        d_model=64, d_ff=128, max_seq_len=32, dropout=0.))
    world = MotionWorld(local_fit=True)
    with torch.no_grad():
        world.transition[-1].weight.zero_()
        world.transition[-1].bias.zero_()
    model = OnlineWorld(GroundedModel(world, language), torch.tensor([[1, 2], [3, 4], [5, 6]]), replay_size=1)
    with torch.no_grad():
        model.lag.fill_(.2)
    return model


def action(agent):
    h, a, _, _, _ = stream(1, .2, 971200)
    h[:, :, :2] -= h[:, -1:, :2].clone()
    return agent.act(h[0], a[0], controls(), torch.tensor([.2, .1]), torch.tensor([[1, 2]]), 0,
                     width=4, horizon=4)


def test_search_prefers_better_delayed_result_and_rejects_invalid_costs():
    def expand(paths, parents):
        if paths.size(2) == 0:
            return torch.tensor([[[0., 1.]]])
        return torch.where(paths[:, :, -1:] == 0, 9., .1)

    result = search(torch.zeros(1), expand, 2, 2)
    assert result.paths[0, 0].tolist() == [1, 0]
    assert result.costs[0, 0].item() == pytest.approx(1.1)
    with pytest.raises(ValueError):
        search(torch.zeros(1), lambda *_: torch.tensor([[[float("nan")]]]), 1, 1)
    with pytest.raises(ValueError):
        search(torch.zeros(1), expand, 128, 2)


def test_beam_cache_reordering_and_scores_match_full_uncached_language():
    lm = learner().model.language
    prompts = torch.tensor([[1, 2, 3], [5, 6, 7]])
    plan = lm.plan(prompts, width=3, horizon=5, repeat_cost=0)
    for row in range(2):
        for i in range(3):
            ids = torch.cat((prompts[row], plan.paths[row, i]))
            logits = lm(ids[None, :-1])[0].log_softmax(-1)
            cost = -logits[0, 2:].gather(-1, ids[3:, None]).sum()
            torch.testing.assert_close(cost, plan.costs[row, i])
    raw = lm.generate(prompts, do_sample=False, max_new_tokens=5)
    greedy = lm.plan(prompts, width=1, horizon=5, repeat_cost=0)
    torch.testing.assert_close(raw[:, 3:], greedy.paths[:, 0])
    eos = int(raw[0, 3])
    stopped = lm.plan(prompts[:1], width=1, horizon=5, eos_token_id=eos)
    assert stopped.paths.tolist() == [[[eos]]]


def test_motion_search_matches_enumerating_all_paths_from_past_measurements():
    agent = learner()
    h, a, _, _, _ = stream(2, .2, 971200)
    goals = torch.tensor([[.1, .2], [-.1, -.3]])
    choices = controls()[[0, 8]]
    from src.model.reasoning import plan_motion
    plan = plan_motion(agent.model.world, agent.lag, h, a, choices.expand(2, -1, -1), goals, 8, 3)
    for row in range(2):
        scores = {}
        for path in itertools.product(range(2), repeat=3):
            forecast = agent.forecast(h[row:row+1], a[row:row+1], choices[list(path)][None])[0]
            scores[path] = ((forecast[:, :2] - goals[row]).square().sum()
                            + .02 * forecast[-1, 2:].square().sum()).item()
        assert len({tuple(p) for p in plan.paths[row].tolist()}) == 8
        for path, value in zip(plan.paths[row].tolist(), plan.costs[row].tolist(), strict=True):
            assert value == pytest.approx(scores[tuple(path)], abs=1e-5)


@pytest.mark.parametrize("text", ["execute move right", "go left; go up", "move left then delete files",
                                   "go left " * 40, "go lеft", "go down then " * 6 + "go up"])
def test_fail_closed_command_language(text):
    with pytest.raises(ValueError):
        commands(text)


def test_voice_is_preview_only_and_stop_wins():
    assert authorize_request(None, "move left") == ("confirmation_required", ())
    assert authorize_request("go left", "move right") == ("confirmation_mismatch", ())
    assert authorize_request("go left", "") == ("no_speech", ())
    assert authorize_request("go left", "stop") == ("stopped", ())
    assert authorize_request("go left then stop then move right", None) == ("stopped", ())
    assert authorize_request("go left", "move left") == ("accepted", ("left",))
    with pytest.raises(ValueError):
        waypoints(torch.tensor([.86, .2]), ("right",))


@pytest.mark.parametrize("fault", ["stale", "nan", "jump", "boundary", "budget", "stop", "control"])
def test_rejected_feedback_and_stop_never_update_or_leave_pending_actions(fault):
    agent = learner()
    guard = SimulationGuard(agent, 1)
    initial = {n: p.detach().clone() for n, p in agent.named_parameters()}
    decision = action(agent)
    measured = torch.zeros(4)
    if fault == "nan":
        measured[0] = torch.nan
    if fault == "jump":
        measured[1] = .23
    if fault == "boundary":
        decision.predicted[0] = 1.
    if fault == "stop":
        guard.stop()
    if fault == "budget":
        guard.used = 1
    if fault == "control":
        decision.command[1] = .99
    with pytest.raises(ValueError):
        guard.feedback(decision, measured, 1 if fault == "stale" else 0)
    assert guard.stopped and agent.pending is None and agent.revision == 0
    assert all(torch.equal(initial[n], p) for n, p in agent.named_parameters())


def test_replay_verification_rejects_tampering():
    agent = learner()
    tok = SimpleNamespace(encode=lambda _: [1, 2], decode=lambda _: "right")
    motion = simulate_route(agent, tok, ("right",), 4)
    report: dict = {"simulation_only": True, "instruction": "go right", "authorization": "accepted", "motion": motion}
    verify_demo(report)
    for key in ("measured", "command"):
        changed = copy.deepcopy(report)
        changed["motion"]["events"][0][key][0] += 1.
        with pytest.raises(ValueError):
            verify_demo(changed)
    changed = copy.deepcopy(report)
    changed["motion"]["events"][0]["next_revision"] += 1
    with pytest.raises(ValueError):
        verify_demo(changed)


def test_no_shared_templates_and_order_sensitive_state():
    examples = lambda held: {s for domain in clauses(held) for frame in domain for s in frame}
    assert not examples(False).intersection(examples(True))
    state, answer = labels(torch.tensor([0, 0]), torch.tensor([0, 0]), torch.tensor([[0, 4, 1], [1, 4, 0]]))
    assert state.tolist() == [[1, 0], [-1, 0]]
    assert answer.tolist() == [1, 0]


def test_prefit_queries_distinguish_training_groups_without_motion_or_answer_tokens():
    model = learner().model
    data = torch.randn(3, 5, 2, 64)
    data[:, :, 1] += 8 * torch.eye(3, 64)[:, None, :]
    initialize_query(model, data)
    units = model.adapter.query(data[:, :, 1])
    expected = torch.arange(3)[:, None, None] == torch.arange(32) % 3
    assert torch.equal(units > 0, expected.expand_as(units))
    assert not model.adapter.query[0].weight.requires_grad
    OnlineWorld(model, torch.tensor([[1, 2], [3, 4], [5, 6]]))
    assert model.adapter.query[0].weight.requires_grad


def test_per_row_audit_checks_real_hit_counts_and_likelihoods():
    rows = torch.tensor([[[108., 779., 110., 780.]] * 4])
    scores = {"heldout": rows}
    result = paired_results({"heldout": {"book": rows}}, scores, scores)["heldout"]
    assert isinstance(result, dict)
    verify_rows(result)
    for column in range(4):
        changed = copy.deepcopy(result)
        changed["rows"]["book"]["after"][0][column] += 1
        with pytest.raises(ValueError):
            verify_rows(changed)
