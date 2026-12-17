import json
import os
from datetime import date
from pathlib import Path

import pytest

from scripts import thought_store
from scripts.thought_store import (BATCH, RECORD_LIMIT, REQUEST_LIMIT, StoreFull, ThoughtStore, line_of, parse_batch,
                                   read_thoughts, thought_problem)

VISIT = "0123456789abcdef0123456789abcdef"
MODEL = "06ca99e4da0c4bda9308257d19ddfb2f299240a8f3373df3948575e06e5f5357"
TODAY = date(2026, 12, 16)
STEP: dict[str, object] = {"option": "D3", "answer": "expected", "expected": {"seconds": 141.2, "energy": 3.25},
                           "lately": {"seconds": 18.4, "energy": 0.41, "count": 40}}


def decision(order: str = "T1", offer: int = 1, **changes: object) -> dict[str, object]:
    record: dict[str, object] = {
        "format": "minimac-thought", "version": 1, "type": "decision", "id": f"{VISIT}:{order}#{offer}",
        "place": "chicago", "machine": "D3", "kind": "drone", "order": order, "offer": offer, "t": 812.5,
        "text": "drone order: pickup 512 m, drop 1200 m", "template": 1,
        "steps": [STEP],
        "choice": "D3", "by": "planner", "why": "not earned yet", "quote": {"seconds": 150, "energy": 3.9},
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


REFUSED_DECISIONS = {
    "an unknown key": decision(extra=1),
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
    "a quote with an extra key": decision(quote={"seconds": 1, "energy": 1, "x": 1}),
    "seventeen steps": decision(steps=[STEP] * 17),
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
    assert kept.append([decision(text=text, place="new\nyork"), outcome()]) == (2, 0)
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
    assert kept.append([decision(), outcome()]) == (2, 0)
    once = read_thoughts(tmp_path / "thoughts")
    raw = (tmp_path / "thoughts" / "2026-12-16.jsonl").read_bytes()
    assert kept.append([decision(), outcome()]) == (0, 2)
    assert kept.append([decision(order="T9"), decision(order="T9")]) == (1, 1)
    again = ThoughtStore(tmp_path / "thoughts", today=lambda: TODAY)
    assert again.append([decision(), outcome()]) == (0, 2)
    assert (tmp_path / "thoughts" / "2026-12-16.jsonl").read_bytes().startswith(raw)
    twice = read_thoughts(tmp_path / "thoughts")
    assert twice.pairs[0] == once.pairs[0] and twice.counts["repeated"] == 0 and twice.counts["conflicting"] == 0


def test_a_resend_just_after_midnight_is_still_known(tmp_path: Path) -> None:
    store(tmp_path, date(2026, 12, 15)).append([decision()])
    assert store(tmp_path, date(2026, 12, 16)).append([decision(), outcome()]) == (1, 1)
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
    assert kept.append([decision(order="T2")]) == (1, 0)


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


def test_the_reader_of_a_missing_directory_reports_nothing() -> None:
    reading = read_thoughts(Path("/nonexistent/thoughts"))
    assert reading.pairs == [] and reading.counts["decisions"] == 0
