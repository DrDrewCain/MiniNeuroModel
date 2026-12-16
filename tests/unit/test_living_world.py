import json
import re
import shutil
import subprocess
import threading
from collections.abc import Iterator
from hashlib import sha256
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from pathlib import Path

import pytest

from scripts.world_lab import CHECKS, ENGINE, PAGE, REPORTS, THREE, Lab, Library, handler, serve
from src.continual.robot_vision import FRAME_BYTES, HEIGHT, WIDTH

NODE = shutil.which("node")
MARKER = (255, 41, 219)
LINK = {"Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document"}
POSTING = frozenset(("check", "snap", "patrol", "vehicle"))


@pytest.fixture
def lab(tmp_path: Path) -> Iterator[tuple[Lab, int]]:
    state = Lab(THREE.read_bytes(), Library(tmp_path / "models"), reports=tmp_path / "reports", frames=tmp_path)
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler(state))
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield state, server.server_port
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


def request(port: int, method: str, path: str, body: bytes | None = None,
            headers: dict[str, str] | None = None) -> tuple[int, bytes]:
    connection = HTTPConnection("127.0.0.1", port, timeout=20)
    try:
        sent = {"Host": f"127.0.0.1:{port}", **(headers or {})}
        connection.request(method, path, body=body, headers=sent)
        response = connection.getresponse()
        return response.status, response.read()
    finally:
        connection.close()


def frame_headers(size: int = FRAME_BYTES) -> dict[str, str]:
    return {"X-MiniMac": "1", "Content-Type": "application/octet-stream", "Content-Length": str(size)}


def marker_frame() -> bytes:
    raw = bytearray(FRAME_BYTES)
    pixels = WIDTH * HEIGHT
    for row in range(40, 52):
        for x in range(70, 82):
            k = 4 * (row * WIDTH + x)
            raw[k:k + 4] = bytes((*MARKER, 255))
    for k in range(pixels):
        raw[4 * pixels + 4 * k] = 0x0b
        raw[4 * pixels + 4 * k + 1] = 0xb8
    return bytes(raw)


def engine_eval(script: str) -> object:
    if NODE is None:
        raise pytest.skip.Exception("node is not installed")
    code = f"const LW = await import({json.dumps(ENGINE.as_uri())});\n{script}"
    done = subprocess.run([NODE, "--input-type=module", "-e", code], capture_output=True, text=True, timeout=180,
                          check=True)
    result: object = json.loads(done.stdout)
    return result


def test_server_binds_loopback_only(tmp_path: Path) -> None:
    state = Lab(THREE.read_bytes(), Library(tmp_path))
    server = serve(state, 0)
    try:
        assert server.server_address[0] == "127.0.0.1"
    finally:
        server.server_close()


def test_page_and_whitelisted_files_are_served(lab: tuple[Lab, int]) -> None:
    _, port = lab
    status, page = request(port, "GET", "/")
    assert status == 200 and b"Drone simulator" in page and b"Ground rover" in page
    assert request(port, "GET", "/public-sans.ttf")[0] == 200
    assert request(port, "GET", "/places.json")[0] == 200
    assert request(port, "GET", "/synevyr.json")[0] == 200
    for module in ("flight.js", "drone.js", "site_drive.js", "model_select.js", "lab_controls.js", "field_detail.js", "places.js"):
        assert request(port, "GET", "/" + module) == (200, ENGINE.with_name(module).read_bytes())
    assert request(port, "GET", "/?kind=racking&size=x60&mode=drift")[0] == 200
    assert request(port, "GET", "/living_world.js") == (200, ENGINE.read_bytes())
    assert request(port, "GET", "/world_checks.js") == (200, CHECKS.read_bytes())
    assert request(port, "GET", "/three.js")[0] == 200


def test_foreign_hosts_origins_and_paths_are_refused(lab: tuple[Lab, int]) -> None:
    _, port = lab
    assert request(port, "GET", "/", headers={"Host": "evil.example"})[0] == 403
    assert request(port, "GET", "/", headers={"Host": f"localhost:{port}"})[0] == 403
    assert request(port, "GET", "/living_world.js", headers={"Origin": "http://evil.example"})[0] == 403
    assert request(port, "GET", "/living_world.js", headers={"Sec-Fetch-Site": "cross-site"})[0] == 403
    for path in ("/../scripts/world_lab.py", "/scripts/living_world.js", "/models/../../README.md", "/models/x/y/z.json",
                 "/etc/passwd", "/?kind=<script>", "/site.json?kind=racking&seed=1&size=../x", "/report/vision_gate"):
        assert request(port, "GET", path)[0] in (400, 404), path


@pytest.mark.parametrize("path", ["/", "/?place=Chicago", "/?place=Chicago&weather=live", "/?place=Kyiv&cam=fleet&rate=2&fleet=3",
                                  "/?kind=racking&size=x60&mode=drift", "/?place=Chicago&weather=sim",
                                  "/?place=Chicago&model=off", "/?place=Chicago&model=on"])
def test_a_link_from_another_site_opens_the_page_with_its_query(lab: tuple[Lab, int], path: str) -> None:
    status, page = request(lab[1], "GET", path, headers=LINK)
    assert status == 200 and b"Drone simulator" in page


def test_a_bare_root_from_another_site_opens_as_before(lab: tuple[Lab, int]) -> None:
    assert request(lab[1], "GET", "/", headers={"Sec-Fetch-Site": "cross-site"})[0] == 200
    assert request(lab[1], "GET", "/", headers={**LINK, "Sec-Fetch-Dest": "iframe"})[0] == 200


@pytest.mark.parametrize(("path", "headers"), [
    ("/living_world.js", LINK), ("/three.js", LINK), ("/places.json", LINK), ("/models/manifest.json", LINK),
    ("/weather.json?place=chicago-downtown", LINK), ("/site.json?kind=racking&seed=1&size=x60", LINK),
    ("/?place=Chicago", {**LINK, "Sec-Fetch-Dest": "iframe"}), ("/?place=Chicago", {**LINK, "Sec-Fetch-Dest": "frame"}),
    ("/?place=Chicago", {**LINK, "Sec-Fetch-Dest": "embed"}), ("/?place=Chicago", {**LINK, "Sec-Fetch-Dest": "object"}),
    ("/?place=Chicago", {**LINK, "Sec-Fetch-Mode": "cors", "Sec-Fetch-Dest": "empty"}),
    ("/?place=Chicago", {**LINK, "Sec-Fetch-Mode": "no-cors", "Sec-Fetch-Dest": "image"}),
    ("/?place=Chicago", {"Sec-Fetch-Site": "cross-site"}),
    ("/?check=gate", LINK), ("/?place=Chicago&snap=2,4", LINK), ("/?patrol=1", LINK), ("/?vehicle=rover", LINK),
    ("/?place=Chicago&check", LINK), ("/?ch%65ck=gate", LINK), ("/?place=Chicago&unheard=1", LINK),
])
def test_another_site_reaches_only_the_page_by_a_plain_link_that_posts_nothing(lab: tuple[Lab, int], path: str,
                                                                                 headers: dict[str, str]) -> None:
    assert request(lab[1], "GET", path, headers=headers)[0] == 403


def test_no_post_from_another_site_writes_anything(lab: tuple[Lab, int]) -> None:
    state, port = lab
    body = b'{"pass": true}'
    sent = {"X-MiniMac": "1", "Content-Type": "application/json", "Content-Length": str(len(body))}
    for headers in (LINK, {**LINK, "Origin": "http://evil.example"}, {"Sec-Fetch-Site": "cross-site"}):
        assert request(port, "POST", "/report/vision_gate", body, {**sent, **headers})[0] in (400, 403)
        assert request(port, "POST", "/?place=Chicago", body, {**sent, **headers})[0] in (403, 404)
    assert not (state.reports / "vision_gate.json").exists()
    assert request(port, "POST", "/report/vision_gate", body, sent)[0] == 200


def test_the_page_reads_parameters_only_from_its_query_and_links_carry_none_that_post(lab: tuple[Lab, int]) -> None:
    page = PAGE.read_text()
    sources = page + ENGINE.with_name("sky.js").read_text() + ENGINE.with_name("machine_model.js").read_text()
    read = set(re.findall(r'params\.(?:get|has)\("([A-Za-z]+)"\)', sources))
    linkable = handler(lab[0]).linkable
    assert "location.hash" not in page and "const params = new URLSearchParams(location.search);" in page
    assert read == linkable | POSTING and not linkable & POSTING


def test_detect_validates_exactly_like_vision(lab: tuple[Lab, int]) -> None:
    _, port = lab
    frame = marker_frame()
    status, body = request(port, "POST", "/detect", frame, frame_headers())
    assert status == 200
    reading = json.loads(body)
    assert reading["dock"] == [70, HEIGHT - 52, 82, HEIGHT - 40]
    assert request(port, "POST", "/detect", frame[:-1], frame_headers(FRAME_BYTES - 1))[0] == 400
    assert request(port, "POST", "/detect", frame, {**frame_headers(), "X-MiniMac": "0"})[0] == 400
    assert request(port, "POST", "/detect", frame, {**frame_headers(), "Content-Type": "text/plain"})[0] == 400
    assert request(port, "POST", "/detect", frame, {**frame_headers(), "Host": "evil.example"})[0] == 400
    assert request(port, "POST", "/detect", frame, {**frame_headers(), "Origin": "http://evil.example"})[0] == 400


def test_reports_are_whitelisted_and_validated(lab: tuple[Lab, int]) -> None:
    state, port = lab
    body = b'{"pass": true}'
    headers = {"X-MiniMac": "1", "Content-Type": "application/json", "Content-Length": str(len(body))}
    assert request(port, "POST", "/report/bench", body, headers)[0] == 200
    assert json.loads((state.reports / "bench.json").read_bytes()) == {"pass": True}
    assert request(port, "POST", "/report/../../escape", body, headers)[0] == 404
    assert request(port, "POST", "/report/anything", body, headers)[0] == 404
    assert request(port, "POST", "/report/bench", b"[1]", {**headers, "Content-Length": "3"})[0] == 400
    assert request(port, "POST", "/snapshot", body, {**headers, "Content-Type": "image/png"})[0] == 404


def test_site_queries_are_validated(lab: tuple[Lab, int]) -> None:
    _, port = lab
    status, body = request(port, "GET", "/site.json?kind=maze&seed=3&size=room")
    assert status == 200
    room = json.loads(body)
    assert room["shell"] == "room" and len(room["waypoints"]) > 0 and len(room["edges"]) > 0
    assert all(0 <= a < len(room["waypoints"]) and 0 <= b < len(room["waypoints"]) for a, b in room["edges"])
    assert request(port, "GET", "/site.json?kind=maze&seed=99999999999&size=room")[0] == 400
    assert request(port, "GET", "/site.json?kind=maze&seed=3&size=999x999")[0] == 400
    assert request(port, "GET", "/site.json?seed=3&kind=maze&size=room")[0] == 400


def test_palette_stays_clear_of_the_marker_in_both_ranges() -> None:
    result = engine_eval("""
const out = {unsafe: 0, total: 0, worst: 0, lanes: 0, families: {plausible: [], wide: []}, margin: LW.MARGIN};
const roles = [...Object.keys(LW.ROLE_FAMILIES), "floor"];
const zones = ["racking", "office", "yard", "loading", "workshop"];
const seen = {plausible: new Set(), wide: new Set()};
const check = recipe => { seen[recipe.range].add(recipe.family); for (const c of recipe.colors) { out.total++; out.worst = Math.max(out.worst, LW.markerRisk(c)); if (!LW.isSafe(c)) out.unsafe++; } };
for (const range of LW.RANGE_NAMES) {
  for (let s = 0; s < 5000; s++) check(LW.mint((s * 2654435761) >>> 0, {role: roles[s % roles.length], range, zone: zones[s % zones.length]}));
  for (const family of LW.FAMILIES) for (let s = 0; s < 60; s++) check(LW.mint(s * 977 + 5, {family, range}));
  for (let s = 0; s < 1500; s++) { const z = LW.zoneLook(s, s * 37, "drift", s % 9, zones[s % zones.length], null, range); out.total++; if (!LW.isSafe(z.laneColor)) out.lanes++; }
}
out.families = {plausible: [...seen.plausible].sort(), wide: [...seen.wide].sort()};
out.all = [...LW.FAMILIES].sort();
console.log(JSON.stringify(out));
""")
    assert isinstance(result, dict)
    assert result["margin"] >= 2
    assert result["total"] > 50000
    assert result["unsafe"] == 0 and result["lanes"] == 0
    assert result["worst"] * result["margin"] <= 1
    assert result["families"]["plausible"] == result["all"] and result["families"]["wide"] == result["all"]


def test_output_guard_is_the_last_colour_operation() -> None:
    source = ENGINE.read_text()
    haze = source.index("gl_FragColor.rgb=mix(gl_FragColor.rgb,lwHaze")
    guard = source.index("gl_FragColor.g=max(gl_FragColor.g,min(gl_FragColor.r*LW_GR,gl_FragColor.b*LW_GB))")
    assert haze < guard
    assert "scene.fog" not in source and "toneMapping" not in source


def test_look_is_a_pure_function_of_seed_and_tick() -> None:
    result = engine_eval("""
const pack = (seed, tick, mode, range) => JSON.stringify([LW.look(seed, tick, mode, null, range), LW.zoneLook(seed, tick, mode, 3, "racking", null, range), LW.objectState(seed, tick, mode, 11), LW.zoneSkin(seed, tick, mode, "racking:0", "rack"), LW.mint(LW.zoneSkin(seed, tick, mode, "racking:0", "floor"), {role: "floor", zone: "racking", range})]);
const out = {same: true, changes: 0, plain: LW.look(9, 50, "plain").plain === true};
for (const mode of ["drift", "episodic", "demo"]) for (const range of [null, "plausible", "wide"]) for (let s = 1; s < 40; s++) {
  const tick = (s * 7919) % 50000;
  if (pack(s, tick, mode, range) !== pack(s, tick, mode, range)) out.same = false;
  if (pack(s, tick, mode, range) !== pack(s, tick + 3000, mode, range)) out.changes++;
}
out.ranges = [LW.look(4, 10, "drift").range, LW.look(4, 10, "episodic").range, LW.look(4, 10, "demo").range, LW.look(4, 10, "drift", null, "wide").range];
const episode = LW.scales("episodic").episode;
out.episodeStable = LW.zoneSkin(5, 10, "episodic", "racking:0", "rack") === LW.zoneSkin(5, episode - 1, "episodic", "racking:0", "rack");
out.episodeChanges = LW.zoneSkin(5, 10, "episodic", "racking:0", "rack") !== LW.zoneSkin(5, episode + 10, "episodic", "racking:0", "rack");
out.extremes = LW.EXTREMES.length;
console.log(JSON.stringify(out));
""")
    assert isinstance(result, dict)
    assert result["same"] is True and result["plain"] is True
    assert result["changes"] == 3 * 3 * 39
    assert result["ranges"] == ["plausible", "plausible", "wide", "wide"]
    assert result["episodeStable"] is True and result["episodeChanges"] is True
    assert result["extremes"] >= 50


def test_saved_gate_report_meets_the_gate() -> None:
    path = REPORTS / "vision_gate.json"
    assert path.is_file(), "run the vision gate from the lab page first"
    report = json.loads(path.read_bytes())
    assert report["engine"] == sha256(ENGINE.read_bytes()).hexdigest(), "gate report is stale for this engine"
    assert report["pass"] is True
    assert report["coverage"]["looks"] >= 200
    assert set(report["coverage"]["ranges"]) == {"plausible", "wide"}
    assert set(report["coverage"]["modes"]) == {"drift", "episodic", "demo"}
    extremes = engine_eval("console.log(JSON.stringify(LW.EXTREMES.length));")
    assert isinstance(extremes, int)
    assert report["coverage"]["extremes"] == 2 * extremes
    for totals in (report["totals"], *report["byRange"].values()):
        assert totals["inView"] > 0 and totals["notInView"] > 0
        assert totals["livingHits"] >= totals["plainHits"]
        assert totals["livingFalse"] == 0 and totals["stray"] == 0 and totals["margin"] > 0
    assert report["determinism"]["checked"] > 0 and report["determinism"]["mismatches"] == 0
    assert report["maxDistance"] <= report["detectionDistance"]["d90"]
    for look in report["looks"]:
        for pose in look["poses"]:
            assert not pose["inView"] or pose["distance"] <= report["maxDistance"] + 1e-6
