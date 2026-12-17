"""Loopback-only lab for the living-world look engine. Serves whitelisted files, site layouts and the room's detector."""
from __future__ import annotations

import argparse
import gzip
import importlib
import importlib.util
import json
import math
import os
import re
import stat
import threading
from hashlib import sha256
from http.server import ThreadingHTTPServer
from pathlib import Path
from random import Random
from types import ModuleType
from urllib.parse import urlsplit

import numpy as np

from scripts.live_sensors import LocalHandler
from src.continual.camera_readout import classify, features, pixels, predict, reference
from src.continual.robot_scenarios import CELLS, SCENARIOS, SPACING, generate
from src.continual.robot_vision import FRAME_BYTES, PIXELS, detect
from src.continual.robot_world import LAYOUT, Pose, overlaps
from src.continual.site_drive import route
from scripts.robot_lab import load_model
from scripts.thought_store import REQUEST_LIMIT, StoreFull, ThoughtStore, parse_batch
from scripts.weather_feed import WeatherFeed, city_table, open_meteo, respond

ROOT = Path(__file__).resolve().parents[1]
PAGE = Path(__file__).with_name("world_lab.html")
ENGINE = Path(__file__).with_name("living_world.js")
CHECKS = Path(__file__).with_name("world_checks.js")
SCRIPTS = Path(__file__).resolve().parent
MODULE = re.compile(r"[a-z][a-z0-9_]{0,63}\.js")
FIXED_MODULES = frozenset(("three.js", "living_world.js", "world_checks.js"))
MODELS = ROOT / "assets" / "models"
CITIES = ROOT / "assets" / "cities"
THREE = ROOT / "data" / "robots-10" / "three.module.min.js"
THREE_HASH = "f7cee3c7533449a1505cc12cb5128b89e3d4fd3d7ea62b05f9f5464a217472ee"
WEB_MODEL = ROOT / "checkpoints" / "minimac-web"
BRAIN_NAME = re.compile(r"[a-z0-9][a-z0-9_-]{0,31}\.(?:json|bin|wasm)")
BRAIN_TYPES = {".json": "application/json", ".bin": "application/octet-stream", ".wasm": "application/wasm"}
BRAIN_LIMIT = 10_000_000
WASM_WORKER = "/minimac_worker.js"
CAMERA = ROOT / "checkpoints" / "camera-11" / "camera.npz"
FRAMES = ROOT / "data" / "robots-10" / "frames"
REPORTS = ROOT / "data" / "living-world"
REPORT_NAMES = frozenset(("vision_gate", "readout_score", "bench", "calibration", "samples"))
LINKABLE = frozenset(("place", "weather", "kind", "size", "siteSeed", "look", "mode", "range", "speed", "quality", "models",
                      "cam", "wipe", "rate", "fleet", "sync", "scale", "model"))
PORT = 7463
RESERVED = frozenset(range(7448, 7453)) | {7461, 7462}
NAME = re.compile(r"[a-z][a-z0-9_]{0,47}")
MAP = re.compile(r"([a-z][a-z0-9_]{0,47})\.(far|room|hero)\.(colour|normal|orm)\.png")
SLUG = re.compile(r"[a-z][a-z0-9-]{0,47}")
SITE = re.compile(r"kind=([a-z][a-z0-9_]{0,23})&seed=([0-9]{1,10})&size=([a-z0-9][a-z0-9_.]{0,15})")
FREE_SIZE = re.compile(r"[0-9]{2,3}(\.[0-9])?x[0-9]{2,3}(\.[0-9])?")
MAX_BOXES = 20000
SMALL = (*SCENARIOS, "warehouse")
TILED = {"small": (1, 1), "medium": (3, 3), "large": (5, 5), "xl": (8, 7)}
ZONE_KINDS = ("racking", "loading", "workshop", "office", "corridor", "yard")
TAGS = ("crate", "tote_stack", "locker", "pallet", "cabinet", "machine", "bench", "desk")
MAX_REPORT = 4 << 20
MAX_SNAPSHOT = 8 << 20
LABEL_BYTES = FRAME_BYTES + PIXELS
JSON = "application/json"
WIDTH, DEPTH = 10.0, 8.0

Model = dict[str, np.ndarray]


def encode(data: object) -> bytes:
    return json.dumps(data, separators=(",", ":"), allow_nan=False).encode()


class Library:
    def __init__(self, directory: Path = MODELS):
        self.directory = directory

    def manifest(self) -> bytes | None:
        try:
            raw = (self.directory / "manifest.json").read_bytes()
            data = json.loads(raw)
        except (OSError, ValueError):
            return None
        if not isinstance(data, dict) or not isinstance(data.get("models"), list):
            return None
        return raw

    def model(self, name: str, tier: str = "") -> bytes | None:
        raw = self.manifest()
        if raw is None or not NAME.fullmatch(name) or tier not in ("", "far"):
            return None
        models = json.loads(raw)["models"]
        entry = next((m for m in models if isinstance(m, dict) and m.get("name") == name), None)
        if isinstance(entry, dict) and tier:
            entry = entry.get(tier)
        relative = f"{tier}/{name}.json" if tier else f"{name}.json"
        if not isinstance(entry, dict) or entry.get("file") != relative or not isinstance(entry.get("sha256"), str):
            return None
        try:
            data = (self.directory / relative).read_bytes()
        except OSError:
            return None
        return data if sha256(data).hexdigest() == entry["sha256"] else None

    def texture(self, file: str) -> bytes | None:
        raw = self.manifest()
        found = MAP.fullmatch(file)
        if raw is None or found is None:
            return None
        name, tier, kind = found.groups()
        entry = next((m for m in json.loads(raw)["models"] if isinstance(m, dict) and m.get("name") == name), None)
        maps = entry.get("maps") if isinstance(entry, dict) else None
        tiers = maps.get(tier) if isinstance(maps, dict) else None
        listed = tiers.get(kind) if isinstance(tiers, dict) else None
        if not isinstance(listed, dict) or listed.get("file") != f"maps/{file}" or not isinstance(listed.get("sha256"), str):
            return None
        try:
            data = (self.directory / "maps" / file).read_bytes()
        except OSError:
            return None
        return data if sha256(data).hexdigest() == listed["sha256"] else None


class Cities:
    def __init__(self, directory: Path = CITIES):
        self.directory = directory

    def index(self) -> bytes | None:
        try:
            raw = (self.directory / "index.json").read_bytes()
            data = json.loads(raw)
        except (OSError, ValueError):
            return None
        if not isinstance(data, dict) or not isinstance(data.get("cities"), list):
            return None
        return raw

    def layer(self, slug: str) -> bytes | None:
        raw = self.index()
        if raw is None or not SLUG.fullmatch(slug):
            return None
        entries = json.loads(raw)["cities"]
        cities = [c for c in entries if isinstance(c, dict)]
        listed = cities + [p for c in cities if isinstance(c.get("pieces"), list) for p in c["pieces"] if isinstance(p, dict)]
        entry = next((c for c in listed if c.get("slug") == slug), None)
        if not isinstance(entry, dict) or entry.get("file") != f"{slug}.json.gz" or not isinstance(entry.get("sha256"), str):
            return None
        try:
            data = (self.directory / f"{slug}.json.gz").read_bytes()
        except OSError:
            return None
        return data if sha256(data).hexdigest() == entry["sha256"] else None


def script_module(scripts: Path, request: str) -> bytes | None:
    name = request[1:]
    if not request.startswith("/") or not MODULE.fullmatch(name) or name in FIXED_MODULES:
        return None
    folder = scripts.resolve()
    try:
        listed = {entry.name: entry for entry in folder.iterdir()}
    except OSError:
        return None
    entry = listed.get(name)
    if entry is None:
        return None
    target = entry.resolve()
    if target.parent != folder or not target.is_file():
        return None
    try:
        return target.read_bytes()
    except OSError:
        return None


QUALITY_DIGITS = {"0": frozenset("0123456789"), "1": frozenset("0")}


def positive_quality(params: str) -> bool:
    name, equals, value = params.strip().partition("=")
    whole, _, fraction = value.partition(".")
    digits = QUALITY_DIGITS.get(whole)
    if name != "q" or not equals or digits is None or len(fraction) > 3 or not digits.issuperset(fraction):
        return False
    return float(value) > 0


def accepts_gzip(header: str) -> bool:
    for offer in header.lower().split(","):
        coding, _, params = offer.partition(";")
        if coding.strip() not in ("gzip", "*"):
            continue
        return not params.strip() or positive_quality(params)
    return False


def room_graph(boxes: list[list[float]]) -> tuple[list[list[float]], list[list[int]]]:
    index: dict[tuple[int, int], int] = {}
    points: list[list[float]] = []
    solid = [(bx, bz, w, d, h) for bx, bz, w, d, h in boxes]
    for x, z in CELLS:
        px, pz = x * SPACING, z * SPACING
        if not overlaps(px, pz, .4, solid):
            index[(x, z)] = len(points)
            points.append([round(px, 3), round(pz, 3)])
    edges = [[k, index[(x + dx, z + dz)]] for (x, z), k in index.items() for dx, dz in ((1, 0), (0, 1))
             if (x + dx, z + dz) in index]
    return points, edges


def room_site(kind: str, seed: int) -> dict[str, object]:
    if kind == "warehouse":
        boxes = [list(box) for box in LAYOUT]
        start = [-4.25, 2.5, 0.0]
        goal = next(([x, z] for x, z in ((3.6, -.4), (1.5, 2.6), (-.4, .4), (3.9, 1.0))
                     if not overlaps(x, z, .45, list(LAYOUT))), [3.6, -.4])
    else:
        pose, found, generated = generate(kind, seed)
        boxes = [list(box) for box in generated]
        start, goal = list(pose), list(found)
    zone = dict(name="Bay 01", kind="room", rect=[-WIDTH / 2, WIDTH / 2, -DEPTH / 2, DEPTH / 2])
    waypoints, edges = room_graph(boxes)
    return dict(kind=kind, seed=seed, size="room", extent=[-WIDTH / 2, WIDTH / 2, -DEPTH / 2, DEPTH / 2],
                start=start, goals=[goal], boxes=boxes, tags=["crate"] * len(boxes), zones=[zone], doors=[],
                waypoints=waypoints, edges=edges, shell="room")


def tiled_site(seed: int, size: str) -> dict[str, object]:
    columns, rows = TILED[size]
    rng = Random(seed * 7919 + columns * 31 + rows)
    x0, z0 = -columns * WIDTH / 2, -rows * DEPTH / 2
    boxes: list[list[float]] = []
    tags: list[str] = []
    zones: list[dict[str, object]] = []
    goals: list[list[float]] = []
    waypoints: list[list[float]] = []
    edges: list[list[int]] = []
    doors: list[list[float]] = []
    start: list[float] = [0.0, 0.0, 0.0]
    cell_index: dict[tuple[int, int, int, int], int] = {}
    for j in range(rows):
        for i in range(columns):
            cx, cz = x0 + (i + .5) * WIDTH, z0 + (j + .5) * DEPTH
            kind = ZONE_KINDS[(i + 2 * j + seed) % len(ZONE_KINDS)]
            zones.append(dict(name=f"{kind.title()} {j * columns + i + 1:02}", kind=kind,
                              rect=[cx - WIDTH / 2, cx + WIDTH / 2, cz - DEPTH / 2, cz + DEPTH / 2]))
            if kind == "yard" and columns * rows > 1:
                pose, goal, cargo = generate("cargo", rng.randrange(2**31))
                local = [b for b in cargo if rng.random() < .35]
            else:
                pose, goal, local = generate(SCENARIOS[(i * 3 + j + seed) % 4], rng.randrange(2**31))
            occupied = {(round(b[0] / SPACING), round(b[1] / SPACING)) for b in local}
            for bx, bz, w, d, h in local:
                boxes.append([cx + bx, cz + bz, w, d, h])
                tags.append(rng.choice(TAGS))
            for x, z in CELLS:
                if (x, z) not in occupied:
                    cell_index[(i, j, x, z)] = len(waypoints)
                    waypoints.append([round(cx + x * SPACING, 3), round(cz + z * SPACING, 3)])
            if (i + j) % 2 == 0 or columns * rows == 1:
                goals.append([cx + goal[0], cz + goal[1]])
            if i == 0 and j == 0:
                start = [cx + pose[0], cz + pose[1], pose[2]]
    for (i, j, x, z), k in cell_index.items():
        for nx, nz in ((x + 1, z), (x, z + 1)):
            other = cell_index.get((i, j, nx, nz))
            if other is not None:
                edges.append([k, other])
    for j in range(rows):
        for i in range(columns):
            cx, cz = x0 + (i + .5) * WIDTH, z0 + (j + .5) * DEPTH
            if i + 1 < columns:
                wx, gap = cx + WIDTH / 2, cz + rng.choice((-1.1, 0.0, 1.1))
                for lo, hi in ((cz - DEPTH / 2, gap - .7), (gap + .7, cz + DEPTH / 2)):
                    boxes.append([wx, (lo + hi) / 2, .2, hi - lo, 2.6])
                    tags.append("wall")
                doors.append([wx, gap, 1.4, 0.0])
                a, b = cell_index.get((i, j, 3, round((gap - cz) / SPACING))), cell_index.get(
                    (i + 1, j, -3, round((gap - cz) / SPACING)))
                if a is not None and b is not None:
                    edges.append([a, b])
            if j + 1 < rows:
                wz, gap = cz + DEPTH / 2, cx + rng.choice((-2.2, 0.0, 2.2))
                for lo, hi in ((cx - WIDTH / 2, gap - .7), (gap + .7, cx + WIDTH / 2)):
                    boxes.append([(lo + hi) / 2, wz, hi - lo, .2, 2.6])
                    tags.append("wall")
                doors.append([gap, wz, 1.4, 1.0])
                a, b = cell_index.get((i, j, round((gap - cx) / SPACING), 2)), cell_index.get(
                    (i, j + 1, round((gap - cx) / SPACING), -2))
                if a is not None and b is not None:
                    edges.append([a, b])
            if i == 0 or i == columns - 1 or j == 0 or j == rows - 1:
                for col_x, col_z in ((cx - WIDTH / 2 + .3, cz - DEPTH / 2 + .3), (cx + WIDTH / 2 - .3, cz + DEPTH / 2 - .3)):
                    boxes.append([col_x, col_z, .36, .36, 3.0])
                    tags.append("column")
    extent = [x0, x0 + columns * WIDTH, z0, z0 + rows * DEPTH]
    goals.sort(key=lambda goal: math.dist(start[:2], goal), reverse=True)
    return dict(kind="tiled", seed=seed, size=size, extent=extent, start=start, goals=goals, boxes=boxes, tags=tags,
                zones=zones, doors=doors, waypoints=waypoints, edges=edges, shell="site" if columns * rows > 1 else "room")


class SiteModule:
    def __init__(self, name: str = "src.continual.robot_sites"):
        self.name = name
        self.lock = threading.Lock()
        self.stamp = -1.0
        self.module: ModuleType | None = None
        self.ready: dict[str, bool] = {}

    def load(self) -> ModuleType | None:
        try:
            spec = importlib.util.find_spec(self.name)
        except (ImportError, ValueError):
            return None
        if spec is None or spec.origin is None:
            return None
        try:
            stamp = Path(spec.origin).stat().st_mtime
        except OSError:
            return None
        with self.lock:
            if stamp != self.stamp:
                try:
                    module = importlib.import_module(self.name)
                    self.module = importlib.reload(module) if self.module is not None else module
                except Exception:
                    self.module = None
                self.stamp = stamp
                self.ready = {}
            return self.module

    def names(self) -> tuple[tuple[str, ...], tuple[str, ...]] | None:
        module = self.load()
        if module is None or not callable(getattr(module, "build", None)):
            return None
        kinds: object = getattr(module, "KINDS", ())
        sizes: object = getattr(module, "SIZES", ())
        kind_names = tuple(str(k) for k in kinds) if isinstance(kinds, (tuple, list, dict)) else ()
        size_names = tuple(str(z) for z in sizes) if isinstance(sizes, (tuple, list, dict)) else ()
        return kind_names, size_names

    def build(self, kind: str, seed: int, size: str) -> dict[str, object] | None:
        module = self.load()
        builder: object = getattr(module, "build", None) if module is not None else None
        if not callable(builder):
            return None
        try:
            made: object = builder(kind, seed, size)
            to_json: object = getattr(made, "to_json", None)
            data: object = to_json() if callable(to_json) else made
            if isinstance(data, (str, bytes)):
                data = json.loads(data)
        except Exception:
            return None
        return {str(k): v for k, v in data.items()} if isinstance(data, dict) else None

    def kind_ready(self, kind: str, size: str) -> bool:
        with self.lock:
            known = self.ready.get(kind)
        if known is None:
            found = self.build(kind, 1, size)
            known = found is not None and valid_site(found)
            with self.lock:
                self.ready[kind] = known
        return known


SITES = SiteModule()


def catalogue(sites: SiteModule = SITES) -> dict[str, object]:
    found = sites.names()
    kinds: list[dict[str, object]] = [dict(kind=k, sizes=["room"]) for k in SMALL]
    kinds.append(dict(kind="tiled", sizes=list(TILED)))
    if found is not None and found[1]:
        ready = [k for k in found[0] if sites.kind_ready(k, found[1][0])]
        made: list[dict[str, object]] = [dict(kind=k, sizes=list(found[1])) for k in ready]
        kinds = made + kinds
    return dict(kinds=kinds, generator="robot_sites" if found is not None else "stand-in")


def finite(values: object, length: int) -> bool:
    return (isinstance(values, list) and len(values) >= length
            and all(isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) for v in values[:length]))


def valid_site(data: dict[str, object]) -> bool:
    boxes, tags, extent, start, zones = (data.get(k) for k in ("boxes", "tags", "extent", "start", "zones"))
    if not (isinstance(boxes, list) and 0 < len(boxes) <= MAX_BOXES and all(finite(b, 5) for b in boxes)):
        return False
    if not (finite(extent, 4) and finite(start, 2) and isinstance(tags, list) and len(tags) == len(boxes)):
        return False
    if not all(isinstance(t, str) and NAME.fullmatch(t) for t in tags):
        return False
    if not isinstance(zones, list) or not all(isinstance(z, dict) and finite(z.get("rect"), 4) for z in zones):
        return False
    return all(isinstance(z.get("kind"), str) and NAME.fullmatch(str(z.get("kind"))) for z in zones if isinstance(z, dict))


def site(query: str, sites: SiteModule = SITES) -> bytes | None:
    match = SITE.fullmatch(query)
    if not match or int(match[2]) >= 2**31:
        return None
    kind, seed, size = match[1], int(match[2]), match[3]
    data: dict[str, object] | None = None
    try:
        if kind in SMALL and size == "room":
            data = room_site(kind, seed)
        elif kind == "tiled" and size in TILED:
            data = tiled_site(seed, size)
    except (ValueError, KeyError, TypeError):
        return None
    if data is None:
        found = sites.names()
        if found is not None and kind in found[0] and (size in found[1] or FREE_SIZE.fullmatch(size)):
            data = sites.build(kind, seed, size)
    if data is None or not valid_site(data):
        return None
    return encode(data)


def load_camera(path: Path = CAMERA) -> Model | None:
    try:
        with np.load(path) as stored:
            return {key: stored[key] for key in stored.files}
    except OSError:
        return None


def confusion(raw: bytes, model: Model) -> list[list[int]]:
    rgb, z = pixels(raw[:FRAME_BYTES])
    truth = reference(raw[FRAME_BYTES:]).astype(np.int64)
    guess = predict(features(rgb, z), model).argmax(axis=1).astype(np.int64)
    matrix: list[list[int]] = np.bincount(truth * 5 + guess, minlength=25).reshape(5, 5).tolist()
    return matrix


def cases(root: Path = FRAMES) -> list[dict[str, object]]:
    try:
        rows = json.loads((root / "manifest.json").read_bytes())
    except (OSError, ValueError):
        return []
    return [r for r in rows if isinstance(r, dict) and r.get("split") in ("validation", "maze")] if isinstance(rows, list) else []


def calibrate(raw: bytes, case: int, model: Model | None, root: Path = FRAMES) -> dict[str, object] | None:
    try:
        stored = (root / f"{case:04}.bin").read_bytes()
    except OSError:
        return None
    if len(stored) != LABEL_BYTES:
        return None
    mine = np.frombuffer(raw, np.uint8)
    theirs = np.frombuffer(stored, np.uint8)
    colour = slice(0, 4 * PIXELS)
    rgb_mine = mine[colour].reshape(-1, 4)[:, :3].astype(np.int16)
    rgb_theirs = theirs[colour].reshape(-1, 4)[:, :3].astype(np.int16)
    depth = slice(4 * PIXELS, 8 * PIXELS)
    depth_mine = mine[depth].reshape(-1, 4)[:, :2]
    depth_theirs = theirs[depth].reshape(-1, 4)[:, :2]
    result: dict[str, object] = dict(
        case=case, rgb_mae=float(np.abs(rgb_mine - rgb_theirs).mean()),
        rgb_identical=float(np.all(rgb_mine == rgb_theirs, axis=1).mean()),
        depth_identical=float(np.all(depth_mine == depth_theirs, axis=1).mean()),
        mask_identical=float((mine[8 * PIXELS:] == theirs[8 * PIXELS:]).mean()))
    if model is not None:
        result["confusion_lab"] = confusion(raw, model)
        result["confusion_stored"] = confusion(stored, model)
    return result


def write_report(directory: Path, name: str, data: bytes) -> None:
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / f"{name}.json"
    temp = path.with_suffix(".tmp")
    temp.write_bytes(data)
    temp.replace(path)


class Lab:
    def __init__(self, three: bytes, library: Library, reports: Path = REPORTS, camera: Model | None = None,
                 frames: Path = FRAMES, snapshots: Path | None = None, cities: Path = CITIES,
                 weather: WeatherFeed | None = None, thoughts: ThoughtStore | None = None):
        if sha256(three).hexdigest() != THREE_HASH:
            raise ValueError("Expected the local Three.js 0.169.0 module")
        self.three = three
        self.library = library
        self.cities = Cities(cities)
        self.reports = reports
        self.camera = camera
        self.frames = frames
        self.snapshots = snapshots
        self.lock = threading.Lock()
        self.layouts: dict[str, bytes] = {}
        self.weather = weather
        self.thoughts = thoughts

    def register(self, raw: bytes) -> bytes:
        key = sha256(raw).hexdigest()
        with self.lock:
            self.layouts[key] = raw
            if len(self.layouts) > 16:
                del self.layouts[next(iter(self.layouts))]
        return encode(dict(json.loads(raw), route_id=key))

    def plan(self, raw: bytes) -> bytes:
        payload = json.loads(raw)
        if not isinstance(payload, dict) or set(payload) != {"layout", "pose", "goal"}:
            raise ValueError("Expected a site ID, pose and goal")
        key, pose, goal = payload["layout"], payload["pose"], payload["goal"]
        if (not isinstance(key, str) or not finite(pose, 3) or len(pose) != 3 or not finite(goal, 2)
                or len(goal) != 2 or abs(pose[2]) > 1e6):
            raise ValueError("Invalid site coordinates")
        with self.lock:
            layout = self.layouts.get(key)
        if layout is None:
            raise ValueError("Reload this site before driving")
        model = load_model(ROOT / "data/robots-10/sonar-weights.json")
        track = route(json.loads(layout), Pose(*pose), (goal[0], goal[1]), model)
        return encode(track._asdict())


def read_brain(path: Path) -> bytes | None:
    try:
        descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    except OSError:
        return None
    try:
        info = os.fstat(descriptor)
        if not stat.S_ISREG(info.st_mode) or info.st_size > BRAIN_LIMIT:
            return None
        chunks: list[bytes] = []
        left = BRAIN_LIMIT + 1
        while left and (chunk := os.read(descriptor, min(left, 1 << 20))):
            chunks.append(chunk)
            left -= len(chunk)
    except OSError:
        return None
    finally:
        os.close(descriptor)
    data = b"".join(chunks)
    return data if len(data) == info.st_size else None


def brain_table(folder: Path) -> dict[str, tuple[Path, str]]:
    data = read_brain(folder / "manifest.json")
    try:
        manifest = json.loads(data) if data is not None else None
    except (ValueError, RecursionError):
        return {}
    files = manifest.get("files") if isinstance(manifest, dict) else None
    if not isinstance(files, dict):
        return {}
    names = ["manifest.json", *(name for name in files if isinstance(name, str))]
    return {name: (folder / name, BRAIN_TYPES[Path(name).suffix]) for name in names if BRAIN_NAME.fullmatch(name)}


def handler(lab: Lab, page: Path = PAGE, engine: Path = ENGINE, checks: Path = CHECKS,
            scripts: Path = SCRIPTS, brain: Path = WEB_MODEL) -> type[LocalHandler]:
    package = brain_table(brain)

    class Handler(LocalHandler):
        local_fonts = True
        linkable = LINKABLE

        def brain(self, name: str) -> None:
            entry = package.get(name)
            if entry is None:
                self.send_error(404)
                return
            path, mime = entry
            data = read_brain(path)
            if data is None:
                self.send_error(404)
                return
            self.send(data, mime)

        def body(self, size: int, mime: str) -> bytes | None:
            if (not self.allowed() or self.headers.get("X-MiniMac") != "1"
                    or self.headers.get("Content-Type") != mime
                    or self.headers.get("Content-Length") != str(size)
                    or "Transfer-Encoding" in self.headers):
                return None
            raw = self.rfile.read(size)
            return raw if len(raw) == size else None

        def sized(self, limit: int, mime: str) -> bytes | None:
            try:
                size = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                return None
            if not 0 < size <= limit:
                return None
            return self.body(size, mime)

        def do_GET(self) -> None:
            if not self.allowed():
                self.send_error(403)
                return
            parts = urlsplit(self.path)
            if parts.path == "/" and re.fullmatch(r"[A-Za-z0-9_=&.,%+'()!*~-]{0,200}", parts.query):
                self.send(page.read_bytes(), "text/html; charset=utf-8")
            elif self.path.startswith("/brain/"):
                self.brain(self.path[len("/brain/"):])
            elif self.path == "/three.js":
                self.send(lab.three, "text/javascript")
            elif self.path == "/living_world.js":
                self.send(engine.read_bytes(), "text/javascript")
            elif self.path == "/public-sans.ttf":
                self.send((ROOT / "assets/fonts/public-sans.ttf").read_bytes(), "font/ttf")
            elif self.path == "/synevyr.json":
                self.send((ROOT / "assets/blender/synevyr.json").read_bytes(), JSON)
            elif self.path == "/places.json":
                self.send((ROOT / "assets/places.json").read_bytes(), JSON)
            elif self.path == "/world_checks.js" and checks.is_file():
                self.send(checks.read_bytes(), "text/javascript")
            elif (module := script_module(scripts, self.path)) is not None:
                self.send(module, "text/javascript", wasm=self.path == WASM_WORKER)
            elif self.path == "/sites.json":
                self.send(encode(catalogue()), JSON)
            elif self.path == "/frames/cases.json":
                self.send(encode(cases(lab.frames)), JSON)
            elif self.path == "/models/manifest.json":
                manifest = lab.library.manifest()
                if manifest is None:
                    self.send_error(404)
                else:
                    self.send(manifest, JSON)
            elif parts.path.startswith("/models/") and parts.path.endswith(".json") and not parts.query:
                name = parts.path[len("/models/"):-len(".json")]
                tier, _, rest = name.rpartition("/")
                found = lab.library.model(rest, tier)
                if found is None:
                    self.send_error(404)
                else:
                    self.send(found, JSON)
            elif parts.path.startswith("/models/maps/") and not parts.query:
                texture = lab.library.texture(parts.path[len("/models/maps/"):])
                if texture is None:
                    self.send_error(404)
                else:
                    self.send(texture, "image/png")
            elif self.path == "/cities.json":
                index = lab.cities.index()
                if index is None:
                    self.send_error(404)
                else:
                    self.send(index, JSON)
            elif parts.path.startswith("/city/") and parts.path.endswith(".json") and not parts.query:
                layer = lab.cities.layer(parts.path[len("/city/"):-len(".json")])
                if layer is None:
                    self.send_error(404)
                elif accepts_gzip(self.headers.get("Accept-Encoding", "")):
                    self.send(layer, JSON, encoding="gzip")
                else:
                    self.send(gzip.decompress(layer), JSON)
            elif parts.path == "/weather.json":
                body = respond(lab.weather, parts.query)
                if body is None:
                    self.send_error(400)
                else:
                    self.send(body, JSON)
            elif parts.path == "/site.json":
                data = site(parts.query)
                if data is None:
                    self.send_error(400)
                else:
                    self.send(lab.register(data), JSON)
            else:
                self.send_error(404)

        def keep_thoughts(self, store: ThoughtStore) -> None:
            raw = self.sized(REQUEST_LIMIT, JSON)
            try:
                records = parse_batch(raw) if raw is not None else None
            except ValueError:
                records = None
            if records is None:
                self.send_error(400)
                return
            try:
                kept, known = store.append(records)
            except StoreFull:
                self.send_error(507)
                return
            except OSError:
                self.send_error(500)
                return
            self.send(encode(dict(kept=kept, known=known)), JSON)

        def do_POST(self) -> None:
            path = self.path
            if path == "/route":
                raw = self.sized(1024, JSON)
                if raw is None:
                    self.send_error(400)
                    return
                try:
                    result = lab.plan(raw)
                except (ValueError, TypeError, OverflowError, RecursionError):
                    self.send_error(400, "Invalid route or no clear path")
                    return
                self.send(result, JSON)
            elif path == "/detect":
                raw = self.body(FRAME_BYTES, "application/octet-stream")
                if raw is None:
                    self.send_error(400)
                    return
                reading = detect(raw)
                if lab.camera is not None:
                    reading["segmentation"] = classify(raw, lab.camera)
                self.send(encode(reading), JSON)
            elif path == "/readout":
                raw = self.body(LABEL_BYTES, "application/octet-stream")
                if raw is None or max(raw[FRAME_BYTES:]) > 4 or lab.camera is None:
                    self.send_error(400)
                    return
                self.send(encode(dict(confusion=confusion(raw, lab.camera))), JSON)
            elif path == "/calibrate":
                raw = self.body(LABEL_BYTES, "application/octet-stream")
                case = self.headers.get("X-Case", "")
                known = {r.get("id") for r in cases(lab.frames)}
                if raw is None or not re.fullmatch(r"[0-9]{1,5}", case) or int(case) not in known:
                    self.send_error(400)
                    return
                calibration = calibrate(raw, int(case), lab.camera, lab.frames)
                if calibration is None:
                    self.send_error(404)
                    return
                self.send(encode(calibration), JSON)
            elif path.startswith("/report/") and path[len("/report/"):] in REPORT_NAMES:
                raw = self.sized(MAX_REPORT, JSON)
                try:
                    data: object = json.loads(raw) if raw is not None else None
                except (ValueError, RecursionError):
                    data = None
                if raw is None or not isinstance(data, dict):
                    self.send_error(400)
                    return
                with lab.lock:
                    write_report(lab.reports, path[len("/report/"):], raw)
                self.send(b"{}", JSON)
            elif path == "/thoughts" and lab.thoughts is not None:
                self.keep_thoughts(lab.thoughts)
            elif path == "/snapshot" and lab.snapshots is not None:
                raw = self.sized(MAX_SNAPSHOT, "image/png")
                shot = self.headers.get("X-Shot", "")
                if raw is None or not raw.startswith(b"\x89PNG") or not re.fullmatch(r"[0-9]{1,2}", shot):
                    self.send_error(400)
                    return
                with lab.lock:
                    lab.snapshots.mkdir(parents=True, exist_ok=True)
                    (lab.snapshots / f"shot-{int(shot):02}.png").write_bytes(raw)
                self.send(b"{}", JSON)
            else:
                self.send_error(404)

    return Handler


def serve(lab: Lab, port: int = PORT) -> ThreadingHTTPServer:
    return ThreadingHTTPServer(("127.0.0.1", port), handler(lab))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=PORT)
    parser.add_argument("--three", type=Path, default=THREE)
    parser.add_argument("--snapshots", type=Path, help="Accept PNG snapshots from the page into this directory")
    parser.add_argument("--no-live-weather", action="store_true", help="Never ask Open-Meteo; the page runs seeded weather")
    parser.add_argument("--thoughts", type=Path, help="Append MiniMac's decisions from the page to daily files here")
    args = parser.parse_args()
    if args.port in RESERVED or not 1024 <= args.port <= 65535:
        parser.error("Choose a free port outside 7448-7452, 7461 and 7462")
    try:
        lab = Lab(args.three.read_bytes(), Library(), camera=load_camera(), snapshots=args.snapshots,
                  weather=None if args.no_live_weather else WeatherFeed(city_table(CITIES / "index.json"), open_meteo),
                  thoughts=None if args.thoughts is None else ThoughtStore(args.thoughts))
    except (OSError, ValueError) as error:
        parser.error(str(error))
        return
    with serve(lab, args.port) as server:
        print(f"MiniMac living world lab at http://127.0.0.1:{server.server_port}/", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
