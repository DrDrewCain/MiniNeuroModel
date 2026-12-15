"""Build the MiniMac model library: Blender -b --factory-startup -t 4 --python assets/blender/build_models.py -- [--only a,b]"""
from __future__ import annotations

import argparse
import gzip
import hashlib
import importlib
import json
import math
import sys
from collections.abc import Callable
from pathlib import Path
from types import ModuleType

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import bmesh
import bpy
from terrain_land import ISLANDS
from mathutils import Vector
from mathutils.bvhtree import BVHTree

from minimac_kit import (CAMERA_Y, FAMILIES, MAX_STRETCH, PARTS, ROBOT_TOP, SONAR_Y, TAGS, TOLERANCE, Model,
                         Point, Spec, hexcolor, linear, srgb, stable, worn)
import bake_maps
from blender_threads import THREADS, capped

ROOT = HERE.parents[1]
BLEND_DIR = HERE / "models"
MODEL_DIR = ROOT / "assets" / "models"
FORMAT = "minimac-model"
LIBRARY = "minimac-model-library"
VERSION = 3
BUDGET = {"obstacle": 8000, "structure": 8000, "module": 6000, "robot": 20000, "dock": 12000, "dressing": 4000}
HERO_CAP = 150000
FAR_SKIPS = (0., .02, .04, .07, .1, .15, .22, .3, .45, .7)
SMOOTH = math.cos(math.radians(42.))
MAP_SIZE = {"hero": 1024, "room": 512, "far": 128}
RAYS = 16
PRIORITY = ("robot", "dock", "crate", "tote", "locker")
CATEGORIES = ("robot", "dock", "obstacle", "structure", "module", "dressing")


def require_thread_cap() -> None:
    if not capped(sys.argv):
        raise SystemExit(f"Run Blender with -t {THREADS} before --python so a build cannot take every core")
    bpy.context.scene.render.threads_mode = "FIXED"
    bpy.context.scene.render.threads = THREADS


def family_names() -> list[str]:
    found = sorted(p.stem for p in (HERE / "families").glob("*.py") if p.stem != "__init__")
    return [n for n in PRIORITY if n in found] + [n for n in found if n not in PRIORITY]


def load_specs(modules: list[str]) -> tuple[Spec, ...]:
    loaded: list[ModuleType] = [importlib.import_module(f"families.{name}") for name in modules]
    return tuple(spec for module in loaded for spec in module.SPECS)


def order(item: dict[str, object]) -> tuple[int, str, str, str]:
    category, tag, family, name = item["category"], item["tag"], item["family"], item["name"]
    rank = CATEGORIES.index(category) if isinstance(category, str) and category in CATEGORIES else len(CATEGORIES)
    return rank, tag if isinstance(tag, str) else "", str(family), str(name)


SPECS: tuple[Spec, ...] = ()


def clean(value: float) -> float:
    return round(value, 4) + 0.


def three(p: Vector | Point) -> Point:
    return clean(p[0]), clean(p[2]), clean(-p[1])


def solids(model: Model, spec: Spec) -> list[list[float]]:
    w, d, h = spec.size
    found = model.solids or ([((-w / 2, -d / 2, 0.), (w / 2, d / 2, h))] if spec.category == "obstacle" else [])
    boxes = []
    for lo, hi in found:
        a, b = three(lo), three(hi)
        center = [clean((x + y) / 2) for x, y in zip(a, b)]
        size = [clean(abs(y - x)) for x, y in zip(a, b)]
        boxes.append(center + size)
    return boxes


def covered(boxes: list[list[float]], w: float, d: float, y: float) -> bool:
    cells = 24
    for i in range(cells):
        for j in range(cells):
            x = -w / 2 + w * (i + .5) / cells
            z = -d / 2 + d * (j + .5) / cells
            if not any(abs(x - b[0]) <= b[3] / 2 + 1e-6 and abs(y - b[1]) <= b[4] / 2 + 1e-6
                       and abs(z - b[2]) <= b[5] / 2 + 1e-6 for b in boxes):
                return False
    return True


def flags(boxes: list[list[float]], spec: Spec) -> tuple[bool, bool]:
    w, d, h = spec.size
    if spec.category not in ("obstacle", "structure", "module"):
        return False, spec.category in ("dressing", "dock")
    low, high = spec.scale_range()[2]
    sensor = all(covered(boxes, w, d, y) for y in (SONAR_Y / low, SONAR_Y / high) if y < h)
    body = [y / low for y in (.02, .12, CAMERA_Y, SONAR_Y, .6, ROBOT_TOP)] + [y / high for y in (.02, ROBOT_TOP)]
    return sensor, all(covered(boxes, w, d, min(y, h - .01)) for y in body)


def triangulated(model: Model) -> bmesh.types.BMesh:
    bm = model.bm.copy()
    bm.normal_update()
    bmesh.ops.triangulate(bm, faces=list(bm.faces), quad_method="FIXED", ngon_method="EAR_CLIP")
    bm.normal_update()
    return bm


def count(model: Model) -> int:
    bm = triangulated(model)
    total = sum(1 for face in bm.faces if face.calc_area() >= 1e-9)
    bm.free()
    return total


def corner_normals(bm: bmesh.types.BMesh) -> dict[tuple[int, int], Vector]:
    piece_layer = bm.faces.layers.int["piece"]
    bm.faces.index_update()
    bm.verts.index_update()
    found: dict[tuple[int, int], Vector] = {}
    for face in bm.faces:
        if not face.smooth:
            continue
        for vert in face.verts:
            total = Vector((0., 0., 0.))
            for other in vert.link_faces:
                if other.smooth and other[piece_layer] == face[piece_layer] and other.normal.dot(face.normal) >= SMOOTH:
                    total += other.normal * other.calc_area()
            found[(face.index, vert.index)] = total.normalized() if total.length > 1e-12 else face.normal.copy()
    return found


def hemisphere() -> list[Vector]:
    golden = math.pi * (3. - math.sqrt(5.))
    out = []
    for i in range(RAYS):
        z = 1. - (i + .5) / RAYS
        r = math.sqrt(max(0., 1. - z * z))
        out.append(Vector((r * math.cos(golden * i), r * math.sin(golden * i), z)))
    return out


def occluder(model: Model, bm: bmesh.types.BMesh) -> Callable[[Vector, Vector], float] | None:
    if model.occlusion <= 0. or model.far or not bm.verts:
        return None
    tree = BVHTree.FromBMesh(bm)
    lo = Vector([min(v.co[i] for v in bm.verts) for i in range(3)])
    hi = Vector([max(v.co[i] for v in bm.verts) for i in range(3)])
    reach = min(.6, max(.05, .12 * (hi - lo).length))
    rays = hemisphere()

    def shade(point: Vector, normal: Vector) -> float:
        frame = normal.to_track_quat("Z", "Y")
        start = point + normal * 1e-4
        hits = sum(1 for ray in rays if tree.ray_cast(start, frame @ ray, reach)[0] is not None)
        return 1. - model.occlusion * hits / RAYS

    return shade


def geometry(model: Model, spec: Spec, detail: str) -> dict[str, object]:
    bm = triangulated(model)
    piece_layer = bm.faces.layers.int["piece"]
    edge_layer = bm.faces.layers.int["edge"]
    uv_layer = bm.loops.layers.uv.get("uv")
    smooth = corner_normals(bm) if any(face.smooth for face in bm.faces) else {}
    occlude = occluder(model, bm)
    lookup: dict[tuple[object, ...], int] = {}
    position: list[float] = []
    normal: list[int] = []
    color: list[int] = []
    uv: list[float] = []
    groups: dict[tuple[str, str, str], list[int]] = {}
    for face in bm.faces:
        if face.calc_area() < 1e-9:
            continue
        part, hexcode = model.keys[face.material_index]
        emissive = hexcode if PARTS[part].get("emissive") else ""
        for loop in face.loops:
            vert = loop.vert
            n = smooth.get((face.index, vert.index), face.normal)
            packed = (round(n.x * 127), round(n.z * 127), round(-n.y * 127))
            p = three(vert.co)
            rgb = srgb(hexcode) if model.raw else worn(hexcode, part, face[edge_layer] == 1, vert.co.z,
                                                       face[piece_layer], model.dirt)
            if occlude is not None and not emissive:
                k = occlude(vert.co, n)
                rgb = (round(rgb[0] * k), round(rgb[1] * k), round(rgb[2] * k))
            coord = (clean(loop[uv_layer].uv.x), clean(loop[uv_layer].uv.y)) if uv_layer is not None else None
            key: tuple[object, ...] = (p, packed, rgb) if coord is None else (p, packed, rgb, coord)
            if key not in lookup:
                lookup[key] = len(lookup)
                position.extend(p)
                normal.extend(packed)
                color.extend(rgb)
                if coord is not None:
                    uv.extend(coord)
            groups.setdefault((str(PARTS[part]["material"]), part, emissive), []).append(lookup[key])
    bm.free()
    index: list[int] = []
    parts: list[dict[str, object]] = []
    for (family, part, emissive), items in sorted(groups.items()):
        props = PARTS[part]
        parts.append(dict(name=part, material=family, roughness=props["roughness"], metalness=props["metalness"],
                          emissive=emissive or None, opacity=props.get("opacity", 1.), start=len(index),
                          count=len(items)))
        index.extend(items)
    xs, ys, zs = position[0::3], position[1::3], position[2::3]
    bounds = [[min(xs), min(ys), min(zs)], [max(xs), max(ys), max(zs)]]
    w, d, h = spec.size
    if spec.category == "obstacle" and (bounds[0][0] < -w / 2 - TOLERANCE or bounds[1][0] > w / 2 + TOLERANCE
                                        or bounds[0][2] < -d / 2 - TOLERANCE or bounds[1][2] > d / 2 + TOLERANCE
                                        or bounds[0][1] < -TOLERANCE or bounds[1][1] > h + TOLERANCE):
        raise ValueError(f"{spec.name} {detail} tier leaves its box: {bounds}")
    if spec.category in ("obstacle", "structure", "module") and bounds[0][1] < -TOLERANCE:
        raise ValueError(f"{spec.name} {detail} tier goes below the floor")
    triangles = len(index) // 3
    if detail == "room" and triangles > BUDGET[spec.category]:
        raise ValueError(f"{spec.name} room tier has {triangles} triangles")
    if detail == "far" and triangles > spec.far_budget:
        raise ValueError(f"{spec.name} far tier has {triangles} triangles")
    if detail == "hero" and triangles > HERO_CAP:
        raise ValueError(f"{spec.name} hero tier has {triangles} triangles")
    extra: dict[str, object] = {"uv": uv} if uv_layer is not None else {}
    return dict(format=FORMAT, version=VERSION, name=spec.name, detail=detail, box=list(spec.size), bounds=bounds,
                triangles=triangles, vertices=len(position) // 3, parts=parts, position=position, normal=normal,
                color=color, index=index, **extra)


def ranges(spec: Spec) -> tuple[dict[str, list[float]], dict[str, list[float]]]:
    scale = dict(zip("wdh", ([clean(lo), clean(hi)] for lo, hi in spec.scale_range())))
    size = dict(zip("wdh", spec.size))
    return scale, {k: [clean(size[k] * v[0]), clean(size[k] * v[1])] for k, v in scale.items()}


def describe(spec: Spec, room: Model) -> dict[str, object]:
    boxes = solids(room, spec)
    sensor, safe = flags(boxes, spec)
    scale, size_range = ranges(spec)
    extra: dict[str, object] = {"source": dict(spec.source)} if spec.source is not None else {}
    return dict(name=spec.name, category=spec.category, tag=spec.tag, family=spec.family or spec.name,
                variant=spec.variant or "standard", theme=spec.theme, radius=spec.radius, box=list(spec.size),
                scale=scale, range=size_range, repeat=spec.repeat, module=spec.module,
                collision=dict(boxes=boxes, solid_from=min((b[1] - b[4] / 2 for b in boxes), default=None),
                               height=spec.size[2], solid_at_sensor_height=sensor, flat_sim_safe=safe), **extra)


def material(part: str, color: str) -> bpy.types.Material:
    name = f"MM_{part}_{color[1:]}"
    found = bpy.data.materials.get(name)
    if found is not None:
        return found
    made = bpy.data.materials.new(name)
    rgb = [linear(c) for c in srgb(color)]
    props = PARTS[part]
    made.diffuse_color = (*rgb, 1.)
    made["minimac_material"] = str(props["material"])
    made.roughness = float(props["roughness"])
    made.metallic = float(props["metalness"])
    tree = made.node_tree
    shader = tree.nodes.get("Principled BSDF") if tree is not None else None
    if tree is not None and shader is not None:
        attribute = tree.nodes.new("ShaderNodeAttribute")
        attribute.attribute_name = "Col"
        attribute.location = (-320., 200.)
        tree.links.new(attribute.outputs["Color"], shader.inputs["Base Color"])
        shader.inputs["Roughness"].default_value = float(props["roughness"])
        shader.inputs["Metallic"].default_value = float(props["metalness"])
        if props.get("emissive"):
            shader.inputs["Emission Color"].default_value = (*rgb, 1.)
            shader.inputs["Emission Strength"].default_value = 2.
        if "opacity" in props:
            shader.inputs["Alpha"].default_value = float(props["opacity"])
            made.surface_render_method = "BLENDED"
    return made


def mesh_object(model: Model, name: str, spec: Spec, detail: str) -> bpy.types.Object:
    mesh = bpy.data.meshes.new(name)
    model.bm.to_mesh(mesh)
    for part, color in model.keys:
        mesh.materials.append(material(part, color))
    pieces = mesh.attributes["piece"].data
    edges = mesh.attributes["edge"].data
    paint = mesh.color_attributes.new("Col", "BYTE_COLOR", "CORNER")
    for poly in mesh.polygons:
        part, color = model.keys[poly.material_index]
        for li in poly.loop_indices:
            z = mesh.vertices[mesh.loops[li].vertex_index].co.z
            rgb = srgb(color) if model.raw else worn(color, part, edges[poly.index].value == 1, z,
                                                     pieces[poly.index].value, model.dirt)
            paint.data[li].color_srgb = (rgb[0] / 255, rgb[1] / 255, rgb[2] / 255, 1.)
    obj = bpy.data.objects.new(name, mesh)
    obj["minimac_model"] = spec.name
    obj["minimac_category"] = spec.category
    obj["minimac_detail"] = detail
    return obj


def save_blend(tiers: dict[str, Model], spec: Spec) -> None:
    scene = bpy.data.scenes.new(f"MM_{spec.name}")
    made = []
    step = max(spec.size[0], .64) + .3
    for i, (detail, model) in enumerate(tiers.items()):
        obj = mesh_object(model, f"MM_{spec.name}" if detail == "hero" else f"MM_{spec.name}_{detail}", spec, detail)
        obj.location.x = i * step
        scene.collection.objects.link(obj)
        made.append(obj)
    BLEND_DIR.mkdir(parents=True, exist_ok=True)
    path = BLEND_DIR / f"{spec.name}.blend"
    path.unlink(missing_ok=True)
    bpy.data.libraries.write(str(path), {scene}, path_remap="NONE", fake_user=False, compress=True)
    bpy.data.scenes.remove(scene)
    for obj in made:
        mesh = obj.data
        bpy.data.objects.remove(obj)
        bpy.data.meshes.remove(mesh)


def encode(data: dict[str, object]) -> bytes:
    return json.dumps(data, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()


def build(spec: Spec, detail: str, skip: float = 0.) -> Model:
    model = Model(detail, spec.dirt, skip, stable(spec.name))
    spec.build(model, *spec.size, **dict(spec.options))
    return model


def colour_at(room: Model, bm: bmesh.types.BMesh, tree: BVHTree, origin: Vector, direction: Vector,
              reach: float) -> tuple[tuple[int, int, int], str] | None:
    hit = tree.ray_cast(origin, direction, reach)
    if hit[2] is None:
        return None
    face = bm.faces[hit[2]]
    part, hexcode = room.keys[face.material_index]
    rgb = worn(hexcode, part, face[bm.faces.layers.int["edge"]] == 1, hit[0].z, face[bm.faces.layers.int["piece"]],
               room.dirt)
    return rgb, {"glow": "plastic", "lamp": "plastic", "clear": "glass"}.get(part, part)


def hull(spec: Spec, room: Model) -> Model:
    bm = triangulated(room)
    bm.faces.ensure_lookup_table()
    tree = BVHTree.FromBMesh(bm)
    w, d, h = spec.size
    boxes = room.solids or [((-w / 2, -d / 2, 0.), (w / 2, d / 2, h))]
    for cell in (.2, .26, .34, .45, .6, .8, 1.2, 2.):
        model = Model("far", 0.)
        model.raw = True
        for lo, hi in boxes:
            for axis in range(3):
                for sign in (-1, 1):
                    if axis == 2 and sign < 0:
                        continue
                    face_cells(model, room, bm, tree, Vector(lo), Vector(hi), axis, sign, cell)
        if count(model) <= spec.far_budget:
            bm.free()
            return model
        model.bm.free()
    bm.free()
    raise ValueError(f"{spec.name} far hull cannot reach {spec.far_budget} triangles")


def face_cells(model: Model, room: Model, bm: bmesh.types.BMesh, tree: BVHTree, lo: Vector, hi: Vector, axis: int,
               sign: int, cell: float) -> None:
    a, b = [i for i in range(3) if i != axis]
    nu = max(1, min(6, round((hi[a] - lo[a]) / cell)))
    nv = max(1, min(6, round((hi[b] - lo[b]) / cell)))
    plane = hi[axis] if sign > 0 else lo[axis]
    normal = Vector((0., 0., 0.))
    normal[axis] = float(sign)
    reach = (hi[axis] - lo[axis]) + .05
    piece = bmesh.new()
    grid = []
    for i in range(nu + 1):
        row = []
        for j in range(nv + 1):
            p = Vector((0., 0., 0.))
            p[axis] = plane
            p[a] = lo[a] + (hi[a] - lo[a]) * i / nu
            p[b] = lo[b] + (hi[b] - lo[b]) * j / nv
            row.append(piece.verts.new(p))
        grid.append(row)
    alt: dict[bmesh.types.BMFace, tuple[str, str]] = {}
    fallback = ("#3a4650", "paint")
    for i in range(nu):
        for j in range(nv):
            quad = (grid[i][j], grid[i + 1][j], grid[i + 1][j + 1], grid[i][j + 1])
            face = piece.faces.new(quad)
            face.normal_update()
            if face.normal.dot(normal) < 0:
                face.normal_flip()
            samples = []
            for su in (.25, .5, .75):
                for sv in (.25, .5, .75):
                    p = Vector((0., 0., 0.))
                    p[axis] = plane + sign * .025
                    p[a] = lo[a] + (hi[a] - lo[a]) * (i + su) / nu
                    p[b] = lo[b] + (hi[b] - lo[b]) * (j + sv) / nv
                    found = colour_at(room, bm, tree, p, -normal, reach)
                    if found is not None:
                        samples.append(found)
            if samples:
                rgb = tuple(sum(c[0][k] for c in samples) / len(samples) for k in range(3))
                parts = [c[1] for c in samples]
                alt[face] = (hexcolor((rgb[0], rgb[1], rgb[2])), max(sorted(set(parts)), key=parts.count))
            else:
                alt[face] = fallback
    model.merge(piece, *fallback, alt=alt, recalc=False)


def extent(model: Model) -> tuple[Vector, Vector] | None:
    points = [v.co for v in model.bm.verts]
    if not points:
        return None
    return (Vector([min(p[i] for p in points) for i in range(3)]), Vector([max(p[i] for p in points) for i in range(3)]))


def keeps_silhouette(model: Model, room: Model) -> bool:
    mine, theirs = extent(model), extent(room)
    if mine is None or theirs is None:
        return False
    for i in range(3):
        slack = max(.03, .03 * (theirs[1][i] - theirs[0][i]))
        if abs(mine[0][i] - theirs[0][i]) > slack or abs(mine[1][i] - theirs[1][i]) > slack:
            return False
    return True


def far_model(spec: Spec, room: Model) -> tuple[Model, bool]:
    for skip in FAR_SKIPS:
        model = build(spec, "far", skip)
        if not keeps_silhouette(model, room):
            model.bm.free()
            break
        if count(model) <= spec.far_budget:
            return model, False
        model.bm.free()
    return hull(spec, room), True


def write(path: Path, raw: bytes) -> dict[str, object]:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(raw)
    return dict(file=str(path.relative_to(MODEL_DIR)), bytes=len(raw), sha256=hashlib.sha256(raw).hexdigest())


def existing(partial: bool) -> dict[str, dict[str, object]]:
    path = MODEL_DIR / "manifest.json"
    if not partial or not path.exists():
        return {}
    data = json.loads(path.read_bytes())
    if data.get("version") != VERSION:
        return {}
    found = {}
    for item in data.get("models", []):
        files = [item["file"], item["far"]["file"], item["hero"]["file"]]
        if all((MODEL_DIR / f).exists() for f in files):
            found[item["name"]] = item
    return found


def write_map(source: str, name: str, detail: str, kind: str) -> dict[str, object]:
    image = bpy.data.images.load(source, check_existing=False)
    if kind != "colour":
        image.colorspace_settings.name = "Non-Color"
    width, height = image.size
    scale = min(1., MAP_SIZE[detail] / max(width, height, 1))
    if scale < 1.:
        image.scale(max(1, round(width * scale)), max(1, round(height * scale)))
    target = MODEL_DIR / "maps" / f"{name}.{detail}.{kind}.png"
    target.parent.mkdir(parents=True, exist_ok=True)
    image.filepath_raw = str(target)
    image.file_format = "PNG"
    image.save()
    bpy.data.images.remove(image)
    raw = target.read_bytes()
    return dict(file=f"maps/{target.name}", sha256=hashlib.sha256(raw).hexdigest(), bytes=len(raw))


def textured(model: Model, tier: dict[str, object], name: str, detail: str) -> dict[str, dict[str, object]]:
    if not model.maps or "uv" not in tier:
        return {}
    written = {kind: write_map(source, name, detail, kind) for kind, source in sorted(model.maps.items())}
    tier["textures"] = {kind: info["file"] for kind, info in written.items()}
    return written


def baked(model: Model, name: str, detail: str) -> None:
    if not model.bake or model.far:
        return
    model.maps = bake_maps.bake(model, f"{name}.{detail}", BLEND_DIR / "bake", MAP_SIZE[detail])


def produce(spec: Spec) -> dict[str, object]:
    require_thread_cap()
    hero, room = build(spec, "hero"), build(spec, "room")
    far, hulled = far_model(spec, room)
    baked(hero, spec.name, "hero")
    baked(room, spec.name, "room")
    info = describe(spec, room)
    tiers = {detail: geometry(model, spec, detail) for detail, model in (("hero", hero), ("room", room), ("far", far))}
    maps = {detail: textured(model, tiers[detail], spec.name, detail)
            for detail, model in (("hero", hero), ("room", room), ("far", far))}
    if any(maps.values()):
        info["maps"] = {detail: found for detail, found in maps.items() if found}
    save_blend({"hero": hero, "room": room}, spec)
    for model in (hero, room, far):
        model.bm.free()
    room_data = {**tiers["room"], **info, "far_triangles": tiers["far"]["triangles"],
                 "hero_triangles": tiers["hero"]["triangles"]}
    room_file = write(MODEL_DIR / f"{spec.name}.json", encode(room_data))
    far_file = write(MODEL_DIR / "far" / f"{spec.name}.json", encode(tiers["far"]))
    hero_file = write(MODEL_DIR / "hero" / f"{spec.name}.json.gz",
                      gzip.compress(encode(tiers["hero"]), compresslevel=9, mtime=0))
    return {**info, **room_file, "triangles": tiers["room"]["triangles"], "vertices": tiers["room"]["vertices"],
            "far": {**far_file, "triangles": tiers["far"]["triangles"], "hull": hulled},
            "hero": {**hero_file, "triangles": tiers["hero"]["triangles"], "vertices": tiers["hero"]["vertices"],
                     "encoding": "gzip"}}


def prune(names: set[str]) -> None:
    for folder, suffix in ((MODEL_DIR, ".json"), (MODEL_DIR / "far", ".json"), (MODEL_DIR / "hero", ".json.gz"),
                           (BLEND_DIR, ".blend")):
        for stale in sorted(folder.glob(f"*{suffix}")) if folder.exists() else []:
            if stale.name != "manifest.json" and stale.name[:-len(suffix)] not in names:
                stale.unlink()
    maps = MODEL_DIR / "maps"
    for stale in sorted(maps.glob("*.png")) if maps.exists() else []:
        if stale.name.split(".")[0] not in names:
            stale.unlink()


def tier_info(entry: dict[str, object], key: str) -> dict[str, object]:
    tier = entry[key]
    if not isinstance(tier, dict):
        raise ValueError(f"Invalid {key} tier for {entry['name']}")
    return tier


def main() -> None:
    global SPECS
    require_thread_cap()
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--only", default="", help="Comma-separated model names to rebuild")
    parser.add_argument("--missing", action="store_true", help="Resume interrupted exports without rebuilding published models")
    parser.add_argument("--family", default="", help="Comma-separated family modules to load and rebuild")
    args = parser.parse_args(argv)
    available = family_names()
    chosen = [n for n in args.family.split(",") if n]
    unknown_families = sorted(set(chosen) - set(available))
    if unknown_families:
        raise SystemExit(f"Unknown families: {', '.join(unknown_families)}")
    SPECS = load_specs(chosen or available)
    names = {spec.name for spec in SPECS}
    if len(names) != len(SPECS):
        raise SystemExit("Duplicate model names")
    wanted = [n for n in args.only.split(",") if n] or [spec.name for spec in SPECS]
    unknown = sorted(set(wanted) - names)
    if unknown:
        raise SystemExit(f"Unknown models: {', '.join(unknown)}")
    for spec in SPECS:
        if spec.tag is not None and spec.tag not in TAGS:
            raise SystemExit(f"{spec.name} has unknown tag {spec.tag}")
        if spec.category not in CATEGORIES:
            raise SystemExit(f"{spec.name} has unknown category {spec.category}")
    partial = bool(args.only or args.family or args.missing)
    MODEL_DIR.mkdir(parents=True, exist_ok=True)
    entries = existing(partial)
    failed = []
    for spec in SPECS:
        if spec.name not in wanted or (args.missing and spec.name in entries):
            continue
        try:
            entries[spec.name] = item = produce(spec)
        except (ValueError, RuntimeError) as exc:
            if not args.missing:
                raise
            print(f"FAILED {spec.name} {exc}", flush=True)
            failed.append(spec.name)
            continue
        hero, far = tier_info(item, "hero"), tier_info(item, "far")
        print(f"MODEL {spec.name} hero={hero['triangles']} room={item['triangles']} far={far['triangles']} "
              f"bytes={item['bytes']}/{far['bytes']}/{hero['bytes']} sha256={item['sha256']}", flush=True)
        publish({**existing(True), **entries} if partial else entries)
    if not partial:
        prune(names)
    publish({**existing(True), **entries} if partial else entries)
    if failed:
        raise RuntimeError(f"Export failed for {', '.join(failed)}")


def publish(entries: dict[str, dict[str, object]]) -> None:
    listed = sorted(entries.values(), key=order)
    signatures = (f"{item['name']}:{item['sha256']}:{tier_info(item, 'far')['sha256']}:"
                  f"{tier_info(item, 'hero')['sha256']};" for item in listed)
    digest = hashlib.sha256("".join(signatures).encode()).hexdigest()
    manifest = dict(format=LIBRARY, version=VERSION, generator="assets/blender/build_models.py",
                    blender=bpy.app.version_string, budgets=BUDGET, hero_cap=HERO_CAP, families=list(FAMILIES),
                    tags=list(TAGS), max_stretch=MAX_STRETCH, library_sha256=digest, models=listed, islands=ISLANDS)
    temporary = MODEL_DIR / "manifest.json.tmp"
    temporary.write_bytes(json.dumps(manifest, sort_keys=True, indent=1).encode() + b"\n")
    temporary.replace(MODEL_DIR / "manifest.json")

if __name__ == "__main__":
    main()
