import json
import os
import shutil
import socket
import subprocess
import sys
import threading
from collections.abc import Iterator
from datetime import date
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from pathlib import Path

import pytest

from scripts import thought_store, world_lab
from scripts.thought_store import (BATCH, RECORD_LIMIT, REQUEST_LIMIT, Record, StoreFull, ThoughtStore, line_of,
                                   parse_batch, read_thoughts, thought_problem)
from scripts.world_lab import THREE, Lab, Library, handler, serve

VISIT = "0123456789abcdef0123456789abcdef"
MODEL = "06ca99e4da0c4bda9308257d19ddfb2f299240a8f3373df3948575e06e5f5357"
TODAY = date(2026, 12, 16)
STEP: dict[str, object] = {"option": "D3", "kind": "drone", "answer": "expected",
                           "expected": {"seconds": 141.2, "energy": 3.25},
                           "lately": {"seconds": 18.4, "energy": 0.41, "count": 40},
                           "quote": {"seconds": 150, "energy": 3.9}, "score": 203.4, "wh": 21.06, "late": False, "ruled": None}
UNABLE: dict[str, object] = {"option": "R1", "kind": "rover", "answer": "none", "expected": None, "lately": None,
                             "quote": None, "score": None, "wh": None, "late": None, "ruled": "payload"}


def step(**changes: object) -> dict[str, object]:
    return {**STEP, **changes}


def unable(**changes: object) -> dict[str, object]:
    return {**UNABLE, **changes}


def decision(order: str = "T1", offer: int = 1, **changes: object) -> dict[str, object]:
    record: dict[str, object] = {
        "format": "minimac-thought", "version": 1, "type": "decision", "id": f"{VISIT}:{order}#{offer}",
        "place": "chicago", "from": "Jimmy John's", "to": "Gateway Center IV", "machine": "D3", "kind": "drone",
        "order": order, "offer": offer, "t": 812.5,
        "text": "drone order: pickup 512 m, drop 1200 m", "template": 1,
        "steps": [STEP],
        "choice": "D3", "by": "planner", "why": "not earned yet", "rule": "frugal", "busy": 0, "unseen": 0, "unlisted": 0,
        "allowed": 600,
        "made": {"model": MODEL, "lessons": 12, "learner": 1, "physics": 1, "planner": 1, "seed": None}}
    record.update(changes)
    return record


def outcome(order: str = "T1", offer: int = 1, **changes: object) -> dict[str, object]:
    record: dict[str, object] = {
        "format": "minimac-thought", "version": 1, "type": "outcome", "id": f"{VISIT}:{order}#{offer}",
        "seconds": 139.9, "energy": 3.31, "error": {"seconds": 1.3, "energy": -0.06}, "taught": True, "why": None}
    record.update(changes)
    return record


def body(*records: dict[str, object]) -> bytes:
    return json.dumps({"records": list(records)}).encode()


def store(tmp_path: Path, day: date = TODAY, **limits: int) -> ThoughtStore:
    return ThoughtStore(tmp_path / "thoughts", today=lambda: day, **limits)


def test_a_valid_batch_parses_to_its_records() -> None:
    records = parse_batch(body(decision(), outcome()))
    assert records == [decision(), outcome()]


def test_both_kinds_of_record_pass_the_shape_check() -> None:
    assert thought_problem(decision()) is None
    assert thought_problem(outcome()) is None
    assert thought_problem(outcome(seconds=None, energy=None, error=None, taught=False, why="not delivered")) is None


def test_a_click_without_text_or_time_allowed_and_a_choice_by_minimac_pass() -> None:
    unpriced = step(option="D4", answer="none", expected=None, lately=None)
    click = decision(text=None, allowed=None, rule="soonest",
                     steps=[step(answer="none", expected=None, lately=None), unable(), unpriced])
    assert thought_problem(click) is None
    assert thought_problem({**decision(), "from": None, "to": None}) is None
    assert thought_problem(decision(to="\u4e00" * 80)) is None
    assert thought_problem(decision(by="minimac", why=None, rule="expected frugal")) is None
    assert thought_problem(decision(steps=[STEP, unable(ruled="charge", quote={"seconds": 9, "energy": 1}, late=True)])) is None


REFUSED_DECISIONS = {
    "an unknown key": decision(extra=1),
    "a place name that is too long": decision(to="a" * 81),
    "an empty place name": {**decision(), "from": ""},
    "a place name that is not text": decision(to=5),
    "a place name with half a surrogate pair": {**decision(), "from": "Caf\ud83d"},
    "a missing key": {k: v for k, v in decision().items() if k != "why"},
    "a boolean offer": decision(offer=True),
    "a float offer": {**decision(), "offer": 1.0},
    "an id that does not match its order": decision(id=f"{VISIT}:T2#1"),
    "an order with a separator": decision(order="T#1", id=f"{VISIT}:T#1#1"),
    "a text that is too long": decision(text="a" * 2001),
    "a text of emoji counted in UTF-16 units": decision(text="\U0001F600" * 1001),
    "a text with half a surrogate pair": decision(text="a\ud83d"),
    "an empty text": decision(text=""),
    "a reason when MiniMac chose": decision(by="minimac", why="out of time"),
    "the planner without a reason": decision(why=None),
    "a number beyond the bound": decision(t=1e13),
    "a quote with an extra key": decision(steps=[step(quote={"seconds": 1, "energy": 1, "x": 1})]),
    "a decision that still carries its own quote": decision(quote={"seconds": 150, "energy": 3.9}),
    "seventeen steps": decision(steps=[step(option=f"D{k}") for k in range(17)], choice="D1"),
    "a limit outside the list": decision(steps=[STEP, unable(ruled="tired")]),
    "a priced machine without a quote": decision(steps=[step(quote=None, late=None)]),
    "a priced machine without a score": decision(steps=[step(score=None)]),
    "a priced machine without its lateness": decision(steps=[step(late=None)]),
    "a ruled-out machine with a score": decision(steps=[STEP, unable(ruled="charge", quote={"seconds": 9, "energy": 1},
                                                                     late=False, score=12)]),
    "a ruled-out machine with watt-hours": decision(steps=[STEP, unable(ruled="charge", wh=3)]),
    "a machine that cannot carry it with a quote": decision(steps=[STEP, unable(quote={"seconds": 9, "energy": 1},
                                                                                late=False)]),
    "lateness without a quote": decision(steps=[STEP, unable(ruled="route", late=True)]),
    "a numeric lateness": decision(steps=[step(late=0)]),
    "a kind that is not a name": decision(steps=[step(kind="drone one")]),
    "two steps for one machine": decision(steps=[STEP, step(answer="none", expected=None)]),
    "a choice that is not on the list": decision(choice="D9"),
    "a choice that was ruled out": decision(steps=[unable(option="D3")]),
    "a rule outside the list": decision(rule="nearest"),
    "MiniMac choosing by the planner's rule": decision(by="minimac", why=None),
    "the planner choosing by MiniMac's rule": decision(rule="expected frugal"),
    "a negative busy count": decision(busy=-1),
    "a boolean unseen count": decision(unseen=True),
    "an unlisted count that is not whole": decision(unlisted=1.5),
    "a time allowed as text": decision(allowed="600"),
    "no text although MiniMac answered": decision(text=None),
    "no steps": decision(steps=[]),
    "an answer without its expectation": decision(steps=[{"option": "D3", "answer": "expected", "expected": None,
                                                          "lately": None}]),
    "an expectation on no answer": decision(steps=[{"option": "D3", "answer": "none",
                                                    "expected": {"seconds": 1, "energy": 1}, "lately": None}]),
    "a model hash in capitals": decision(made={"model": MODEL.upper(), "lessons": 1, "learner": 1, "physics": 1,
                                               "planner": 1, "seed": None}),
    "a version two": decision(version=2),
    "a wrong format": decision(format="other"),
}


@pytest.mark.parametrize("name", REFUSED_DECISIONS)
def test_a_decision_is_refused_for(name: str) -> None:
    assert thought_problem(REFUSED_DECISIONS[name]) is not None
    with pytest.raises(ValueError):
        parse_batch(body(REFUSED_DECISIONS[name]))


REFUSED_OUTCOMES = {
    "taught with a reason": outcome(why="fleet stopped"),
    "untaught without a reason": outcome(taught=False),
    "an error without a measurement": outcome(seconds=None),
    "a numeric taught": outcome(taught=1),
    "an id without a visit": outcome(id="T1#1"),
    "a reason outside the list": outcome(taught=False, why="bored"),
}


@pytest.mark.parametrize("name", REFUSED_OUTCOMES)
def test_an_outcome_is_refused_for(name: str) -> None:
    assert thought_problem(REFUSED_OUTCOMES[name]) is not None


def test_an_order_minimac_never_read_is_an_outcome_that_did_not_teach() -> None:
    assert thought_problem(outcome(taught=False, why="not read", error=None)) is None


def test_a_trip_that_waited_for_the_wind_or_for_charge_is_an_outcome_that_did_not_teach() -> None:
    assert thought_problem(outcome(seconds=1952, energy=31, error={"seconds": -1717, "energy": -20}, taught=False,
                                   why="waited for wind or charge")) is None


def test_a_trip_that_waited_while_its_way_was_planned_is_an_outcome_that_did_not_teach() -> None:
    assert thought_problem(outcome(seconds=240, energy=9, error={"seconds": -30, "energy": -1}, taught=False,
                                   why="waited for the planner")) is None


@pytest.mark.parametrize("why", ["called off", "given back"])
def test_a_visit_called_off_or_an_order_given_back_is_an_outcome_without_a_time(why: str) -> None:
    assert thought_problem(outcome(seconds=None, energy=None, taught=False, why=why, error=None)) is None


def test_a_lesson_the_learner_did_not_keep_is_an_outcome_that_did_not_teach_and_keeps_its_miss() -> None:
    assert thought_problem(outcome(taught=False, why="lesson not kept")) is None


@pytest.mark.parametrize("why", ["not the first offer", "placed by hand", "fleet stopped"])
def test_a_measured_trip_that_did_not_teach_keeps_minimacs_miss(why: str) -> None:
    assert thought_problem(outcome(taught=False, why=why)) is None


RAW_REFUSALS = {
    "not JSON": b"{",
    "a list at the top": b"[]",
    "an extra top key": json.dumps({"records": [decision()], "x": 1}).encode(),
    "no records": json.dumps({"records": []}).encode(),
    "too many records": body(*[decision(order=f"T{n}") for n in range(BATCH + 1)]),
    "a duplicate key": body(decision()).replace(b'"place": "chicago"', b'"place": "chicago", "place": "boston"'),
    "NaN": body(decision()).replace(b'"t": 812.5', b'"t": NaN'),
    "Infinity": body(decision()).replace(b'"t": 812.5', b'"t": Infinity'),
    "an overflowing number": body(decision()).replace(b'"t": 812.5', b'"t": 1e999'),
    "a huge integer": body(decision()).replace(b'"offer": 1', b'"offer": ' + b"9" * 5000),
    "deep nesting": b'{"records":' + b"[" * 100000 + b"]" * 100000 + b"}",
    "UTF-16": json.dumps({"records": [decision()]}).encode("utf-16"),
    "a byte order mark": b"\xef\xbb\xbf" + body(decision()),
    "invalid UTF-8": body(decision()).replace(b"chicago", b"chic\xffgo"),
}


@pytest.mark.parametrize("name", RAW_REFUSALS)
def test_a_request_body_is_refused_for(name: str) -> None:
    with pytest.raises(ValueError):
        parse_batch(RAW_REFUSALS[name])


def test_a_request_holds_two_records_of_the_largest_size() -> None:
    assert 2 * RECORD_LIMIT + 64 <= REQUEST_LIMIT


def test_a_record_over_the_record_limit_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(thought_store, "RECORD_LIMIT", len(line_of(decision())) - 2)
    with pytest.raises(ValueError):
        parse_batch(body(decision()))
    assert parse_batch(body(outcome())) == [outcome()]


def test_each_record_is_one_ascii_line_whatever_its_text_holds(tmp_path: Path) -> None:
    text = "one\ntwo\r  \u0085\x00\x1bé\U0001F600"
    kept = store(tmp_path)
    counted = kept.append([decision(text=text, place="new\nyork"), outcome()])
    assert counted == (2, 0)
    raw = (tmp_path / "thoughts" / "2026-12-16.jsonl").read_bytes()
    assert raw.count(b"\n") == 2 and raw.endswith(b"\n")
    assert all(byte < 0x7f for byte in raw)
    assert all(byte >= 0x20 for byte in raw.replace(b"\n", b""))
    first = json.loads(raw.split(b"\n")[0])
    assert first["text"] == text and first["place"] == "new\nyork"


def test_a_raw_newline_in_the_request_body_is_only_whitespace(tmp_path: Path) -> None:
    pretty = json.dumps({"records": [decision()]}, indent=2).encode()
    assert b"\n" in pretty
    kept = store(tmp_path)
    kept.append(parse_batch(pretty))
    assert (tmp_path / "thoughts" / "2026-12-16.jsonl").read_bytes().count(b"\n") == 1


def test_the_line_is_written_from_the_checked_record_not_from_the_request(tmp_path: Path) -> None:
    raw = body(decision()).replace(b'"t": 812.5', b'"t": 812.50000')
    kept = store(tmp_path)
    kept.append(parse_batch(raw))
    assert (tmp_path / "thoughts" / "2026-12-16.jsonl").read_bytes() == line_of(decision())


def test_the_file_only_grows_and_no_earlier_byte_changes(tmp_path: Path) -> None:
    kept = store(tmp_path)
    path = tmp_path / "thoughts" / "2026-12-16.jsonl"
    kept.append([decision(order="T1")])
    before = path.read_bytes()
    kept.append([decision(order="T1", place="changed")])
    kept.append([outcome(order="T1"), decision(order="T2")])
    after = path.read_bytes()
    assert after.startswith(before) and len(after) > len(before)
    assert json.loads(after.split(b"\n")[0])["place"] == "chicago"


def test_a_record_sent_twice_changes_nothing_a_reader_sees(tmp_path: Path) -> None:
    kept = store(tmp_path)
    first = kept.append([decision(), outcome()])
    assert first == (2, 0)
    once = read_thoughts(tmp_path / "thoughts")
    raw = (tmp_path / "thoughts" / "2026-12-16.jsonl").read_bytes()
    resent = kept.append([decision(), outcome()])
    assert resent == (0, 2)
    doubled = kept.append([decision(order="T9"), decision(order="T9")])
    assert doubled == (1, 1)
    again = ThoughtStore(tmp_path / "thoughts", today=lambda: TODAY)
    after_restart = again.append([decision(), outcome()])
    assert after_restart == (0, 2)
    assert (tmp_path / "thoughts" / "2026-12-16.jsonl").read_bytes().startswith(raw)
    twice = read_thoughts(tmp_path / "thoughts")
    assert twice.pairs[0] == once.pairs[0] and twice.counts["repeated"] == 0 and twice.counts["conflicting"] == 0


def test_a_resend_just_after_midnight_is_still_known(tmp_path: Path) -> None:
    store(tmp_path, date(2026, 12, 15)).append([decision()])
    next_day = store(tmp_path, date(2026, 12, 16)).append([decision(), outcome()])
    assert next_day == (1, 1)
    assert not (tmp_path / "thoughts" / "2026-12-16.jsonl").read_bytes().count(b'"type":"decision"')


def test_each_day_has_its_own_file_by_the_server_clock(tmp_path: Path) -> None:
    store(tmp_path, date(2026, 12, 15)).append([decision(order="T1")])
    store(tmp_path, date(2026, 12, 16)).append([decision(order="T2")])
    assert sorted(p.name for p in (tmp_path / "thoughts").iterdir()) == ["2026-12-15.jsonl", "2026-12-16.jsonl"]


def test_the_day_limit_refuses_the_whole_batch_and_writes_nothing(tmp_path: Path) -> None:
    size = len(line_of(decision()))
    kept = store(tmp_path, day_limit=2 * size + 10)
    kept.append([decision(order="T1")])
    path = tmp_path / "thoughts" / "2026-12-16.jsonl"
    before = path.read_bytes()
    with pytest.raises(StoreFull):
        kept.append([decision(order="T2"), decision(order="T3")])
    assert path.read_bytes() == before
    after_refusal = kept.append([decision(order="T2")])
    assert after_refusal == (1, 0)


def test_the_directory_limit_counts_every_day_and_survives_a_restart(tmp_path: Path) -> None:
    size = len(line_of(decision()))
    store(tmp_path, date(2026, 12, 15), total_limit=2 * size + 10).append([decision(order="T1")])
    later = store(tmp_path, date(2026, 12, 16), total_limit=2 * size + 10)
    later.append([decision(order="T2")])
    with pytest.raises(StoreFull):
        store(tmp_path, date(2026, 12, 17), total_limit=2 * size + 10).append([decision(order="T3")])
    assert not (tmp_path / "thoughts" / "2026-12-17.jsonl").exists()


def test_a_torn_last_line_loses_only_itself(tmp_path: Path) -> None:
    kept = store(tmp_path)
    kept.append([decision(order="T1")])
    path = tmp_path / "thoughts" / "2026-12-16.jsonl"
    with path.open("ab") as file:
        file.write(line_of(decision(order="T2"))[:40])
    restarted = store(tmp_path)
    restarted.append([decision(order="T3")])
    reading = read_thoughts(tmp_path / "thoughts")
    assert [p.decision["order"] for p in reading.pairs] == ["T1", "T3"]
    assert reading.counts["unreadable"] == 1


def test_a_day_file_that_is_a_link_is_never_written_through(tmp_path: Path) -> None:
    target = tmp_path / "elsewhere.txt"
    target.write_bytes(b"keep\n")
    (tmp_path / "thoughts").mkdir()
    (tmp_path / "thoughts" / "2026-12-16.jsonl").symlink_to(target)
    with pytest.raises(OSError):
        store(tmp_path).append([decision()])
    assert target.read_bytes() == b"keep\n"


def test_the_day_files_are_private_to_the_owner(tmp_path: Path) -> None:
    store(tmp_path).append([decision()])
    assert os.stat(tmp_path / "thoughts" / "2026-12-16.jsonl").st_mode & 0o077 == 0


def write_lines(path: Path, *lines: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"".join(lines))


def test_the_reader_joins_by_id_first_wins_and_counts_the_rest(tmp_path: Path) -> None:
    folder = tmp_path / "thoughts"
    write_lines(folder / "2026-12-15.jsonl", line_of(decision(order="T1")), line_of(decision(order="T2")),
                b"not json\n", line_of(decision(order="T1", place="second")))
    write_lines(folder / "2026-12-16.jsonl", line_of(outcome(order="T1")), line_of(outcome(order="T1", taught=False,
                why="fleet stopped")), line_of(outcome(order="T9")), line_of(decision(order="T2")),
                json.dumps(decision(order="T3", extra=1)).encode() + b"\n", b'{"half":')
    write_lines(folder / "notes.txt", b"ignored\n")
    reading = read_thoughts(folder)
    assert [(p.decision["order"], p.decision["place"]) for p in reading.pairs] == [("T1", "chicago"), ("T2", "chicago")]
    assert reading.pairs[0].outcome == outcome(order="T1")
    assert reading.pairs[1].outcome is None
    assert reading.counts == {"decisions": 2, "outcomes": 2, "open": 1, "orphans": 1, "repeated": 1, "conflicting": 2,
                              "unreadable": 3}


def test_the_reader_splits_lines_on_newline_bytes_only(tmp_path: Path) -> None:
    text = "one\u2028two\u2029three\u0085four\x0bfive\x0csix\x1cseven"
    raw = json.dumps(decision(text=text), ensure_ascii=False).encode() + b"\n" + line_of(outcome())
    write_lines(tmp_path / "thoughts" / "2026-12-16.jsonl", raw)
    reading = read_thoughts(tmp_path / "thoughts")
    assert reading.counts["unreadable"] == 0 and reading.counts["open"] == 0
    assert reading.pairs[0].decision["text"] == text


def test_the_reader_of_a_missing_directory_reports_nothing() -> None:
    reading = read_thoughts(Path("/nonexistent/thoughts"))
    assert reading.pairs == [] and reading.counts["decisions"] == 0


@pytest.fixture
def served(tmp_path: Path) -> Iterator[tuple[int, Path]]:
    folder = tmp_path / "thoughts"
    lab = Lab(THREE.read_bytes(), Library(tmp_path / "models"), reports=tmp_path / "reports", frames=tmp_path,
              thoughts=ThoughtStore(folder, today=lambda: TODAY))
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler(lab))
    thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": .01}, daemon=True)
    thread.start()
    try:
        yield server.server_port, folder
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


def post(port: int, data: bytes, **changes: str | None) -> tuple[int, bytes]:
    headers: dict[str, str | None] = {"Host": f"127.0.0.1:{port}", "X-MiniMac": "1", "Content-Type": "application/json",
                                      "Content-Length": str(len(data))}
    headers.update({key.replace("_", "-"): value for key, value in changes.items()})
    connection = HTTPConnection("127.0.0.1", port, timeout=20)
    try:
        connection.request("POST", "/thoughts", body=data, headers={k: v for k, v in headers.items() if v is not None})
        response = connection.getresponse()
        return response.status, response.read()
    finally:
        connection.close()


def raw_request(port: int, head: bytes) -> int:
    with socket.create_connection(("127.0.0.1", port), timeout=20) as connection:
        connection.sendall(head)
        received = b""
        while chunk := connection.recv(65536):
            received += chunk
    return int(received.split(b" ", 2)[1])


def written(folder: Path) -> bytes:
    path = folder / "2026-12-16.jsonl"
    return path.read_bytes() if path.exists() else b""


def test_the_route_keeps_a_batch_and_answers_how_many_were_new(served: tuple[int, Path]) -> None:
    port, folder = served
    first = post(port, body(decision(), outcome()))
    assert first == (200, b'{"kept":2,"known":0}')
    resent = post(port, body(decision(), outcome()))
    assert resent == (200, b'{"kept":0,"known":2}')
    assert written(folder) == line_of(decision()) + line_of(outcome())


def test_the_route_has_no_way_to_read_the_files_back(served: tuple[int, Path]) -> None:
    port, _ = served
    post(port, body(decision()))
    connection = HTTPConnection("127.0.0.1", port, timeout=20)
    try:
        connection.request("GET", "/thoughts", headers={"Host": f"127.0.0.1:{port}"})
        answer = connection.getresponse()
        assert answer.status == 404
    finally:
        connection.close()


GUARDS: dict[str, dict[str, str | None]] = {
    "no MiniMac header": {"X_MiniMac": None},
    "a different MiniMac header": {"X_MiniMac": "2"},
    "plain text": {"Content_Type": "text/plain"},
    "JSON with a charset": {"Content_Type": "application/json; charset=utf-8"},
    "another origin": {"Origin": "http://evil.example"},
    "another local port": {"Origin": "http://127.0.0.1:1"},
    "a name for the host": {"Host": "localhost"},
    "a cross-site fetch": {"Sec_Fetch_Site": "cross-site"},
    "a same-site fetch": {"Sec_Fetch_Site": "same-site"},
    "a padded length": {"Content_Length": "0{size}"},
    "chunked transfer": {"Transfer_Encoding": "chunked"},
}


@pytest.mark.parametrize("name", GUARDS)
def test_a_request_outside_the_guards_is_refused_and_writes_nothing(served: tuple[int, Path], name: str) -> None:
    port, folder = served
    data = body(decision())
    changes: dict[str, str | None] = {key: None if value is None else value.format(size=len(data))
                                      for key, value in GUARDS[name].items()}
    if changes.get("Host") == "localhost":
        changes["Host"] = f"localhost:{port}"
    status, _ = post(port, data, **changes)
    assert status in (400, 403) and written(folder) == b""


def test_a_refused_record_refuses_the_whole_request(served: tuple[int, Path]) -> None:
    port, folder = served
    status, _ = post(port, body(decision(), decision(order="T2", extra=1)))
    assert status == 400
    assert written(folder) == b""


def test_the_request_limit_is_exact(served: tuple[int, Path]) -> None:
    port, folder = served
    data = body(decision())
    exact_status, _ = post(port, data + b" " * (REQUEST_LIMIT - len(data)))
    assert exact_status == 200
    head = (f"POST /thoughts HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nX-MiniMac: 1\r\nContent-Type: application/json\r\n"
            f"Content-Length: {REQUEST_LIMIT + 1}\r\nConnection: close\r\n\r\n").encode()
    over_status = raw_request(port, head)
    assert over_status == 400
    assert written(folder) == line_of(decision())


def test_a_full_store_answers_507_and_writes_nothing(tmp_path: Path) -> None:
    folder = tmp_path / "thoughts"
    lab = Lab(THREE.read_bytes(), Library(tmp_path / "models"), frames=tmp_path,
              thoughts=ThoughtStore(folder, day_limit=100, today=lambda: TODAY))
    server = serve(lab, 0)
    threading.Thread(target=server.serve_forever, kwargs={"poll_interval": .01}, daemon=True).start()
    try:
        status, _ = post(server.server_port, body(decision()))
        assert status == 507
    finally:
        server.shutdown()
        server.server_close()
    assert written(folder) == b""


def test_a_failed_write_is_a_server_error_and_never_follows_a_link(served: tuple[int, Path], tmp_path: Path) -> None:
    port, folder = served
    target = tmp_path / "elsewhere.txt"
    target.write_bytes(b"keep\n")
    (folder / "2026-12-16.jsonl").symlink_to(target)
    status, _ = post(port, body(decision()))
    assert status == 500
    assert target.read_bytes() == b"keep\n"


def test_the_route_is_off_without_the_option(tmp_path: Path) -> None:
    lab = Lab(THREE.read_bytes(), Library(tmp_path / "models"), frames=tmp_path)
    server = serve(lab, 0)
    threading.Thread(target=server.serve_forever, kwargs={"poll_interval": .01}, daemon=True).start()
    try:
        status, _ = post(server.server_port, body(decision()))
        assert status == 404
    finally:
        server.shutdown()
        server.server_close()
    assert lab.thoughts is None


class Captured:
    server_port = 0

    def __init__(self, labs: list[Lab], lab: Lab) -> None:
        labs.append(lab)

    def __enter__(self) -> "Captured":
        return self

    def __exit__(self, *args: object) -> None:
        pass

    def serve_forever(self) -> None:
        pass


@pytest.mark.parametrize("given", [True, False])
def test_the_option_names_the_directory_and_the_store_is_off_without_it(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch, given: bool) -> None:
    labs: list[Lab] = []
    monkeypatch.setattr(world_lab, "serve", lambda lab, port: Captured(labs, lab))
    folder = tmp_path / "kept" / "thoughts"
    option = ["--thoughts", str(folder)] if given else []
    monkeypatch.setattr(sys, "argv", ["world_lab", "--port", "7499", "--no-live-weather", *option])
    world_lab.main()
    thoughts = labs[0].thoughts
    assert (thoughts is not None and thoughts.directory == folder and folder.is_dir()) if given else thoughts is None


NODE = shutil.which("node")
THOUGHTS_JS = Path(__file__).resolve().parents[2] / "scripts" / "thoughts.js"
COPY_SCRIPT = """
const {createCopier,decisionRecord,outcomeRecord,stepOf,newVisit,thoughtId} = await import(process.argv[2]);
const port = process.argv[1], visit = newVisit(), model = "%s";
const made = {model, lessons: 41, learner: 1, physics: 1, planner: 1, seed: 7};
const plan = (option, kind = "drone") => ({option, kind, quote: {seconds: 150.5, energy: 3.9}, score: 203.25, wh: 21.06,
  late: false, ruled: null});
const decide = (order, offer, changes) => decisionRecord({visit, order, offer, place: "chicago", machine: "D3", kind: "drone",
  t: 812.25, text: "drone order: pickup 512 m, drop 1200 m", template: 1, steps: [stepOf(plan("D3"), null)], choice: "D3",
  by: "planner", why: "not earned yet", rule: "frugal", busy: 1, unseen: 2, unlisted: 0, allowed: 600, made, ...changes});
const end = (order, offer, changes) => outcomeRecord({id: thoughtId(visit, order, offer), seconds: 139.9, energy: 3.31,
  error: null, taught: true, why: null, ...changes});
const records = [
  decide("T1", 1, {steps: [stepOf(plan("D3"), {seconds: 141.23456789012345, energy: 0.1 + 0.2},
    {seconds: 18.4, energy: 0.41, count: 40})]}),
  decide("T2", 1, {machine: "R1", kind: "rover", choice: "R1", steps: [stepOf(plan("R1", "rover"), null)]}),
  end("T1", 1, {error: {seconds: 1.3333333333333333, energy: -0.06}}),
  decide("T3", 1, {steps: [stepOf(plan("D3"), undefined)], why: "model not ready", place: "S\\u00e3o Paulo \\u{1F681}",
    text: "line one\\nline two\\r\\u2028\\u0085\\u0000\\u001b \\u00e9 \\u4e00 \\u{1F600}"}),
  end("T2", 1, {seconds: 300, energy: 9.5, taught: false, why: "fleet stopped"}),
  decide("T4", 1, {by: "minimac", why: null, rule: "expected frugal", steps: [stepOf(plan("D1"), {seconds: 90, energy: 2}),
    stepOf(plan("D2"), null), stepOf(plan("D3"), undefined)]}),
  end("T3", 1, {seconds: null, energy: null, taught: false, why: "not delivered"}),
  decide("T5", 2, {}),
  end("T5", 2, {taught: false, why: "not the first offer"}),
];
const rows = records.map((record, i) => ({seq: i + 1, record}));
let mark = 0, calls = 0;
const source = {pending: async limit => rows.filter(row => row.seq > mark).slice(0, limit),
  confirm: async seq => { mark = Math.max(mark, seq); }};
const lost = async (url, init) => {
  const response = await fetch(url, init);
  calls++;
  if (calls === 1) throw new Error("the answer got lost");
  return response;
};
const copier = createCopier({source, origin: "http://127.0.0.1:" + port, fetch: lost, later: (run) => setTimeout(run, 1)});
copier.nudge();
const began = Date.now();
while (mark < rows.length && !copier.state().stopped && Date.now() - began < 20000) await new Promise(r => setTimeout(r, 5));
console.log(JSON.stringify({records, state: copier.state(), calls}));
""" % MODEL


def test_records_built_on_the_page_and_copied_to_the_real_server_read_back_field_by_field(
        served: tuple[int, Path]) -> None:
    if NODE is None:
        raise pytest.skip.Exception("node is not installed")
    port, folder = served
    done = subprocess.run([NODE, "--input-type=module", "-e", COPY_SCRIPT, str(port), THOUGHTS_JS.as_uri()],
                          capture_output=True, text=True, timeout=60, check=True)
    sent = json.loads(done.stdout)
    records: list[Record] = sent["records"]
    assert sent["state"]["copied"] == len(records) and sent["state"]["stopped"] is None and sent["calls"] == 2
    assert written(folder) == b"".join(line_of(record) for record in records)
    reading = read_thoughts(folder)
    by_id = {str(pair.decision["id"]): pair for pair in reading.pairs}
    for record in records:
        pair = by_id[str(record["id"])]
        kept = pair.decision if record["type"] == "decision" else pair.outcome
        assert kept is not None, record["id"]
        assert kept.keys() == record.keys()
        for key, value in record.items():
            assert kept[key] == value and type(kept[key]) is type(value), (record["id"], key, kept[key], value)
    assert reading.counts == {"decisions": 5, "outcomes": 4, "open": 1, "orphans": 0, "repeated": 0,
                              "conflicting": 0, "unreadable": 0}
    assert [p.decision["order"] for p in reading.pairs if p.outcome is None] == ["T4"]


CHROME = Path(os.environ.get("MINIMAC_CHROME", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"))
BROWSER_CHECK = Path(__file__).with_name("thought_browser.mjs")


@pytest.mark.skipif(os.environ.get("MINIMAC_BROWSER") != "1" or not CHROME.exists() or NODE is None,
                    reason="set MINIMAC_BROWSER=1 with Chrome and node installed")
def test_the_browser_store_and_copier_keep_and_copy_thoughts(served: tuple[int, Path], tmp_path: Path) -> None:
    port, folder = served
    done = subprocess.run([str(NODE), str(BROWSER_CHECK), str(port), str(CHROME), str(tmp_path / "profile")],
                          capture_output=True, text=True, timeout=120, check=True)
    seen = json.loads(done.stdout)
    order = ["dT2", "oT2#1", "dT3", "dT4", "dT5"]
    for kind in ("idb", "memory"):
        assert seen[kind]["first"] == ["added", "duplicate", "added", "added", "added", "added"], kind
        assert seen[kind]["second"] == ["added", "added"], kind
        assert seen[kind]["pending"] == order, kind
        state = seen[kind]["state"]
        assert (state["count"], state["dropped"], state["duplicates"]) == (5, 2, 1), kind
    assert seen["idb"]["state"]["kept"] == "browser" and seen["memory"]["state"]["kept"] == "browser"
    assert (seen["reopened"]["count"], seen["reopened"]["dropped"], seen["reopened"]["kept"]) == (5, 2, "browser")
    assert seen["again"] == "duplicate"
    assert seen["copier"]["copied"] == 5 and seen["copier"]["stopped"] is None
    assert seen["left"] == 0 and seen["lastState"]["dropped"] == 2
    assert seen["pieces"] == [{"orders": ["T5", "T4"], "end": False}, {"orders": ["T3", "T2+"], "end": False},
                              {"orders": [], "end": True}]
    upgrade = seen["afterUpgrade"]
    assert (upgrade["state"]["kept"], upgrade["state"]["count"], upgrade["state"]["dropped"],
            upgrade["pending"]) == ("browser", 5, 2, 0)
    assert (upgrade["again"], upgrade["fresh"], upgrade["pendingNow"]) == ("duplicate", "added", ["dT6"])
    assert seen["older"]["state"]["kept"] == "visit" and seen["older"]["add"] == "added"
    assert seen["shape"] == {"version": 2, "indexes": ["id", "key", "t"], "rows": 6}
    records: list[Record] = seen["records"]
    assert written(folder) == b"".join(line_of(record) for record in records)
    reading = read_thoughts(folder)
    assert [p.decision for p in reading.pairs] == [r for r in records if r["type"] == "decision"]
    assert reading.counts["open"] == 3 and reading.counts["outcomes"] == 1


LARGEST_SCRIPT = """
const T = await import(process.argv[1]);
const wide = "\\u4e00".repeat(T.LIMITS.label), number = -1.2345678901234567e-300;
const lately = {seconds: 999999999999.9999, energy: 999999999999.9999, count: 1e6};
const steps = Array.from({length: T.LIMITS.steps}, (_, k) => ({option: wide.slice(0, -1) + String.fromCharCode(0x4e00 + k),
  kind: "K".repeat(64), answer: "expected", expected: {seconds: number, energy: number}, lately,
  quote: {seconds: number, energy: number}, score: number, wh: number, late: false, ruled: null}));
const named = "\\u4e00".repeat(T.LIMITS.name);
const record = T.decisionRecord({visit: "f".repeat(32), order: "O".repeat(64), offer: 999999, place: wide, from: named, to: named,
  machine: "M".repeat(64), kind: "K".repeat(64), t: number, text: "\\u{1F600}".repeat(T.LIMITS.text / 2), template: 1e6, steps,
  choice: steps[0].option, by: "planner", why: "model not ready", rule: "ground first", busy: 1e6, unseen: 1e6, unlisted: 1e6,
  allowed: number,
  made: {model: "%s", lessons: 1e9, learner: 1e6, physics: 1e6, planner: 1e6, seed: Number.MAX_SAFE_INTEGER}});
console.log(JSON.stringify({records: [record, record]}));
""" % MODEL


LISTS_SCRIPT = """
const thoughts = await import(process.argv[1]);
console.log(JSON.stringify({answers: thoughts.ANSWERS, deciders: thoughts.DECIDERS, planner: thoughts.PLANNER_REASONS,
  untaught: thoughts.UNTAUGHT_REASONS, ruled: thoughts.RULED_OUT, rules: thoughts.RULES}));
"""


def test_the_page_and_the_store_keep_the_same_closed_lists_in_the_same_order() -> None:
    if NODE is None:
        raise pytest.skip.Exception("node is not installed")
    done = subprocess.run([NODE, "--input-type=module", "-e", LISTS_SCRIPT, THOUGHTS_JS.as_uri()],
                          capture_output=True, text=True, timeout=60, check=True)
    page = json.loads(done.stdout)
    assert page == {"answers": list(thought_store.ANSWERS), "deciders": list(thought_store.DECIDERS),
                    "planner": list(thought_store.PLANNER_REASONS), "untaught": list(thought_store.UNTAUGHT_REASONS),
                    "ruled": list(thought_store.RULED_OUT), "rules": list(thought_store.RULES)}


def test_the_largest_record_the_page_can_build_is_accepted_and_two_fit_one_request() -> None:
    if NODE is None:
        raise pytest.skip.Exception("node is not installed")
    done = subprocess.run([NODE, "--input-type=module", "-e", LARGEST_SCRIPT, THOUGHTS_JS.as_uri()],
                          capture_output=True, text=True, timeout=60, check=True)
    raw = done.stdout.strip().encode()
    record = parse_batch(raw)[0]
    assert len(line_of(record)) < 0.85 * RECORD_LIMIT
    assert len(raw) <= REQUEST_LIMIT


def side(by: str, **changes: object) -> dict[str, object]:
    record: dict[str, object] = {"by": by, "value": 105 if by == "planner" else 98, "planner": 105, "minimac": 98,
                                 "read": by == "minimac",
                                 "share": 0.62 if by == "minimac" else 0, "lately": {"count": 40, "minimac": 24, "planner": 25}}
    record.update(changes)
    return record


STATED = {"seconds": side("minimac"), "energy": side("planner", value=3.5, planner=3.5, minimac=None, lately=None)}


def outcome_now(**changes: object) -> dict[str, object]:
    record = outcome(version=2)
    record["stated"] = STATED
    record.update(changes)
    return record


def test_an_outcome_of_version_2_keeps_the_stated_number_and_version_1_stays_readable() -> None:
    assert thought_problem(outcome_now()) is None
    assert thought_problem(outcome_now(stated=None)) is None
    unread = side("minimac", value=101, minimac=None, read=False, share=0)
    assert thought_problem(outcome_now(stated={**STATED, "seconds": unread})) is None
    assert thought_problem(outcome_now(stated={**STATED, "seconds": side("planner", minimac=None)})) is None
    assert thought_problem(outcome_now(stated={**STATED, "energy": {**STATED["energy"], "read": True}})) is None
    assert thought_problem(outcome()) is None
    assert thought_problem(outcome(stated=STATED)) is not None
    assert thought_problem(outcome(version=2)) is not None


REFUSED_STATED = {
    "the planner's side is not the planner's number": {**STATED, "energy": side("planner", value=3.4, planner=3.5)},
    "a share above one": {**STATED, "seconds": side("minimac", share=1.2)},
    "a share without MiniMac's reading": {**STATED, "seconds": side("minimac", read=False, share=0.3)},
    "a share on the planner's side": {**STATED, "energy": side("planner", value=3.5, planner=3.5, share=0.2)},
    "a share on the planner's side after a reading": {**STATED,
                                                      "energy": side("planner", value=3.5, planner=3.5, read=True, share=0.2)},
    "someone else's number": {**STATED, "seconds": side("someone")},
    "lately over no delivery": {**STATED, "seconds": side("minimac", lately={"count": 0, "minimac": 1, "planner": 1})},
    "a negative error": {**STATED, "seconds": side("minimac", lately={"count": 3, "minimac": -1, "planner": 1})},
    "no number": {**STATED, "seconds": side("minimac", value=None, minimac=None)},
    "MiniMac's side stating another number": {**STATED, "seconds": side("minimac", value=97)},
    "MiniMac's own number as text": {**STATED, "energy": side("planner", value=3.5, planner=3.5, minimac="3")},
    "time without energy": {"seconds": STATED["seconds"]},
    "MiniMac's own number where it had not read the order": {
        **STATED, "seconds": side("minimac", value=101, minimac=101, read=False, share=0)},
    "MiniMac's own number beside the planner's, unread": {**STATED, "seconds": side("planner")},
}


@pytest.mark.parametrize("name", REFUSED_STATED)
def test_a_stated_number_is_refused_for(name: str) -> None:
    assert thought_problem(outcome_now(stated=REFUSED_STATED[name])) is not None
