import json

import pytest
import torch
from torch.nn import functional as F

from scripts.edge_demo import checkpoint_files
from scripts.assess_wording import EXTRA, ORIGINAL
from scripts.fit_recall import compare, sha256, summarize
from scripts.ground_world import HELD_OUT, QUESTIONS, WORDS, training_questions
from scripts.score_language import paired_delta
from src.model.llm import ContinualLLM, ModelConfig
from src.model.recall import Observations, PrefixRecall


def tiny_lm():
    torch.manual_seed(42)
    return ContinualLLM(ModelConfig(vocab_size=20, d_model=64, d_ff=96, num_layers=2,
                                    num_query_heads=4, num_kv_heads=2, max_seq_len=10)).eval()


def test_alternate_question_training_excludes_both_evaluations():
    reserved = {q for prompts in (*ORIGINAL.values(), *EXTRA.values()) for q in prompts}
    for index, questions in enumerate(training_questions()):
        assert len(questions) == len(set(questions)) == 23
        assert not reserved.intersection(questions)
        assert not set(QUESTIONS[index][-HELD_OUT:]).intersection(questions)
        a, b = (word.strip() for word in WORDS[index])
        for pair in (f"{a} or {b}", f"{b} or {a}"):
            assert sum(pair in question for question in questions[-12:]) == 6


def scores(lm, recall, ids):
    logits, _, states = lm(ids, output_hidden_states=True)
    memory = Observations.read(ids, logits, states[-1], recall.eos)
    return recall(memory, ids, logits, states[-1], lm.config.max_seq_len)


def test_only_observed_values_are_retrieved():
    lm = tiny_lm()
    recall = PrefixRecall(0)
    with torch.no_grad():
        recall.scorer[-1].bias.fill_(10)
    tokens = torch.tensor([[3, 8, 1, 8, 3, 0, 2, 7]])
    predicted = scores(lm, recall, tokens)
    torch.testing.assert_close(predicted.sum(-1), torch.ones_like(tokens, dtype=torch.float))
    for end in range(1, tokens.size(1)):
        prefix = scores(lm, recall, tokens[:, :end])
        torch.testing.assert_close(predicted[:, :end], prefix, atol=1e-6, rtol=1e-5)
    # EOS and the first token following it have no eligible continuation from before EOS.
    base = lm(tokens)[0].softmax(-1)
    torch.testing.assert_close(predicted[:, 5:6], base[:, 5:6])
    assert predicted[0, 6, 8] <= base[0, 6, 8]
    assert predicted[0, 1, 8] > base[0, 1, 8]


def test_training_loss_matches_full_distribution_including_duplicate_values():
    lm = tiny_lm()
    recall = PrefixRecall(0)
    tokens = torch.tensor([[4, 5, 4, 5, 4], [7, 0, 2, 3, 2]])
    targets = torch.tensor([[5, 4, 5, 4, 5], [0, 2, 3, 2, 3]])
    logits, _, states = lm(tokens, output_hidden_states=True)
    loss = recall.loss(tokens, logits, states[-1], targets)
    probs = scores(lm, recall, tokens)
    torch.testing.assert_close(loss, F.nll_loss(probs.log().transpose(1, 2), targets))
    loss.backward()
    assert all(p.grad.isfinite().all() for p in recall.parameters())
    assert any(p.grad.abs().max() > 0 for p in recall.parameters())


@pytest.mark.parametrize("length", [1, 5, 10, 13])
def test_generated_guesses_never_extend_the_prompt_memory(length):
    lm = tiny_lm()
    recall = PrefixRecall(0)
    tokens = torch.arange(1, length + 1)[None]
    sizes = []
    recall.register_forward_pre_hook(lambda _module, args: sizes.append(args[0].values.size(1)))
    args = dict(max_new_tokens=12, recall=recall, do_sample=False)
    cached = lm.generate(tokens, **args)
    uncached = lm.generate(tokens, use_cache=False, **args)
    torch.testing.assert_close(cached, uncached)
    assert sizes == [min(length, 10) - 1] * 24
    if length <= 10:
        assert cached[0, length] == scores(lm, recall, tokens)[0, -1].argmax()


def test_window_expiry_and_row_isolation():
    lm = tiny_lm()
    recall = PrefixRecall(0)
    ids = torch.tensor([[2, 7, 3, 8, 4], [5, 6, 7, 8, 9]])
    logits, _, states = lm(ids, output_hidden_states=True)
    memory = Observations.read(ids, logits, states[-1], 0)
    # After the prompt scrolls out, no prompt transitions can be copied.
    extended = torch.cat((ids, ids), dim=1)
    expected = logits[:, -1:].softmax(-1)
    observed = recall(memory, extended, logits[:, -1:], states[-1][:, -1:], 5)
    torch.testing.assert_close(observed, expected)
    torch.testing.assert_close(scores(lm, recall, ids)[:1], scores(lm, recall, ids[:1]))


def test_paired_evaluation_and_uncertainty_include_all_targets():
    lm = tiny_lm()
    recall = PrefixRecall(0)
    data = torch.randint(0, 20, (9, 8))
    inputs, targets = data[:, :-1], data[:, 1:]
    raw = lm(inputs)[0]
    summary = summarize(compare(lm, recall, data), 7)
    assert summary["accuracy"] == pytest.approx(raw.argmax(-1).eq(targets).float().mean().item())
    assert summary["perplexity"] == pytest.approx(F.cross_entropy(raw.transpose(1, 2), targets).exp().item())
    assert paired_delta(torch.ones(2, 16)) == {"delta_points": 1.0, "interval_95": [1.0, 1.0]}
    with pytest.raises(ValueError):
        paired_delta(torch.ones(2, 17))


def test_edge_run_only_loads_named_verified_files(tmp_path):
    checkpoints = tmp_path / "checkpoints"
    run = checkpoints / "online"
    run.mkdir(parents=True)
    files = {}
    for name in ("model.pt", "learned.pt", "language-adapter.pt", "dynamics.pt", "recall.pt"):
        path = run / name
        path.write_bytes(name.encode())
        files[str(path.relative_to(tmp_path))] = sha256(path)
    manifest = run / "metrics.json"
    manifest.write_text(json.dumps({"checkpoints": files}))
    assert checkpoint_files(tmp_path, run)["model.pt"] == run / "model.pt"
    (run / "recall.pt").write_text("changed")
    with pytest.raises(ValueError, match="Invalid checkpoint"):
        checkpoint_files(tmp_path, run)
    del files["checkpoints/online/recall.pt"]
    outside = tmp_path / "recall.pt"
    outside.write_text("outside")
    files["checkpoints/../recall.pt"] = sha256(outside)
    manifest.write_text(json.dumps({"checkpoints": files}))
    with pytest.raises(ValueError, match="Invalid checkpoint"):
        checkpoint_files(tmp_path, run)
    with pytest.raises(ValueError, match="run directory"):
        checkpoint_files(tmp_path, tmp_path)
