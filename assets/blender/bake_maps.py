from __future__ import annotations

import math
from pathlib import Path
from typing import Callable

import bpy
import numpy as np

from blender_threads import THREADS
from minimac_kit import PARTS, Model, srgb

SAMPLES = {"DIFFUSE": 4, "ROUGHNESS": 4, "EMIT": 1}
MARGIN = 6
UV_ANGLE = math.radians(60.)
UV_GAP = .004


def luma(color: str) -> float:
    r, g, b = srgb(color)
    return (.2126 * r + .7152 * g + .0722 * b) / 255


def finish_of(model: Model, part: str, color: str) -> str:
    if color in model.finish:
        return model.finish[color]
    if PARTS[part].get("emissive"):
        return "flat"
    if part == "metal":
        return "brushed" if luma(color) > .45 else "anodised"
    return {"rubber": "rubber", "glass": "smudge", "clear": "smudge", "paint": "paint"}.get(part, "grain")


def coords(tree: bpy.types.NodeTree, scale: tuple[float, float, float]) -> bpy.types.NodeSocket:
    source = tree.nodes.new("ShaderNodeTexCoord")
    mapping = tree.nodes.new("ShaderNodeMapping")
    mapping.inputs["Scale"].default_value = scale
    tree.links.new(source.outputs["Object"], mapping.inputs["Vector"])
    return mapping.outputs["Vector"]


def noise(tree: bpy.types.NodeTree, scale: tuple[float, float, float], detail: float = 4.) -> bpy.types.NodeSocket:
    node = tree.nodes.new("ShaderNodeTexNoise")
    node.inputs["Scale"].default_value = 1.
    node.inputs["Detail"].default_value = detail
    tree.links.new(coords(tree, scale), node.inputs["Vector"])
    return node.outputs["Fac"]


def remap(tree: bpy.types.NodeTree, value: bpy.types.NodeSocket, lo: float, hi: float) -> bpy.types.NodeSocket:
    node = tree.nodes.new("ShaderNodeMapRange")
    node.inputs["To Min"].default_value = lo
    node.inputs["To Max"].default_value = hi
    tree.links.new(value, node.inputs["Value"])
    return node.outputs["Result"]


def weave(tree: bpy.types.NodeTree, pitch: float) -> bpy.types.NodeSocket:
    checker = tree.nodes.new("ShaderNodeTexChecker")
    checker.inputs["Scale"].default_value = 1.
    checker.inputs["Color1"].default_value = (1., 1., 1., 1.)
    checker.inputs["Color2"].default_value = (0., 0., 0., 1.)
    tree.links.new(coords(tree, (1 / pitch, 1 / pitch, 1 / pitch)), checker.inputs["Vector"])
    across = []
    for direction in ("X", "Y"):
        wave = tree.nodes.new("ShaderNodeTexWave")
        wave.bands_direction = direction
        wave.inputs["Scale"].default_value = 1.
        tree.links.new(coords(tree, (2 / pitch, 2 / pitch, 2 / pitch)), wave.inputs["Vector"])
        across.append(wave.outputs["Fac"])
    mix = tree.nodes.new("ShaderNodeMix")
    mix.data_type = "FLOAT"
    tree.links.new(checker.outputs["Fac"], mix.inputs["Factor"])
    tree.links.new(across[0], mix.inputs["A"])
    tree.links.new(across[1], mix.inputs["B"])
    return mix.outputs["Result"]


def pattern(tree: bpy.types.NodeTree, finish: str) -> tuple[bpy.types.NodeSocket | None, float, float]:
    if finish == "carbon":
        return weave(tree, .006), .78, .1
    if finish == "brushed":
        return noise(tree, (2400., 2400., 18.), 6.), .9, .08
    if finish == "anodised":
        return noise(tree, (1400., 1400., 1400.), 3.), .94, .05
    if finish == "rubber":
        return noise(tree, (2600., 2600., 2600.), 5.), .9, .06
    if finish == "smudge":
        return noise(tree, (22., 22., 22.), 3.), .97, .3
    if finish == "paint":
        return noise(tree, (700., 700., 700.), 4.), .97, .06
    if finish == "grain":
        return noise(tree, (3200., 3200., 3200.), 4.), .95, .05
    return None, 1., 0.


def material(model: Model, part: str, color: str) -> bpy.types.Material:
    made = bpy.data.materials.new(f"MM_bake_{part}_{color[1:]}")
    made.use_nodes = True
    tree = made.node_tree
    shader = tree.nodes.get("Principled BSDF")
    props = PARTS[part]
    roughness, metalness = float(props["roughness"]), float(props["metalness"])
    found, floor, spread = pattern(tree, finish_of(model, part, color))
    shader.inputs["Metallic"].default_value = metalness
    shader.inputs["Roughness"].default_value = roughness
    shader.inputs["Base Color"].default_value = (1., 1., 1., 1.)
    made["minimac_metal"] = metalness
    if found is None:
        return made
    tree.links.new(remap(tree, found, floor, 1.), shader.inputs["Base Color"])
    tree.links.new(remap(tree, found, max(0., roughness - spread), min(1., roughness + spread)), shader.inputs["Roughness"])
    return made


def unwrap(obj: bpy.types.Object) -> None:
    for other in bpy.context.view_layer.objects:
        other.select_set(False)
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=UV_ANGLE, island_margin=UV_GAP, area_weight=0., correct_aspect=True,
                             scale_to_bounds=False)
    bpy.ops.object.mode_set(mode="OBJECT")


def copy_uvs(model: Model, mesh: bpy.types.Mesh) -> None:
    source = mesh.uv_layers.active.data
    target = model.bm.loops.layers.uv.get("uv") or model.bm.loops.layers.uv.new("uv")
    index = 0
    for face in model.bm.faces:
        for loop in face.loops:
            loop[target].uv = source[index].uv
            index += 1


def target(mesh: bpy.types.Mesh, name: str, size: int, colour: bool) -> bpy.types.Image:
    image = bpy.data.images.new(name, size, size, alpha=False)
    image.colorspace_settings.name = "sRGB" if colour else "Non-Color"
    for made in mesh.materials:
        node = made.node_tree.nodes.new("ShaderNodeTexImage")
        node.image = image
        made.node_tree.nodes.active = node
    return image


def bake_pass(mesh: bpy.types.Mesh, name: str, size: int, kind: str, colour: bool = False,
              prepare: Callable[[], None] | None = None) -> bpy.types.Image:
    image = target(mesh, name, size, colour)
    bpy.context.scene.cycles.samples = SAMPLES[kind]
    if prepare is not None:
        prepare()
    if kind == "DIFFUSE":
        bpy.ops.object.bake(type=kind, pass_filter={"COLOR"}, margin=MARGIN)
    else:
        bpy.ops.object.bake(type=kind, margin=MARGIN)
    return image


def metal_emission(mesh: bpy.types.Mesh) -> Callable[[], None]:
    def prepare() -> None:
        for made in mesh.materials:
            shader = made.node_tree.nodes.get("Principled BSDF")
            value = float(made.get("minimac_metal", 0.))
            shader.inputs["Emission Color"].default_value = (value, value, value, 1.)
            shader.inputs["Emission Strength"].default_value = 1.
    return prepare


def pixels(image: bpy.types.Image) -> np.ndarray:
    data: np.ndarray = np.empty(image.size[0] * image.size[1] * 4, dtype=np.float32)
    image.pixels.foreach_get(data)
    return data.reshape(-1, 4)


def save(image: bpy.types.Image, path: Path) -> str:
    path.parent.mkdir(parents=True, exist_ok=True)
    image.filepath_raw = str(path)
    image.file_format = "PNG"
    image.save()
    return str(path)


def packed(name: str, rough: bpy.types.Image, metal: bpy.types.Image) -> bpy.types.Image:
    size = rough.size[0]
    image = bpy.data.images.new(name, size, size, alpha=False)
    image.colorspace_settings.name = "Non-Color"
    out: np.ndarray = np.ones((size * size, 4), dtype=np.float32)
    out[:, 1], out[:, 2] = pixels(rough)[:, 0], pixels(metal)[:, 0]
    image.pixels.foreach_set(out.ravel())
    return image


def configure(scene: bpy.types.Scene) -> dict[str, object]:
    kept = {"engine": scene.render.engine, "samples": scene.cycles.samples}
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.render.threads_mode = "FIXED"
    scene.render.threads = THREADS
    scene.cycles.seed = 7
    return kept


def bake(model: Model, stem: str, folder: Path, size: int) -> dict[str, str]:
    scene = bpy.context.scene
    kept = configure(scene)
    mesh = bpy.data.meshes.new(f"MM_bake_{stem}")
    model.bm.to_mesh(mesh)
    for part, color in model.keys:
        mesh.materials.append(material(model, part, color))
    obj = bpy.data.objects.new(f"MM_bake_{stem}", mesh)
    scene.collection.objects.link(obj)
    images: list[bpy.types.Image] = []
    try:
        unwrap(obj)
        copy_uvs(model, mesh)
        colour = bake_pass(mesh, f"{stem}_colour", size, "DIFFUSE", colour=True)
        rough = bake_pass(mesh, f"{stem}_rough", size, "ROUGHNESS")
        metal = bake_pass(mesh, f"{stem}_metal", size, "EMIT", prepare=metal_emission(mesh))
        orm = packed(f"{stem}_orm", rough, metal)
        images = [colour, rough, metal, orm]
        return {"colour": save(colour, folder / f"{stem}.colour.png"), "orm": save(orm, folder / f"{stem}.orm.png")}
    finally:
        scene.collection.objects.unlink(obj)
        bpy.data.objects.remove(obj)
        for made in list(mesh.materials):
            bpy.data.materials.remove(made)
        bpy.data.meshes.remove(mesh)
        for image in images:
            bpy.data.images.remove(image)
        scene.render.engine = str(kept["engine"])
        scene.cycles.samples = int(str(kept["samples"]))
