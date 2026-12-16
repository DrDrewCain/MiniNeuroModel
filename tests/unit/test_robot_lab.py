import json
import threading
from collections.abc import Iterator
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer

import pytest

from scripts.robot_lab import RECENT_STEPS, Room, handler
from src.continual.robot_world import World
from src.continual.sensor_stream import SONAR, SensorModel


def turn(room: Room, text: str) -> None:
    room.apply(dict(kind="instruction", text=text, version=room.world.version))
    while room.world.queue:
        room.world.tick()


@pytest.fixture
def lab() -> Iterator[tuple[Room, int]]:
    room = Room(World(SensorModel(SONAR)))
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler(room, b""))
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield room, server.server_port
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


def get(port: int, path: str, headers: dict[str, str] | None = None) -> tuple[int, bytes]:
    connection = HTTPConnection("127.0.0.1", port, timeout=10)
    try:
        connection.request("GET", path, headers=headers or {})
        response = connection.getresponse()
        return response.status, response.read()
    finally:
        connection.close()


def test_recent_steps_return_only_poses_after_the_requested_step(lab: tuple[Room, int]) -> None:
    room, port = lab
    turn(room, "left, right")
    room.apply(dict(kind="teach", value=False, version=room.world.version))
    view, audit = room.read("/state.json"), room.read("/audit.json")
    status, body = get(port, "/steps.json?after=3")
    assert status == 200
    found = json.loads(body)["steps"]
    driven = [event for event in room.world.log if event["kind"] == "step"]
    assert [entry["step"] for entry in found] == [4, 5, 6, 7, 8]
    assert all(set(entry) == {"step", "before", "after"} for entry in found)
    assert [(entry["before"], entry["after"]) for entry in found] == [
        (list(event["before"]), list(event["after"])) for event in driven[3:]]
    assert json.loads(get(port, "/steps.json?after=8")[1]) == {"steps": []}
    assert room.read("/state.json") == view and room.read("/audit.json") == audit


def test_recent_steps_are_capped_to_the_newest(lab: tuple[Room, int]) -> None:
    room, port = lab
    turn(room, "left 9")
    turn(room, "right 9")
    status, body = get(port, "/steps.json?after=0")
    found = [entry["step"] for entry in json.loads(body)["steps"]]
    assert status == 200 and room.world.steps == 72
    assert found == list(range(73 - RECENT_STEPS, 73))


@pytest.mark.parametrize("query", ["", "?after=", "?after=-1", "?after=x", "?after=1&after=2", "?after=1&x=2",
                                   "?after=1234567890", "?before=1"])
def test_recent_steps_reject_malformed_queries(lab: tuple[Room, int], query: str) -> None:
    assert get(lab[1], "/steps.json" + query)[0] == 400


def test_a_link_from_another_site_opens_only_the_bare_page(lab: tuple[Room, int]) -> None:
    link = {"Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document"}
    assert get(lab[1], "/", link)[0] == 200
    for path in ("/?x=1", "/?", "/state.json", "/steps.json?after=0", "/three.js"):
        assert get(lab[1], path, link)[0] == 403, path


@pytest.mark.parametrize("headers", [{"Host": "localhost"}, {"Origin": "http://evil.example"},
                                     {"Sec-Fetch-Site": "cross-site"}])
def test_recent_steps_stay_loopback_only(lab: tuple[Room, int], headers: dict[str, str]) -> None:
    room, port = lab
    turn(room, "left")
    assert get(port, "/steps.json?after=0", headers)[0] == 403
