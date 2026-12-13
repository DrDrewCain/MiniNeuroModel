import copy

import pytest
import torch

from scripts.refine_local import exclude_overlaps, protected_windows, rate
from src.continual.online_world import OnlineWorld
from src.data.motion import episodes
from src.model.grounded import GroundedModel
from src.model.llm import ContinualLLM, ModelConfig
from src.model.world import MotionWorld


def small_lm():
    torch.manual_seed(101)
    return ContinualLLM(ModelConfig(vocab_size=48, d_model=64, d_ff=128, num_layers=2,
                                    num_query_heads=4, num_kv_heads=2, max_seq_len=12)).eval()


@pytest.mark.parametrize("suffix", [1, 3])
def test_cached_suffix_matches_full_prefix(suffix):
    model = small_lm()
    ids = torch.arange(9)[None, :]
    _, cache, _ = model(ids[:, :6], use_cache=True)
    cached = model(ids[:, 6:6 + suffix], past_key_values=cache)[0]
    torch.testing.assert_close(cached, model(ids)[0][:, 6:6 + suffix], rtol=1e-5, atol=1e-6)
    with pytest.raises(ValueError):
        model(ids, past_key_values=cache)


def test_cached_decoding_slides_context_and_stops_at_document_end():
    model = small_lm()
    ids = torch.arange(6)[None, :]
    greedy = model.generate(ids, max_new_tokens=12, do_sample=False, use_cache=False)
    torch.testing.assert_close(greedy, model.generate(ids, max_new_tokens=12, do_sample=False))
    ended = model.generate(ids, max_new_tokens=10, do_sample=False, eos_token_id=greedy[0, 6].item())
    assert ended.size(1) == 7
    for bad in ({"top_p": 0}, {"temperature": 0}, {"repetition_penalty": float("nan")}):
        with pytest.raises(ValueError):
            model.generate(ids, **bad)


def test_overlap_check_catches_non_aligned_spans_and_duplicates():
    protected = protected_windows([torch.arange(80).reshape(1, 80)])
    novel = torch.arange(101, 141)
    rows = torch.stack((novel, novel, torch.arange(-7, 33)))
    result, counts = exclude_overlaps(rows, protected, set())
    assert counts == {"duplicates": 1, "overlaps": 1, "candidates": 3}
    torch.testing.assert_close(result, novel[None])
    assert rate(2, 64, 0.1) == 0.1 and rate(64, 64, 0.1) == pytest.approx(0.01)


def test_no_future_observations_needed_and_identical_first_action_cannot_see_later_choices():
    sample = episodes(4, 7)
    model = MotionWorld(local_fit=True)
    first = model(sample.history, sample.past, sample.plan)
    altered = sample.plan.clone()
    altered[:, 1:] *= -1
    second = model(sample.history, sample.past, altered)
    torch.testing.assert_close(first[:, 0], second[:, 0])
    assert not torch.equal(first[:, -1], second[:, -1])
    assert torch.isfinite(first).all() and first.abs().max() <= 1


def test_online_updates_need_real_feedback_and_survive_reloading(tmp_path):
    torch.manual_seed(1)
    model = GroundedModel(MotionWorld(local_fit=True), small_lm())
    words = torch.tensor([[1, 2], [3, 4], [5, 6]])
    learner = OnlineWorld(model, words)
    pristine = copy.deepcopy(model)
    sample = episodes(1, 8)
    tokens = torch.tensor([[3, 6, 7, 8]])
    args = (sample.history[0], sample.past[0], sample.plan[0, :1], torch.zeros(2), tokens, 0)
    before = {k: p.detach().clone() for k, p in learner.named_parameters()}
    action = learner.act(*args)
    with pytest.raises(RuntimeError):
        learner.act(*args)
    with pytest.raises(ValueError):
        learner.observe(action, torch.full((4,), torch.nan))
    learner.discard(action)
    assert learner.revision == 0
    assert all(torch.equal(before[name], p) for name, p in learner.named_parameters())
    action = learner.act(*args)
    learner.observe(action, sample.future[0, 0])
    with pytest.raises(ValueError):
        learner.observe(action, sample.future[0, 0])
    assert learner.revision == len(learner.replay) == 1
    changed = {name for name, p in learner.named_parameters() if not torch.equal(p, before[name])}
    assert "model.language.layers.1.attention.o_proj.weight" in changed
    assert "model.world.transition.4.weight" in changed
    torch.testing.assert_close(learner.encode(tokens), learner.model.prompt(tokens))
    path = tmp_path / "learned.pt"
    learner.save(path)
    restored = OnlineWorld(pristine, words)
    restored.restore(path)
    assert restored.revision == 1 and len(restored.replay) == 1
    for active in (learner, restored):
        active.observe(active.act(*args), sample.future[0, 0])
    for left, right in zip(learner.parameters(), restored.parameters(), strict=True):
        torch.testing.assert_close(left, right, rtol=0, atol=0)
