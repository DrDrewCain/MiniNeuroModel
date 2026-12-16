"""A loopback-only 3D teaching room. The model, sensors and collision checks run locally."""
from __future__ import annotations

import argparse
import json
import re
import threading
from collections.abc import Callable
from hashlib import sha256
from http.server import ThreadingHTTPServer
from pathlib import Path
from time import monotonic
from urllib.parse import urlsplit

from scripts.live_sensors import LocalHandler
from scripts.robot_data import ROOT
from scripts.sensor_audit import restore
from scripts.verify_world import check_world
from src.continual.robot_world import TICK, World
from src.continual.robot_vision import FRAME_BYTES, detect
from src.continual.robot_scenarios import SCENARIOS
from src.continual.sensor_stream import SensorModel

PAGE = Path(__file__).with_name("robot_lab.html")
THREE_HASH = "f7cee3c7533449a1505cc12cb5128b89e3d4fd3d7ea62b05f9f5464a217472ee"
RECENT_STEPS = 64
MODELS = Path(__file__).resolve().parents[1] / "assets" / "models"
MODULES = {route: Path(__file__).with_name(route[1:]) for route in ("/room_models.js", "/model_select.js",
                                                                    "/model_loader.js")}
MODEL_NAME = re.compile(r"[a-z][a-z0-9_]{0,47}")
DIGEST = re.compile(r"[0-9a-f]{64}")
LIBRARY = ("minimac-model-library", 3)
SECURITY = (("X-Content-Type-Options", "nosniff"), ("Cross-Origin-Resource-Policy", "same-origin"),
            ("Content-Security-Policy", "default-src 'none'; script-src 'self' 'unsafe-inline'; "
             "style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'"))


def digest_of(value: object) -> str | None:
    return value if isinstance(value, str) and DIGEST.fullmatch(value) else None


def model_files(manifest: object) -> tuple[str, dict[str, tuple[str, str]]]:
    if (not isinstance(manifest, dict) or (manifest.get("format"), manifest.get("version")) != LIBRARY
            or not isinstance(manifest.get("models"), list)):
        raise ValueError("Unsupported model library")
    library = digest_of(manifest.get("library_sha256"))
    if library is None:
        raise ValueError("Model library has no hash")
    files: dict[str, tuple[str, str]] = {}
    for entry in manifest["models"]:
        if not isinstance(entry, dict):
            continue
        name, far = entry.get("name"), entry.get("far")
        if not isinstance(name, str) or not MODEL_NAME.fullmatch(name) or not isinstance(far, dict):
            continue
        room_hash, far_hash = digest_of(entry.get("sha256")), digest_of(far.get("sha256"))
        if entry.get("file") == f"{name}.json" and room_hash:
            files[f"/models/{name}.json"] = (f"{name}.json", room_hash)
        if far.get("file") == f"far/{name}.json" and far_hash:
            files[f"/models/far/{name}.json"] = (f"far/{name}.json", far_hash)
    return library, files


class Library:
    def __init__(self, directory: Path = MODELS):
        self.directory = directory
        self.lock = threading.Lock()
        self.stamp: tuple[int, int] | None = None
        self.raw = b""
        self.tag = ""
        self.files: dict[str, tuple[str, str]] = {}

    def current(self) -> tuple[bytes, str, dict[str, tuple[str, str]]]:
        path = self.directory / "manifest.json"
        info = path.stat()
        stamp = (info.st_mtime_ns, info.st_size)
        with self.lock:
            if stamp != self.stamp:
                raw = path.read_bytes()
                library, files = model_files(json.loads(raw))
                self.raw, self.files, self.stamp = raw, files, stamp
                self.tag = f'"{library}-{sha256(raw).hexdigest()[:16]}"'
            return self.raw, self.tag, self.files

    def find(self, route: str) -> tuple[str, Callable[[], bytes]] | None:
        raw, tag, files = self.current()
        if route == "/models/manifest.json":
            return tag, lambda: raw
        found = files.get(route)
        if found is None:
            return None
        file, digest = found
        return f'"{digest}"', lambda: self.verified(file, digest)

    def verified(self, file: str, digest: str) -> bytes:
        data = (self.directory / file).read_bytes()
        if sha256(data).hexdigest() != digest:
            raise ValueError(f"{file} does not match its manifest hash")
        return data


def load_model(path: Path) -> SensorModel:
    data = json.loads(path.read_bytes())
    if "active" in data:
        return restore(data).active
    return SensorModel.restore(data)


class Room:
    def __init__(self, world: World):
        self.world = world
        self.lock = threading.Condition()
        self.deadline = 0.

    def drive(self) -> None:
        while True:
            with self.lock:
                self.lock.wait_for(lambda: bool(self.world.queue))
                delay = self.deadline - monotonic()
                if delay > 0:
                    self.lock.wait(delay)
                    continue
                self.world.tick()
                self.deadline = monotonic() + TICK

    def apply(self, data: dict) -> dict:
        with self.lock:
            self.world.command(data)
            self.deadline = monotonic() + TICK
            self.lock.notify_all()
            return self.world.view()

    def read(self, path: str) -> dict:
        with self.lock:
            if path == "/audit.json":
                return self.world.audit()
            if path == "/weights.json":
                return self.world.model.state()
            return self.world.view()

    def steps(self, after: int) -> dict:
        with self.lock:
            found = [dict(step=event["step"], before=event["before"], after=event["after"]) for event in self.world.log
                     if event.get("kind") == "step" and type(event.get("step")) is int and "after" in event
                     and event["step"] > after]
            return dict(steps=found[-RECENT_STEPS:])


def handler(room: Room, three: bytes, library: Library | None = None) -> type[LocalHandler]:
    models = library or Library()

    class Handler(LocalHandler):
        def model(self) -> None:
            try:
                found = models.find(self.path)
                if found is None:
                    self.send_error(404)
                    return
                tag, read = found
                if tag in (value.strip() for value in self.headers.get("If-None-Match", "").split(",")):
                    self.validated(304, tag, b"")
                    return
                self.validated(200, tag, read())
            except (OSError, ValueError):
                self.send_error(503)

        def validated(self, status: int, tag: str, data: bytes) -> None:
            self.send_response(status)
            if status == 200:
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
            self.send_header("ETag", tag)
            self.send_header("Cache-Control", "no-cache")
            for name, value in SECURITY:
                self.send_header(name, value)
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
            elif self.path == "/three.js":
                self.send(three, "text/javascript")
            elif self.path in MODULES:
                try:
                    self.send(MODULES[self.path].read_bytes(), "text/javascript")
                except OSError:
                    self.send_error(404)
            elif self.path.startswith("/models/"):
                self.model()
            elif self.path in ("/state.json", "/weights.json", "/audit.json"):
                data = json.dumps(room.read(self.path), separators=(",", ":"), allow_nan=False).encode()
                name = "" if self.path == "/state.json" else "world-" + self.path[1:]
                self.send(data, "application/json", name)
            elif urlsplit(self.path).path == "/steps.json":
                query = re.fullmatch(r"after=([0-9]{1,9})", urlsplit(self.path).query)
                if not query:
                    self.send_error(400)
                    return
                data = json.dumps(room.steps(int(query[1])), separators=(",", ":"), allow_nan=False).encode()
                self.send(data, "application/json")
            else:
                self.send_error(404)

        def do_POST(self) -> None:
            if self.path == "/vision":
                if (not self.allowed() or self.headers.get("X-MiniMac") != "1"
                        or self.headers.get("Content-Type") != "application/octet-stream"
                        or self.headers.get("Content-Length") != str(FRAME_BYTES)
                        or "Transfer-Encoding" in self.headers):
                    self.send_error(400)
                    return
                raw = self.rfile.read(FRAME_BYTES)
                if len(raw) != FRAME_BYTES:
                    self.send_error(400)
                    return
                self.send(json.dumps(detect(raw)).encode(), "application/json")
                return
            if (not self.allowed() or self.path != "/command" or self.headers.get("X-MiniMac") != "1"
                    or self.headers.get("Content-Type") != "application/json"):
                self.send_error(403)
                return
            try:
                size = int(self.headers.get("Content-Length", "0"))
                if not 0 < size <= 1536 or self.headers.get("Transfer-Encoding"):
                    raise ValueError("Invalid message size")
                data = json.loads(self.rfile.read(size))
                result = room.apply(data)
            except (ValueError, RecursionError, TypeError) as error:
                result = {"error": str(error)}
            self.send(json.dumps(result, allow_nan=False).encode(), "application/json")

    return Handler


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkpoint", type=Path, default=ROOT / "sonar-weights.json")
    parser.add_argument("--port", type=int, default=7450)
    parser.add_argument("--resume-run", type=Path, help="Verify and restore a saved simulator session")
    parser.add_argument("--drop", choices=SCENARIOS, help="Start inside a new challenge")
    parser.add_argument("--seed", type=int, default=0)
    parser.add_argument("--three", type=Path, default=ROOT / "three.module.min.js")
    parser.add_argument("--models", type=Path, default=MODELS, help="Model library directory with manifest.json")
    args = parser.parse_args()
    three = args.three.read_bytes()
    if sha256(three).hexdigest() != THREE_HASH:
        parser.error("Expected the local Three.js 0.169.0 module")
    base = load_model(args.checkpoint)
    world = check_world(json.loads(args.resume_run.read_bytes()), base) if args.resume_run else World(base)
    if world.queue:
        world.command({"kind": "stop"})
    if args.drop:
        world.command(dict(kind="drop", scenario=args.drop, seed=args.seed, version=world.version))
    room = Room(world)
    with ThreadingHTTPServer(("127.0.0.1", args.port), handler(room, three, Library(args.models))) as server:
        threading.Thread(target=room.drive, daemon=True).start()
        print(f"Robot world at http://127.0.0.1:{server.server_port}/", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
