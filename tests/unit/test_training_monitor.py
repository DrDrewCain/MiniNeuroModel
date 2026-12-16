import http.client
import json
import os
import re
import threading
from collections.abc import Iterator
from http.server import ThreadingHTTPServer
from pathlib import Path

import pytest

from scripts import training_monitor
from scripts.training_monitor import build_history, handler, read_log

STEPS = 2048
INTERVAL = 512
ROWS = 8
PARENT = {"loss": 3.6145, "accuracy": 0.355, "perplexity": 37.13}
PARENT_WIDE = {"loss": 3.7146, "accuracy": 0.3502}
NOW = 2_000_000_000.0


def initial() -> dict[str, object]:
    return {"steps": STEPS, "skipped_steps": 0, "rows": ROWS, "lr": 0.00025, "warmup": 64,
            "interval": INTERVAL, "schedule": "linear warmup, then cosine from the peak to 10% of it",
            "optimizer": "AdamW 0.9/0.95 with bias correction and gradient norm clipping at 1",
            "validation_before": PARENT, "validation_wide_before": PARENT_WIDE}


def step_line(step: int, mean_loss: float, tokens_per_second: float) -> str:
    return " ".join(str(part) for part in ("Step", step, "loss", round(mean_loss, 4), "tokens/s",
                                           round(tokens_per_second)))


def interval_record(step: int, validation_loss: float, accuracy: float = 0.34) -> dict[str, object]:
    return {"step": step, "lr": 0.0002, "tokens_seen": step * ROWS * 256, "seconds": step * 0.5,
            "tokens_per_second": 2100.5, "wall_tokens_per_second": 2090.25,
            "training_loss": validation_loss - 0.1, "mean_training_loss": validation_loss - 0.05,
            "validation": {"loss": validation_loss, "accuracy": accuracy, "perplexity": 40.0},
            "validation_wide": {"loss": validation_loss + 0.1, "accuracy": accuracy - 0.01, "by_source": {}}}


def validation_line(record: dict[str, object], selected: int) -> str:
    return " ".join(["Validation", json.dumps(record, allow_nan=False), "selected", str(selected)])


def write_log(path: Path, records: list[dict[str, object]], tail: str = "") -> None:
    lines = ["Full checkpoint max logit difference 2.9e-05", "Validation before {'loss': 3.6145}",
             step_line(1, 3.69, 2048), step_line(16, 3.6, 2100)]
    for record in records:
        step = int(str(record["step"]))
        lines.append(step_line(step, 3.5, 2100))
        lines.append(validation_line(record, 0))
    path.write_text("\n".join(lines) + "\n" + tail)


STATUS_KEYS = ("state", "scheduled_lr", "steps", "best", "last", "history", "best_step", "selected_targets",
               "processed_targets", "model_sha256")


def write_status(run_dir: Path, records: list[dict[str, object]], state: str, reason: str | None = None) -> None:
    content: dict[str, object] = {**initial(), "state": state, **records[-1], "scheduled_lr": records[-1]["lr"],
                                  "steps": STEPS, "best": None, "last": None, "history": records,
                                  "best_step": 0, "selected_targets": 0,
                                  "processed_targets": records[-1]["tokens_seen"], "model_sha256": None}
    if reason:
        content["reason"] = reason
    (run_dir / "status.json").write_text(json.dumps(content, indent=2, allow_nan=False) + "\n")


@pytest.fixture
def run(tmp_path: Path) -> tuple[Path, Path]:
    run_dir = tmp_path / "general-next-token-08"
    run_dir.mkdir()
    (run_dir / "run.json").write_text(json.dumps(initial()))
    return run_dir, tmp_path / "general-next-token-08.log"


def test_history_rebuilds_from_log_and_status(run: tuple[Path, Path]) -> None:
    run_dir, log = run
    records = [interval_record(512, 3.667), interval_record(1024, 3.640, 0.345)]
    write_log(log, records)
    write_status(run_dir, records, "running")
    history = build_history(run_dir, log, parameters=190_698_368, now=NOW)
    progress = history["progress"]
    assert isinstance(progress, dict)
    assert history["state"] == "running"
    assert progress["step"] == 1024
    assert progress["total_steps"] == STEPS
    assert progress["tokens_seen"] == 1024 * ROWS * 256
    assert progress["total_tokens"] == STEPS * ROWS * 256
    assert progress["tokens_per_second"] == 2100.5
    assert progress["remaining_seconds"] == pytest.approx((STEPS - 1024) * 0.5)
    intervals = history["intervals"]
    assert isinstance(intervals, list)
    assert [row["step"] for row in intervals] == [512, 1024]
    assert intervals[1]["validation_loss"] == 3.640
    assert intervals[1]["validation_accuracy"] == 0.345
    assert intervals[1]["wide_loss"] == pytest.approx(3.740)
    assert history["baseline"] == {"validation_loss": 3.6145, "validation_accuracy": 0.355,
                                   "wide_loss": 3.7146, "wide_accuracy": 0.3502}
    trace = history["trace"]
    assert isinstance(trace, list)
    assert [point["step"] for point in trace] == [1, 16, 512, 1024]
    run_info = history["run"]
    assert isinstance(run_info, dict)
    assert run_info["parameters"] == 190_698_368
    assert run_info["optimizer"] == initial()["optimizer"]
    json.dumps(history, allow_nan=False)


def test_history_comes_from_log_alone_when_status_is_missing(run: tuple[Path, Path]) -> None:
    run_dir, log = run
    write_log(log, [interval_record(512, 3.667)])
    history = build_history(run_dir, log, now=NOW)
    intervals = history["intervals"]
    assert isinstance(intervals, list)
    assert [row["step"] for row in intervals] == [512]
    assert history["state"] == "running"
    assert history["best_step"] is None


def test_partial_last_lines_are_ignored(run: tuple[Path, Path]) -> None:
    run_dir, log = run
    records = [interval_record(512, 3.667)]
    partial_validation = validation_line(interval_record(1024, 3.6), 0)[:60]
    write_log(log, records, tail=step_line(576, 3.5, 2100) + "\n" + partial_validation)
    trace, parsed, _ = read_log(log)
    assert [point["step"] for point in trace] == [1, 16, 512, 576]
    assert [record["step"] for record in parsed] == [512]
    write_log(log, records, tail="Step 640 loss 3.5")
    trace, parsed, _ = read_log(log)
    assert trace[-1]["step"] == 512
    history = build_history(run_dir, log, now=NOW)
    progress = history["progress"]
    assert isinstance(progress, dict)
    assert progress["step"] == 512


def test_nothing_exists_yet_gives_dashes_not_numbers(tmp_path: Path) -> None:
    history = build_history(tmp_path / "missing", tmp_path / "missing.log", now=NOW)
    progress = history["progress"]
    assert isinstance(progress, dict)
    assert history["state"] == "waiting"
    assert history["intervals"] == [] and history["trace"] == [] and history["schedule"] == []
    assert history["best"] is None and history["best_step"] is None
    assert history["current_lr"] is None and history["log_age_seconds"] is None
    for key in ("step", "total_steps", "tokens_seen", "tokens_per_second", "elapsed_seconds",
                "remaining_seconds", "percent"):
        assert progress[key] is None
    assert set(training_monitor.as_mapping(history["baseline"]).values()) == {None}
    json.dumps(history, allow_nan=False)


def test_corrupt_files_are_tolerated(run: tuple[Path, Path]) -> None:
    run_dir, log = run
    (run_dir / "status.json").write_text("{not json")
    log.write_bytes(b"Step 1 loss 3.7 tokens/s 2048\n\xff\xfe garbage\nStep 2 loss nan tokens/s 5\n")
    history = build_history(run_dir, log, now=NOW)
    trace = history["trace"]
    assert isinstance(trace, list)
    assert [point["step"] for point in trace] == [1]


def test_interrupted_run_freezes_clock_and_reports_reason(run: tuple[Path, Path]) -> None:
    run_dir, log = run
    records = [interval_record(512, 3.667)]
    write_log(log, records, tail="Interrupted after step 700; no step beat the parent\n")
    write_status(run_dir, records, "interrupted", "Interrupted after step 700")
    os.utime(run_dir / "run.json", (NOW - 1000, NOW - 1000))
    os.utime(run_dir / "status.json", (NOW - 400, NOW - 400))
    history = build_history(run_dir, log, now=NOW)
    progress = history["progress"]
    assert isinstance(progress, dict)
    assert history["state"] == "interrupted"
    assert history["reason"] == "Interrupted after step 700"
    assert progress["elapsed_seconds"] == pytest.approx(600)
    assert progress["remaining_seconds"] is None
    assert history["notes"] == ["Interrupted after step 700; no step beat the parent"]


def test_run_with_no_improvement_has_no_best(run: tuple[Path, Path]) -> None:
    run_dir, log = run
    records = [interval_record(512, 3.667), interval_record(1024, 3.640), interval_record(1536, 3.621)]
    write_log(log, records)
    write_status(run_dir, records, "running")
    history = build_history(run_dir, log, now=NOW)
    intervals = history["intervals"]
    assert isinstance(intervals, list)
    assert history["best"] is None and history["best_step"] is None
    assert not any(row["saved"] for row in intervals)


def test_best_step_is_the_first_to_beat_the_parent_then_the_lowest(run: tuple[Path, Path]) -> None:
    run_dir, log = run
    records = [interval_record(512, 3.667), interval_record(1024, 3.600), interval_record(1536, 3.610),
               interval_record(2048, 3.580)]
    write_log(log, records)
    write_status(run_dir, records, "completed")
    history = build_history(run_dir, log, now=NOW)
    intervals = history["intervals"]
    best = history["best"]
    assert isinstance(intervals, list) and isinstance(best, dict)
    assert [row["saved"] for row in intervals] == [False, True, False, True]
    assert history["best_step"] == 2048
    assert best["validation_loss"] == 3.580
    assert history["state"] == "completed"


def test_format_matches_what_train_stream_prints() -> None:
    source = Path(training_monitor.__file__).with_name("train_stream.py").read_text()
    train_source = source
    for key in STATUS_KEYS:
        assert f'"{key}"' in train_source
    assert 'json.dumps(content, indent=2, allow_nan=False)' in train_source
    assert 'print("Step", step, "loss", round(progress.total_loss / step, 4), "tokens/s",' in source
    assert 'print("Validation", json.dumps(record, allow_nan=False), "selected"' in source
    assert re.fullmatch(r"Step \d+ loss \S+ tokens/s \d+", step_line(64, 3.5712, 2188.4))


@pytest.fixture
def server(run: tuple[Path, Path]) -> Iterator[ThreadingHTTPServer]:
    run_dir, log = run
    write_log(log, [interval_record(512, 3.667)])
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), handler(run_dir, log))
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    yield httpd
    httpd.shutdown()
    httpd.server_close()
    thread.join()


def fetch(httpd: ThreadingHTTPServer, path: str, host: str | None = None,
          headers: dict[str, str] | None = None) -> tuple[int, bytes]:
    connection = http.client.HTTPConnection("127.0.0.1", httpd.server_port, timeout=5)
    connection.putrequest("GET", path, skip_host=True)
    connection.putheader("Host", host if host is not None else f"127.0.0.1:{httpd.server_port}")
    for name, value in (headers or {}).items():
        connection.putheader(name, value)
    connection.endheaders()
    response = connection.getresponse()
    body = response.read()
    connection.close()
    return response.status, body


def test_server_listens_on_loopback_only(server: ThreadingHTTPServer) -> None:
    assert server.server_address[0] == "127.0.0.1"


def test_server_serves_page_and_history_to_loopback_host(server: ThreadingHTTPServer) -> None:
    status, page = fetch(server, "/")
    assert status == 200 and b"<canvas" in page
    status, body = fetch(server, "/history.json")
    assert status == 200
    assert json.loads(body)["intervals"][0]["step"] == 512


@pytest.mark.parametrize("host", ["localhost:{port}", "evil.example", "192.168.1.5:{port}", "127.0.0.1:1",
                                  "127.0.0.1", ""])
def test_server_refuses_other_hosts(server: ThreadingHTTPServer, host: str) -> None:
    status, _ = fetch(server, "/history.json", host=host.format(port=server.server_port))
    assert status == 403
    status, _ = fetch(server, "/", host=host.format(port=server.server_port))
    assert status == 403


def test_server_refuses_foreign_origin_and_cross_site_requests(server: ThreadingHTTPServer) -> None:
    status, _ = fetch(server, "/history.json", headers={"Origin": "http://evil.example"})
    assert status == 403
    status, _ = fetch(server, "/history.json", headers={"Sec-Fetch-Site": "cross-site"})
    assert status == 403


@pytest.mark.parametrize("path", ["/missing", "/history.json?x=1", "/../../etc/passwd", "/%2e%2e/etc/passwd",
                                  "/training_monitor.py", "/history.json/", "/index.html"])
def test_server_refuses_unknown_paths(server: ThreadingHTTPServer, path: str) -> None:
    status, body = fetch(server, path)
    assert status == 404
    assert b"root:" not in body


def test_page_makes_no_network_requests_beyond_the_monitor_and_no_webgl() -> None:
    page = Path(training_monitor.PAGE).read_text()
    assert re.findall(r"fetch\(([^,)]+)", page) == ['"/history.json"']
    for forbidden in ("webgl", "XMLHttpRequest", "WebSocket", "EventSource", "sendBeacon", "<img", "<script src",
                      "<link rel=\"stylesheet\"", "@import", "url(http", "https://"):
        assert forbidden.lower() not in page.lower()
    assert "next-token accuracy" in page.lower()
    assert "held-out" in page.lower()
