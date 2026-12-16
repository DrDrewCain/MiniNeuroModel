from __future__ import annotations

import argparse
import json
import math
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING, Callable, Dict, List, Optional, Sequence, Tuple

if TYPE_CHECKING:
    import bmesh
    import bpy
    from minimac_kit import Model, Spec

Vec3 = Tuple[float, float, float]
Matrix3 = Tuple[Vec3, Vec3, Vec3]

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
SOURCES = ROOT / "assets" / "open_sources.json"
NOTICE = ROOT / "assets" / "NOTICE.open-models.md"
LICENCES = ROOT / "assets" / "licences"
RAW = ROOT / "data" / "assets"
UNITS = {"m": 1., "cm": .01, "mm": .001, "in": .0254}
AXES: Dict[str, Vec3] = {"+x": (1., 0., 0.), "-x": (-1., 0., 0.), "+y": (0., 1., 0.), "-y": (0., -1., 0.),
                         "+z": (0., 0., 1.), "-z": (0., 0., -1.)}
MESHES = (".obj", ".stl")
READABLE = MESHES + (".mtl", ".png", ".jpg", ".jpeg")
LIMIT = 256 * 1024 * 1024
NAME = re.compile(r"[a-z][a-z0-9_]{0,31}")
NESTED = re.compile(r"[a-z][a-z0-9_]{0,31}(/[a-z][a-z0-9_]{0,31})?")
MODEL_FILE = re.compile(r"[a-z][a-z0-9_]{0,31}\.xml")
LICENCE_FILE = re.compile(r"[a-z][a-z0-9_]{0,31}\.txt")
SOURCE_KINDS = ("mesh", "mjcf")
CATEGORIES = ("robot", "dock", "obstacle", "dressing")
KINDS = ("paint", "metal", "galvanised", "plastic", "rubber", "fabric", "glass", "label")
MAP_KINDS = ("colour", "normal", "orm")
TIER_LIMIT = {"far": 850}
SPLIT_KIND = "dressing"
DETAILED = ("obstacle", "structure", "robot")
DETAILED_HERO = 40000
DETAIL_RATIO = 8


@dataclass(frozen=True)
class Source:
    name: str
    folder: str
    title: str
    licence: str
    copyright: str
    url: str
    category: str
    up: str
    front: str
    unit: str = "m"
    height: Optional[float] = None
    kinds: Tuple[Tuple[str, str], ...] = ()
    default_kind: str = "plastic"
    colour: str = "#9aa4ab"
    split: bool = False
    pivots: Tuple[Tuple[str, Vec3], ...] = ()
    parents: Tuple[Tuple[str, str], ...] = ()
    maps: Tuple[Tuple[str, str], ...] = ()
    attribution: str = ""
    kind: str = "mesh"
    model: str = ""
    licence_text: str = ""


@dataclass
class Part:
    name: str
    bm: "bmesh.types.BMesh"
    colours: List[str]
    kinds: List[str]
    pivot: Vec3
    image: Optional[str] = None
    lo: Vec3 = (0., 0., 0.)
    hi: Vec3 = (0., 0., 0.)


@dataclass
class Imported:
    source: Source
    parts: List[Part] = field(default_factory=list)
    image: Optional[str] = None
    maps: Dict[str, str] = field(default_factory=dict)

    @property
    def triangles(self) -> int:
        return sum(sum(len(f.verts) - 2 for f in p.bm.faces) for p in self.parts)

    def bounds(self) -> Tuple[Vec3, Vec3]:
        los, his = [p.lo for p in self.parts], [p.hi for p in self.parts]
        return (min(v[0] for v in los), min(v[1] for v in los), min(v[2] for v in los)), \
            (max(v[0] for v in his), max(v[1] for v in his), max(v[2] for v in his))


def text(raw: Dict[str, object], key: str, default: Optional[str] = None) -> str:
    value = raw.get(key, default)
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{key} must be a non-empty string")
    return value


def pairs(raw: Dict[str, object], key: str) -> Dict[str, object]:
    value = raw.get(key, {})
    if not isinstance(value, dict):
        raise ValueError(f"{key} must be an object")
    return value


def vector(value: object, key: str) -> Vec3:
    if not isinstance(value, list) or len(value) != 3 or not all(isinstance(v, (int, float)) for v in value):
        raise ValueError(f"{key} must be three numbers")
    return float(value[0]), float(value[1]), float(value[2])


def safe_name(raw: str) -> str:
    cleaned = re.sub(r"[^a-z0-9]+", "_", raw.lower()).strip("_")
    cleaned = cleaned if cleaned and cleaned[0].isalpha() else "p_" + cleaned
    return cleaned[:24].rstrip("_")


def source_kind(raw: Dict[str, object]) -> str:
    kind = text(raw, "kind", "mesh")
    if kind not in SOURCE_KINDS:
        raise ValueError(f"source kind must be one of {SOURCE_KINDS}")
    return kind


def source_folder(raw: Dict[str, object], kind: str) -> str:
    folder = text(raw, "folder")
    pattern = NESTED if kind == "mjcf" else NAME
    if not pattern.fullmatch(folder):
        raise ValueError(f"bad folder {folder}")
    return folder


def model_file(raw: Dict[str, object], kind: str) -> str:
    if kind != "mjcf":
        return ""
    model = text(raw, "model")
    if not MODEL_FILE.fullmatch(model):
        raise ValueError(f"model must be a plain .xml file name, not {model}")
    return model


def licence_file(raw: Dict[str, object], kind: str) -> str:
    if kind != "mjcf" and "licence_text" not in raw:
        return ""
    file = text(raw, "licence_text")
    if not LICENCE_FILE.fullmatch(file):
        raise ValueError(f"licence_text must be a plain .txt file name, not {file}")
    return file


def parse_source(raw: object) -> Source:
    if not isinstance(raw, dict):
        raise ValueError("each source must be an object")
    name = text(raw, "name")
    if not NAME.fullmatch(name):
        raise ValueError(f"bad source name {name}")
    source_type = source_kind(raw)
    folder = source_folder(raw, source_type)
    category = text(raw, "category")
    if category not in CATEGORIES:
        raise ValueError(f"{name}: category must be one of {CATEGORIES}")
    up, front = text(raw, "up"), text(raw, "front")
    frame(up, front)
    unit = text(raw, "unit", "m")
    height = raw.get("height")
    if unit not in UNITS:
        raise ValueError(f"{name}: unit must be one of {sorted(UNITS)}")
    if height is not None and (not isinstance(height, (int, float)) or not 0 < float(height) < 100):
        raise ValueError(f"{name}: height must be a positive number of metres")
    kinds = tuple((pattern, str(kind)) for pattern, kind in pairs(raw, "kinds").items())
    default_kind = text(raw, "default_kind", "plastic")
    for _, kind in kinds + (("", default_kind),):
        if kind not in KINDS:
            raise ValueError(f"{name}: material kind {kind} is not one of {KINDS}")
    colour = text(raw, "colour", "#9aa4ab")
    if not re.fullmatch(r"#[0-9a-f]{6}", colour):
        raise ValueError(f"{name}: colour must be #rrggbb")
    pivots = tuple((safe_name(k), vector(v, "pivot")) for k, v in pairs(raw, "pivots").items())
    parents = tuple((safe_name(k), safe_name(str(v))) for k, v in pairs(raw, "parents").items())
    maps = tuple((k, str(v)) for k, v in pairs(raw, "maps").items())
    for kind, file in maps:
        if kind not in MAP_KINDS or Path(file).name != file or Path(file).suffix.lower() not in (".png", ".jpg", ".jpeg"):
            raise ValueError(f"{name}: map {kind} {file} must be a plain image file name and one of {MAP_KINDS}")
    return Source(name=name, folder=folder, title=text(raw, "title"), licence=text(raw, "licence"),
                  copyright=text(raw, "copyright"), url=text(raw, "url"), category=category, up=up, front=front,
                  unit=unit, height=None if height is None else float(height), kinds=kinds, default_kind=default_kind,
                  colour=colour, split=bool(raw.get("split", False)), pivots=pivots, parents=parents, maps=maps,
                  attribution=str(raw.get("attribution", "")), kind=source_type,
                  model=model_file(raw, source_type), licence_text=licence_file(raw, source_type))


def parse_sources(raw: object) -> List[Source]:
    if not isinstance(raw, dict) or not isinstance(raw.get("sources"), list):
        raise ValueError("expected {\"sources\": [...]}")
    found = [parse_source(item) for item in raw["sources"]]
    names = [s.name for s in found]
    if len(set(names)) != len(names):
        raise ValueError("duplicate source names")
    return found


def cross(a: Vec3, b: Vec3) -> Vec3:
    return a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]


def frame(up: str, front: str) -> Matrix3:
    if up not in AXES or front not in AXES:
        raise ValueError(f"axes must be among {sorted(AXES)}")
    u, f = AXES[up], AXES[front]
    if abs(sum(a * b for a, b in zip(u, f))) > 1e-9:
        raise ValueError("up and front must be perpendicular")
    right = cross(u, f)
    back = (-f[0], -f[1], -f[2])
    return right, back, u


def apply(matrix: Matrix3, scale: float, point: Vec3) -> Vec3:
    x, y, z = (scale * (row[0] * point[0] + row[1] * point[1] + row[2] * point[2]) for row in matrix)
    return x, y, z


def triple(v: Sequence[float]) -> Vec3:
    return float(v[0]), float(v[1]), float(v[2])


def kind_of(source: Source, part: str, material: str) -> str:
    for pattern, kind in source.kinds:
        if pattern.lower() in part.lower() or pattern.lower() in material.lower():
            return kind
    return source.default_kind


def inside(folder: Path, path: Path) -> bool:
    try:
        path.resolve().relative_to(folder.resolve())
    except ValueError:
        return False
    return True


def safe_files(folder: Path, suffixes: Sequence[str] = READABLE) -> List[Path]:
    if not folder.is_dir() or folder.is_symlink():
        return []
    found = []
    for path in sorted(folder.iterdir()):
        if path.is_symlink() or not path.is_file() or path.suffix.lower() not in suffixes:
            continue
        if not inside(folder, path) or path.stat().st_size > LIMIT:
            continue
        found.append(path)
    return found


def mesh_sources(sources: Sequence[Source]) -> List[Source]:
    return [s for s in sources if s.kind == "mesh"]


def licence_lines(source: Source, licences: Path) -> List[str]:
    if not source.licence_text:
        return []
    body = (licences / source.licence_text).read_text().rstrip().splitlines()
    return ["", f"Licence text ({source.licence}):", ""] + [f"    {line}" if line else "" for line in body]


def notice(sources: Sequence[Source], licences: Path = LICENCES) -> str:
    lines = ["# Open model sources", "",
             "Third-party models. Mesh sources are imported by `assets/blender/import_open.py`; MJCF robot",
             "descriptions are built by their own family module. The raw files live in the git-ignored",
             "`data/assets/<folder>/` and are converted at build time; none of them is committed except the licence",
             "texts, copied unchanged into `assets/licences/`.", ""]
    if not sources:
        lines.append("No sources are listed yet.")
    for s in sources:
        lines += [f"## {s.title}", "", f"- Model: `{s.name}`", f"- Source: {s.url}", f"- Licence: {s.licence}",
                  f"- Copyright: {s.copyright}"]
        if s.attribution:
            lines.append(f"- Attribution: {s.attribution}")
        lines += licence_lines(s, licences)
        lines.append("")
    return "\n".join(lines).rstrip() + "\n"


def scale_of(source: Source, height: float) -> float:
    if source.height is not None:
        return source.height / height
    return UNITS[source.unit]


def hexcode(rgb: Sequence[float]) -> str:
    def to_srgb(c: float) -> float:
        c = max(0., min(1., c))
        return c * 12.92 if c <= .0031308 else 1.055 * math.pow(c, 1. / 2.4) - .055
    return "#" + "".join(f"{round(to_srgb(c) * 255):02x}" for c in rgb[:3])


def material_info(material: object) -> Tuple[str, str, Optional[str]]:
    import bpy
    if not isinstance(material, bpy.types.Material):
        return "", "", None
    colour = hexcode(material.diffuse_color)
    image = None
    if material.node_tree is not None:
        for node in material.node_tree.nodes:
            if node.type == "BSDF_PRINCIPLED":
                colour = hexcode(node.inputs["Base Color"].default_value)
            if node.type == "TEX_IMAGE" and node.image is not None and image is None:
                image = bpy.path.abspath(node.image.filepath)
    return material.name, colour, image


def load_meshes(path: Path) -> List[object]:
    import bpy
    before = set(bpy.data.objects)
    if path.suffix.lower() == ".obj":
        bpy.ops.wm.obj_import(filepath=str(path), forward_axis="Y", up_axis="Z", use_split_objects=True,
                              use_split_groups=False)
    else:
        bpy.ops.wm.stl_import(filepath=str(path), forward_axis="Y", up_axis="Z")
    return [o for o in bpy.data.objects if o not in before and o.type == "MESH"]


def to_part(source: Source, folder: Path, obj: object, name: str, matrix: Matrix3, scale: float) -> Part:
    import bmesh
    import bpy
    from mathutils import Matrix
    assert isinstance(obj, bpy.types.Object)
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.transform(obj.matrix_world)
    rows = [list(row) + [0.] for row in matrix] + [[0., 0., 0., 1.]]
    bm.transform(Matrix(rows) @ Matrix.Scale(scale, 4))
    bmesh.ops.triangulate(bm, faces=list(bm.faces))
    slots = [material_info(slot.material) for slot in obj.material_slots] or [("", "", None)]
    colours, kinds = [], []
    image = None
    for material, colour, found in slots:
        if found and inside(folder, Path(found)) and Path(found).is_file():
            image = image or found
        colours.append("#ffffff" if found else colour or source.colour)
        kinds.append(kind_of(source, name, material))
    for face in bm.faces:
        face.material_index = min(face.material_index, len(slots) - 1)
    return Part(name=name, bm=bm, colours=colours, kinds=kinds, pivot=(0., 0., 0.), image=image)


def unique(name: str, taken: Dict[str, int]) -> str:
    base = safe_name(name)
    taken[base] = taken.get(base, 0) + 1
    return base if taken[base] == 1 else f"{base}_{taken[base]}"


def load(source: Source, raw_root: Path = RAW) -> Optional[Imported]:
    import bpy
    folder = raw_root / source.folder
    meshes = safe_files(folder, MESHES)
    if not meshes:
        return None
    matrix = frame(source.up, source.front)
    loaded: List[Tuple[str, object]] = []
    for path in meshes:
        objects = load_meshes(path)
        for obj in objects:
            assert isinstance(obj, bpy.types.Object)
            loaded.append((obj.name if len(objects) > 1 else path.stem, obj))
    for _, obj in loaded:
        assert isinstance(obj, bpy.types.Object)
        obj.data.update()
    zs = [apply(matrix, 1., triple(obj.matrix_world @ v.co))[2] for obj in objects_of(loaded) for v in obj.data.vertices]
    scale = scale_of(source, max(zs) - min(zs))
    taken: Dict[str, int] = {}
    parts = [to_part(source, folder, obj, unique(name, taken), matrix, scale) for name, obj in loaded]
    for _, obj in loaded:
        assert isinstance(obj, bpy.types.Object)
        mesh = obj.data
        bpy.data.objects.remove(obj)
        bpy.data.meshes.remove(mesh)
    centre(parts, dict(source.pivots), matrix, scale)
    image = next((p.image for p in parts if p.image), None)
    maps = {kind: str(folder / file) for kind, file in source.maps if inside(folder, folder / file)
            and (folder / file).is_file()}
    if image and "colour" not in maps:
        maps["colour"] = image
    return Imported(source=source, parts=parts, image=image, maps=maps)


def objects_of(loaded: List[Tuple[str, object]]) -> List["bpy.types.Object"]:
    import bpy
    return [obj for _, obj in loaded if isinstance(obj, bpy.types.Object)]


def centre(parts: List[Part], pivots: Dict[str, Vec3], matrix: Matrix3, scale: float) -> None:
    for p in parts:
        cos = [v.co for v in p.bm.verts]
        p.lo = (min(c.x for c in cos), min(c.y for c in cos), min(c.z for c in cos))
        p.hi = (max(c.x for c in cos), max(c.y for c in cos), max(c.z for c in cos))
    lo = [min(p.lo[i] for p in parts) for i in range(3)]
    hi = [max(p.hi[i] for p in parts) for i in range(3)]
    shift = (-(lo[0] + hi[0]) / 2, -(lo[1] + hi[1]) / 2, -lo[2])
    from mathutils import Matrix
    move = Matrix.Translation(shift)
    for p in parts:
        p.bm.transform(move)
        given = pivots.get(p.name)
        middle = ((p.lo[0] + p.hi[0]) / 2, (p.lo[1] + p.hi[1]) / 2, (p.lo[2] + p.hi[2]) / 2)
        base = apply(matrix, scale, given) if given is not None else middle
        p.pivot = (base[0] + shift[0], base[1] + shift[1], base[2] + shift[2])
        p.lo = (p.lo[0] + shift[0], p.lo[1] + shift[1], p.lo[2] + shift[2])
        p.hi = (p.hi[0] + shift[0], p.hi[1] + shift[1], p.hi[2] + shift[2])


def decimated(bm: "bmesh.types.BMesh", ratio: float) -> "bmesh.types.BMesh":
    import bmesh
    import bpy
    out = bmesh.new()
    if ratio >= .999:
        mesh = bpy.data.meshes.new("open_copy")
        bm.to_mesh(mesh)
        out.from_mesh(mesh)
        bpy.data.meshes.remove(mesh)
        return out
    mesh = bpy.data.meshes.new("open_decimate")
    bm.to_mesh(mesh)
    obj = bpy.data.objects.new("open_decimate", mesh)
    bpy.context.scene.collection.objects.link(obj)
    modifier = obj.modifiers.new("decimate", "DECIMATE")
    modifier.ratio = max(.001, ratio)
    modifier.use_collapse_triangulate = True
    evaluated = obj.evaluated_get(bpy.context.evaluated_depsgraph_get())
    out.from_mesh(evaluated.to_mesh())
    evaluated.to_mesh_clear()
    bpy.data.objects.remove(obj)
    bpy.data.meshes.remove(mesh)
    return out


def target(detail: str, category: str, total: int, budget: Dict[str, int], cap: int) -> int:
    hero = min(total, int(cap * .95))
    if detail == "hero":
        return hero
    if detail == "far":
        return min(total, TIER_LIMIT["far"])
    room = min(total, int(budget[category] * .95))
    if category in DETAILED and hero < DETAILED_HERO:
        return min(room, hero // DETAIL_RATIO)
    return room


def tidy(piece: "bmesh.types.BMesh") -> None:
    import bmesh
    bmesh.ops.triangulate(piece, faces=list(piece.faces))
    bmesh.ops.dissolve_degenerate(piece, dist=1e-6, edges=list(piece.edges))
    bmesh.ops.triangulate(piece, faces=list(piece.faces))
    piece.verts.index_update()
    seen: set = set()
    doubles = []
    for face in piece.faces:
        key = frozenset(v.index for v in face.verts)
        if key in seen or len(key) < 3 or face.calc_area() < 1e-12:
            doubles.append(face)
        seen.add(key)
    bmesh.ops.delete(piece, geom=doubles, context="FACES_ONLY")
    loose = [v for v in piece.verts if not v.link_faces]
    bmesh.ops.delete(piece, geom=loose, context="VERTS")


def emit(m: "Model", part: Part, ratio: float, offset: Vec3) -> int:
    from mathutils import Matrix
    piece = decimated(part.bm, ratio)
    piece.transform(Matrix.Translation((-offset[0], -offset[1], -offset[2])))
    tidy(piece)
    if part.image is None:
        uv = piece.loops.layers.uv.active
        if uv is not None:
            piece.loops.layers.uv.remove(uv)
    alt = {face: (part.colours[min(face.material_index, len(part.colours) - 1)],
                  part.kinds[min(face.material_index, len(part.kinds) - 1)]) for face in piece.faces}
    made = len(alt)
    if not made:
        piece.free()
        return 0
    colour, kind = next(iter(alt.values()))
    before = len(m.bm.faces)
    m.merge(piece, colour, kind, alt=alt)
    m.bm.faces.ensure_lookup_table()
    for face in m.bm.faces[before:]:
        face.smooth = True
    return made


def builder(imported: Imported, budget: Dict[str, int], cap: int, only: Optional[str] = None,
            category: Optional[str] = None) -> Callable[..., None]:
    def build(m: "Model", w: float, d: float, h: float) -> None:
        chosen = [p for p in imported.parts if only is None or p.name == only]
        total = sum(sum(len(f.verts) - 2 for f in p.bm.faces) for p in chosen)
        ratio = target(m.detail, category or imported.source.category, total, budget, cap) / max(1, total)
        m.raw = True
        m.maps = dict(imported.maps) if imported.image or imported.maps else {}
        for part in chosen:
            offset = part.pivot if only is not None else (0., 0., 0.)
            emit(m, part, ratio, offset)
            if (category or imported.source.category) != SPLIT_KIND:
                m.solid((part.lo[0] - offset[0], part.lo[1] - offset[1], part.lo[2] - offset[2]),
                        (part.hi[0] - offset[0], part.hi[1] - offset[1], part.hi[2] - offset[2]))
    return build


def specs(imported: Imported, budget: Dict[str, int], cap: int) -> List["Spec"]:
    from minimac_kit import Spec
    s = imported.source
    lo, hi = imported.bounds()
    record = {"title": s.title, "url": s.url, "licence": s.licence, "copyright": s.copyright,
              "attribution": s.attribution, "kind": "open"}
    found = [Spec(s.name, s.category, "open", (hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]), builder(imported, budget, cap),
                  family="open_" + s.name, variant="imported", dirt=0., far_budget=900, source=record)]
    if not s.split:
        return found
    parents = dict(s.parents)
    for part in imported.parts:
        size = (part.hi[0] - part.lo[0], part.hi[1] - part.lo[1], part.hi[2] - part.lo[2])
        rig = {**record, "part_of": s.name, "parent": parents.get(part.name, s.name),
               "pivot": ",".join(f"{v:.4f}" for v in (part.pivot[0], part.pivot[2], -part.pivot[1]))}
        found.append(Spec(f"{s.name}_{part.name}"[:48], SPLIT_KIND, "open", size,
                          builder(imported, budget, cap, part.name, SPLIT_KIND), family="open_" + s.name,
                          variant="part", dirt=0., far_budget=900, source=rig))
    return found


def downloaded(source: Source, raw_root: Path = RAW) -> bool:
    folder = raw_root / source.folder
    if source.kind == "mjcf":
        return (folder / source.model).is_file()
    return bool(safe_files(folder, MESHES))


def read_sources(path: Path = SOURCES) -> List[Source]:
    if not path.exists():
        return []
    return parse_sources(json.loads(path.read_text()))


def main(argv: Sequence[str]) -> int:
    parser = argparse.ArgumentParser(description="Check open model sources and write their NOTICE file")
    parser.add_argument("--sources", type=Path, default=SOURCES)
    parser.add_argument("--notice", type=Path, default=NOTICE)
    args = parser.parse_args(argv)
    found = read_sources(args.sources)
    args.notice.write_text(notice(found))
    for s in found:
        present = downloaded(s)
        print(f"{s.name}: {'ready' if present else 'not downloaded'} ({RAW / s.folder})")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else sys.argv[1:]))
