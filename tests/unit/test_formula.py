import copy

import pytest
import torch
from torch.nn import functional as F

from scripts.formula_tasks import GRID, PROBES, SENSORS, tasks
from scripts.score_formula import OBSERVATIONS, describe, summary
from scripts.train_formula import labels
from src.model.formula import FormulaDecoder
from src.model.formula_check import arithmetic, select


def test_formula_splits_disjoint_by_behavior_and_text():
    groups = tasks(expanded=True)
    train = groups["train"]
    hold = groups["test"] + groups["validation"]
    probes = hold + PROBES + SENSORS
    assert len(train) == len({t.prompt for t in train}) == 3904
    assert {t.prompt.casefold() for t in train}.isdisjoint(t.prompt.casefold() for t in probes)
    assert len({t.answers() for t in groups["test"]}) == 48
    assert len({t.answers() for t in hold}) == 72
    assert {t.answers() for t in train}.isdisjoint(t.answers() for t in hold)
    assert not set(GRID).intersection(OBSERVATIONS)
    assert all(t.answers() == arithmetic(t.source, GRID) for t in probes)
    assert len({t.prompt for t in probes}) == len(probes)


@pytest.mark.parametrize("source", [
    "import math\ndef compute(x, y): return x+y",
    "def compute(x, y): return eval(x)",
    "def compute(x,y): return x+z",
    "def compute(x,y): return x**y",
    "def compute(x,y): return (lambda: 0)()",
    "def compute(x,y): return abs(x,y)",
    "def compute(x,x): return x",
    "def compute(x,y): return x\ndef other(x,y): return y",
    "def compute(x,y): return x.__class__",
    "def compute(x,y): return max(x,y,key=x)",
    "def compute(x,y=2): return y",
    "def compute(x,y): return 432",
    "def compute(x,y): return True",
    "def compute(min,y): return min(min,y)",
    "def compute(x,y): return x*x*x*x",
    "def compute(x,y): return " + "x+" * 120 + "y",
])
def test_rejects_unsupported_source_without_execution(source):
    with pytest.raises(ValueError):
        arithmetic(source, [(501, 0)])


def test_feedback_requires_every_observation_and_rejects_conflicts():
    wrong, correct = "def f(x,y): return x-y", "def f(x,y): return x+y"
    options = ["invalid", wrong, correct]
    observations = [(5, 0, 5), (-2, 7, 5)]
    assert select(options, []) == ("unverified", 1)
    assert select(options, observations) == ("matches_examples", 2)
    assert select(options, observations * 2) == ("matches_examples", 2)
    assert select(options, observations + [(5, 0, 3)]) == ("conflict", None)
    assert select(options, [(5, 0, 3)]) == ("no_match", None)
    with pytest.raises(ValueError):
        select(options, [(1, 2, True)])
    with pytest.raises(ValueError):
        select(options, [(1001, 2, 3)])


def test_program_metrics_distinguish_bad_predictions_from_rejections():
    item = PROBES[0]
    wrong = {"source": "def f(x,y): return x-y", "complete": True, "cost": 1.}
    right = {"source": item.source, "complete": True, "cost": 2.}
    candidates = {"greedy": [wrong], "search": [wrong] * 7 + [right]}
    row = describe(item, "invalid", candidates)
    assert row["selection"]["examples"] == 7
    assert summary([row])["examples"]["correct"] == 1
    assert summary([row])["search"]["wrong_accepted"] == 1
    bad = copy.deepcopy(candidates)
    bad["search"][-1]["complete"] = False
    assert summary([describe(item, "invalid", bad)])["examples"]["rejected"] == 1
    bad["search"][-1]["cost"] = float("nan")
    with pytest.raises(ValueError):
        describe(item, "invalid", bad)


def test_formula_decoder_reuses_correct_parent_and_never_peeks_at_future_tokens():
    torch.manual_seed(8)
    model = FormulaDecoder(6, 10).eval()
    prompts = torch.randn(3, 8, 6)
    lengths = torch.tensor([6, 8, 5])
    padded = torch.cat((prompts, torch.randn(3, 4, 6)), dim=1)
    torch.testing.assert_close(model.context(prompts, lengths), model.context(padded, lengths))
    plan = model.plan(prompts, lengths, eos=0, width=4, limit=10)
    for beam in range(4):
        ids = plan.paths[:, beam]
        logits = model(prompts, lengths, ids)
        loss = F.cross_entropy(logits.transpose(1, 2), ids, reduction="none")
        active = ids.eq(0).cumsum(1) - ids.eq(0).long() == 0
        torch.testing.assert_close((loss * active).sum(1) / active.sum(1), plan.costs[:, beam])
    target = labels([[2, 3, 0], [3, 2, 0], [2, 0]], [0, 2, 3])
    assert target.tolist() == [[1, 2, 0], [2, 1, 0], [1, 0, -100]]
    logits = model(prompts, lengths, target)
    target[:, 1:] = 7
    torch.testing.assert_close(logits[:, :2], model(prompts, lengths, target)[:, :2])
    with pytest.raises(ValueError):
        model.plan(prompts, torch.zeros(3), eos=0, width=3)
