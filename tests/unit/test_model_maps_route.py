import json
import threading
from collections.abc import Iterator
from hashlib import sha256
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from pathlib import Path

import pytest

from scripts.world_lab import THREE, Lab, Library, handler

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64


def write_library(root: Path) -> None:
    maps = root / "maps"
    maps.mkdir(parents=True)
    (maps / "probe_quad.room.colour.png").write_bytes(PNG)
    (maps / "probe_quad.far.orm.png").write_bytes(PNG + b"far")
    (maps / "probe_quad.room.normal.png").write_bytes(PNG + b"unlisted")
    (maps / "stale_model.room.colour.png").write_bytes(PNG)
    listed = {"room": {"colour": {"file": "maps/probe_quad.room.colour.png", "sha256": sha256(PNG).hexdigest()}},
              "far": {"orm": {"file": "maps/probe_quad.far.orm.png", "sha256": "0" * 64}}}
    entry = {"name": "probe_quad", "file": "probe_quad.json", "sha256": "0" * 64, "maps": listed}
    (root / "manifest.json").write_text(json.dumps({"models": [entry]}))


@pytest.fixture
def port(tmp_path: Path) -> Iterator[int]:
    write_library(tmp_path / "models")
    state = Lab(THREE.read_bytes(), Library(tmp_path / "models"), reports=tmp_path / "reports", frames=tmp_path)
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler(state))
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield server.server_port
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


def get(port: int, path: str) -> tuple[int, str, bytes]:
    connection = HTTPConnection("127.0.0.1", port, timeout=20)
    try:
        connection.request("GET", path, headers={"Host": f"127.0.0.1:{port}"})
        response = connection.getresponse()
        return response.status, response.getheader("Content-Type") or "", response.read()
    finally:
        connection.close()


def test_listed_map_is_served_as_png(port: int) -> None:
    status, kind, body = get(port, "/models/maps/probe_quad.room.colour.png")
    assert (status, kind, body) == (200, "image/png", PNG)


@pytest.mark.parametrize("path", [
    "/models/maps/probe_quad.room.normal.png",
    "/models/maps/probe_quad.far.orm.png",
    "/models/maps/stale_model.room.colour.png",
    "/models/maps/probe_quad.room.colour.png?v=1",
    "/models/maps/../manifest.json",
    "/models/maps/..%2Fmanifest.json",
    "/models/maps//etc/passwd",
    "/models/maps/%2Fetc%2Fpasswd",
    "/models/maps/probe_quad.room.colour.jpg",
    "/models/maps/probe_quad.room.colour.png.json",
    "/models/maps/probe_quad.room.albedo.png",
    "/models/maps/probe_quad.mid.colour.png",
    "/models/maps/Probe_quad.room.colour.png",
    "/models/maps/sub/probe_quad.room.colour.png",
])
def test_other_paths_are_refused(port: int, path: str) -> None:
    assert get(port, path)[0] in (400, 404)
