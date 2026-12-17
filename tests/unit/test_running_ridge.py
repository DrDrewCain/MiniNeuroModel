from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import numpy as np
import pytest

from src.world.running_ridge import (CAP, WINDOWS, count_switches, create_bank, fit_window, learn_lessons, predict_bank, predict_fit, ridge_forecasts)

ROOT = Path(__file__).resolve().parents[2]


def lessons(count: int, seed: int) -> tuple[np.ndarray, np.ndarray]:
    random = np.random.default_rng(seed)
    xs = random.normal(size=(count, 5))
    xs[:, 2] = 1.5
    xs[:, 3] = (random.random(count) < 0.3).astype(float)
    xs[: count // 3, 4] = 0.0
    ys = ((xs[:, 0] + 0.5 * xs[:, 3] + 0.3 * random.normal(size=count)) > 0.2).astype(float)
    return xs, ys


def page_learner(tmp_path: Path, xs: np.ndarray, ys: np.ndarray, probe: np.ndarray) -> list[tuple[list[float | None], float]]:
    script = tmp_path / "page.mjs"
    script.write_text(
        f'import {{readFileSync}} from "node:fs";\n'
        f'import {{createBank,learnBank,predictBank}} from "{(ROOT / "scripts" / "live_learner.js").as_posix()}";\n'
        'const {xs,ys,probe}=JSON.parse(readFileSync(process.argv[2],"utf8")),bank=createBank(),out=[];\n'
        'xs.forEach((x,i)=>{const each=learnBank(bank,Float64Array.from(x),Float64Array.from([ys[i],0]),i);'
        'out.push({each:each.map(p=>p?p[0]:null),pred:predictBank(bank,Float64Array.from(probe))[0]});});\n'
        'console.log(JSON.stringify(out));\n')
    data = tmp_path / "lessons.json"
    data.write_text(json.dumps({"xs": xs.tolist(), "ys": ys.tolist(), "probe": probe.tolist()}))
    rows = json.loads(subprocess.run(["node", str(script), str(data)], capture_output=True, text=True, check=True).stdout)
    return [([None if e is None else float(e) for e in row["each"]], float(row["pred"])) for row in rows]


@pytest.mark.skipif(shutil.which("node") is None, reason="needs node to run the page's learner")
def test_the_port_gives_the_page_learner_s_forecasts_lesson_by_lesson(tmp_path: Path) -> None:
    xs, ys = lessons(130, 3)
    probe = np.array([0.4, -0.2, 1.5, 1.0, 0.7])
    page = page_learner(tmp_path, xs, ys, probe)
    bank = create_bank()
    for k in range(len(xs)):
        before = [predict_fit(fit, xs[k: k + 1])[0] if fit is not None else None for fit in bank.fits]
        learn_lessons(bank, xs[k: k + 1], ys[k: k + 1])
        found = predict_bank(bank, probe[None])
        assert found is not None
        each, pred = page[k]
        assert [b is None for b in before] == [e is None for e in each]
        assert np.allclose([b for b in before if b is not None], [e for e in each if e is not None], atol=1e-9)
        assert abs(float(found[0]) - pred) < 1e-9


def test_a_fit_drops_constant_inputs_and_picks_its_strength_by_leave_one_out_error() -> None:
    xs, ys = lessons(60, 4)
    fit = fit_window(xs, ys)
    assert fit is not None
    assert fit.scale[2] == 0.0 and fit.mean[2] == 1.5
    rows = np.where(fit.scale > 0, (xs - fit.mean) / np.where(fit.scale > 0, fit.scale, 1.0), 0.0)
    gram, centred, varying = rows @ rows.T, ys - ys.mean(), int((fit.scale > 0).sum())
    held = []
    for ratio in (0.01, 1.0, 100.0):
        inverse = np.linalg.inv(gram + ratio * varying * np.eye(len(xs)))
        alpha = inverse @ centred
        held.append(float(np.mean((alpha / np.diag(inverse)) ** 2)))
    assert fit.chosen == int(np.argmin(held))
    assert fit_window(np.zeros((0, 5)), np.zeros(0)) is None


def test_the_bank_keeps_the_last_300_lessons_and_fits_its_three_windows_on_the_newest() -> None:
    xs, ys = lessons(CAP + 25, 5)
    bank = create_bank()
    for k in range(0, len(xs), 5):
        learn_lessons(bank, xs[k: k + 5], ys[k: k + 5])
    assert len(bank.inputs) == CAP and np.array_equal(np.stack(bank.inputs), xs[-CAP:])
    probe = xs[:3]
    for fit, window in zip(bank.fits, WINDOWS, strict=True):
        alone = fit_window(xs[-window:], ys[-window:])
        assert fit is not None and alone is not None
        assert np.allclose(predict_fit(fit, probe), predict_fit(alone, probe))


def test_a_second_s_lessons_are_scored_against_the_fits_from_before_that_second_and_refitted_once() -> None:
    xs, ys = lessons(40, 6)
    bank = create_bank()
    learn_lessons(bank, xs[:30], ys[:30])
    before = [predict_fit(fit, xs[30:34]) for fit in bank.fits if fit is not None]
    learn_lessons(bank, xs[30:34], ys[30:34])
    for k, found in enumerate(before):
        assert np.allclose(bank.misses[k][-4:], found - ys[30:34])
    assert all(len(m) <= 40 for m in bank.misses)
    assert predict_bank(create_bank(), xs[:2]) is None


def test_the_count_by_signal_is_one_switch_for_each_pair_of_signal_and_second_closed() -> None:
    closed = np.array([[0.0, 17.0], [18.0, 32.0]])
    signal = np.array([[True, False], [True, True]])
    found = count_switches(closed, signal)
    assert found.shape == (2, 2, 66)
    assert np.array_equal(found.sum(axis=-1), np.ones((2, 2)))
    assert found[0, 0, 33] == 1 and found[0, 1, 17] == 1 and found[1, 0, 33 + 18] == 1 and found[1, 1, 65] == 1


def test_forecasts_come_only_at_asked_moments_clipped_to_chances_and_use_no_lesson_younger_than_8_s() -> None:
    random = np.random.default_rng(7)
    seconds, machines = 120, 3
    frames = random.normal(size=(seconds, machines, 4))
    asked = random.random((seconds, machines)) < 0.6
    truths = (frames[..., 0] > 0).astype(float)
    found = ridge_forecasts(lambda second: frames[second], asked, truths, 0)
    assert np.isnan(found[~asked]).all()
    assert np.isfinite(found[asked][found[asked] == found[asked]]).all() and np.nanmin(found) >= 0 and np.nanmax(found) <= 1
    assert np.isnan(found[:8]).all() and np.isfinite(found[60][asked[60]]).all()
    changed = truths.copy()
    changed[93:] = 1 - changed[93:]
    again = ridge_forecasts(lambda second: frames[second], asked, changed, 0)
    assert np.array_equal(np.nan_to_num(found[:101], nan=-1), np.nan_to_num(again[:101], nan=-1))
    assert not np.array_equal(np.nan_to_num(found[101:], nan=-1), np.nan_to_num(again[101:], nan=-1))
