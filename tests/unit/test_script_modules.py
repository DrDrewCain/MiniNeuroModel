import threading
from collections.abc import Iterator
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from pathlib import Path

import pytest

from scripts.world_lab import ENGINE, THREE, Lab, Library, handler

Served = tuple[int, Path]


def start(tmp_path: Path, scripts: Path, checks: Path) -> tuple[ThreadingHTTPServer, threading.Thread]:
    state = Lab(THREE.read_bytes(), Library(tmp_path / "models"), reports=tmp_path / "reports", frames=tmp_path)
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler(state, checks=checks, scripts=scripts))
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, thread


@pytest.fixture
def served(tmp_path: Path) -> Iterator[Served]:
    scripts = tmp_path / "scripts"
    scripts.mkdir()
    (scripts / "flight.js").write_bytes(b"export const flight = 1;\n")
    (scripts / "living_world.js").write_bytes(b"export const impostor = 1;\n")
    (scripts / "world_checks.js").write_bytes(b"export const impostor = 2;\n")
    server, thread = start(tmp_path, scripts, tmp_path / "absent_checks.js")
    try:
        yield server.server_port, scripts
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


def fetch(port: int, path: str, headers: dict[str, str] | None = None) -> tuple[int, dict[str, str], bytes]:
    connection = HTTPConnection("127.0.0.1", port, timeout=20)
    try:
        connection.request("GET", path, headers={"Host": f"127.0.0.1:{port}", **(headers or {})})
        response = connection.getresponse()
        return response.status, {k.lower(): v for k, v in response.getheaders()}, response.read()
    finally:
        connection.close()


def test_an_existing_module_still_loads(served: Served) -> None:
    port, scripts = served
    status, headers, body = fetch(port, "/flight.js")
    assert (status, body) == (200, (scripts / "flight.js").read_bytes())
    assert headers["content-type"] == "text/javascript"
    assert headers["x-content-type-options"] == "nosniff"


def test_a_module_dropped_in_later_loads_without_a_restart(served: Served) -> None:
    port, scripts = served
    assert fetch(port, "/city_view.js")[0] == 404
    (scripts / "city_view.js").write_bytes(b"export const city = 1;\n")
    assert fetch(port, "/city_view.js")[::2] == (200, b"export const city = 1;\n")
    (scripts / "city_view.js").write_bytes(b"export const city = 2;\n")
    assert fetch(port, "/city_view.js")[2] == b"export const city = 2;\n"


def test_module_headers_match_the_fixed_engine_route(served: Served) -> None:
    port, _ = served
    _, module_headers, _ = fetch(port, "/flight.js")
    _, engine_headers, _ = fetch(port, "/living_world.js")
    varying = {"content-length", "date"}
    assert {k: v for k, v in module_headers.items() if k not in varying} == {
        k: v for k, v in engine_headers.items() if k not in varying}


def test_fixed_modules_keep_their_own_sources(served: Served) -> None:
    port, _ = served
    assert fetch(port, "/living_world.js")[::2] == (200, ENGINE.read_bytes())
    assert fetch(port, "/world_checks.js")[0] == 404
    assert fetch(port, "/three.js")[::2] == (200, THREE.read_bytes())


@pytest.mark.parametrize("path", ["/..%2fsecret.js", "/a/b.js", "/.hidden.js", "/UPPER.js", "/outside.js",
                                  "/folder.js", "/flight.js?v=1", "/flight.mjs", "/flight.js.map", "/world_lab.py",
                                  "/%66light.js", "/flight%2ejs", "/_flight.js", "/9flight.js", "/flight-two.js"])
def test_paths_outside_the_rule_are_refused(served: Served, tmp_path: Path, path: str) -> None:
    port, scripts = served
    secret = tmp_path / "secret.js"
    secret.write_bytes(b"secret")
    (scripts / "outside.js").symlink_to(secret)
    (scripts / "folder.js").mkdir()
    (scripts / "a").mkdir()
    (scripts / "a" / "b.js").write_bytes(b"nested")
    (scripts / "flight-two.js").write_bytes(b"dashed")
    status, _, body = fetch(port, path)
    assert status in (400, 404) and b"secret" not in body and b"nested" not in body


def test_foreign_origins_are_refused_for_modules(served: Served) -> None:
    port, _ = served
    assert fetch(port, "/flight.js", {"Origin": "http://evil.example"})[0] == 403
    assert fetch(port, "/flight.js", {"Sec-Fetch-Site": "cross-site"})[0] == 403
    assert fetch(port, "/flight.js", {"Host": "evil.example"})[0] == 403


def test_the_real_scripts_folder_is_the_default(tmp_path: Path) -> None:
    state = Lab(THREE.read_bytes(), Library(tmp_path / "models"), reports=tmp_path / "reports", frames=tmp_path)
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler(state))
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        for name in ("flight.js", "places.js", "model_loader.js"):
            assert fetch(server.server_port, "/" + name)[::2] == (200, ENGINE.with_name(name).read_bytes())
    finally:
        server.shutdown()
        server.server_close()
        thread.join()
