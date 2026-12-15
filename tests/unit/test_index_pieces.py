import gzip
import json
import threading
from collections.abc import Iterator
from typing import NamedTuple
from hashlib import sha256
from http.server import ThreadingHTTPServer
from pathlib import Path

import pytest

from scripts.index_city import City, layer_slugs, merge_pieces, read_layer as read_city, write_city
from scripts.world_lab import THREE, Cities, Lab, Library, handler
from tests.unit.test_index_city import TILE, city, fetch, node, osm, square

LIMIT = 1_200


def busy_city(tmp_path: Path, count: int = 160) -> City:
    nodes, ways = [], []
    for k in range(count):
        corners, ring = square(1000 + 10 * k, -380 + (k % 16) * 48, -300 + (k // 16) * 48, 18)
        nodes += corners
        ways.append((5000 + k, ring, {"building": "office", "name": f"Block {k}", "building:levels": str(3 + k % 9)}))
    nodes += [node(1, -390, 0), node(2, 390, 0)]
    ways.append((9000, [1, 2], {"highway": "primary", "name": "Main"}))
    return city(tmp_path / "maps-src", {TILE: osm(nodes, ways)}, name="bigville")


def read_layer(path: Path) -> dict[str, object]:
    found = json.loads(gzip.decompress(path.read_bytes()))
    assert isinstance(found, dict)
    return found


class Piece(NamedTuple):
    slug: str
    file: str
    sha256: str
    size: int


def piece_of(found: object) -> Piece:
    assert isinstance(found, dict) and set(found) == {"slug", "file", "sha256", "bytes"}
    slug, file, digest, size = found["slug"], found["file"], found["sha256"], found["bytes"]
    assert isinstance(slug, str) and isinstance(file, str) and isinstance(digest, str) and isinstance(size, int)
    return Piece(slug, file, digest, size)


def listed(entry: dict[str, object]) -> list[Piece]:
    pieces = entry.get("pieces")
    assert isinstance(pieces, list)
    return [piece_of(p) for p in pieces]


def test_a_layer_over_the_limit_is_written_as_pieces_that_merge_back_exactly(tmp_path: Path) -> None:
    made, out = busy_city(tmp_path), tmp_path / "cities"
    entry = write_city(made, out, limit=LIMIT)
    pieces = listed(entry)
    assert len(pieces) >= 2
    files = [out / "bigville.json.gz", *(out / p.file for p in pieces)]
    assert all(f.stat().st_size <= LIMIT for f in files), [f.stat().st_size for f in files]
    for piece in pieces:
        data = (out / piece.file).read_bytes()
        assert piece.slug.startswith("bigville-piece-") and piece.file == piece.slug + ".json.gz"
        assert piece.sha256 == sha256(data).hexdigest() and piece.size == len(data)
    base = read_layer(files[0])
    assert base["pieces"] == [p.slug for p in pieces]
    merged = merge_pieces(base, [read_layer(f) for f in files[1:]])
    assert merged == made.layer


def test_writing_pieces_twice_gives_identical_bytes(tmp_path: Path) -> None:
    out = tmp_path / "cities"
    first = write_city(busy_city(tmp_path / "a"), out, limit=LIMIT)
    snapshot = {p.name: p.read_bytes() for p in out.iterdir()}
    second = write_city(busy_city(tmp_path / "b"), out, limit=LIMIT)
    assert listed(first) == listed(second)
    assert {p.name: p.read_bytes() for p in out.iterdir()} == snapshot


def test_a_layer_under_the_limit_has_no_pieces_and_old_pieces_are_removed(tmp_path: Path) -> None:
    out = tmp_path / "cities"
    write_city(busy_city(tmp_path), out, limit=LIMIT)
    entry = write_city(busy_city(tmp_path), out)
    assert "pieces" not in entry
    assert sorted(p.name for p in out.iterdir()) == ["bigville.json.gz", "index.json"]
    assert "pieces" not in read_layer(out / "bigville.json.gz")


def test_the_server_sends_a_listed_piece_and_refuses_one_whose_bytes_changed(tmp_path: Path) -> None:
    out = tmp_path / "cities"
    entry = write_city(busy_city(tmp_path), out, limit=LIMIT)
    first = listed(entry)[0]
    cities = Cities(out)
    assert cities.layer(first.slug) == (out / first.file).read_bytes()
    assert cities.layer("bigville-piece-99") is None
    (out / first.file).write_bytes(gzip.compress(b"{}"))
    assert cities.layer(first.slug) is None
    assert cities.layer("bigville") == (out / "bigville.json.gz").read_bytes()


def test_reading_a_split_layer_from_disk_gives_the_whole_city(tmp_path: Path) -> None:
    made, out = busy_city(tmp_path), tmp_path / "cities"
    write_city(made, out, limit=LIMIT)
    assert read_city(out, "bigville") == made.layer
    assert layer_slugs(out) == ["bigville"]


@pytest.fixture
def split(tmp_path: Path) -> Iterator[tuple[int, Path, list[Piece]]]:
    out = tmp_path / "cities"
    pieces = listed(write_city(busy_city(tmp_path), out, limit=LIMIT))
    (out / "bigville-piece-40.json.gz").write_bytes(gzip.compress(b'{"type":"piece"}'))
    state = Lab(THREE.read_bytes(), Library(tmp_path / "models"), reports=tmp_path / "reports", frames=tmp_path,
                cities=out)
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler(state))
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield server.server_port, out, pieces
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


def test_a_listed_piece_is_served_like_a_layer(split: tuple[int, Path, list[Piece]]) -> None:
    port, out, pieces = split
    for piece in pieces:
        status, headers, body = fetch(port, f"/city/{piece.slug}.json", {"Accept-Encoding": "gzip"})
        assert status == 200 and body == (out / piece.file).read_bytes()
        assert headers["content-encoding"] == "gzip" and headers["content-type"] == "application/json"
        assert json.loads(gzip.decompress(body))["type"] == "piece"


@pytest.mark.parametrize("path", [
    "/city/bigville-piece-40.json",
    "/city/bigville-piece-1.json?v=1",
    "/city/bigville-piece-1.json.gz",
    "/city/Bigville-piece-1.json",
    "/city/bigville-piece-0.json",
    "/city/bigville-piece-.json",
    "/city/../bigville-piece-1.json.gz",
    "/city/..%2Fbigville-piece-1.json",
    "/city/sub/bigville-piece-1.json",
    "/city/bigville-piece-1",
])
def test_unlisted_or_malformed_piece_paths_are_refused(split: tuple[int, Path, list[Piece]],
                                                       path: str) -> None:
    assert fetch(split[0], path)[0] in (400, 404)


def test_a_piece_whose_bytes_changed_is_refused(split: tuple[int, Path, list[Piece]]) -> None:
    port, out, pieces = split
    piece = out / pieces[0].file
    piece.write_bytes(piece.read_bytes() + b"\x00")
    assert fetch(port, f"/city/{pieces[0].slug}.json")[0] == 404
    assert fetch(port, "/city/bigville.json")[0] == 200
