"""Loopback-only, read-only live monitor for a train_stream.py run."""
from __future__ import annotations

import argparse
import json
import math
import re
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

PAGE = Path(__file__).with_name("training_monitor.html")
TARGETS_PER_ROW = 256
PARAMETERS = 190_698_368
SCHEDULE_POINTS = 240
TERMINAL_STATES = ("completed", "interrupted", "stopped")
STEP_LINE = re.compile(r"^Step (\d+) loss (\S+) tokens/s (\d+)$")
VALIDATION_PREFIX = "Validation {"
SELECTED_MARK = " selected "


def as_mapping(value: object) -> dict[str, object]:
    if not isinstance(value, dict):
        return {}
    return {str(key): item for key, item in value.items()}


def as_list(value: object) -> list[object]:
    return list(value) if isinstance(value, list) else []


def number(value: object) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value) if math.isfinite(value) else None


def field(mapping: dict[str, object], *path: str) -> float | None:
    current: object = mapping
    for key in path:
        current = as_mapping(current).get(key)
    return number(current)


def read_json(path: Path) -> dict[str, object]:
    try:
        return as_mapping(json.loads(path.read_text()))
    except (OSError, ValueError, RecursionError):
        return {}


def modified(path: Path) -> float | None:
    try:
        return path.stat().st_mtime
    except OSError:
        return None


def scheduled_rate(step: int, total: int, peak: float, warmup: int) -> float:
    if step <= warmup:
        return peak * step / max(1, warmup)
    progress = (step - warmup) / max(1, total - warmup)
    return peak * (0.55 + 0.45 * math.cos(math.pi * progress))


def schedule_curve(total: int, peak: float, warmup: int) -> list[list[float]]:
    stride = max(1, total // SCHEDULE_POINTS)
    steps = sorted({0, warmup, total, *range(0, total, stride)})
    return [[step, scheduled_rate(step, total, peak, warmup)] for step in steps if 0 <= step <= total]


def read_log(path: Path) -> tuple[list[dict[str, object]], list[dict[str, object]], list[str]]:
    try:
        text = path.read_bytes().decode("utf-8", errors="replace")
    except OSError:
        return [], [], []
    complete = text[: text.rfind("\n") + 1]
    trace: list[dict[str, object]] = []
    records: list[dict[str, object]] = []
    notes: list[str] = []
    for line in complete.splitlines():
        step_line = STEP_LINE.match(line)
        if step_line:
            loss = number(_float(step_line.group(2)))
            if loss is not None:
                trace.append({"step": int(step_line.group(1)), "mean_loss": loss,
                              "tokens_per_second": int(step_line.group(3))})
        elif line.startswith(VALIDATION_PREFIX):
            payload = line[len("Validation "):].rpartition(SELECTED_MARK)[0] or line[len("Validation "):]
            record = _record(payload)
            if record:
                records.append(record)
        elif line.strip() and not line.startswith(("Validation before", "Full checkpoint")):
            notes.append(line.strip())
    return trace, records, notes[-3:]


def _float(text: str) -> object:
    try:
        return float(text)
    except ValueError:
        return None


def _record(payload: str) -> dict[str, object]:
    try:
        record = as_mapping(json.loads(payload))
    except (ValueError, RecursionError):
        return {}
    return record if number(record.get("step")) is not None else {}


def interval_row(record: dict[str, object]) -> dict[str, object]:
    return {"step": int(field(record, "step") or 0), "tokens_seen": field(record, "tokens_seen"),
            "seconds": field(record, "seconds"), "lr": field(record, "lr"),
            "tokens_per_second": field(record, "tokens_per_second"),
            "wall_tokens_per_second": field(record, "wall_tokens_per_second"),
            "training_loss": field(record, "training_loss"),
            "mean_training_loss": field(record, "mean_training_loss"),
            "validation_loss": field(record, "validation", "loss"),
            "validation_accuracy": field(record, "validation", "accuracy"),
            "wide_loss": field(record, "validation_wide", "loss"),
            "wide_accuracy": field(record, "validation_wide", "accuracy")}


def merge_records(logged: list[dict[str, object]], status: dict[str, object]) -> list[dict[str, object]]:
    by_step: dict[int, dict[str, object]] = {}
    for record in [*logged, *(as_mapping(item) for item in as_list(status.get("history")))]:
        step = field(record, "step")
        if step is not None:
            by_step[int(step)] = record
    return [by_step[step] for step in sorted(by_step)]


def mark_saved(rows: list[dict[str, object]], parent_loss: float | None) -> int | None:
    best = parent_loss if parent_loss is not None else math.inf
    best_step: int | None = None
    for row in rows:
        loss = row["validation_loss"]
        row["saved"] = isinstance(loss, float) and loss < best
        if row["saved"] and isinstance(loss, float):
            best, best_step = loss, int(str(row["step"]))
    return best_step


def baseline(run: dict[str, object]) -> dict[str, object]:
    return {"validation_loss": field(run, "validation_before", "loss"),
            "validation_accuracy": field(run, "validation_before", "accuracy"),
            "wide_loss": field(run, "validation_wide_before", "loss"),
            "wide_accuracy": field(run, "validation_wide_before", "accuracy")}


def run_state(run: dict[str, object], status: dict[str, object]) -> str:
    state = status.get("state")
    if isinstance(state, str) and state:
        return state
    return "running" if run else "waiting"


def build_progress(plan: dict[str, object], rows: list[dict[str, object]], trace: list[dict[str, object]],
                   state: str, started: float | None, ended: float | None, now: float) -> dict[str, object]:
    total = int(plan["steps"]) if isinstance(plan["steps"], int) else None
    latest_trace = int(str(trace[-1]["step"])) if trace else 0
    latest_row = int(str(rows[-1]["step"])) if rows else 0
    step = max(latest_trace, latest_row) if (trace or rows) else None
    last = rows[-1] if rows else None
    rate = trace[-1]["tokens_per_second"] if trace else None
    if last and last["tokens_per_second"] is not None and (not trace or latest_row >= latest_trace):
        rate = last["tokens_per_second"]
    row_count = plan["rows"]
    per_step = row_count * TARGETS_PER_ROW if isinstance(row_count, int) else None
    tokens = step * per_step if step is not None and per_step else None
    finish = ended if state in TERMINAL_STATES and ended else now
    elapsed = finish - started if started else None
    remaining = None
    if state == "running" and total and step and last and last["seconds"] and last["step"]:
        remaining = max(0.0, (total - step) * float(str(last["seconds"])) / float(str(last["step"])))
    elif state == "running" and total and step and per_step and isinstance(rate, (int, float)) and rate:
        remaining = (total - step) * per_step / rate
    return {"step": step, "total_steps": total, "tokens_seen": tokens,
            "total_tokens": total * per_step if total and per_step else None,
            "percent": 100 * step / total if step is not None and total else None,
            "tokens_per_second": rate,
            "wall_tokens_per_second": last["wall_tokens_per_second"] if last else None,
            "elapsed_seconds": elapsed, "remaining_seconds": remaining}


def build_history(run_dir: Path, log_path: Path, parameters: int = PARAMETERS, now: float | None = None
                  ) -> dict[str, object]:
    clock = time.time() if now is None else now
    run = read_json(run_dir / "run.json")
    status = read_json(run_dir / "status.json")
    trace, logged, notes = read_log(log_path)
    rows = [interval_row(record) for record in merge_records(logged, status)]
    reference = baseline(run)
    best_step = mark_saved(rows, number(reference["validation_loss"]))
    best = next((row for row in rows if row["step"] == best_step), None)
    total, peak, warmup = field(run, "steps"), field(run, "lr"), field(run, "warmup")
    plan: dict[str, object] = {"steps": int(total) if total else None, "rows": int(field(run, "rows") or 0) or None,
                               "warmup": int(warmup) if warmup is not None else None, "peak_lr": peak,
                               "interval": int(field(run, "interval") or 0) or None}
    state = run_state(run, status)
    started = modified(run_dir / "run.json")
    ended = modified(run_dir / "status.json") if state in TERMINAL_STATES else None
    progress = build_progress(plan, rows, trace, state, started, ended, clock)
    curve = schedule_curve(int(total), peak, int(warmup)) if total and peak and warmup is not None else []
    step = progress["step"]
    current_rate = (scheduled_rate(int(str(step)), int(total), peak, int(warmup))
                    if step is not None and total and peak and warmup is not None else None)
    log_time = modified(log_path)
    return {"run": {"name": run_dir.name, "parameters": parameters, **plan,
                    "schedule": run.get("schedule") if isinstance(run.get("schedule"), str) else None,
                    "optimizer": run.get("optimizer") if isinstance(run.get("optimizer"), str) else None},
            "state": state, "reason": status.get("reason") if isinstance(status.get("reason"), str) else None,
            "notes": notes if state != "running" else [], "progress": progress, "baseline": reference,
            "best": best, "best_step": best_step, "intervals": rows, "trace": trace, "schedule": curve,
            "current_lr": current_rate, "log_age_seconds": clock - log_time if log_time else None,
            "server_time": clock}


class MonitorHandler(BaseHTTPRequestHandler):
    run_dir: Path
    log_path: Path
    parameters: int

    def log_message(self, format: str, *args: object) -> None:
        pass

    def allowed(self) -> bool:
        if not isinstance(self.server, ThreadingHTTPServer):
            return False
        host = f"127.0.0.1:{self.server.server_port}"
        return (self.headers.get("Host") == host
                and self.headers.get("Origin", "http://" + host) == "http://" + host
                and (self.path == "/" or self.headers.get("Sec-Fetch-Site", "none") in ("same-origin", "none")))

    def send(self, data: bytes, mime: str) -> None:
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; "
                         "style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'")
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_GET(self) -> None:
        if not self.allowed():
            self.send_error(403)
        elif self.path == "/":
            self.send(PAGE.read_bytes(), "text/html; charset=utf-8")
        elif self.path == "/history.json":
            payload = build_history(self.run_dir, self.log_path, self.parameters)
            self.send(json.dumps(payload, allow_nan=False, separators=(",", ":")).encode(), "application/json")
        else:
            self.send_error(404)


def handler(run_dir: Path, log_path: Path, parameters: int = PARAMETERS) -> type[BaseHTTPRequestHandler]:
    class Handler(MonitorHandler):
        pass

    Handler.run_dir = run_dir
    Handler.log_path = log_path
    Handler.parameters = parameters
    return Handler


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run", type=Path, required=True)
    parser.add_argument("--log", type=Path, required=True)
    parser.add_argument("--port", type=int, default=7462)
    parser.add_argument("--parameters", type=int, default=PARAMETERS)
    args = parser.parse_args()
    with ThreadingHTTPServer(("127.0.0.1", args.port), handler(args.run, args.log, args.parameters)) as server:
        print(f"MiniMac training monitor at http://127.0.0.1:{server.server_port}/", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
