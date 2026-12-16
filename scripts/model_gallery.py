"""Loopback-only gallery for the MiniMac model library. Serves the pinned Three.js module and manifest models only."""
from __future__ import annotations

import argparse
import json
import re
import threading
from collections.abc import Callable
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from src.continual.robot_scenarios import generate

ROOT = Path(__file__).resolve().parents[1]
PAGE = Path(__file__).with_name("model_gallery.html")
MODELS = ROOT / "assets" / "models"
THREE = ROOT / "data" / "robots-10" / "three.module.min.js"
THREE_HASH = "f7cee3c7533449a1505cc12cb5128b89e3d4fd3d7ea62b05f9f5464a217472ee"
PORT = 7461
RESERVED = frozenset(range(7448, 7453)) | {7462}
NAME = re.compile(r"[a-z][a-z0-9_]{0,47}")
LAYOUT = re.compile(r"scenario=(maze|gates|cargo|aisles)&seed=([0-9]{1,10})")
JSON = "application/json"

Route = tuple[bytes, str] | tuple[Path, str, str]
Routes = dict[str, Route]
Table = Callable[[], Routes]
SCRIPTS = {"/model_select.js": Path(__file__).with_name("model_select.js"),
           "/model_loader.js": Path(__file__).with_name("model_loader.js")}


def tier(item: dict[str, object], field: str) -> tuple[str, str]:
    value = item.get(field)
    if not isinstance(value, dict):
        raise ValueError(f"Manifest entry has no {field} tier")
    file, digest = value.get("file"), value.get("sha256")
    if not isinstance(file, str) or not isinstance(digest, str):
        raise ValueError(f"Manifest entry has a malformed {field} tier")
    return file, digest


def verified(path: Path, digest: str) -> bytes:
    data = path.read_bytes()
    if sha256(data).hexdigest() != digest:
        raise ValueError(f"{path.name} does not match its manifest hash")
    return data


def model_routes(directory: Path = MODELS) -> Routes:
    raw = (directory / "manifest.json").read_bytes()
    manifest = json.loads(raw)
    if not isinstance(manifest, dict) or not isinstance(manifest.get("models"), list):
        raise ValueError("Manifest has no model list")
    routes: Routes = {"/models/manifest.json": (raw, JSON)}
    for item in manifest["models"]:
        if not isinstance(item, dict):
            raise ValueError("Manifest entry is not an object")
        name, file, digest = item.get("name"), item.get("file"), item.get("sha256")
        if not isinstance(name, str) or not NAME.fullmatch(name) or file != f"{name}.json" or not isinstance(digest, str):
            raise ValueError("Manifest entry has an unexpected name or file")
        far, far_digest = tier(item, "far")
        hero, hero_digest = tier(item, "hero")
        if far != f"far/{name}.json" or hero != f"hero/{name}.json.gz":
            raise ValueError("Manifest entry has unexpected tier files")
        routes[f"/models/{name}.json"] = (verified(directory / file, digest), JSON)
        routes[f"/models/{far}"] = (verified(directory / far, far_digest), JSON)
        routes[f"/models/{hero}"] = (directory / hero, hero_digest, JSON)
    return routes


def routes(three: bytes, directory: Path = MODELS, page: Path = PAGE) -> Routes:
    if sha256(three).hexdigest() != THREE_HASH:
        raise ValueError("Expected the local Three.js 0.169.0 module")
    found = model_routes(directory)
    found["/"] = (page.read_bytes(), "text/html; charset=utf-8")
    found["/three.js"] = (three, "text/javascript")
    for route, path in SCRIPTS.items():
        found[route] = (path.read_bytes(), "text/javascript")
    return found


def live(three: bytes, directory: Path = MODELS, page: Path = PAGE) -> Table:
    lock = threading.Lock()
    state: dict[str, Routes | tuple[int, ...]] = {}

    def current() -> Routes:
        stamp = ((directory / "manifest.json").stat().st_mtime_ns, page.stat().st_mtime_ns,
                 *(path.stat().st_mtime_ns for path in SCRIPTS.values()))
        with lock:
            table = state.get("table")
            if state.get("stamp") != stamp:
                try:
                    table = routes(three, directory, page)
                    state["stamp"] = stamp
                    state["table"] = table
                except (OSError, ValueError):
                    if not isinstance(table, dict):
                        raise
            if not isinstance(table, dict):
                raise ValueError("Model library is unavailable")
            return table

    current()
    return current


def layout(query: str) -> bytes | None:
    match = LAYOUT.fullmatch(query)
    if not match or int(match[2]) >= 2**31:
        return None
    scenario, seed = match[1], int(match[2])
    try:
        pose, goal, boxes = generate(scenario, seed)
    except ValueError:
        return None
    return json.dumps(dict(scenario=scenario, seed=seed, pose=pose, goal=goal, boxes=boxes),
                      separators=(",", ":"), allow_nan=False).encode()


def handler(table: Table) -> type[BaseHTTPRequestHandler]:
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: object) -> None:
            pass

        def allowed(self) -> bool:
            if not isinstance(self.server, ThreadingHTTPServer):
                return False
            host = f"127.0.0.1:{self.server.server_port}"
            return (self.headers.get("Host") == host
                    and self.headers.get("Origin", "http://" + host) == "http://" + host
                    and (self.path == "/" or self.headers.get("Sec-Fetch-Site", "none") in ("same-origin", "none")))

        def send(self, data: bytes, mime: str, encoding: str = "") -> None:
            self.send_response(200)
            self.send_header("Content-Type", mime)
            if encoding:
                self.send_header("Content-Encoding", encoding)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Cross-Origin-Resource-Policy", "same-origin")
            self.send_header("Content-Security-Policy", "default-src 'none'; script-src 'self' 'unsafe-inline'; "
                             "style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'")
            self.end_headers()
            try:
                self.wfile.write(data)
            except (BrokenPipeError, ConnectionResetError):
                pass

        def do_GET(self) -> None:
            if not self.allowed():
                self.send_error(403)
                return
            try:
                found = table().get(self.path)
            except (OSError, ValueError):
                self.send_error(503)
                return
            if found is not None and len(found) == 2:
                self.send(found[0], found[1])
                return
            if found is not None and len(found) == 3:
                try:
                    hero = verified(found[0], found[1])
                except (OSError, ValueError):
                    self.send_error(503)
                    return
                self.send(hero, found[2], "gzip")
                return
            parts = urlsplit(self.path)
            data = layout(parts.query) if parts.path == "/layout.json" else None
            if data is None:
                self.send_error(404 if parts.path != "/layout.json" else 400)
                return
            self.send(data, JSON)

    return Handler


def serve(table: Table, port: int = PORT) -> ThreadingHTTPServer:
    return ThreadingHTTPServer(("127.0.0.1", port), handler(table))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=PORT)
    parser.add_argument("--three", type=Path, default=THREE)
    args = parser.parse_args()
    if args.port in RESERVED or not 1024 <= args.port <= 65535:
        parser.error("Choose a free port outside 7448-7452 and 7462")
    try:
        table = live(args.three.read_bytes())
    except (OSError, ValueError) as error:
        parser.error(str(error))
        return
    with serve(table, args.port) as server:
        print(f"MiniMac model gallery at http://127.0.0.1:{server.server_port}/", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
