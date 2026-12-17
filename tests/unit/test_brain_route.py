import json
import os
import socket
import sys
import threading
from collections.abc import Callable, Iterator
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from pathlib import Path

import pytest

from scripts.world_lab import BRAIN_LIMIT, THREE, Lab, Library, brain_table, handler

OPENED: list[str] = []
RECORDING = threading.Event()
SECRET = b"secret beside the package"
SHARD = b"\x01\x02shard"


def audit(event: str, args: tuple[object, ...]) -> None:
    if event == "open" and RECORDING.is_set() and isinstance(args[0], (str, bytes, os.PathLike)):
        OPENED.append(os.fsdecode(args[0]))


sys.addaudithook(audit)

Package = tuple[int, Path, Path]


@pytest.fixture
def package(tmp_path: Path) -> Iterator[Package]:
    folder = tmp_path / "minimac-web"
    folder.mkdir()
    (folder / "layer-0.bin").write_bytes(SHARD)
    (folder / "dot.wasm").write_bytes(b"\0asm")
    (folder / "bpe.json").write_bytes(b"{}")
    (folder / "big.bin").write_bytes(b"\0" * (BRAIN_LIMIT + 1))
    (folder / "linked.bin").symlink_to(folder / "layer-0.bin")
    (folder / "unlisted.bin").write_bytes(SECRET)
    secret = tmp_path / "secret.bin"
    secret.write_bytes(SECRET)
    files = {name: "0" * 64 for name in ("layer-0.bin", "dot.wasm", "bpe.json", "big.bin", "linked.bin", "missing.bin",
                                          "../secret.bin", "/etc/passwd", "a/b.bin", "x.py", "Up.bin")}
    (folder / "manifest.json").write_text(json.dumps({"files": files}))
    scripts = tmp_path / "scripts"
    scripts.mkdir()
    (scripts / "minimac_worker.js").write_bytes(b"self.postMessage(1);\n")
    (scripts / "machine_model.js").write_bytes(b"export const a = 1;\n")
    state = Lab(THREE.read_bytes(), Library(tmp_path / "models"), reports=tmp_path / "reports", frames=tmp_path,
                cities=tmp_path / "cities")
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler(state, scripts=scripts, brain=folder,
                                                           checks=tmp_path / "absent.js"))
    threading.Thread(target=server.serve_forever, kwargs={"poll_interval": .01}, daemon=True).start()
    try:
        yield server.server_port, folder, secret
    finally:
        server.shutdown()
        server.server_close()


def fetch(port: int, path: str) -> tuple[int, dict[str, str], bytes]:
    connection = HTTPConnection("127.0.0.1", port, timeout=20)
    try:
        connection.request("GET", path, headers={"Host": f"127.0.0.1:{port}"})
        response = connection.getresponse()
        return response.status, {k.lower(): v for k, v in response.getheaders()}, response.read()
    finally:
        connection.close()


def raw(port: int, target: bytes) -> tuple[int, bytes]:
    with socket.create_connection(("127.0.0.1", port), timeout=20) as connection:
        connection.sendall(b"GET " + target + b" HTTP/1.1\r\nHost: 127.0.0.1:" + str(port).encode()
                           + b"\r\nConnection: close\r\n\r\n")
        received = b""
        while chunk := connection.recv(65536):
            received += chunk
    return int(received.split(b" ", 2)[1]), received


def opened_during(send: Callable[[], tuple[int, bytes]]) -> tuple[int, bytes, list[Path]]:
    OPENED.clear()
    RECORDING.set()
    try:
        status, body = send()
    finally:
        RECORDING.clear()
    return status, body, [Path(path).resolve() for path in OPENED]


def test_the_table_holds_only_well_named_manifest_files_and_is_built_once_at_start(tmp_path: Path) -> None:
    folder = tmp_path / "pkg"
    folder.mkdir()
    (folder / "manifest.json").write_text(json.dumps({"files": {"layer-0.bin": "", "../x.bin": "", "a/b.bin": "",
                                                                 "x.py": "", 7: ""}}))
    assert sorted(brain_table(folder)) == ["layer-0.bin", "manifest.json"]
    assert brain_table(tmp_path / "absent") == {}
    (folder / "manifest.json").write_text("not json")
    assert brain_table(folder) == {}


def test_listed_files_are_served_with_their_type(package: Package) -> None:
    port, folder, _ = package
    status, headers, body = fetch(port, "/brain/layer-0.bin")
    assert (status, body, headers["content-type"]) == (200, SHARD, "application/octet-stream")
    assert fetch(port, "/brain/dot.wasm")[1]["content-type"] == "application/wasm"
    assert fetch(port, "/brain/manifest.json")[1]["content-type"] == "application/json"


BRAIN_REFUSED = ["/brain/unlisted.bin", "/brain/missing.bin", "/brain/big.bin", "/brain/linked.bin", "/brain/x.py",
                 "/brain/Up.bin", "/brain/../secret.bin", "/brain/..%2fsecret.bin", "/brain/%2e%2e%2fsecret.bin",
                 "/brain/%2e%2e/secret.bin", "/brain/.%2e/secret.bin", "/brain/..%5csecret.bin", "/brain/a/b.bin",
                 "/brain/a%2fb.bin", "/brain//etc/passwd", "/brain/%2fetc%2fpasswd", "/brain/layer-0.bin%00",
                 "/brain/%00", "/brain/layer-0.bin?x=1", "/brain/LAYER-0.BIN", "/brain/" + "a" * 10000 + ".bin",
                 "/brain/", "/brain"]


@pytest.mark.parametrize("path", BRAIN_REFUSED, ids=lambda path: path[:40])
def test_names_outside_the_table_are_refused_and_open_nothing(package: Package, path: str) -> None:
    port, folder, _ = package
    status, body, opened = opened_during(lambda: fetch(port, path)[::2])
    assert status in (400, 404) and SECRET not in body and SHARD not in body
    assert all(p.parent == folder.resolve() and p.name in ("big.bin", "linked.bin", "layer-0.bin", "missing.bin") for p in opened), opened


@pytest.mark.parametrize("target", [b"/brain/..\\secret.bin", b"/brain/layer-0\x00.bin", b"/brain/layer-0.bin\x00",
                                    b"/brain/../../secret.bin", b"/brain/layer-0.bin/../unlisted.bin"],
                         ids=lambda target: repr(target)[:40])
def test_raw_traversals_are_refused_and_open_nothing(package: Package, target: bytes) -> None:
    port, _, _ = package
    status, body, opened = opened_during(lambda: raw(port, target))
    assert status in (400, 404) and SECRET not in body and SHARD not in body and opened == []


def test_absolute_paths_are_refused(package: Package) -> None:
    port, _, secret = package
    for path in ("/brain/" + str(secret), "/brain" + str(secret), str(secret)):
        status, body, opened = opened_during(lambda: fetch(port, path)[::2])
        assert status in (400, 404) and SECRET not in body and opened == []


def test_only_the_model_worker_may_compile_webassembly(package: Package) -> None:
    port, _, _ = package
    worker = fetch(port, "/minimac_worker.js")[1]["content-security-policy"]
    assert "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval';" in worker
    for path in ("/", "/machine_model.js", "/brain/layer-0.bin", "/brain/dot.wasm"):
        status, headers, _ = fetch(port, path)
        assert status == 200 and "wasm-unsafe-eval" not in headers["content-security-policy"], path
        assert headers["content-security-policy"] == worker.replace(" 'wasm-unsafe-eval'", ""), path


def test_the_page_draws_its_own_tab_icon_and_the_policy_lets_in_only_inline_images(package: Package) -> None:
    port, _, _ = package
    assert fetch(port, "/fleet.svg")[0] == 404
    page = (Path(__file__).resolve().parents[2] / "scripts" / "world_lab.html").read_text()
    head = page[:page.index("</head>")]
    assert head.count('rel="icon"') == 1
    assert '<link rel="icon" href="data:image/svg+xml,' in head
    icon = head[head.index('rel="icon"'):].split(">", 1)[0]
    assert "http" not in icon.replace("http://www.w3.org/2000/svg", "")
    policy = fetch(port, "/")[1]["content-security-policy"]
    assert "; img-src data:;" in policy and "img-src data: " not in policy


def test_a_manifest_nested_too_deeply_leaves_the_table_empty_instead_of_stopping_start_up(tmp_path: Path) -> None:
    (tmp_path / "manifest.json").write_text("[" * 200_000)
    assert brain_table(tmp_path) == {}


def test_a_listed_name_that_is_not_a_regular_file_is_refused_at_once(package: Package) -> None:
    port, folder, _ = package
    (folder / "layer-0.bin").unlink()
    os.mkfifo(folder / "layer-0.bin")
    (folder / "dot.wasm").unlink()
    (folder / "dot.wasm").mkdir()
    for name in ("layer-0.bin", "dot.wasm"):
        connection = HTTPConnection("127.0.0.1", port, timeout=3)
        try:
            connection.request("GET", "/brain/" + name, headers={"Host": f"127.0.0.1:{port}"})
            assert connection.getresponse().status == 404
        finally:
            connection.close()


def test_a_served_file_is_opened_once(package: Package) -> None:
    port, folder, _ = package
    status, _, opened = opened_during(lambda: fetch(port, "/brain/layer-0.bin")[::2])
    assert status == 200
    assert opened.count((folder / "layer-0.bin").resolve()) == 1


def test_a_served_file_states_its_exact_length(package: Package) -> None:
    port, folder, _ = package
    status, headers, body = fetch(port, "/brain/layer-0.bin")
    assert (status, headers["content-length"], body) == (200, str(len(SHARD)), (folder / "layer-0.bin").read_bytes())
