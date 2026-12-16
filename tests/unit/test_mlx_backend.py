import json
from collections.abc import Iterator
from pathlib import Path
from types import SimpleNamespace

import pytest
import torch

from src.model.llm import ContinualLLM, ModelConfig

mx = pytest.importorskip("mlx.core")
from scripts.mlx_backend import forward, from_torch, objective, save_weights, trainer
from scripts.correct_loops import CLEAN, EXTRA, prepare
from scripts.refine_local import rate
from scripts import train_stream
from scripts.train_stream import Interrupted, LowDisk, Plan, Stop, evaluate, regroup, schedule, train


def tiny_config() -> ModelConfig:
    return ModelConfig(vocab_size=64, num_layers=2, num_query_heads=4, num_kv_heads=2, d_ff=128, d_model=64,
                       max_seq_len=256, dropout=0, attention_dropout=0)


def counting_rows(count: int, seed: int) -> torch.Tensor:
    starts = torch.randint(0, 64, (count, 1), generator=torch.Generator().manual_seed(seed))
    return ((starts + torch.arange(257)) % 64).int()


def tiny_run(tmp_path: Path, steps: int) -> tuple[ModelConfig, dict[str, torch.Tensor], Plan, dict[str, object]]:
    torch.manual_seed(5)
    config = tiny_config()
    validation = {"counting": counting_rows(8, 1)}
    weights = from_torch(ContinualLLM(config).state_dict(), config)
    plan = Plan(lr=0.003, interval=4, steps=steps, warmup=1, checkpoint_bytes=1 << 20)
    initial: dict[str, object] = {"validation_before": evaluate(weights, config, validation)}
    return config, validation, plan, initial


def batches_until(stream: torch.Tensor, failure: int) -> Iterator[torch.Tensor]:
    for step, batch in enumerate(stream, 1):
        if step == failure:
            raise RuntimeError("process killed")
        yield batch


def test_schedule_keeps_the_default_warmup_and_accepts_an_explicit_one():
    for total in (96, 3072):
        for step in (1, 2, total // 32, total // 32 + 1, total // 2, total):
            assert schedule(step, total, 0.001, max(1, total // 32)) == pytest.approx(rate(step, total, 0.001))
    assert schedule(16, 256, 0.0004, 32) == pytest.approx(0.0002)
    assert schedule(32, 256, 0.0004, 32) == pytest.approx(0.0004)
    assert schedule(256, 256, 0.0004, 32) == pytest.approx(0.00004)


def test_regroup_joins_consecutive_stored_steps_into_larger_batches():
    stream = torch.arange(5 * 8 * 257, dtype=torch.int32).reshape(5, 8, 257)
    grouped = regroup(stream, 16)
    assert grouped.shape == (2, 16, 257)
    torch.testing.assert_close(grouped[1, 8:], stream[3])
    assert regroup(stream, 8) is stream
    with pytest.raises(ValueError):
        regroup(stream, 12)


def test_killed_run_leaves_a_loadable_best_checkpoint_matching_its_status(tmp_path: Path):
    config, validation, plan, initial = tiny_run(tmp_path, 12)
    weights = from_torch(ContinualLLM(config).state_dict(), config)
    stream = counting_rows(96, 2).reshape(12, 8, 257)
    with pytest.raises(RuntimeError, match="killed"):
        train(weights, config, batches_until(stream, 11), validation, {}, plan, tmp_path, initial)
    status = json.loads((tmp_path / "status.json").read_text())
    assert status["state"] == "running"
    assert status["step"] == 8
    assert status["best"]["step"] in (4, 8)
    assert not list(tmp_path.glob("*.partial"))
    saved = torch.load(tmp_path / "model.pt", weights_only=True)
    assert saved["training"]["step"] == status["best"]["step"]
    model = ContinualLLM(ModelConfig(**saved["config"]))
    model.load_state_dict(saved["model_state_dict"], strict=True)
    reloaded = evaluate(from_torch(model.state_dict(), config), config, validation)
    assert reloaded["loss"] == pytest.approx(status["best"]["validation"]["loss"], rel=1e-6)
    assert reloaded["accuracy"] == status["best"]["validation"]["accuracy"]
    assert saved["training"]["validation"] == status["best"]["validation"]
    before = initial["validation_before"]
    assert isinstance(before, dict) and reloaded["loss"] < before["loss"]
    for key in ("tokens_seen", "tokens_per_second", "training_loss", "validation"):
        assert key in status
    assert status["tokens_seen"] == 8 * 8 * 256
    assert status["lr"] == plan.lr
    assert status["scheduled_lr"] == pytest.approx(schedule(8, plan.steps, plan.lr, plan.warmup))
    assert status["history"][-1]["lr"] == status["scheduled_lr"]


def test_interrupt_before_any_improvement_names_the_parent_and_leaves_no_weights(tmp_path: Path):
    config, validation, plan, initial = tiny_run(tmp_path, 8)
    weights = from_torch(ContinualLLM(config).state_dict(), config)
    stop = Stop()
    stop.requested = True
    with pytest.raises(Interrupted, match="no step beat the parent") as raised:
        train(weights, config, iter(counting_rows(64, 4).reshape(8, 8, 257)), validation, {}, plan, tmp_path,
              initial, stop)
    assert "model.pt" not in str(raised.value)
    assert not list(tmp_path.glob("*.pt"))
    status = json.loads((tmp_path / "status.json").read_text())
    assert status["state"] == "interrupted"
    assert status["best"] is None and status["processed_targets"] == 8 * 256


def test_low_disk_guard_stops_before_writing_a_checkpoint(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    config, validation, plan, initial = tiny_run(tmp_path, 8)
    weights = from_torch(ContinualLLM(config).state_dict(), config)
    stream = counting_rows(64, 3).reshape(8, 8, 257)
    monkeypatch.setattr(train_stream.shutil, "disk_usage", lambda path: SimpleNamespace(free=3 << 30))
    with pytest.raises(LowDisk, match="GB free"):
        train(weights, config, iter(stream), validation, {}, plan, tmp_path, initial)
    assert not (tmp_path / "model.pt").exists()
    assert not list(tmp_path.glob("*.partial"))
    status = json.loads((tmp_path / "status.json").read_text())
    assert status["state"] == "stopped"
    assert "GB free" in status["reason"]


def test_loop_negatives_keep_the_real_prefix_and_exclude_real_repeats():
    rows = torch.arange(1, 258, dtype=torch.int32).expand(4, -1).clone()
    rows[0, CLEAN] = 0
    rows[1].fill_(7)
    corrected = prepare(rows, 42)
    torch.testing.assert_close(corrected[:, :CLEAN + 1], rows[:, :CLEAN + 1])
    assert not corrected[:2, -EXTRA:].any()
    for row in corrected[2:]:
        assert any(torch.equal(row[-EXTRA:], row[CLEAN + 1 - i:CLEAN + 1].repeat(EXTRA)[:EXTRA])
                   for i in range(2, 21))
    torch.testing.assert_close(prepare(corrected, 42)[:, -EXTRA:], torch.zeros_like(rows[:, -EXTRA:]))
    with pytest.raises(ValueError):
        prepare(rows[:, :128], 1)


def test_mlx_matches_torch_and_round_trips_a_tied_model(tmp_path):
    torch.manual_seed(221)
    config = ModelConfig(vocab_size=88, num_layers=2, num_query_heads=4, num_kv_heads=2,
                         d_ff=256, d_model=128, max_seq_len=32, dropout=0, attention_dropout=0)
    model = ContinualLLM(config).eval()
    rows = torch.randint(0, 88, (2, 25))
    ids = mx.array(rows.int().numpy())
    params = from_torch(model.state_dict(), config)
    actual = forward(params, ids[:, :-1], config)
    expected = model(rows[:, :-1])[0]
    torch.testing.assert_close(torch.tensor(actual.tolist()), expected, atol=2e-5, rtol=2e-5)
    loss = torch.nn.functional.cross_entropy(expected.transpose(1, 2), rows[:, 1:])
    loss.backward()
    computed, gradients = mx.value_and_grad(lambda w: objective(w, ids, config, mixed=False))(params)
    assert computed.item() == pytest.approx(loss.item(), abs=2e-5)
    for key, param in model.named_parameters():
        torch.testing.assert_close(torch.tensor(gradients[key].tolist()), param.grad, atol=2e-5, rtol=2e-4)
    train, optimizer = trainer(params, config)
    weights, _, _ = train(params, ids, mx.array(0.0001))
    weights, _, _ = train(weights, ids, mx.array(0.0001))
    mx.eval(weights, optimizer.state)
    assert optimizer.step.item() == 2
    assert objective(weights, ids, config, mixed=False).item() < loss.item()
    path = tmp_path / "export.pt"
    save_weights(weights, config, path)
    model.load_state_dict(torch.load(path, weights_only=True)["model_state_dict"], strict=True)
    assert model.lm_head.weight is model.token_embedding.weight
    torch.testing.assert_close(torch.tensor(forward(weights, ids, config).tolist()), model(rows)[0],
                               atol=2e-5, rtol=2e-5)
