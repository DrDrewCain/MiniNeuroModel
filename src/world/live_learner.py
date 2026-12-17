from __future__ import annotations

import json
import math
import time
from dataclasses import asdict, dataclass, replace
from pathlib import Path

import numpy as np
import torch
from torch.nn import functional

from .jepa import SIGREG_POINTS, unit_directions
from .live_streams import FIRST, MEASURES, Stream, batch_moments, pool_counts, progress_stats, running_scale
from .motion import MOVING_STAGES
from .readouts import AHEAD, HORIZONS

DECAY = 1e-4
BETAS = (0.9, 0.999)
EPS = 1e-8
HEALTH_POOL = 1024
DIRECTION_SEED = 7_000_000
PARTS = ("encoder", "predictor", "decoder", "readout", "tents")
READOUT_PARTS = ("readout", "tents")
TENT_REACH = 3.0


@dataclass(frozen=True)
class Config:
    kind: str
    context: int
    frame: int = 96
    width: int = 256
    latent: int = 128
    readout: int = 64
    weight: float = 0.5
    directions: int = 256
    batch: int = 32
    through: bool = False
    watch: bool = True
    sigreg_batch: int = 0
    measures: tuple[str, ...] = MEASURES
    decode_now: bool = False
    tents: int = 0
    scale_latent: bool = False
    encoding: str = ""
    units: int = 0


@dataclass(frozen=True)
class StreamSet:
    frames: torch.Tensor
    host: np.ndarray
    pace: torch.Tensor
    truths: torch.Tensor
    valid: np.ndarray
    moving: np.ndarray
    pools: list[tuple[np.ndarray, np.ndarray]]
    moving_pools: list[tuple[np.ndarray, np.ndarray]]
    progress_mean: np.ndarray
    progress_spread: np.ndarray
    measures: tuple[str, ...]
    first: int


@dataclass
class Learner:
    config: Config
    seeds: list[int]
    rates: torch.Tensor
    readout_rates: torch.Tensor
    decodes: torch.Tensor
    params: dict[str, torch.Tensor]
    fixed: dict[str, torch.Tensor]
    first: dict[str, torch.Tensor]
    second: dict[str, torch.Tensor]
    steps: dict[str, np.ndarray]
    total: np.ndarray
    squares: np.ndarray
    seen: int
    forecasts: np.ndarray
    health: list[dict[str, object]]
    next_second: int
    latent_total: np.ndarray
    latent_squares: np.ndarray
    latent_seen: int
    lowest: np.ndarray
    highest: np.ndarray
    latent_lowest: np.ndarray
    latent_highest: np.ndarray


def chances_of(measures: tuple[str, ...]) -> list[int]:
    return [k for k, name in enumerate(measures) if not name.startswith("progress")]


def progress_of(measures: tuple[str, ...]) -> list[int]:
    return [k for k, name in enumerate(measures) if name.startswith("progress")]


def stream_set(streams: list[Stream], dtype: torch.dtype, device: torch.device, measures: tuple[str, ...] = MEASURES, first: int = FIRST) -> StreamSet:
    host = np.stack([s.frames for s in streams]).astype(np.float32)
    truths = np.stack([s.truths for s in streams])
    if truths.shape[-1] != len(measures):
        raise ValueError(f"the streams hold {truths.shape[-1]} truths but {len(measures)} measures are asked")
    valid = np.stack([s.valid for s in streams]) & (np.arange(host.shape[1])[None, :, None] >= first)
    moving = valid & np.isin(np.stack([s.stage for s in streams]), MOVING_STAGES) & np.isfinite(truths).all(axis=-1)
    stats = [progress_stats(replace(s, valid=v), tuple(progress_of(measures))) for s, v in zip(streams, valid, strict=True)]
    return StreamSet(frames=torch.tensor(host, dtype=dtype, device=device), host=host,
                     pace=torch.tensor(np.stack([s.pace for s in streams]), dtype=dtype, device=device),
                     truths=torch.tensor(np.nan_to_num(truths), dtype=dtype, device=device), valid=valid, moving=moving,
                     pools=[pool_counts(v) for v in valid], moving_pools=[pool_counts(v) for v in moving], progress_mean=np.stack([m for m, _ in stats]),
                     progress_spread=np.stack([s for _, s in stats]), measures=measures, first=first)


def layer_sizes(config: Config, decoding: bool) -> dict[str, list[int]]:
    inputs = config.context * config.frame
    read = inputs if config.kind == "raw" else config.latent
    sizes = {"readout": [read, config.readout, len(config.measures)]}
    if config.tents or config.encoding:
        sizes["tents"] = [read * (config.tents or config.units), len(config.measures)]
    if config.kind != "raw":
        sizes["encoder"] = [inputs, config.width, config.width, config.latent]
    if config.kind == "latent" and config.watch:
        sizes["predictor"] = [config.latent + 1, config.width, config.width, config.latent]
    if config.kind == "latent" and config.watch and decoding:
        sizes["decoder"] = [config.latent, config.width, config.frame]
    return sizes


def start_weights(sizes: list[int], seed: int) -> list[torch.Tensor]:
    generator = torch.Generator().manual_seed(seed)
    out = []
    for a, b in zip(sizes[:-1], sizes[1:], strict=True):
        bound = 1 / math.sqrt(a)
        out += [(torch.rand(a, b, generator=generator, dtype=torch.float64) * 2 - 1) * bound,
                (torch.rand(1, b, generator=generator, dtype=torch.float64) * 2 - 1) * bound]
    return out


def initial(sizes: dict[str, list[int]], seeds: list[int], dtype: torch.dtype, device: torch.device) -> dict[str, torch.Tensor]:
    out = {}
    for index, part in enumerate(PARTS):
        if part not in sizes:
            continue
        each = [start_weights(sizes[part], seed * 16 + index) for seed in seeds]
        for k in range(len(each[0])):
            out[f"{part}.{k // 2}.{'wb'[k % 2]}"] = torch.stack([w[k] for w in each]).to(dtype=dtype, device=device)
    return out


def create_learner(config: Config, data: StreamSet, seeds: list[int], rates: list[float], decodes: list[float], readout_rates: list[float] | None = None) -> Learner:
    if config.measures != data.measures:
        raise ValueError("the learner and the streams ask different measures")
    if data.first < config.context - 1:
        raise ValueError(f"the first moment has fewer than {config.context} seconds behind it")
    dtype, device = data.frames.dtype, data.frames.device
    weights = initial(layer_sizes(config, any(d > 0 for d in decodes)), seeds, dtype, device)
    learned = {k: v for k, v in weights.items() if not (config.kind == "frozen" and k.startswith("encoder"))}
    fixed = {k: v for k, v in weights.items() if k not in learned}
    starts, features = data.host.shape[0], data.host.shape[3]
    return Learner(config=config, seeds=list(seeds), rates=torch.tensor(rates, dtype=dtype, device=device),
                   readout_rates=torch.tensor(rates if readout_rates is None else readout_rates, dtype=dtype, device=device), decodes=torch.tensor(decodes, dtype=dtype, device=device),
                   params={k: v.requires_grad_(True) for k, v in learned.items()}, fixed=fixed, first={k: torch.zeros_like(v) for k, v in learned.items()},
                   second={k: torch.zeros_like(v) for k, v in learned.items()}, steps={p: np.zeros(starts, dtype=np.int64) for p in PARTS},
                   total=np.zeros((starts, features)), squares=np.zeros((starts, features)), seen=0,
                   forecasts=np.full(data.valid.shape + (len(config.measures),), np.nan, dtype=np.float32), health=[], next_second=0,
                   latent_total=np.zeros((starts, config.latent)), latent_squares=np.zeros((starts, config.latent)), latent_seen=0,
                   lowest=np.full((starts, features), np.inf), highest=np.full((starts, features), -np.inf),
                   latent_lowest=np.full((starts, config.latent), np.inf), latent_highest=np.full((starts, config.latent), -np.inf))


def adam_update(param: torch.Tensor, grad: torch.Tensor, first: torch.Tensor, second: torch.Tensor, rate: torch.Tensor, steps: np.ndarray,
                active: np.ndarray) -> torch.Tensor:
    shape = (-1,) + (1,) * (param.dim() - 1)
    on = torch.tensor(active, device=param.device).view(shape)
    first.copy_(torch.where(on, BETAS[0] * first + (1 - BETAS[0]) * grad, first))
    second.copy_(torch.where(on, BETAS[1] * second + (1 - BETAS[1]) * grad * grad, second))
    counted = np.maximum(steps, 1)
    early = torch.tensor(1 - BETAS[0] ** counted, dtype=param.dtype, device=param.device).view(shape)
    late = torch.tensor(np.sqrt(1 - BETAS[1] ** counted), dtype=param.dtype, device=param.device).view(shape)
    lr = rate.view(shape)
    updated = param * (1 - lr * DECAY) - (lr / early) * first / (second.sqrt() / late + EPS)
    return torch.where(on, updated, param)


def layers(weights: dict[str, torch.Tensor], part: str) -> list[tuple[torch.Tensor, torch.Tensor]]:
    count = sum(1 for k in weights if k.startswith(part + ".") and k.endswith(".w"))
    return [(weights[f"{part}.{k}.w"], weights[f"{part}.{k}.b"]) for k in range(count)]


def mlp(stack: list[tuple[torch.Tensor, torch.Tensor]], x: torch.Tensor) -> torch.Tensor:
    for index, (w, b) in enumerate(stack):
        x = torch.baddbmm(b, x, w)
        if index < len(stack) - 1:
            x = functional.gelu(x)
    return x


def sigreg_each(z: torch.Tensor, directions: torch.Tensor) -> torch.Tensor:
    t = SIGREG_POINTS.to(z)
    gaussian = torch.exp(-0.5 * t ** 2)
    projected = (z @ directions).unsqueeze(-1) * t
    real, imaginary = torch.cos(projected).mean(1), torch.sin(projected).mean(1)
    error = ((real - gaussian) ** 2 + imaginary ** 2) * gaussian
    out: torch.Tensor = (torch.trapezoid(error, t, dim=-1) * z.size(1)).mean(-1)
    return out


def scale_of(total: np.ndarray, squares: np.ndarray, seen: int, device: torch.device, dtype: torch.dtype) -> tuple[torch.Tensor, torch.Tensor]:
    mean, spread = running_scale(total, squares, seen)
    return torch.tensor(mean, dtype=dtype, device=device), torch.tensor(spread, dtype=dtype, device=device)


def scale_now(learner: Learner, device: torch.device, dtype: torch.dtype) -> tuple[torch.Tensor, torch.Tensor]:
    return scale_of(learner.total, learner.squares, learner.seen, device, dtype)


def gather(data: StreamSet, picked: np.ndarray, mean: torch.Tensor, spread: torch.Tensor, context: int) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor]:
    device = data.frames.device
    second = torch.as_tensor(picked[..., 0], device=device)
    machine = torch.as_tensor(picked[..., 1], device=device)
    starts = torch.arange(picked.shape[0], device=device)[:, None]
    seconds = second[..., None] + torch.arange(-context + 1, AHEAD + 1, device=device)
    window = data.frames[starts[..., None], seconds, machine[..., None]]
    scaled = (window - mean[:, None, None, :]) / spread[:, None, None, :]
    return scaled, data.pace[starts, second, machine], data.truths[starts, second, machine]


def inputs_at(window: torch.Tensor, context: int, offset: int) -> torch.Tensor:
    span = window.shape[2] - AHEAD
    piece = window[:, :, span - context + offset: span + offset]
    return piece.reshape(piece.shape[0], piece.shape[1], -1)


def features_of(learner: Learner, flat: torch.Tensor) -> torch.Tensor:
    if learner.config.kind == "raw":
        return flat
    weights = learner.fixed if learner.config.kind == "frozen" else learner.params
    z = mlp(layers(weights, "encoder"), flat)
    return z if learner.config.kind == "latent" and learner.config.through else z.detach()


def watch_losses(learner: Learner, window: torch.Tensor, pace: torch.Tensor, second: int, sample: torch.Tensor | None) -> torch.Tensor:
    config, weights = learner.config, learner.params
    encoder, predictor = layers(weights, "encoder"), layers(weights, "predictor")
    z = mlp(encoder, inputs_at(window, config.context, 0))
    rolled, kept = z, []
    for step in range(1, max(HORIZONS) + 1):
        rolled = rolled + mlp(predictor, torch.cat([rolled, pace.unsqueeze(-1)], dim=-1))
        if step in HORIZONS:
            kept.append(rolled)
    goals = mlp(encoder, torch.cat([inputs_at(window, config.context, k) for k in HORIZONS], dim=1))
    predicted = torch.cat(kept, dim=1)
    directions = unit_directions(config.latent, config.directions, torch.Generator().manual_seed(DIRECTION_SEED + second)).to(z)
    spread_from = z if sample is None else mlp(encoder, inputs_at(sample, config.context, 0))
    loss = (1 - config.weight) * ((predicted - goals) ** 2).mean(dim=(1, 2)) + config.weight * sigreg_each(spread_from, directions)
    if "decoder.0.w" in weights:
        loss = loss + decode_loss(learner, z, predicted, window)
    return loss


def decode_loss(learner: Learner, z: torch.Tensor, predicted: torch.Tensor, window: torch.Tensor) -> torch.Tensor:
    span = window.shape[2] - AHEAD
    decoded, targets = [predicted], [torch.cat([window[:, :, span - 1 + k] for k in HORIZONS], dim=1)]
    if learner.config.decode_now:
        decoded.append(z)
        targets.append(window[:, :, span - 1])
    out: torch.Tensor = learner.decodes * ((mlp(layers(learner.params, "decoder"), torch.cat(decoded, dim=1)) - torch.cat(targets, dim=1)) ** 2).mean(dim=(1, 2))
    return out


def tent_features(x: torch.Tensor, count: int) -> torch.Tensor:
    centres = torch.linspace(-TENT_REACH, TENT_REACH, count, dtype=x.dtype, device=x.device)
    width = 2 * TENT_REACH / (count - 1)
    held = x.clamp(-TENT_REACH, TENT_REACH).unsqueeze(-1)
    return torch.relu(1 - (held - centres).abs() / width).reshape(x.shape[0], x.shape[1], -1)


def note_latents(learner: Learner, z: torch.Tensor) -> None:
    found = z.detach().double().cpu().numpy()
    learner.latent_total += found.sum(axis=1)
    learner.latent_squares += (found ** 2).sum(axis=1)
    learner.latent_seen += found.shape[1]
    learner.latent_lowest = np.minimum(learner.latent_lowest, found.min(axis=1))
    learner.latent_highest = np.maximum(learner.latent_highest, found.max(axis=1))


def latent_scaled(learner: Learner, z: torch.Tensor) -> torch.Tensor:
    mean, spread = scale_of(learner.latent_total, learner.latent_squares, learner.latent_seen, z.device, z.dtype)
    return (z - mean[:, None, :]) / spread[:, None, :]


def range_features(u: torch.Tensor, encoding: str, units: int) -> torch.Tensor:
    if encoding == "thermometer":
        thresholds = (torch.arange(1, units + 1, dtype=u.dtype, device=u.device) - 0.5) / units
        return (u.unsqueeze(-1) > thresholds).to(u.dtype).reshape(u.shape[0], u.shape[1], -1)
    if encoding == "tents":
        centres = torch.arange(units, dtype=u.dtype, device=u.device) / (units - 1)
        return torch.relu(1 - (u.unsqueeze(-1) - centres).abs() * (units - 1)).reshape(u.shape[0], u.shape[1], -1)
    if encoding == "fourier":
        angles = torch.pi * u.unsqueeze(-1) * torch.arange(1, units // 2 + 1, dtype=u.dtype, device=u.device)
        return torch.cat([torch.sin(angles), torch.cos(angles)], dim=-1).reshape(u.shape[0], u.shape[1], -1)
    raise ValueError(f"no encoding named {encoding}")


def readout_range(learner: Learner, x: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor]:
    config = learner.config
    if config.kind == "raw":
        mean, spread = scale_of(learner.total, learner.squares, learner.seen, x.device, x.dtype)
        low = (torch.tensor(learner.lowest, dtype=x.dtype, device=x.device) - mean) / spread
        high = (torch.tensor(learner.highest, dtype=x.dtype, device=x.device) - mean) / spread
        return low.repeat(1, config.context), high.repeat(1, config.context)
    low = torch.tensor(learner.latent_lowest, dtype=x.dtype, device=x.device)
    high = torch.tensor(learner.latent_highest, dtype=x.dtype, device=x.device)
    if not config.scale_latent:
        return low, high
    mean, spread = scale_of(learner.latent_total, learner.latent_squares, learner.latent_seen, x.device, x.dtype)
    return (low - mean) / spread, (high - mean) / spread


def encoded(learner: Learner, x: torch.Tensor) -> torch.Tensor:
    low, high = readout_range(learner, x)
    u = ((x - low[:, None, :]) / (high - low).clamp(min=1e-6)[:, None, :]).clamp(0, 1)
    return range_features(u, learner.config.encoding, learner.config.units)


def readout_of(learner: Learner, features: torch.Tensor) -> torch.Tensor:
    config = learner.config
    x = latent_scaled(learner, features) if config.scale_latent and config.kind != "raw" else features
    out = mlp(layers(learner.params, "readout"), x)
    if config.tents:
        out = out + mlp(layers(learner.params, "tents"), tent_features(x, config.tents))
    if config.encoding:
        out = out + mlp(layers(learner.params, "tents"), encoded(learner, x))
    return out


def progress_now(data: StreamSet, second: int, like: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor]:
    return torch.tensor(data.progress_mean[:, second], dtype=like.dtype, device=like.device), torch.tensor(data.progress_spread[:, second], dtype=like.dtype,
                                                                                                         device=like.device)


def readout_losses(learner: Learner, data: StreamSet, window: torch.Tensor, truths: torch.Tensor, second: int) -> torch.Tensor:
    out = readout_of(learner, features_of(learner, inputs_at(window, learner.config.context, 0)))
    mean, spread = progress_now(data, second, out)
    chances, progress_columns = chances_of(learner.config.measures), progress_of(learner.config.measures)
    chance = (torch.sigmoid(out[..., chances]) - truths[..., chances]) ** 2
    progress = (out[..., progress_columns] - (truths[..., progress_columns] - mean[:, None, :]) / spread[:, None, :]) ** 2
    out_loss: torch.Tensor = torch.cat([chance, progress], dim=-1).mean(dim=(1, 2))
    return out_loss


def picks(learner: Learner, pools: list[tuple[np.ndarray, np.ndarray]], valid: np.ndarray, second: int, part: int,
          size: int = 0) -> tuple[np.ndarray, np.ndarray]:
    return draws(learner.seeds, size or learner.config.batch, pools, valid, second, part)


def draws(seeds: list[int], batch: int, pools: list[tuple[np.ndarray, np.ndarray]], valid: np.ndarray, second: int, part: int) -> tuple[np.ndarray, np.ndarray]:
    chosen, active = [], []
    for s, (order, counts) in enumerate(pools):
        uniforms = np.random.default_rng([seeds[s], second, part]).random(batch)
        found = batch_moments(order, counts, valid[s], second, uniforms)
        active.append(found is not None)
        chosen.append(found if found is not None else np.tile([[FIRST, 0]], (batch, 1)))
    return np.stack(chosen), np.array(active)


def mask(active: np.ndarray, like: torch.Tensor) -> torch.Tensor:
    return torch.tensor(active, dtype=like.dtype, device=like.device)


def learn(learner: Learner, data: StreamSet, second: int) -> None:
    watch_pick, watching = picks(learner, data.pools, data.valid, second, 0)
    read_pick, reading = picks(learner, data.moving_pools, data.moving, second, 1)
    if not watching.any():
        return
    mean, spread = scale_now(learner, data.frames.device, data.frames.dtype)
    for value in learner.params.values():
        value.grad = None
    window, _, truths = gather(data, read_pick, mean, spread, learner.config.context)
    loss = (readout_losses(learner, data, window, truths, second) * mask(reading, window)).sum()
    if learner.config.kind == "latent" and learner.config.watch:
        window, pace, _ = gather(data, watch_pick, mean, spread, learner.config.context)
        sample = None
        if learner.config.sigreg_batch:
            sample = gather(data, picks(learner, data.pools, data.valid, second, 2, learner.config.sigreg_batch)[0], mean, spread, learner.config.context)[0]
        loss = loss + (watch_losses(learner, window, pace, second, sample) * mask(watching, window)).sum()
    loss.backward()
    with torch.no_grad():
        for part in PARTS:
            learner.steps[part] += part_active(learner.config, part, watching, reading)
        for name, value in learner.params.items():
            part = name.split(".")[0]
            active = part_active(learner.config, part, watching, reading)
            grad = value.grad if value.grad is not None else torch.zeros_like(value)
            rates = learner.readout_rates if part in READOUT_PARTS else learner.rates
            value.copy_(adam_update(value.detach(), grad, learner.first[name], learner.second[name], rates, learner.steps[part], active))


def part_active(config: Config, part: str, watching: np.ndarray, reading: np.ndarray) -> np.ndarray:
    if part in READOUT_PARTS or (part == "encoder" and not config.watch):
        return reading
    return watching


def readout_loss_only(learner: Learner, data: StreamSet, second: int) -> torch.Tensor:
    read_pick, reading = picks(learner, data.moving_pools, data.moving, second, 1)
    mean, spread = scale_now(learner, data.frames.device, data.frames.dtype)
    window, _, truths = gather(data, read_pick, mean, spread, learner.config.context)
    return (readout_losses(learner, data, window, truths, second) * mask(reading, window)).sum()


def see(learner: Learner, data: StreamSet, second: int) -> None:
    now = data.host[:, second].astype(np.float64)
    learner.total += now.sum(axis=1)
    learner.squares += (now ** 2).sum(axis=1)
    learner.seen += now.shape[1]
    learner.lowest = np.minimum(learner.lowest, now.min(axis=1))
    learner.highest = np.maximum(learner.highest, now.max(axis=1))


@torch.no_grad()
def forecast(learner: Learner, data: StreamSet, second: int) -> None:
    if not data.valid[:, second].any():
        return
    context = learner.config.context
    mean, spread = scale_now(learner, data.frames.device, data.frames.dtype)
    window = data.frames[:, second - context + 1: second + 1].permute(0, 2, 1, 3)
    flat = ((window - mean[:, None, None, :]) / spread[:, None, None, :]).reshape(window.shape[0], window.shape[1], -1)
    features = features_of(learner, flat)
    if (learner.config.scale_latent or learner.config.encoding) and learner.config.kind != "raw":
        note_latents(learner, features)
    out = readout_of(learner, features)
    centre, scale = progress_now(data, second, out)
    chances, progress_columns = chances_of(learner.config.measures), progress_of(learner.config.measures)
    values = out.clone()
    values[..., chances] = torch.sigmoid(out[..., chances])
    values[..., progress_columns] = out[..., progress_columns] * scale[:, None, :] + centre[:, None, :]
    found = values.cpu().numpy().astype(np.float32)
    known = data.valid[:, second]
    learner.forecasts[:, second][known] = found[known]


def health_of(found: torch.Tensor) -> tuple[list[float], list[float]]:
    z = found.detach().cpu().double()
    centred = z - z.mean(dim=1, keepdim=True)
    values = torch.linalg.eigvalsh(centred.transpose(1, 2) @ centred).clamp(min=0).sqrt()
    ranks = []
    for row in values:
        if float(row.sum()) <= 1e-12:
            ranks.append(0.0)
            continue
        weights = row / row.sum()
        weights = weights[weights > 0]
        ranks.append(float(torch.exp(-(weights * weights.log()).sum())))
    return ranks, [float(v) for v in z.std(dim=1).mean(dim=1)]


@torch.no_grad()
def watch_health(learner: Learner, data: StreamSet, second: int) -> None:
    if learner.config.kind == "raw" or (second + 1) % 60 != 0 or second - AHEAD < 0:
        return
    weights = learner.fixed if learner.config.kind == "frozen" else learner.params
    mean, spread = scale_now(learner, data.frames.device, data.frames.dtype)
    ranks, spreads = [], []
    for s, (order, counts) in enumerate(data.pools):
        recent = order[: counts[second - AHEAD + 1]][-HEALTH_POOL:]
        if len(recent) < 2:
            ranks.append(math.nan)
            spreads.append(math.nan)
            continue
        window, _, _ = gather(_single(data, s), recent[None], mean[s: s + 1], spread[s: s + 1], learner.config.context)
        z = mlp([(w[s: s + 1], b[s: s + 1]) for w, b in layers(weights, "encoder")], inputs_at(window, learner.config.context, 0))
        rank, spread_now = health_of(z)
        ranks.append(rank[0])
        spreads.append(spread_now[0])
    learner.health.append({"minute": (second + 1) // 60, "rank": ranks, "spread": spreads})


def _single(data: StreamSet, s: int) -> StreamSet:
    return StreamSet(frames=data.frames[s: s + 1], host=data.host[s: s + 1], pace=data.pace[s: s + 1], truths=data.truths[s: s + 1], valid=data.valid[s: s + 1],
                     moving=data.moving[s: s + 1], pools=data.pools[s: s + 1], moving_pools=data.moving_pools[s: s + 1],
                     progress_mean=data.progress_mean[s: s + 1], progress_spread=data.progress_spread[s: s + 1], measures=data.measures, first=data.first)


def watch_second(learner: Learner, data: StreamSet, second: int) -> None:
    see(learner, data, second)
    forecast(learner, data, second)
    learn(learner, data, second)
    watch_health(learner, data, second)
    learner.next_second = second + 1


def watch_until(learner: Learner, data: StreamSet, end: int, budget: float) -> None:
    began = time.monotonic()
    while learner.next_second < end and time.monotonic() - began < budget:
        watch_second(learner, data, learner.next_second)


def final_weights(learner: Learner, picked: list[int]) -> dict[str, torch.Tensor]:
    return {name: value.detach()[picked].cpu() for name, value in {**learner.fixed, **learner.params}.items()}


def save_learner(learner: Learner, path: Path) -> None:
    path.mkdir(parents=True, exist_ok=True)
    state = {"config": asdict(learner.config), "seeds": learner.seeds, "rates": learner.rates.cpu(), "readout_rates": learner.readout_rates.cpu(), "decodes": learner.decodes.cpu(),
             "params": {k: v.detach().cpu() for k, v in learner.params.items()}, "fixed": {k: v.cpu() for k, v in learner.fixed.items()},
             "first": {k: v.cpu() for k, v in learner.first.items()}, "second": {k: v.cpu() for k, v in learner.second.items()},
             "steps": {k: v.tolist() for k, v in learner.steps.items()}, "total": learner.total, "squares": learner.squares, "seen": learner.seen,
             "health": json.dumps(learner.health), "next_second": learner.next_second, "latent_total": learner.latent_total, "latent_squares": learner.latent_squares,
             "latent_seen": learner.latent_seen, "lowest": learner.lowest, "highest": learner.highest, "latent_lowest": learner.latent_lowest,
             "latent_highest": learner.latent_highest}
    torch.save(state, path / "state.tmp")
    np.save(path / "forecasts.tmp.npy", learner.forecasts)
    (path / "forecasts.tmp.npy").replace(path / "forecasts.npy")
    (path / "state.tmp").replace(path / "state.pt")


def load_learner(path: Path, data: StreamSet) -> Learner:
    state = torch.load(path / "state.pt", weights_only=False)
    dtype, device = data.frames.dtype, data.frames.device

    def moved(found: dict[str, torch.Tensor]) -> dict[str, torch.Tensor]:
        return {k: v.to(dtype=dtype, device=device) for k, v in found.items()}

    config = Config(**state["config"])
    starts = len(state["seeds"])
    return Learner(config=config, seeds=list(state["seeds"]), rates=state["rates"].to(dtype=dtype, device=device),
                   readout_rates=state.get("readout_rates", state["rates"]).to(dtype=dtype, device=device),
                   decodes=state["decodes"].to(dtype=dtype, device=device), params={k: v.requires_grad_(True) for k, v in moved(state["params"]).items()},
                   fixed=moved(state["fixed"]), first=moved(state["first"]), second=moved(state["second"]),
                   steps={k: np.array(v, dtype=np.int64) for k, v in state["steps"].items()}, total=np.asarray(state["total"]),
                   squares=np.asarray(state["squares"]), seen=int(state["seen"]), forecasts=np.load(path / "forecasts.npy"),
                   health=list(json.loads(state["health"])), next_second=int(state["next_second"]),
                   latent_total=np.asarray(state.get("latent_total", np.zeros((starts, config.latent)))),
                   latent_squares=np.asarray(state.get("latent_squares", np.zeros((starts, config.latent)))), latent_seen=int(state.get("latent_seen", 0)),
                   lowest=np.asarray(state.get("lowest", np.full(np.shape(state["total"]), np.inf))),
                   highest=np.asarray(state.get("highest", np.full(np.shape(state["total"]), -np.inf))),
                   latent_lowest=np.asarray(state.get("latent_lowest", np.full((starts, config.latent), np.inf))),
                   latent_highest=np.asarray(state.get("latent_highest", np.full((starts, config.latent), -np.inf))))
