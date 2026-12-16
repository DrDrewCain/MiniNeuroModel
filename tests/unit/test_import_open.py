import ast
import json
import os
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "assets" / "blender"))

import import_open

GOOD = {"name": "real_quad", "folder": "real_quad", "title": "A quadcopter", "licence": "Apache-2.0",
        "copyright": "Copyright 2020 Someone", "url": "https://example.org/quad", "category": "robot",
        "up": "+y", "front": "+x", "unit": "mm", "kinds": {"prop": "plastic", "motor": "metal"}}
MJCF = {"name": "real_humanoid", "kind": "mjcf", "folder": "menagerie/real_humanoid", "model": "humanoid.xml",
        "title": "A humanoid", "licence": "BSD-3-Clause", "licence_text": "real_humanoid.txt",
        "copyright": "Copyright (c) 2020 Someone", "url": "https://example.org/humanoid", "category": "robot",
        "up": "+z", "front": "+x", "attribution": "Base model theirs; the tote is ours."}


def det(m: import_open.Matrix3) -> float:
    (a, b, c), (d, e, f), (g, h, i) = m
    return a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)


def test_frame_maps_source_up_to_z_and_source_front_to_minus_y() -> None:
    assert import_open.frame("+z", "-y") == ((1., 0., 0.), (0., 1., 0.), (0., 0., 1.))
    m = import_open.frame("+y", "+x")
    assert import_open.apply(m, 1., (0., 1., 0.)) == (0., 0., 1.)
    assert import_open.apply(m, 1., (1., 0., 0.)) == (0., -1., 0.)
    assert det(m) == 1.
    assert import_open.apply(m, .001, (0., 2000., 0.)) == (0., 0., 2.)


@pytest.mark.parametrize("up,front", [("+y", "+y"), ("+y", "-y"), ("up", "+x"), ("+z", "+w")])
def test_frame_refuses_bad_axes(up: str, front: str) -> None:
    with pytest.raises(ValueError):
        import_open.frame(up, front)


def test_a_complete_source_parses() -> None:
    s = import_open.parse_source(GOOD)
    assert (s.name, s.unit, s.category, s.kinds) == ("real_quad", "mm", "robot", (("prop", "plastic"), ("motor", "metal")))
    assert import_open.kind_of(s, "Prop_front_left", "") == "plastic"
    assert import_open.kind_of(s, "body", "MotorMat") == "metal"
    assert import_open.kind_of(s, "body", "shell") == "plastic"


@pytest.mark.parametrize("change", [
    {"name": "Real Quad"}, {"folder": "../etc"}, {"folder": "/abs"}, {"licence": ""}, {"category": "weapon"},
    {"unit": "furlong"}, {"height": -1}, {"kinds": {"x": "carbon"}}, {"colour": "red"},
    {"maps": {"colour": "../../secret.png"}}, {"maps": {"colour": "sub/tex.png"}}, {"maps": {"albedo": "tex.png"}},
    {"maps": {"colour": "tex.exr"}}, {"up": "+x", "front": "+x"},
])
def test_bad_sources_are_refused(change: dict) -> None:
    with pytest.raises(ValueError):
        import_open.parse_source({**GOOD, **change})


def test_an_mjcf_source_parses() -> None:
    s = import_open.parse_source(MJCF)
    assert (s.kind, s.folder, s.model, s.licence_text) == ("mjcf", "menagerie/real_humanoid", "humanoid.xml",
                                                          "real_humanoid.txt")
    assert import_open.parse_source(GOOD).kind == "mesh"


@pytest.mark.parametrize("change", [
    {"kind": "urdf"}, {"model": "../humanoid.xml"}, {"model": "sub/humanoid.xml"}, {"model": "humanoid.txt"},
    {"model": ""}, {"folder": "a/b/c"}, {"folder": "a/../b"}, {"folder": "/menagerie/x"}, {"folder": "a//b"},
    {"licence_text": ""}, {"licence_text": "../licence.txt"}, {"licence_text": "licence.md"},
])
def test_bad_mjcf_sources_are_refused(change: dict) -> None:
    with pytest.raises(ValueError):
        import_open.parse_source({**MJCF, **change})


def test_mjcf_sources_need_their_licence_text() -> None:
    with pytest.raises(ValueError):
        import_open.parse_source({k: v for k, v in MJCF.items() if k != "licence_text"})


def test_mesh_sources_keep_a_single_folder() -> None:
    with pytest.raises(ValueError):
        import_open.parse_source({**GOOD, "folder": "menagerie/real_quad"})


def test_mjcf_sources_are_left_to_their_own_family() -> None:
    sources = [import_open.parse_source(GOOD), import_open.parse_source(MJCF)]
    assert [s.name for s in import_open.mesh_sources(sources)] == ["real_quad"]


def test_notice_carries_the_whole_licence_text(tmp_path: Path) -> None:
    lines = ["Copyright (c) 2020 Someone", "All rights reserved.", "", "THIS SOFTWARE IS PROVIDED \"AS IS\""]
    (tmp_path / "real_humanoid.txt").write_text("\n".join(lines) + "\n")
    text = import_open.notice([import_open.parse_source(MJCF)], tmp_path)
    assert "\n".join(f"    {line}" if line else "" for line in lines) + "\n" in text
    assert "Base model theirs; the tote is ours." in text and "BSD-3-Clause" in text


def test_mjcf_sources_count_as_downloaded_when_their_model_file_is_there(tmp_path: Path) -> None:
    source = import_open.parse_source(MJCF)
    assert not import_open.downloaded(source, tmp_path)
    (tmp_path / "menagerie" / "real_humanoid").mkdir(parents=True)
    (tmp_path / "menagerie" / "real_humanoid" / "humanoid.xml").write_text("<mujoco/>")
    assert import_open.downloaded(source, tmp_path)


def test_committed_licence_texts_start_with_their_copyright() -> None:
    for source in import_open.read_sources(ROOT / "assets" / "open_sources.json"):
        if not source.licence_text:
            continue
        lines = (ROOT / "assets" / "licences" / source.licence_text).read_text().splitlines()
        assert lines[0] == source.copyright


def test_duplicate_sources_are_refused() -> None:
    with pytest.raises(ValueError):
        import_open.parse_sources({"sources": [GOOD, GOOD]})


def test_only_plain_known_files_inside_the_folder_are_read(tmp_path: Path) -> None:
    folder = tmp_path / "src"
    folder.mkdir()
    for name in ("a.obj", "b.STL", "a.mtl", "tex.png", "run.py", "notes.txt"):
        (folder / name).write_text("x")
    (folder / "sub").mkdir()
    (folder / "sub" / "c.obj").write_text("x")
    outside = tmp_path / "outside.obj"
    outside.write_text("x")
    os.symlink(outside, folder / "link.obj")
    found = [p.name for p in import_open.safe_files(folder)]
    assert found == ["a.mtl", "a.obj", "b.STL", "tex.png"]
    assert [p.name for p in import_open.safe_files(folder, import_open.MESHES)] == ["a.obj", "b.STL"]
    assert import_open.safe_files(tmp_path / "missing") == []
    assert not import_open.inside(folder, folder / ".." / "outside.obj")


def test_part_names_become_safe_model_names() -> None:
    taken: dict = {}
    assert import_open.unique("FL_thigh.001", taken) == "fl_thigh_001"
    assert import_open.unique("FL thigh 001", taken) == "fl_thigh_001_2"
    assert import_open.safe_name("3rotor") == "p_3rotor"


def test_committed_notice_matches_the_committed_sources() -> None:
    sources = import_open.read_sources(ROOT / "assets" / "open_sources.json")
    assert (ROOT / "assets" / "NOTICE.open-models.md").read_text() == import_open.notice(sources)


def test_notice_lists_licence_and_copyright() -> None:
    text = import_open.notice([import_open.parse_source(GOOD)])
    assert "Apache-2.0" in text and "Copyright 2020 Someone" in text and "https://example.org/quad" in text


def literal(path: Path, name: str) -> object:
    for node in ast.parse(path.read_text()).body:
        if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == name for t in node.targets):
            return ast.literal_eval(node.value)
    raise AssertionError(name)


def test_family_budgets_match_the_exporter() -> None:
    family = ROOT / "assets" / "blender" / "families" / "open_models.py"
    exporter = ROOT / "assets" / "blender" / "build_models.py"
    assert literal(family, "BUDGET") == literal(exporter, "BUDGET")
    assert literal(family, "HERO_CAP") == literal(exporter, "HERO_CAP")


def test_sources_file_is_valid_json() -> None:
    assert isinstance(json.loads((ROOT / "assets" / "open_sources.json").read_text())["sources"], list)
