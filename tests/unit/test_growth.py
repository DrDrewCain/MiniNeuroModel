from __future__ import annotations

import argparse
import copy
import json
import math
from collections.abc import Mapping, Sequence
from pathlib import Path
import random
import shutil
import subprocess
import sys

import pytest
import torch

import scripts.grow_minimac as grow_minimac
import scripts.train_sparse as train_sparse
import src.model.growth as growth
from scripts.language_runtime import bind
from scripts.train_sparse import Session, held_out, inherit, interleave, parser, problems, run
from src.model.growth import (GROWTH_ATOL, GROWTH_RTOL, AdamW, Added, Backoff, Judge, NoiseFloor, Plan, Progress, Record, Status,
                              Thresholds, Trainer, Trial, available_memory, grow, grow_checked, mismatches, paired,
                              price_rule, redirected, refusal, reload_report, rows_digest, run_trial, state_digest,
                              token_losses, training_refusal, verdict)
from src.model.llm import ContinualLLM, ModelConfig
from src.model.sparse import RoutedSwiGLU, Split, capacity

ROWS, WIDTH = 8, 32
GROUPS = [r for r in range(ROWS) for _ in range(WIDTH)]
SPLIT = Added(layer=0, tokens=100, layer_tokens=256, experts=2, divergence=1e-3)
EXPERT = 3 * 16 * 32
GIB = 2**30


def evidence(gain: float = .05, harm: float = .05, noise: float = .01) -> tuple[list[float], list[float], list[float]]:
    rng = random.Random(3)
    control = [3 + rng.random() for _ in GROUPS]
    swings = [(1 if i % 2 else -1) * rng.random() for i in range(len(GROUPS))]
    paired_swings = [abs(swings[i - i % 2]) * (1 if i % 2 else -1) for i in range(len(GROUPS))]
    candidate = [c - gain + noise * w for c, w in zip(control, paired_swings)]
    ablated = [c + harm + .01 * w for c, w in zip(candidate, reversed(paired_swings))]
    return control, candidate, ablated


def judge(control: list[float], candidate: list[float], ablated: list[float], added_parameters: int = 1_000,
          added: tuple[Added, ...] = (SPLIT,), groups: list[int] | None = GROUPS,
          limits: Thresholds = Thresholds()) -> Record:
    return verdict([control, list(control)], candidate, ablated, groups, added_parameters, list(added), limits)


def test_accepts_a_clear_paired_win_with_traffic_and_a_real_ablation_loss() -> None:
    result = judge(*evidence())
    assert result["accepted"] is True and result["failed"] == []
    benefit = result["benefit"]
    assert isinstance(benefit, dict) and math.isclose(benefit["mean"], .05, rel_tol=1e-9)


@pytest.mark.parametrize(("name", "change"), [
    ("benefit", dict(gain=.001, noise=1.)),
    ("price", dict(added_parameters=10**9)),
    ("traffic", dict(added=(Added(0, 10, 256, 2, 1e-3),))),
    ("traffic", dict(added=(SPLIT, Added(1, 100, 256, 3, 0.)))),
    ("counterfactual", dict(harm=0.)),
])
def test_rejects_each_failing_condition_on_its_own(name: str, change: dict[str, object]) -> None:
    gain, harm, noise = change.get("gain", .05), change.get("harm", .05), change.get("noise", .01)
    assert isinstance(gain, float) and isinstance(harm, float) and isinstance(noise, float)
    added_parameters, added = change.get("added_parameters", 1_000), change.get("added", (SPLIT,))
    assert isinstance(added_parameters, int) and isinstance(added, tuple)
    result = judge(*evidence(gain, harm, noise), added_parameters=added_parameters, added=added)
    assert result["accepted"] is False and result["failed"] == [name]


def test_rejects_a_tie() -> None:
    control, _, ablated = evidence()
    result = judge(control, list(control), ablated)
    assert result["accepted"] is False
    assert result["failed"] == ["benefit", "best_control", "price", "counterfactual"]


def test_rejects_a_win_that_is_inside_noise() -> None:
    result = judge(*evidence(gain=.01, noise=.5))
    benefit = result["benefit"]
    assert isinstance(benefit, dict)
    assert 0 < benefit["mean"] < 2 * benefit["se"]
    assert result["failed"] == ["benefit"]


def test_row_clustered_error_guards_against_correlated_tokens() -> None:
    offsets = [.3, -.2] * (ROWS // 2)
    control = [3.] * len(GROUPS)
    candidate = [3 - offsets[g] for g in GROUPS]
    ablated = [c + .05 + (.01 if i % 2 else -.01) for i, c in enumerate(candidate)]
    result = judge(control, candidate, ablated)
    benefit = result["benefit"]
    assert isinstance(benefit, dict)
    benefit = benefit["sampling"]
    assert isinstance(benefit, dict)
    assert benefit["mean"] > 2 * benefit["token_se"]
    assert benefit["row_se"] > benefit["token_se"] and benefit["se"] == benefit["row_se"]
    assert result["failed"] == ["benefit"]


def test_row_standard_error_applies_the_small_sample_cluster_correction() -> None:
    first = [1., 1., 1., 1., 1., 1.]
    second = [.9, .8, 1.1, 1.2, .5, .7]
    groups = [0, 0, 1, 1, 2, 2]
    differences = [a - b for a, b in zip(first, second)]
    mean = sum(differences) / 6
    sums = [sum(differences[2 * g:2 * g + 2]) - 2 * mean for g in range(3)]
    expected = math.sqrt(3 / 2 * sum(s * s for s in sums)) / 6
    token = math.sqrt(sum((d - mean) ** 2 for d in differences) / 5 / 6)
    result = paired(first, second, groups)
    assert math.isclose(result["row_se"], expected, rel_tol=1e-12)
    assert math.isclose(result["token_se"], token, rel_tol=1e-12)
    assert result["se"] == max(expected, token)


def test_verdict_does_not_depend_on_token_order() -> None:
    control, candidate, ablated = evidence(gain=.02, noise=.2)
    order = list(range(len(GROUPS)))
    random.Random(9).shuffle(order)
    shuffled = judge([control[i] for i in order], [candidate[i] for i in order], [ablated[i] for i in order],
                     groups=[GROUPS[i] for i in order])
    assert shuffled == judge(control, candidate, ablated)


@pytest.mark.parametrize("damage", ["short", "nan", "inf", "single", "groups", "one_group", "parameters", "none",
                                    "tokens", "experts", "divergence"])
def test_refuses_malformed_evidence(damage: str) -> None:
    control, candidate, ablated = evidence()
    groups: list[int] | None = GROUPS
    added_parameters = 1_000
    added: tuple[Added, ...] = (SPLIT,)
    if damage == "short":
        candidate = candidate[:-1]
    elif damage == "nan":
        ablated[5] = math.nan
    elif damage == "inf":
        control[0] = math.inf
    elif damage == "single":
        control, candidate, ablated, groups = control[:1], candidate[:1], ablated[:1], [0]
    elif damage == "groups":
        groups = GROUPS[:-1]
    elif damage == "one_group":
        groups = [0] * len(GROUPS)
    elif damage == "parameters":
        added_parameters = 0
    elif damage == "none":
        added = ()
    elif damage == "tokens":
        added = (Added(0, 300, 256, 2, 1e-3),)
    elif damage == "experts":
        added = (Added(0, 100, 256, 1, 1e-3),)
    else:
        added = (Added(0, 100, 256, 2, math.nan),)
    with pytest.raises(ValueError):
        judge(control, candidate, ablated, added_parameters=added_parameters, added=added, groups=groups)


@pytest.mark.parametrize("change", [dict(z=math.nan), dict(z=.5), dict(price=0.), dict(price=-1.), dict(share=0.),
                                    dict(share=.05), dict(share=1.5), dict(divergence=0.), dict(divergence=1e-9)])
def test_thresholds_have_floors(change: dict[str, float]) -> None:
    with pytest.raises(ValueError):
        Thresholds(**change)


def test_thresholds_at_their_floors_are_allowed() -> None:
    assert Thresholds(z=1., price=1e-12, share=.1, divergence=1e-7).z == 1.


def test_price_rule_charges_min_gain_per_expert_block_per_plateau_window() -> None:
    model = tiny()
    rule, longer = price_rule(.001, model, 16, 16), price_rule(.001, model, 16, 32)
    block = EXPERT + 16
    price, doubled = rule["price"], longer["price"]
    assert isinstance(price, float) and isinstance(doubled, float) and rule["expert_parameters"] == block
    assert math.isclose(price, .001 * 1e6 / block) and math.isclose(doubled, 2 * price)
    assert price_rule(.001, model, 16, 16, 5.) == dict(rule="explicit --price", price=5., expert_parameters=block)
    with pytest.raises(ValueError):
        price_rule(0., model, 16, 16)


def test_backoff_doubles_up_to_eight_times_the_base_and_resets_after_acceptance() -> None:
    backoff = Backoff(2)
    seen = []
    for _ in range(5):
        seen.append(backoff.patience)
        backoff.update(False)
    assert seen == [2, 4, 8, 16, 16]
    state = backoff.state()
    assert state["rejections"] == 5 and state["patience"] == 16 and state["cap"] == 16
    backoff.update(True)
    assert backoff.patience == 2 and backoff.rejections == 0
    with pytest.raises(ValueError):
        Backoff(0)
    with pytest.raises(ValueError):
        Backoff(1, 0, [math.nan])


def test_backoff_counts_validations_since_the_last_trial() -> None:
    backoff = Backoff(2)
    backoff.restart(3.)
    assert backoff.waited == 0 and not backoff.due(.001)
    backoff.observe(3.)
    backoff.observe(3.)
    assert backoff.waited == 2 and backoff.due(.001)
    assert backoff.state()["plateau"] == [3., 3., 3.]


def test_resource_guard_refuses_with_a_clear_message() -> None:
    assert refusal(10 * GIB, 10 * GIB, GIB, GIB // 10) is None
    unknown = refusal(10 * GIB, "vm_stat failed: boom", GIB, GIB // 10)
    assert unknown is not None and "could not be measured" in unknown and "boom" in unknown
    disk = refusal(2 * GIB, 10 * GIB, GIB, GIB // 10)
    assert disk is not None and "disk" in disk and "AdamW" in disk
    memory = refusal(10 * GIB, GIB, GIB, GIB // 10)
    assert memory is not None and "memory" in memory


def test_training_guard_counts_gradients_and_two_adamw_moments() -> None:
    assert training_refusal(5 * GIB, GIB) is None
    short = training_refusal(3 * GIB, GIB)
    assert short is not None and "AdamW" in short and "4.00 GiB" in short
    unknown = training_refusal("vm_stat returned no page size or page counts", GIB)
    assert unknown is not None and "could not be measured" in unknown


def test_memory_probe_names_a_vm_stat_failure_or_empty_output(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    missing = tmp_path / "meminfo"
    monkeypatch.setattr(growth.platform, "system", lambda: "Darwin")

    def broken(*args: object, **options: object) -> subprocess.CompletedProcess[str]:
        raise OSError("vm_stat is missing")

    monkeypatch.setattr(growth.subprocess, "run", broken)
    failed = available_memory(missing)
    assert isinstance(failed, str) and "vm_stat failed" in failed and "missing" in failed

    def empty(*args: object, **options: object) -> subprocess.CompletedProcess[str]:
        return subprocess.CompletedProcess(["vm_stat"], 0, "", "")

    monkeypatch.setattr(growth.subprocess, "run", empty)
    nothing = available_memory(missing)
    assert isinstance(nothing, str) and "no page size" in nothing

    def working(*args: object, **options: object) -> subprocess.CompletedProcess[str]:
        text = ("Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 10.\n"
                "Pages inactive: 20.\nPages speculative: 2.\n")
        return subprocess.CompletedProcess(["vm_stat"], 0, text, "")

    monkeypatch.setattr(growth.subprocess, "run", working)
    assert available_memory(missing) == 32 * 16384
    monkeypatch.setattr(growth.platform, "system", lambda: "Plan9")
    other = available_memory(missing)
    assert isinstance(other, str) and "Plan9" in other


def tiny(seed: int = 0, length: int = 32) -> ContinualLLM:
    torch.manual_seed(seed)
    config = ModelConfig(vocab_size=64, d_model=16, num_layers=2, num_query_heads=2, num_kv_heads=1, d_ff=32,
                         max_seq_len=length)
    model = ContinualLLM(config)
    model.eval()
    return model


def tokens(rows: int, seed: int, width: int = 17) -> torch.Tensor:
    return torch.randint(0, 64, (rows, width), generator=torch.Generator().manual_seed(seed))


def trainer(model: ContinualLLM, lr: float = 1e-2) -> Trainer:
    return Trainer(model, AdamW(lr))


def quiet(status: Status) -> None:
    return None


def accept(*evidence: object) -> Record:
    return dict(accepted=True, failed=[])


def reject(*evidence: object) -> Record:
    return dict(accepted=False, failed=["stub"])


class Recording(Trainer):
    def __init__(self, model: ContinualLLM, settings: AdamW, fail_on: int = 0):
        super().__init__(model, settings)
        self.calls: list[tuple[int, torch.Tensor]] = []
        self.fail_on = fail_on

    def step(self, batch: torch.Tensor) -> float:
        self.calls.append((capacity(self.model)["experts"], batch.clone()))
        if len(self.calls) == self.fail_on:
            raise RuntimeError("step failed")
        return super().step(batch)


def moments_equal(first: Trainer, second: Trainer) -> bool:
    a, b = first.moments(), second.moments()
    if a.keys() != b.keys():
        return False
    return all(a[name].keys() == b[name].keys() and not mismatches(a[name], b[name]) for name in a)


def test_trial_trains_both_branches_on_the_same_batches_and_steps(tmp_path: Path) -> None:
    heldout = tokens(4, 2)
    batches = list(tokens(6, 1).split(2))
    recording = Recording(tiny(), AdamW(1e-2))
    trial = run_trial(recording, batches, heldout, heldout[:, :16], tmp_path, Thresholds(), Plan(3, 1))
    assert trial.steps == 3 and len(recording.calls) == 9
    assert [experts for experts, _ in recording.calls] == [2, 2, 2, 3, 3, 3, 2, 2, 2]
    assert all(torch.equal(a, b) for (_, a), (_, b) in zip(recording.calls[3:6], recording.calls[6:]))
    assert not list(tmp_path.glob("trial-*"))


def test_the_verdict_sees_paired_held_out_evidence_from_both_branches(tmp_path: Path) -> None:
    model, heldout = tiny(), tokens(4, 2)
    seen: list[tuple[object, ...]] = []

    def capture(*evidence: object) -> Record:
        seen.append(evidence)
        return dict(accepted=False, failed=["captured"])

    run_trial(trainer(model), list(tokens(6, 1).split(2)), heldout, heldout[:, :16], tmp_path, Thresholds(), Plan(3, 1), judge=capture)
    controls, candidate, ablated, groups, added_parameters, added, limits, prior, look, looks = seen[0]
    assert isinstance(controls, list) and len(controls) == 2
    assert prior == growth.Drift() and look == looks == 1
    control = controls[0]
    assert isinstance(control, list) and isinstance(candidate, list) and isinstance(ablated, list)
    assert len(control) == len(candidate) == len(ablated) == 4 * 16
    assert control != candidate and ablated != candidate
    assert groups == [r for r in range(4) for _ in range(16)] and limits == Thresholds()
    assert added_parameters == EXPERT + 2 * 16
    assert isinstance(added, list) and len(added) == 1
    split = added[0]
    assert isinstance(split, Added) and (split.layer, split.layer_tokens, split.experts) == (0, 4 * 16, 2)
    assert 0 < split.tokens < 4 * 16 and split.divergence > 0


def test_the_control_is_scored_on_the_same_rows_as_the_candidate(tmp_path: Path) -> None:
    model, heldout = tiny(), tokens(4, 2)
    seen: list[tuple[object, ...]] = []

    def capture(*evidence: object) -> Record:
        seen.append(evidence)
        return dict(accepted=False, failed=["captured"])

    run_trial(trainer(model), list(tokens(6, 1).split(2)), heldout, heldout[:, :16], tmp_path, Thresholds(), Plan(3, 1), judge=capture)
    controls = seen[0][0]
    assert isinstance(controls, list) and controls[0] == token_losses(model, heldout)[0]


def test_a_rejected_trial_leaves_weights_and_optimizer_equal_to_a_never_grown_reference(tmp_path: Path) -> None:
    model, heldout = tiny(), tokens(4, 2)
    reference = copy.deepcopy(model)
    live, independent = trainer(model), trainer(reference)
    for batch in tokens(4, 7).split(2):
        live.step(batch)
        independent.step(batch)
    batches = list(tokens(6, 1).split(2))
    trial = run_trial(live, batches, heldout, heldout[:, :16], tmp_path, Thresholds(), Plan(3, 1), judge=reject)
    assert trial.accepted is False and model.config.expert_counts == () and capacity(model) == capacity(reference)
    for batch in batches:
        independent.step(batch)
    assert mismatches(model.state_dict(), reference.state_dict()) == []
    assert moments_equal(live, independent)
    assert state_digest(model, live.moments()) == trial.control.sha256 == trial.kept.sha256
    record = trial.record()
    assert record["parameters_added"] == 0 and record["parameters_discarded"] == EXPERT + 2 * 16


def test_the_new_expert_starts_from_its_donors_moments_and_the_others_keep_theirs(tmp_path: Path) -> None:
    model, data = tiny(), tokens(6, 1)
    live = trainer(model)
    grow_checked(model, data[:2, :16])
    live.optimizer = live._fresh()
    for batch in data.split(2):
        live.step(batch)
    module = model.layers[0].feed_forward
    assert isinstance(module, RoutedSwiGLU)
    before = {p: dict(s) for p, s in live.optimizer.state.items()}
    router = before[module.router.weight]
    growth_record, splits = grow(live, data[:2, :16], 0)
    assert splits == [Split(1, 1, 0)] and growth_record["eligible_layers"] == [1, 0]
    dense = model.layers[1].feed_forward
    assert isinstance(dense, RoutedSwiGLU)
    for new, donor in zip(dense.experts[1].parameters(), dense.experts[0].parameters()):
        assert all(torch.equal(live.optimizer.state[new][k], live.optimizer.state[donor][k]) for k in ("exp_avg",
                                                                                                      "exp_avg_sq"))
        assert live.optimizer.state[new]["exp_avg"] is not live.optimizer.state[donor]["exp_avg"]
    assert dense.router.weight not in before and dense.router.weight not in live.optimizer.state
    kept = model.layers[0].feed_forward
    assert isinstance(kept, RoutedSwiGLU)
    assert live.optimizer.state[kept.router.weight]["exp_avg"] is router["exp_avg"]
    _, splits = grow(live, data[:2, :16], 0)
    assert splits[0].layer == 0 and splits[0].expert == 2
    grown = model.layers[0].feed_forward
    assert isinstance(grown, RoutedSwiGLU)
    state = live.optimizer.state[grown.router.weight]
    donor = splits[0].donor
    assert torch.equal(state["exp_avg"][:2], router["exp_avg"]) and torch.equal(state["exp_avg"][2],
                                                                                 router["exp_avg"][donor])


def test_rejection_from_a_routed_start_restores_the_routed_control(tmp_path: Path) -> None:
    model, heldout = tiny(), tokens(4, 2)
    grow_checked(model, heldout[:, :16])
    grow_checked(model, heldout[:, :16])
    assert model.config.expert_counts == (2, 2)
    live = trainer(model)
    trial = run_trial(live, list(tokens(6, 1).split(2)), heldout, heldout[:, :16], tmp_path, Thresholds(), Plan(3, 1), judge=reject)
    assert trial.growth["layout"] == [3, 2]
    assert trial.accepted is False and model.config.expert_counts == (2, 2)
    assert state_digest(model, live.moments()) == trial.control.sha256
    assert "layers.0.feed_forward.experts.2.w1.weight" not in model.state_dict()


def test_acceptance_keeps_the_candidate_result(tmp_path: Path) -> None:
    model, heldout = tiny(), tokens(4, 2)
    live = trainer(model)
    trial = run_trial(live, list(tokens(6, 1).split(2)), heldout, heldout[:, :16], tmp_path, Thresholds(), Plan(3, 1), judge=accept)
    assert model.config.expert_counts == (2, 1) and capacity(model)["experts"] == 3
    assert state_digest(model, live.moments()) == trial.candidate.sha256 == trial.kept.sha256
    assert trial.record()["parameters_added"] == EXPERT + 2 * 16


def test_the_trial_records_paired_evidence_at_intermediate_points(tmp_path: Path) -> None:
    model, heldout = tiny(), tokens(4, 2)
    def defer(*args):
        outcome = verdict(*args)
        assert isinstance(outcome["look"], int) and isinstance(outcome["looks"], int)
        if outcome["look"] < outcome["looks"]:
            outcome.update(decision="continue", accepted=False)
        return outcome

    trial = run_trial(trainer(model), list(tokens(16, 1).split(2)), heldout, heldout[:, :16], tmp_path,
                      Thresholds(), Plan(2, 4), judge=defer)
    curve = trial.curve()
    assert [point["step"] for point in curve] == [0, 2, 4, 6, 8]
    assert curve[0]["control_loss"] == curve[0]["candidate_loss"]
    assert all({"mean", "token_se", "row_se", "se"} <= point.keys() for point in curve[1:])
    benefit = trial.verdict["benefit"]
    assert isinstance(benefit, dict) and benefit["mean"] == curve[-1]["mean"] and benefit["sampling"]["se"] == curve[-1]["se"]
    assert benefit["se"] >= curve[-1]["se"]
    assert len({str(point["mean"]) for point in curve[1:]}) > 1


def table_rows(table: torch.Tensor, rows: int, generator: torch.Generator) -> torch.Tensor:
    side = len(table)
    first = torch.randint(0, side, (rows, 8), generator=generator)
    second = torch.randint(0, side, (rows, 8), generator=generator)
    triples = torch.stack([first, side + second, 2 * side + table[first, second]], dim=2).reshape(rows, 24)
    return torch.cat([triples, torch.randint(0, side, (rows, 1), generator=generator)], dim=1)


def earned_split_trial(workdir: Path, seed: int, width: int, lr: float, window: int) -> Trial:
    threads = torch.get_num_threads()
    torch.set_num_threads(1)
    try:
        generator = torch.Generator().manual_seed(seed)
        table = torch.randint(0, 8, (8, 8), generator=generator)
        torch.manual_seed(seed)
        model = ContinualLLM(ModelConfig(vocab_size=24, d_model=16, num_layers=1, num_query_heads=2,
                                         num_kv_heads=1, d_ff=width, max_seq_len=64))
        live = Trainer(model, AdamW(1e-2))
        warmup = 600
        for step in range(warmup):
            for group in live.optimizer.param_groups:
                group["lr"] = 1e-2 * (.05 + .95 * .5 * (1 + math.cos(math.pi * step / warmup)))
            live.step(table_rows(table, 64, generator))
        live.settings = AdamW(lr)
        for group in live.optimizer.param_groups:
            group["lr"] = lr
        heldout = table_rows(table, 64, generator)
        batches = [table_rows(table, 64, generator) for _ in range(window)]
        price = price_rule(.001, model, window, window)["price"]
        assert isinstance(price, float)
        return run_trial(live, batches, heldout, heldout[:2, :16], workdir, Thresholds(price=price), Plan(window, 1))
    finally:
        torch.set_num_threads(threads)


def test_earned_split_negative_control_rejects_a_split_that_a_wide_model_does_not_need(tmp_path: Path) -> None:
    trial = earned_split_trial(tmp_path, 2, 64, 3e-3, 200)
    failed = trial.verdict["failed"]
    assert not trial.accepted and isinstance(failed, list) and {"benefit", "price"} <= set(failed)


@pytest.mark.parametrize("damage", ["one row", "nonfinite"])
def test_bad_held_out_evidence_is_refused_before_any_branch_trains(tmp_path: Path, damage: str) -> None:
    model, heldout = tiny(), tokens(4, 2)
    if damage == "one row":
        heldout = heldout[:1]
    else:
        with torch.no_grad():
            model.norm.weight[0] = math.nan
    recording = Recording(model, AdamW(1e-2))
    with pytest.raises(ValueError):
        run_trial(recording, list(tokens(6, 1).split(2)), heldout, tokens(1, 3)[:, :16], tmp_path, Thresholds(), Plan(3, 1))
    assert recording.calls == [] and model.config.expert_counts == () and not list(tmp_path.glob("trial-*"))


def test_an_exception_mid_trial_restores_the_start_and_removes_both_snapshots(tmp_path: Path) -> None:
    model, heldout = tiny(), tokens(4, 2)
    recording = Recording(model, AdamW(1e-2), fail_on=2)
    recording.step(tokens(2, 9))
    recording.fail_on = 3
    start = state_digest(model, recording.moments())
    with pytest.raises(RuntimeError, match="step failed"):
        run_trial(recording, list(tokens(6, 1).split(2)), heldout, heldout[:, :16], tmp_path, Thresholds(), Plan(3, 1))
    assert model.config.expert_counts == () and capacity(model)["experts"] == 2
    assert state_digest(model, recording.moments()) == start
    assert not list(tmp_path.glob("trial-*"))


@pytest.mark.parametrize("failing", [1, 2])
def test_a_failing_snapshot_write_restores_the_start(tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
                                                     failing: int) -> None:
    model, heldout = tiny(), tokens(4, 2)
    live = trainer(model)
    live.step(tokens(2, 9))
    start = state_digest(model, live.moments())
    real = torch.save
    writes: list[int] = []

    def flaky(obj: object, path: Path) -> None:
        writes.append(1)
        real(obj, path)
        if len(writes) == failing:
            raise OSError("disk full")

    monkeypatch.setattr(growth.torch, "save", flaky)
    with pytest.raises(OSError, match="disk full"):
        run_trial(live, list(tokens(6, 1).split(2)), heldout, heldout[:, :16], tmp_path, Thresholds(), Plan(3, 1))
    monkeypatch.setattr(growth.torch, "save", real)
    assert model.config.expert_counts == () and state_digest(model, live.moments()) == start
    assert not list(tmp_path.glob("trial-*"))


def test_a_split_that_changes_the_function_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    model, probe = tiny(), tokens(2, 2)[:, :16]
    real = growth.expand

    def damaging(net: ContinualLLM, additions: int = 1, offset: int = 0, kind: str = "copy",
                 inputs: Mapping[int, torch.Tensor] | None = None) -> list[Split]:
        splits: list[Split] = real(net, additions, offset, kind, inputs)
        module = net.layers[0].feed_forward
        assert isinstance(module, RoutedSwiGLU)
        with torch.no_grad():
            for expert in module.experts:
                for p in expert.parameters():
                    p.mul_(1.5)
        return splits

    monkeypatch.setattr(growth, "expand", damaging)
    with pytest.raises(AssertionError):
        grow_checked(model, probe)


def test_ablation_routes_new_tokens_back_to_the_donor() -> None:
    model, heldout = tiny(), tokens(4, 2)
    _, splits = grow_checked(model, heldout[:, :16])
    module = model.layers[0].feed_forward
    assert isinstance(module, RoutedSwiGLU) and splits == [Split(0, 1, 0)]
    losses, traffic = token_losses(model, heldout)
    assert len(losses) == 4 * 16 and sum(traffic[0]) == 4 * 16 and traffic[1] == []
    with redirected(model, splits):
        ablated, rerouted = token_losses(model, heldout)
    assert rerouted[0] == [4 * 16, 0] and module.redirect == {}
    torch.testing.assert_close(torch.tensor(ablated), torch.tensor(losses), rtol=GROWTH_RTOL, atol=GROWTH_ATOL)


def test_redirect_chains_resolve_and_cycles_are_refused() -> None:
    model, heldout = tiny(), tokens(4, 2)
    grow_checked(model, heldout[:, :16])
    grow_checked(model, heldout[:, :16])
    grow_checked(model, heldout[:, :16])
    module = model.layers[0].feed_forward
    assert isinstance(module, RoutedSwiGLU) and len(module.experts) == 3
    with redirected(model, [Split(0, 2, 1), Split(0, 1, 0)]):
        assert module.redirect == {2: 0, 1: 0}
        _, traffic = token_losses(model, heldout)
    assert traffic[0] == [4 * 16, 0, 0] and module.redirect == {}
    with pytest.raises(ValueError):
        with redirected(model, [Split(0, 2, 1), Split(0, 1, 2)]):
            pass
    assert module.redirect == {}


def options(tmp_path: Path, *extra: str) -> argparse.Namespace:
    return parser().parse_args(["--output", str(tmp_path / "out"), "--max-looks", "1", "--steps", "6", "--interval", "2",
                                "--trial-steps", "2", "--lr", "1e-6", "--patience", "1", "--trial-rows", "4",
                                *extra])


def fresh(args: argparse.Namespace, val: torch.Tensor, pool: torch.Tensor, rejections: int = 0) -> Session:
    return Session(Backoff(args.patience, rejections), rows_digest(val), rows_digest(pool), len(pool),
                   args.trial_rows)


def session(tmp_path: Path, rejections: int = 0, *extra: str, judge: Judge = verdict, pool_rows: int = 8,
            publish: list[tuple[str, Record]] | None = None) -> tuple[ContinualLLM, Session, torch.Tensor]:
    tmp_path.mkdir(parents=True, exist_ok=True)
    model, val, pool = tiny(), tokens(4, 3), tokens(pool_rows, 2)
    args = options(tmp_path, *extra)
    state = fresh(args, val, pool, rejections)
    stream = tokens(40, 1)

    def record(phase: str) -> None:
        if publish is not None:
            publish.append((phase, json.loads(json.dumps(state.record()))))

    run(trainer(model, args.lr), stream, val, pool, val[:, :16], args, state, record, tmp_path, judge)
    return model, state, stream


def test_a_plateau_without_an_accepting_verdict_changes_nothing(tmp_path: Path) -> None:
    model, state, _ = session(tmp_path)
    assert model.config.expert_counts == () and capacity(model)["experts"] == 2
    assert state.growth == [] and len(state.trials) == 1
    trial = state.trials[0]
    backoff = trial["backoff"]
    assert trial["accepted"] is False and trial["step"] == 2 and isinstance(backoff, dict)
    assert backoff["rejections"] == 1
    assert state.backoff.rejections == 1 and state.backoff.patience == 2
    assert [h["step"] for h in state.history] == [1, 2, 3, 4, 5, 6]
    assert state.tokens == 6 * 2 * 16 and state.discarded_tokens == (1 + 4) * 2 * 2 * 16


def test_a_rejected_trial_logs_the_control_steps(tmp_path: Path) -> None:
    _, state, _ = session(tmp_path)
    trial = state.trials[0]
    control, candidate = trial["control"], trial["candidate"]
    assert isinstance(control, dict) and isinstance(candidate, dict)
    logged = [(h["loss"], h["routes"]) for h in state.history[2:4]]
    assert logged == [(s["loss"], s["routes"]) for s in control["training"]]
    assert logged != [(s["loss"], s["routes"]) for s in candidate["training"]]


def test_trials_train_on_the_rows_after_the_trigger_and_score_fresh_pool_rows(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[tuple[list[torch.Tensor], torch.Tensor]] = []

    def recording(trainer: Trainer, batches: Sequence[torch.Tensor], heldout: torch.Tensor, probe: torch.Tensor,
                  workdir: Path, limits: Thresholds, plan: Plan, noise: NoiseFloor, judge: Judge = verdict, offset: int = 0,
                  progress: Progress = quiet) -> Trial:
        seen.append(([b.clone() for b in batches], heldout.clone()))
        return growth.run_trial(trainer, batches, heldout, probe, workdir, limits, plan, noise, judge, offset, progress)

    monkeypatch.setattr(train_sparse, "run_trial", recording)
    model, val, pool = tiny(), tokens(4, 3), tokens(8, 2)
    args = options(tmp_path, "--steps", "10")
    state = fresh(args, val, pool)
    stream = tokens(24, 1)
    run(trainer(model, args.lr), stream, val, pool, val[:, :16], args, state, lambda phase: None, tmp_path)
    assert [t["step"] for t in state.trials] == [2, 8]
    first, second = seen
    assert all(torch.equal(a, b) for a, b in zip(first[0], [stream[4:6], stream[6:8]]))
    assert all(torch.equal(a, b) for a, b in zip(second[0], [stream[16:18], stream[18:20]]))
    assert torch.equal(first[1], pool[:4]) and torch.equal(second[1], pool[4:])
    assert [t["heldout_range"] for t in state.trials] == [[0, 4], [4, 8]]
    assert not train_sparse.row_set(first[1]) & train_sparse.row_set(val)
    assert state.cursor == 8 and state.heldout()["trials_left"] == 0


def test_a_used_up_pool_is_a_recorded_refusal(tmp_path: Path) -> None:
    model, state, _ = session(tmp_path, 0, "--steps", "10", judge=reject, pool_rows=4)
    assert [t["step"] for t in state.trials] == [2, 8]
    assert state.trials[0]["accepted"] is False and "refused" not in state.trials[0]
    refused = state.trials[1]["refused"]
    assert isinstance(refused, str) and "used up" in refused and capacity(model)["experts"] == 2


def test_an_accepted_trial_grows_and_resets_the_backoff(tmp_path: Path) -> None:
    model, state, _ = session(tmp_path, 1, judge=accept)
    assert model.config.expert_counts == (1, 2) and capacity(model)["experts"] == 3
    assert [t["step"] for t in state.trials] == [4] and state.trials[0]["accepted"] is True
    assert [g["reason"] for g in state.growth] == ["accepted trial"]
    assert state.backoff.rejections == 0 and state.backoff.patience == 1
    assert [h["step"] for h in state.history] == [1, 2, 3, 4, 5, 6]


def test_proposals_rotate_with_the_rejections_since_the_last_acceptance(tmp_path: Path) -> None:
    _, state, _ = session(tmp_path, 0, "--steps", "16", judge=reject, pool_rows=16)
    proposals = []
    for trial in state.trials:
        record = trial["growth"]
        assert isinstance(record, dict)
        proposals.append((record["offset"], json.dumps(record["splits"])))
    assert [offset for offset, _ in proposals] == [0, 1]
    assert proposals[0][1] != proposals[1][1]


def test_resource_refusal_is_recorded_and_grows_nothing(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(train_sparse, "refusal", lambda *sizes: "Trial refused: test disk is full")
    model, state, _ = session(tmp_path, 0, judge=accept)
    assert capacity(model)["experts"] == 2 and state.growth == []
    assert state.trials[0]["refused"] == "Trial refused: test disk is full"


def test_the_backoff_and_trial_status_are_published_during_and_after_every_trial(tmp_path: Path) -> None:
    published: list[tuple[str, Record]] = []
    session(tmp_path, publish=published)
    phases = [phase for phase, _ in published]
    finished = phases.index("Trial finished")
    backoff = published[finished][1]["backoff"]
    assert isinstance(backoff, dict) and backoff["rejections"] == 1
    statuses = [record["trial_status"] for phase, record in published if phase == "Growth trial"]
    assert dict(phase="training", branch="candidate", step=1, steps=2, look=1, looks=1) in statuses
    assert dict(phase="training", branch="control", step=2, steps=2, look=1, looks=1) in statuses
    assert any(isinstance(s, dict) and s["phase"] == "judging" for s in statuses)
    assert published[finished][1]["trial_status"] == {}


def scripted(monkeypatch: pytest.MonkeyPatch, losses: list[float]) -> None:
    queue = list(losses)

    def evaluate(model: ContinualLLM, data: torch.Tensor) -> dict[str, float]:
        return dict(loss=queue.pop(0), accuracy=.5, tokens=64)

    monkeypatch.setattr(train_sparse, "evaluate", evaluate)


def test_improving_validation_blocks_a_trial(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    scripted(monkeypatch, [3., 2.9, 2.8, 2.7])
    _, state, _ = session(tmp_path, judge=accept)
    assert state.trials == []


def test_flat_validation_starts_a_trial(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    scripted(monkeypatch, [3., 3., 3., 3., 3.])
    _, state, _ = session(tmp_path, judge=reject)
    assert [t["step"] for t in state.trials] == [2]


def ignore(phase: str) -> None:
    return None


@pytest.mark.parametrize(("first", "outcome", "trials"), [(3., "continued", [2]), (3.1, "restarted", [])])
def test_an_inherited_plateau_continues_only_from_the_parents_last_loss(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch, first: float, outcome: str, trials: list[int]) -> None:
    scripted(monkeypatch, [first, 3., 3., 3., 3., 3.])
    model, val, pool = tiny(), tokens(4, 3), tokens(8, 2)
    args = options(tmp_path, "--patience", "2")
    state = fresh(args, val, pool)
    state.inherited = [3., 3.]
    run(trainer(model, args.lr), tokens(40, 1), val, pool, val[:, :16], args, state, ignore, tmp_path, reject)
    plateau = state.carried["plateau"]
    assert isinstance(plateau, str) and plateau.startswith(outcome)
    assert [t["step"] for t in state.trials] == trials


@pytest.mark.parametrize("extra", [(), ("--interval", "1", "--trial-steps", "1"),
                                   ("--z", "1", "--min-share", ".1", "--min-divergence", "1e-7", "--price", "1e-9")])
def test_parameters_grow_only_through_accepted_trials(tmp_path: Path, extra: tuple[str, ...]) -> None:
    model, state, _ = session(tmp_path / "reject", 0, *extra, judge=reject)
    assert capacity(model) == capacity(tiny()) and state.growth == [] and state.trials
    model, state, _ = session(tmp_path / "accept", 0, *extra, judge=accept)
    accepted = [t for t in state.trials if t["accepted"] is True]
    sizes = [t["parameters_added"] for t in accepted]
    added = sum(s for s in sizes if isinstance(s, int))
    assert accepted and len(state.growth) == len(accepted)
    assert capacity(model)["total"] - capacity(tiny())["total"] == added


def test_experts_are_only_added_inside_a_trial(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    inside: list[bool] = [False]
    calls: list[bool] = []
    real_expand, real_trial = growth.expand, growth.run_trial

    def counting(net: ContinualLLM, additions: int = 1, offset: int = 0, kind: str = "copy",
                 inputs: Mapping[int, torch.Tensor] | None = None) -> list[Split]:
        calls.append(inside[0])
        splits: list[Split] = real_expand(net, additions, offset, kind, inputs)
        return splits

    def trial(trainer: Trainer, batches: Sequence[torch.Tensor], heldout: torch.Tensor, probe: torch.Tensor,
              workdir: Path, limits: Thresholds, plan: Plan, noise: NoiseFloor, judge: Judge = verdict, offset: int = 0,
              progress: Progress = quiet) -> Trial:
        inside[0] = True
        try:
            return real_trial(trainer, batches, heldout, probe, workdir, limits, plan, noise, judge, offset, progress)
        finally:
            inside[0] = False

    monkeypatch.setattr(growth, "expand", counting)
    monkeypatch.setattr(train_sparse, "run_trial", trial)
    _, state, _ = session(tmp_path, 0, "--steps", "10", judge=accept)
    assert calls == [True] * len(state.trials) and len(calls) == 2
    with pytest.raises(SystemExit, match="train_sparse"):
        grow_minimac.main()


def test_the_cli_refuses_thresholds_below_their_floors() -> None:
    base = ["--output", "unused"]
    assert problems(parser().parse_args(base)) == []
    for flags, words in [(["--z", "0"], "z must"), (["--min-share", "0"], "min-share"),
                         (["--min-divergence", "0"], "min-divergence"), (["--price", "0"], "price"),
                         (["--min-gain", "0"], "min-gain"), (["--trial-rows", "1"], "two held-out rows"),
                         (["--lr", "nan"], "learning rate")]:
        found = problems(parser().parse_args(base + flags))
        assert len(found) == 1 and words in found[0]
    everything = ["--z", "0", "--min-share", "0", "--min-divergence", "0", "--price", "0"]
    assert len(problems(parser().parse_args(base + everything))) == 4


def test_held_out_rows_come_from_the_wide_pool_interleaved_by_source() -> None:
    gen = torch.Generator().manual_seed(4)
    wide = dict(a=torch.randint(0, 64, (8, 5), generator=gen), b=torch.randint(0, 64, (8, 5), generator=gen),
                c=torch.randint(0, 64, (4, 5), generator=gen), d=torch.randint(0, 64, (4, 5), generator=gen))
    validation = dict(x=torch.randint(0, 64, (6, 5), generator=gen), y=torch.randint(0, 64, (6, 5), generator=gen))
    val, pool, source = held_out(dict(validation=validation, validation_wide=wide), 2)
    assert source == "validation_wide" and torch.equal(val, torch.cat([validation["x"][:2], validation["y"][:2]]))
    assert len(pool) == 24 and train_sparse.row_set(pool) == train_sparse.row_set(torch.cat(list(wide.values())))
    origin = {row: name for name, rows in wide.items() for row in train_sparse.row_set(rows)}
    for start in range(0, 24, 6):
        block = [origin[row.numpy().tobytes()] for row in pool[start:start + 6]]
        assert sorted(block) == ["a", "a", "b", "b", "c", "d"]
    _, fallback, name = held_out(dict(validation=validation), 2)
    assert name.startswith("validation rows after") and len(fallback) == 8
    assert not train_sparse.row_set(fallback) & train_sparse.row_set(val)
    overlapping = dict(validation=validation, validation_wide=dict(a=validation["x"][:3]))
    with pytest.raises(ValueError, match="overlap"):
        held_out(overlapping, 2)
    assert torch.equal(interleave([torch.zeros(2, 3), torch.ones(1, 3)]), torch.tensor([[0] * 3, [1] * 3, [0] * 3]))


def test_inherit_continues_the_parents_backoff_and_cursor(tmp_path: Path) -> None:
    parent = tmp_path / "parent" / "model.pt"
    parent.parent.mkdir()
    metrics = dict(backoff=dict(rejections=2, plateau=[3., 3.1], validation_sha256="v"),
                   heldout=dict(cursor=64, pool_sha256="p"))
    (parent.parent / "metrics.json").write_text(json.dumps(metrics))
    same = inherit(parent, 2, "v", "p", 512, 32)
    assert same.backoff.rejections == 2 and same.backoff.patience == 8 and same.inherited == [3., 3.1]
    assert same.cursor == 64 and same.carried["cursor"] == "continued"
    other = inherit(parent, 2, "other rows", "other pool", 512, 32)
    assert other.backoff.rejections == 2 and other.inherited == [] and other.cursor == 0
    assert inherit(tmp_path / "none" / "model.pt", 2, "v", "p", 512, 32).backoff.rejections == 0


def tiny_parent(root: Path) -> Path:
    model = tiny(0, 256)
    folder = root / "parent"
    (folder / "tokenizer").mkdir(parents=True)
    torch.save(dict(config=vars(model.config), model_state_dict=model.state_dict()), folder / "model.pt")
    (folder / "tokenizer" / "config.json").write_text(json.dumps(dict(
        vocab_size=64, min_frequency=2, special_tokens=["<|endoftext|>"], normalization="NFC")))
    (folder / "tokenizer" / "vocab.json").write_text(json.dumps({f"t{i}": i for i in range(64)}))
    (folder / "tokenizer" / "merges.json").write_text("[]")
    return folder / "model.pt"


def tiny_data(root: Path) -> Path:
    gen = torch.Generator().manual_seed(11)

    def rows(n: int) -> torch.Tensor:
        return torch.randint(0, 64, (n, 17), generator=gen, dtype=torch.int32)

    path = root / "batches.pt"
    torch.save(dict(stream=rows(48).reshape(6, 8, 17), validation=dict(a=rows(4), b=rows(4)),
                    validation_wide=dict(a=rows(4), b=rows(4), c=rows(2))), path)
    return path


def main_run(monkeypatch: pytest.MonkeyPatch, parent: Path, data: Path, output: Path, steps: int) -> Record:
    monkeypatch.setattr(sys, "argv", ["train_sparse", "--parent", str(parent), "--data", str(data), "--output",
                                      str(output), "--steps", str(steps), "--interval", "2", "--patience", "1",
                                      "--trial-steps", "2", "--lr", "1e-6", "--validation-rows", "2",
                                      "--trial-rows", "2", "--max-looks", "1"])
    train_sparse.main()
    result: Record = json.loads((output / "metrics.json").read_text())
    return result


def test_main_runs_end_to_end_and_a_child_reaches_a_second_trial(tmp_path: Path,
                                                                monkeypatch: pytest.MonkeyPatch) -> None:
    parent, data = tiny_parent(tmp_path), tiny_data(tmp_path)
    first = main_run(monkeypatch, parent, data, tmp_path / "first", 6)
    assert first["complete"] is True and first["reload_match"] is True and first["phase"] == "Training complete"
    assert first["heldout_source"] == "validation_wide" and first["reload_restored_mismatched"] == []
    trials = first["trials"]
    assert isinstance(trials, list) and [t["step"] for t in trials] == [2] and trials[0]["accepted"] is False
    assert trials[0]["heldout_range"] == [0, 2]
    backoff, heldout = first["backoff"], first["heldout"]
    assert isinstance(backoff, dict) and isinstance(heldout, dict)
    assert backoff["rejections"] == 1 and backoff["waited"] == 1 and heldout["cursor"] == 2
    assert (tmp_path / "first" / "model.pt").exists() and not list((tmp_path / "first").glob("trial-*"))
    child = main_run(monkeypatch, tmp_path / "first" / "model.pt", data, tmp_path / "child", 4)
    trials, carried = child["trials"], child["carried"]
    assert isinstance(trials, list) and [t["step"] for t in trials] == [2]
    assert trials[0]["heldout_range"] == [2, 4]
    assert isinstance(carried, dict) and str(carried["plateau"]).startswith("continued")
    orphan = tmp_path / "orphan"
    shutil.copytree(tmp_path / "first", orphan)
    metrics = json.loads((orphan / "metrics.json").read_text())
    metrics["backoff"]["plateau"] = []
    (orphan / "metrics.json").write_text(json.dumps(metrics))
    alone = main_run(monkeypatch, orphan / "model.pt", data, tmp_path / "alone", 4)
    backoff = alone["backoff"]
    assert alone["trials"] == [] and isinstance(backoff, dict) and backoff["patience"] == 2


def saved_routed_model(tmp_path: Path) -> tuple[ContinualLLM, Path, torch.Tensor]:
    model, data = tiny(), tokens(6, 1)
    probe = data[:2, :16]
    grow_checked(model, probe)
    live = trainer(model)
    for batch in data.split(2):
        live.step(batch)
    path = tmp_path / "model.pt"
    torch.save(dict(config=vars(model.config), model_state_dict=model.state_dict()), path)
    return model, path, probe


def check(model: ContinualLLM, path: Path, probe: torch.Tensor) -> Record:
    saved = torch.load(path, map_location="cpu", weights_only=True, mmap=True)
    restored = bind(ModelConfig(**saved["config"]), saved["model_state_dict"])
    result: Record = reload_report(model, restored, saved["config"], saved["model_state_dict"], probe)
    return result


def test_reload_check_passes_for_a_routed_model(tmp_path: Path) -> None:
    model, path, probe = saved_routed_model(tmp_path)
    result = check(model, path, probe)
    assert result["reload_match"] is True and result["reload_mismatched"] == []
    assert result["reload_restored_mismatched"] == [] and result["reload_tied"] is True
    assert result["reload_config_match"] is True and result["reload_tensors"] == len(model.state_dict())


def test_reload_check_fails_when_one_saved_value_moves_one_ulp(tmp_path: Path) -> None:
    model, path, probe = saved_routed_model(tmp_path)
    saved = torch.load(path, map_location="cpu", weights_only=True)
    key = "layers.0.feed_forward.experts.1.w2.weight"
    altered = saved["model_state_dict"][key].clone()
    flat = altered.view(-1)
    flat[0] = torch.nextafter(flat[0], torch.tensor(math.inf))
    saved["model_state_dict"][key] = altered
    torch.save(saved, path)
    result = check(model, path, probe)
    assert result["reload_match"] is False and result["reload_mismatched"] == [key]
    error, bound = result["reload_max_logit_error"], result["reload_logit_bound"]
    assert isinstance(error, float) and isinstance(bound, float) and error <= bound


def test_reload_check_fails_on_the_saved_config_alone(tmp_path: Path) -> None:
    model, path, probe = saved_routed_model(tmp_path)
    saved = torch.load(path, map_location="cpu", weights_only=True)
    restored = bind(ModelConfig(**saved["config"]), saved["model_state_dict"])
    altered = dict(saved["config"], max_seq_len=64)
    result = reload_report(model, restored, altered, saved["model_state_dict"], probe)
    assert result["reload_config_match"] is False and result["reload_restored_config_match"] is True
    assert result["reload_mismatched"] == [] and result["reload_restored_mismatched"] == []
    error, bound = result["reload_max_logit_error"], result["reload_logit_bound"]
    assert isinstance(error, float) and isinstance(bound, float) and error <= bound
    assert result["reload_match"] is False


def test_reload_check_fails_on_the_restored_config_alone(tmp_path: Path) -> None:
    model, path, probe = saved_routed_model(tmp_path)
    saved = torch.load(path, map_location="cpu", weights_only=True)
    restored = bind(ModelConfig(**dict(saved["config"], max_seq_len=64)), saved["model_state_dict"])
    result = reload_report(model, restored, saved["config"], saved["model_state_dict"], probe)
    assert result["reload_config_match"] is True and result["reload_restored_config_match"] is False
    assert result["reload_restored_mismatched"] == []
    error, bound = result["reload_max_logit_error"], result["reload_logit_bound"]
    assert isinstance(error, float) and isinstance(bound, float) and error <= bound
    assert result["reload_match"] is False


def test_reload_check_catches_a_loader_that_swaps_two_close_experts(tmp_path: Path) -> None:
    model, probe = tiny(), tokens(2, 1)[:, :16]
    grow_checked(model, probe)
    grow_checked(model, probe)
    grow_checked(model, probe)
    module = model.layers[0].feed_forward
    assert isinstance(module, RoutedSwiGLU) and len(module.experts) == 3
    with torch.no_grad():
        module.experts[2].w2.weight.mul_(1 + 1e-6)
    state = {k: v.clone() for k, v in model.state_dict().items()}
    swapped = dict(state)
    for name in ("w1", "w2", "w3"):
        first, second = f"layers.0.feed_forward.experts.1.{name}.weight", f"layers.0.feed_forward.experts.2.{name}.weight"
        swapped[first], swapped[second] = state[second], state[first]
    restored = bind(ModelConfig(**vars(model.config)), swapped)
    result = reload_report(model, restored, vars(model.config), state, probe)
    error, bound = result["reload_max_logit_error"], result["reload_logit_bound"]
    assert isinstance(error, float) and isinstance(bound, float) and error <= bound
    assert result["reload_mismatched"] == [] and result["reload_restored_mismatched"]
    assert result["reload_match"] is False


def test_reload_check_requires_the_restored_embeddings_to_stay_tied(tmp_path: Path) -> None:
    model, path, probe = saved_routed_model(tmp_path)
    saved = torch.load(path, map_location="cpu", weights_only=True)
    restored = bind(ModelConfig(**saved["config"]), saved["model_state_dict"])
    restored.lm_head.weight = torch.nn.Parameter(restored.token_embedding.weight.detach().clone())
    result = reload_report(model, restored, saved["config"], saved["model_state_dict"], probe)
    assert result["reload_tied"] is False and result["reload_match"] is False


def test_tensor_mismatches_include_missing_and_extra_keys() -> None:
    a = dict(x=torch.zeros(2), y=torch.ones(2))
    assert mismatches(a, dict(a)) == []
    assert mismatches(a, dict(x=torch.zeros(2))) == ["y"]
    assert mismatches(dict(x=torch.zeros(2)), a) == ["y"]
    assert mismatches(a, dict(x=torch.zeros(2), y=torch.ones(2, dtype=torch.float64))) == ["y"]
    assert mismatches(a, dict(x=-torch.zeros(2), y=torch.ones(2))) == ["x"]
