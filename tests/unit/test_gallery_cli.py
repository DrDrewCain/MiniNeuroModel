import argparse
import sys
from pathlib import Path

import pytest

from scripts import model_gallery

WRONG = "Expected the local Three.js 0.169.0 module"


@pytest.fixture
def wrong_three(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> list[int]:
    three = tmp_path / "three.js"
    three.write_bytes(b"export const notThree = 1;\n")
    served: list[int] = []

    def serve(table: model_gallery.Table, port: int) -> None:
        served.append(port)

    monkeypatch.setattr(model_gallery, "serve", serve)
    monkeypatch.setattr(sys, "argv", ["model_gallery", "--three", str(three), "--port", "7499"])
    return served


def test_a_wrong_three_module_is_a_usage_error(wrong_three: list[int], capsys: pytest.CaptureFixture[str]) -> None:
    with pytest.raises(SystemExit) as stopped:
        model_gallery.main()
    assert stopped.value.code == 2 and WRONG in capsys.readouterr().err and wrong_three == []


def test_the_gallery_never_serves_without_a_table_even_when_the_parser_error_returns(
        wrong_three: list[int], monkeypatch: pytest.MonkeyPatch) -> None:
    refusals: list[str] = []

    def record(parser: argparse.ArgumentParser, message: str) -> None:
        refusals.append(message)

    monkeypatch.setattr(argparse.ArgumentParser, "error", record)
    model_gallery.main()
    assert refusals == [WRONG] and wrong_three == []
