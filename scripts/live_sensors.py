"""Loopback-only, read-only-to-hardware robot observer with optional JSONL sensor input."""
from __future__ import annotations

import argparse
import json
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import BinaryIO
from urllib.parse import parse_qsl, urlsplit

from scripts.robot_data import ARCHIVES, ROOT, load, recording
from scripts.sensor_audit import Monitor, frame_from, restore, snapshot
from src.continual.sensor_stream import SONAR, Frame, SensorModel, Stream

MAX_LINE = 4096
PAGE = Path(__file__).with_name("live_sensors.html")
REPLAY_HZ = 9


class Session:
    def __init__(self, source: str, recordings: dict[str, tuple[SensorModel, list[Frame]]],
                 live: Stream | None = None, *, prefixes: dict[str, list[Frame]] | None = None):
        self.lock = threading.Condition()
        self.recordings = recordings
        self.live = live is not None
        self.paused = False
        self.ended = False
        self.session = 1
        self.prefixes = prefixes or {}
        self.prefix_report: dict | None = None
        self.speed = 1
        self.export: Path | None = None
        self.monitor = Monitor(live if live is not None else Stream(recordings[source][0]), not self.live)

    @property
    def warming(self) -> bool:
        return bool(self.prefixes) and self.prefix_report is None

    def frames(self) -> list[Frame]:
        source = self.monitor.stream.active.source
        return self.prefixes[source] if self.warming else self.recordings[source][1]

    def report(self) -> dict:
        result = self.monitor.audit()
        result["phase"] = "warmup" if self.warming else "evaluation" if not self.live else "live"
        if self.prefix_report is not None:
            result["warmup"] = self.prefix_report
        return result

    def advance(self) -> None:
        frames = self.frames()
        self.monitor.accept(frames[self.monitor.total])
        if self.monitor.total < len(frames):
            return
        if self.warming:
            self.prefix_report = self.report()
            self.monitor = Monitor(Stream(self.monitor.stream.active), True)
        else:
            self.ended = True

    def read(self, pipe: BinaryIO) -> None:
        while raw := pipe.readline(MAX_LINE + 1):
            if len(raw) > MAX_LINE:
                while raw and not raw.endswith(b"\n"):
                    raw = pipe.readline(MAX_LINE + 1)
                with self.lock:
                    self.monitor.rejected += 1
                continue
            try:
                frame = frame_from(json.loads(raw.decode("utf-8")))
                with self.lock:
                    self.monitor.accept(frame)
            except (ValueError, TypeError, RecursionError, OverflowError):
                with self.lock:
                    self.monitor.rejected += 1
        with self.lock:
            self.ended = True

    def replay(self) -> None:
        deadline = time.monotonic()
        while True:
            with self.lock:
                while self.paused or self.ended:
                    self.lock.wait()
                    deadline = time.monotonic()
                delay = deadline - time.monotonic()
                if delay > 0:
                    self.lock.wait(delay)
                    continue
                self.advance()
                deadline = max(deadline + 1 / (REPLAY_HZ * self.speed), time.monotonic())
                if self.ended and self.export:
                    path, data = self.export, self.report()
                    self.export = None
                else:
                    continue
            try:
                with path.open("x") as output:
                    json.dump(data, output, allow_nan=False, separators=(",", ":"))
                print(f"Saved {path}", flush=True)
            except OSError as exc:
                print(f"Export failed. Use Export JSON in the dashboard. {exc}", file=sys.stderr)

    def control(self, cmd: str) -> None:
        with self.lock:
            if cmd in ("learn", "freeze") and not self.warming:
                self.monitor.learning = cmd == "learn"
            elif not self.live and cmd in ("1x", "12x"):
                self.speed = int(cmd[:-1])
            elif not self.live and cmd in ("pause", "play") and not self.ended:
                self.paused = cmd == "pause"
            elif not self.live and cmd in self.recordings:
                self.monitor = Monitor(Stream(self.recordings[cmd][0]), True)
                self.prefix_report = None
                self.paused = self.ended = False
                self.session += 1
            else:
                raise ValueError("Unsupported command")
            self.lock.notify_all()

    def get(self, path: str) -> dict:
        with self.lock:
            if path == "/audit.json":
                return self.report()
            if path == "/weights.json":
                return snapshot(self.monitor.stream)
            view = self.monitor.view()
            return dict(view, paused=self.paused, ended=self.ended, session=self.session,
                        length=None if self.live else len(self.frames()), warming=self.warming,
                        speed=self.speed, hz=None if self.live else REPLAY_HZ * self.speed)


class LocalHandler(BaseHTTPRequestHandler):
    local_fonts = False
    linkable: frozenset[str] = frozenset()
    local_wasm = False
    def log_message(self, format: str, *args: object) -> None:
        pass

    def linked(self) -> bool:
        return (bool(self.linkable) and self.command == "GET" and self.path.startswith("/?")
                and self.headers.get("Sec-Fetch-Mode") == "navigate" and self.headers.get("Sec-Fetch-Dest") == "document"
                and {key for key, _ in parse_qsl(urlsplit(self.path).query, keep_blank_values=True)} <= self.linkable)

    def allowed(self) -> bool:
        if not isinstance(self.server, ThreadingHTTPServer):
            return False
        host = f"127.0.0.1:{self.server.server_port}"
        return (self.headers.get("Host") == host
                and self.headers.get("Origin", "http://" + host) == "http://" + host
                and (self.path == "/" or self.linked() or self.headers.get("Sec-Fetch-Site", "none") in ("same-origin", "none")))

    def send(self, data: bytes, mime: str, filename: str = "", *, encoding: str = "") -> None:
        self.send_response(200)
        self.send_header("Content-Type", mime)
        if encoding:
            self.send_header("Content-Encoding", encoding)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        policy = ("default-src 'none'; script-src 'self' 'unsafe-inline'; "
                  "style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'")
        if self.local_wasm:
            policy = policy.replace("script-src 'self'", "script-src 'self' 'wasm-unsafe-eval'")
        self.send_header("Content-Security-Policy", policy + ("; font-src 'self'" if self.local_fonts else ""))
        if filename:
            self.send_header("Content-Disposition", f'attachment; filename="minimac-{filename}"')
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError):
            pass


def handler(session: Session) -> type[BaseHTTPRequestHandler]:
    class Handler(LocalHandler):
        def do_GET(self) -> None:
            if not self.allowed():
                self.send_error(403)
            elif self.path == "/":
                self.send(PAGE.read_bytes(), "text/html; charset=utf-8")
            elif self.path in ("/state.json", "/audit.json", "/weights.json"):
                data = json.dumps(session.get(self.path), allow_nan=False, separators=(",", ":")).encode()
                self.send(data, "application/json", "" if self.path == "/state.json" else self.path[1:])
            else:
                self.send_error(404)

        def do_POST(self) -> None:
            if (not self.allowed() or self.path != "/control" or self.headers.get("X-MiniMac") != "1"
                    or self.headers.get("Content-Type") != "application/json"):
                self.send_error(403)
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if not 1 <= length <= 128 or "Transfer-Encoding" in self.headers:
                    raise ValueError("Invalid body length")
                cmd = json.loads(self.rfile.read(length))
                if not isinstance(cmd, str):
                    raise ValueError("Invalid command")
                session.control(cmd)
            except (ValueError, RecursionError):
                self.send_error(400)
                return
            self.send(b"{}", "application/json")

    return Handler


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", choices=ARCHIVES, default=SONAR)
    parser.add_argument("--data", type=Path, default=ROOT)
    parser.add_argument("--stdin", action="store_true", help="Consume JSON lines instead of playing recordings")
    parser.add_argument("--resume", type=Path, help="Use a live weights.json from a prior session")
    parser.add_argument("--port", type=int, default=7449)
    parser.add_argument("--paused", action="store_true", help="Wait for Resume before training")
    parser.add_argument("--speed", type=int, choices=(1, 12), default=1)
    parser.add_argument("--save", type=Path, help="Save the first complete replay as a new local audit")
    args = parser.parse_args()
    if args.resume and not args.stdin:
        parser.error("Resuming a stream requires --stdin")
    if args.stdin:
        if args.paused or args.speed != 1 or args.save:
            parser.error("Playback settings are only valid for recordings")
        stream = restore(json.loads(args.resume.read_bytes())) if args.resume else Stream(load(args.source, args.data)[0])
        if stream.active.source != args.source:
            parser.error("Checkpoint source mismatch")
        session = Session(args.source, {}, stream)
    else:
        if args.save and (args.save.exists() or not args.save.parent.is_dir()):
            parser.error("--save needs an unused file in an existing directory")
        sources = {key: recording(key, args.data) for key in ARCHIVES}
        session = Session(args.source, {key: (model, frames) for key, (model, _, frames) in sources.items()},
                          prefixes={key: prefix for key, (_, prefix, _) in sources.items()})
        session.paused = args.paused
        session.speed = args.speed
        session.export = args.save
    with ThreadingHTTPServer(("127.0.0.1", args.port), handler(session)) as server:
        print(f"MiniMac sensor monitor at http://127.0.0.1:{server.server_port}/", flush=True)
        worker = (threading.Thread(target=session.read, args=(sys.stdin.buffer,), daemon=True)
                  if args.stdin else threading.Thread(target=session.replay, daemon=True))
        worker.start()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
