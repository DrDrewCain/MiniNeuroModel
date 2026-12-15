import threading
from collections.abc import Iterator
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from pathlib import Path

import pytest

from scripts.world_lab import THREE, Lab, Library, handler

PAGE = b"<!doctype html><title>lab</title>\n"


@pytest.fixture
def port(tmp_path: Path) -> Iterator[int]:
    page = tmp_path / "world_lab.html"
    page.write_bytes(PAGE)
    state = Lab(THREE.read_bytes(), Library(tmp_path / "models"), reports=tmp_path / "reports", frames=tmp_path)
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler(state, page=page, checks=tmp_path / "absent.js",
                                                           scripts=tmp_path))
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield server.server_port
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


def page_status(port: int, query: str) -> tuple[int, bytes]:
    connection = HTTPConnection("127.0.0.1", port, timeout=20)
    try:
        connection.request("GET", "/?" + query, headers={"Host": f"127.0.0.1:{port}"})
        response = connection.getresponse()
        return response.status, response.read()
    finally:
        connection.close()


@pytest.mark.parametrize("query", [
    "place=Chicago",
    "place=New%20York",
    "place=New+York",
    "place=Alice%20Springs",
    "place=Martha's%20Vineyard",
    "place=Stratford-upon-Avon",
    "place=S%C3%A3o%20Paulo",
    "place=" + "a" * 194,
    "place=%3Cimg%20src%3Dx%20onerror%3Dalert(1)%3E",
    "place=Washington%20(state)",
    "place=Yahoo!",
    "place=a*b~c",
])
def test_place_names_people_type_open_the_page(port: int, query: str) -> None:
    assert page_status(port, query) == (200, PAGE)


@pytest.mark.parametrize("query", [
    "place=<script>",
    "place=a>b",
    'place="Chicago"',
    "place=back\\slash",
    "place=`tick`",
    "place=a;b",
    "place=" + "a" * 195,
])
def test_markup_quotes_and_overlong_queries_are_still_refused(port: int, query: str) -> None:
    assert page_status(port, query)[0] == 404
