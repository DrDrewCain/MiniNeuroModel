import argparse
import sys
from pathlib import Path

import pytest
import torch

import scripts.train_sparse as train_sparse

SHORT = "Every validation source needs the requested plateau rows"


class Tokenizer:
    @staticmethod
    def load(path: str) -> "Tokenizer":
        return Tokenizer()


def unused_model(path: Path, tokenizer: Tokenizer) -> object:
    return object()


@pytest.fixture
def short_validation(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    parent = tmp_path / "parent" / "model.pt"
    parent.parent.mkdir()
    parent.write_bytes(b"")
    data = tmp_path / "batches.pt"
    torch.save(dict(stream=torch.zeros(4, 2, 9, dtype=torch.int32),
                    validation=dict(prose=torch.zeros(1, 9, dtype=torch.int32))), data)
    monkeypatch.setattr(train_sparse, "BPETokenizer", Tokenizer)
    monkeypatch.setattr(train_sparse, "load_base", unused_model)
    monkeypatch.setattr(torch, "set_num_threads", lambda threads: None)
    monkeypatch.setattr(sys, "argv", ["train_sparse", "--parent", str(parent), "--tokenizer", str(tmp_path / "tok"),
                                      "--data", str(data), "--output", str(tmp_path / "out")])
    return tmp_path / "out"


def test_a_short_validation_split_is_a_usage_error(short_validation: Path, capsys: pytest.CaptureFixture[str]) -> None:
    with torch.random.fork_rng(), pytest.raises(SystemExit) as stopped:
        train_sparse.main()
    assert stopped.value.code == 2 and SHORT in capsys.readouterr().err
    assert not short_validation.exists()


def test_main_stops_at_a_refused_split_even_when_the_parser_error_returns(
        short_validation: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    refusals: list[str] = []

    def record(parser: argparse.ArgumentParser, message: str) -> None:
        refusals.append(message)

    monkeypatch.setattr(argparse.ArgumentParser, "error", record)
    with torch.random.fork_rng():
        train_sparse.main()
    assert refusals == [SHORT] and not short_validation.exists()
