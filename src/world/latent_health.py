from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import torch

from .trips import Matrix

FRAME = 96


@dataclass(frozen=True)
class Setting:
    context: int
    width: int
    latent: int
    weight: float


@dataclass(frozen=True)
class Health:
    setting: Setting
    rank: float
    present: float
    raw_present: float


@dataclass(frozen=True)
class Pca:
    mean: Matrix
    components: Matrix

    def apply(self, rows: Matrix) -> Matrix:
        out: Matrix = (rows - self.mean) @ self.components.T
        return out


FIRST_SETTINGS = (Setting(4, 256, 64, 0.05), Setting(4, 256, 64, 0.2), Setting(4, 256, 64, 0.5))


RANK_NEEDED = 16.0
SHARE_OF_RAW = 0.9
NEAR_TIE = 0.01


def healthy(found: Health) -> bool:
    return found.rank >= RANK_NEEDED and found.present >= SHARE_OF_RAW * found.raw_present


def encoder_weights(setting: Setting) -> int:
    inputs, width, latent = setting.context * FRAME, setting.width, setting.latent
    return inputs * width + width + width * width + width + width * latent + latent


def best_weight(results: list[Health]) -> float:
    first = [r for r in results if r.setting in FIRST_SETTINGS]
    ranked = [r for r in first if r.rank >= RANK_NEEDED] or first
    return max(ranked, key=lambda r: r.present).setting.weight


SIZES = ((256, 128), (512, 128))
CONTEXTS = (2, 1)


def second_settings(first: list[Health]) -> list[Setting]:
    weight = best_weight(first)
    return [Setting(4, width, latent, weight) for width, latent in SIZES] + [Setting(context, 256, 64, weight) for context in CONTEXTS]


def present_of(results: list[Health], setting: Setting) -> float:
    return max(r.present for r in results if r.setting == setting)


def last_setting(results: list[Health]) -> Setting:
    weight = best_weight(results)
    width, latent = max(SIZES, key=lambda size: present_of(results, Setting(4, size[0], size[1], weight)))
    context = max(CONTEXTS, key=lambda c: present_of(results, Setting(c, 256, 64, weight)))
    return Setting(context, width, latent, weight)


def chosen_setting(results: list[Health]) -> Setting | None:
    passed = [r for r in results if healthy(r)]
    if not passed:
        return None
    top = max(r.present for r in passed)
    near = [r for r in passed if r.present >= top - NEAR_TIE]
    return min(near, key=lambda r: (encoder_weights(r.setting), -r.present)).setting


def mean_r2(predicted: Matrix, measured: Matrix) -> float:
    spread = ((measured - measured.mean(0)) ** 2).sum(0)
    keep = spread > 1e-9
    return float(np.mean(1 - ((predicted - measured) ** 2).sum(0)[keep] / spread[keep]))


def rounded_rows(weight: torch.Tensor) -> torch.Tensor:
    largest = weight.abs().amax(dim=1, keepdim=True)
    step = torch.where(largest > 0, largest / 127, torch.ones_like(largest))
    out: torch.Tensor = torch.round(weight / step) * step
    return out


def fit_pca(rows: Matrix, width: int) -> Pca:
    mean = rows.mean(axis=0)
    _, _, directions = np.linalg.svd(rows - mean, full_matrices=False)
    return Pca(mean=mean, components=directions[:width])


def fact_r2(predicted: Matrix, measured: Matrix) -> list[float | None]:
    spread = ((measured - measured.mean(0)) ** 2).sum(0)
    error = ((predicted - measured) ** 2).sum(0)
    return [float(1 - e / v) if v > 1e-9 else None for e, v in zip(error, spread, strict=True)]
