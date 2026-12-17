from __future__ import annotations

import time
from dataclasses import asdict, dataclass
from pathlib import Path

import numpy as np
import torch

from .live_learner import StreamSet, adam_update, chances_of, draws, gather, layers, mask, mlp, progress_of, scale_of, start_weights
from .live_streams import EVENTS
from .readouts import AHEAD, HORIZONS

PARTS = ("memory", "predictor", "readout")


@dataclass(frozen=True)
class MemoryConfig:
    frame: int = 96
    memory: int = 64
    width: int = 256
    readout: int = 64
    unroll: int = 32
    batch: int = 32
    watch: bool = True
    through: bool = False
    measures: tuple[str, ...] = (EVENTS[1],)
    warmup: int = 0
    chrono: int = 0
    history_from: int = 0


@dataclass
class MemoryLearner:
    config: MemoryConfig
    seeds: list[int]
    rates: torch.Tensor
    memory_rates: torch.Tensor
    params: dict[str, torch.Tensor]
    fixed: dict[str, torch.Tensor]
    first: dict[str, torch.Tensor]
    second: dict[str, torch.Tensor]
    steps: dict[str, np.ndarray]
    total: np.ndarray
    squares: np.ndarray
    seen: int
    states: torch.Tensor
    forecasts: np.ndarray
    fresh: np.ndarray
    next_second: int


def chains_of(config: MemoryConfig) -> dict[str, list[list[int]]]:
    joined = config.frame + config.memory
    chains = {"memory": [[joined, 2 * config.memory], [joined, config.memory]], "readout": [[joined, config.readout, len(config.measures)]]}
    if config.watch:
        chains["predictor"] = [[joined, config.width, len(HORIZONS) * config.frame]]
    return chains


def memory_weights(config: MemoryConfig, seeds: list[int], dtype: torch.dtype, device: torch.device) -> dict[str, torch.Tensor]:
    out = {}
    for index, part in enumerate(PARTS):
        found = chains_of(config).get(part, [])
        each: list[list[torch.Tensor]] = [[] for _ in seeds]
        for c, chain in enumerate(found):
            for s, seed in enumerate(seeds):
                each[s] += start_weights(chain, seed * 64 + index * 8 + c)
        for k in range(len(each[0]) if each else 0):
            out[f"{part}.{k // 2}.{'wb'[k % 2]}"] = torch.stack([w[k] for w in each]).to(dtype=dtype, device=device)
    if config.chrono:
        out["memory.0.b"][:, 0, : config.memory] = chrono_biases(config, seeds).to(dtype=dtype, device=device)
    return out


def chrono_biases(config: MemoryConfig, seeds: list[int]) -> torch.Tensor:
    found = []
    for seed in seeds:
        shares = (torch.arange(config.memory, dtype=torch.float64) + torch.rand(config.memory, generator=torch.Generator().manual_seed(seed * 64 + 63),
                                                                                 dtype=torch.float64)) / config.memory
        found.append(-torch.log(1 + shares * (config.chrono - 2)))
    return torch.stack(found)


def create_memory_learner(config: MemoryConfig, data: StreamSet, seeds: list[int], rates: list[float], memory_rates: list[float] | None = None) -> MemoryLearner:
    if config.measures != data.measures or progress_of(config.measures):
        raise ValueError("the memory learner asks chances only, and the same ones as the streams")
    if data.first < config.unroll + config.warmup - 1:
        raise ValueError(f"the first moment has fewer than {config.unroll + config.warmup} seconds behind it")
    dtype, device = data.frames.dtype, data.frames.device
    weights = memory_weights(config, seeds, dtype, device)
    learned = {k: v for k, v in weights.items() if config.watch or config.through or not k.startswith("memory")}
    fixed = {k: v for k, v in weights.items() if k not in learned}
    starts, seconds, machines, features = data.host.shape
    return MemoryLearner(config=config, seeds=list(seeds), rates=torch.tensor(rates, dtype=dtype, device=device),
                         memory_rates=torch.tensor(rates if memory_rates is None else memory_rates, dtype=dtype, device=device), params={k: v.requires_grad_(True) for k, v in learned.items()}, fixed=fixed, first={k: torch.zeros_like(v) for k, v in learned.items()},
                         second={k: torch.zeros_like(v) for k, v in learned.items()}, steps={p: np.zeros(starts, dtype=np.int64) for p in PARTS},
                         total=np.zeros((starts, features)), squares=np.zeros((starts, features)), seen=0,
                         states=torch.zeros((starts, seconds + 1, machines, config.memory), dtype=dtype, device=device),
                         forecasts=np.full(data.valid.shape + (len(config.measures),), np.nan, dtype=np.float32),
                         fresh=np.full(data.valid.shape + (len(config.measures),), np.nan, dtype=np.float32), next_second=0)


def weights_of(learner: MemoryLearner) -> dict[str, torch.Tensor]:
    return {**learner.fixed, **learner.params}


def cell(weights: dict[str, torch.Tensor], memory: torch.Tensor, now: torch.Tensor) -> torch.Tensor:
    gates = torch.sigmoid(torch.baddbmm(weights["memory.0.b"], torch.cat([now, memory], dim=-1), weights["memory.0.w"]))
    update, reset = gates.chunk(2, dim=-1)
    fresh = torch.tanh(torch.baddbmm(weights["memory.1.b"], torch.cat([now, reset * memory], dim=-1), weights["memory.1.w"]))
    out: torch.Tensor = (1 - update) * memory + update * fresh
    return out


def update_gate(weights: dict[str, torch.Tensor], memory: torch.Tensor, now: torch.Tensor) -> torch.Tensor:
    gates = torch.sigmoid(torch.baddbmm(weights["memory.0.b"], torch.cat([now, memory], dim=-1), weights["memory.0.w"]))
    out: torch.Tensor = gates.chunk(2, dim=-1)[0]
    return out


def unrolled(learner: MemoryLearner, window: torch.Tensor, start: torch.Tensor) -> torch.Tensor:
    weights, memory = weights_of(learner), start
    for k in range(learner.config.unroll):
        memory = cell(weights, memory, window[:, :, k])
    return memory


def now_of(window: torch.Tensor) -> torch.Tensor:
    return window[:, :, window.shape[2] - AHEAD - 1]


def rebuilt(learner: MemoryLearner, back: torch.Tensor) -> torch.Tensor:
    weights, warmup = weights_of(learner), learner.config.warmup
    memory = torch.zeros(back.shape[0], back.shape[1], learner.config.memory, dtype=back.dtype, device=back.device)
    with torch.no_grad():
        for k in range(warmup):
            memory = cell(weights, memory, back[:, :, k])
    for k in range(warmup, back.shape[2]):
        memory = cell(weights, memory, back[:, :, k])
    return memory


def replayed(learner: MemoryLearner, window: torch.Tensor, picked: np.ndarray) -> torch.Tensor:
    if learner.config.warmup:
        return rebuilt(learner, window[:, :, : window.shape[2] - AHEAD])
    return unrolled(learner, window, starting_states(learner, picked))


def starting_states(learner: MemoryLearner, picked: np.ndarray) -> torch.Tensor:
    device = learner.states.device
    starts = torch.arange(picked.shape[0], device=device)[:, None]
    before = torch.as_tensor(picked[..., 0] - learner.config.unroll + 1, device=device)
    return learner.states[starts, before, torch.as_tensor(picked[..., 1], device=device)].detach()


def read(learner: MemoryLearner, now: torch.Tensor, memory: torch.Tensor) -> torch.Tensor:
    kept = memory if learner.config.through else memory.detach()
    return mlp(layers(weights_of(learner), "readout"), torch.cat([now, kept], dim=-1))


def watch_loss(learner: MemoryLearner, window: torch.Tensor, memory: torch.Tensor) -> torch.Tensor:
    span = window.shape[2] - AHEAD
    now = now_of(window)
    predicted = mlp(layers(learner.params, "predictor"), torch.cat([now, memory], dim=-1)).reshape(now.shape[0], now.shape[1], len(HORIZONS), -1)
    coming = torch.stack([window[:, :, span - 1 + k] for k in HORIZONS], dim=2)
    out: torch.Tensor = ((predicted - coming) ** 2).mean(dim=(1, 2, 3))
    return out


def read_loss(learner: MemoryLearner, window: torch.Tensor, memory: torch.Tensor, truths: torch.Tensor) -> torch.Tensor:
    out = read(learner, now_of(window), memory)
    chances = chances_of(learner.config.measures)
    loss: torch.Tensor = ((torch.sigmoid(out[..., chances]) - truths[..., chances]) ** 2).mean(dim=(1, 2))
    return loss


def part_active(config: MemoryConfig, part: str, watching: np.ndarray, reading: np.ndarray) -> np.ndarray:
    if part == "readout" or (part == "memory" and not config.watch):
        return reading
    return watching


def learn(learner: MemoryLearner, data: StreamSet, second: int) -> None:
    config = learner.config
    watch_pick, watching = draws(learner.seeds, config.batch, data.pools, data.valid, second, 0)
    read_pick, reading = draws(learner.seeds, config.batch, data.moving_pools, data.moving, second, 1)
    if not watching.any():
        return
    mean, spread = scale_of(learner.total, learner.squares, learner.seen, data.frames.device, data.frames.dtype)
    for value in learner.params.values():
        value.grad = None
    back = config.unroll + config.warmup
    window, _, truths = gather(data, read_pick, mean, spread, back)
    with torch.set_grad_enabled(config.through):
        memory = replayed(learner, window, read_pick)
    loss = (read_loss(learner, window, memory, truths) * mask(reading, window)).sum()
    if config.watch:
        window, _, _ = gather(data, watch_pick, mean, spread, back)
        loss = loss + (watch_loss(learner, window, replayed(learner, window, watch_pick)) * mask(watching, window)).sum()
    loss.backward()
    with torch.no_grad():
        for part in PARTS:
            learner.steps[part] += part_active(config, part, watching, reading)
        for name, value in learner.params.items():
            part = name.split(".")[0]
            grad = value.grad if value.grad is not None else torch.zeros_like(value)
            active = part_active(config, part, watching, reading)
            rate = learner.memory_rates if part == "memory" else learner.rates
            value.copy_(adam_update(value.detach(), grad, learner.first[name], learner.second[name], rate, learner.steps[part], active))


def see(learner: MemoryLearner, data: StreamSet, second: int) -> None:
    now = data.host[:, second].astype(np.float64)
    learner.total += now.sum(axis=1)
    learner.squares += (now ** 2).sum(axis=1)
    learner.seen += now.shape[1]


@torch.no_grad()
def remember(learner: MemoryLearner, data: StreamSet, second: int) -> torch.Tensor:
    mean, spread = scale_of(learner.total, learner.squares, learner.seen, data.frames.device, data.frames.dtype)
    now = (data.frames[:, second] - mean[:, None, :]) / spread[:, None, :]
    learner.states[:, second + 1] = cell(weights_of(learner), learner.states[:, second], now)
    return now


@torch.no_grad()
def forecast(learner: MemoryLearner, data: StreamSet, second: int, now: torch.Tensor) -> None:
    if not data.valid[:, second].any():
        return
    known = data.valid[:, second]
    values = torch.sigmoid(read(learner, now, learner.states[:, second + 1])).cpu().numpy().astype(np.float32)
    learner.forecasts[:, second][known] = values[known]
    if learner.config.warmup:
        mean, spread = scale_of(learner.total, learner.squares, learner.seen, data.frames.device, data.frames.dtype)
        back = data.frames[:, second - learner.config.unroll - learner.config.warmup + 1: second + 1].permute(0, 2, 1, 3)
        scaled = (back - mean[:, None, None, :]) / spread[:, None, None, :]
        fresh = torch.sigmoid(read(learner, scaled[:, :, -1], rebuilt(learner, scaled))).cpu().numpy().astype(np.float32)
        learner.fresh[:, second][known] = fresh[known]


def watch_second(learner: MemoryLearner, data: StreamSet, second: int) -> None:
    see(learner, data, second)
    now = remember(learner, data, second)
    forecast(learner, data, second, now)
    learn(learner, data, second)
    learner.next_second = second + 1


def watch_until(learner: MemoryLearner, data: StreamSet, end: int, budget: float) -> None:
    began = time.monotonic()
    while learner.next_second < end and time.monotonic() - began < budget:
        watch_second(learner, data, learner.next_second)


def save_memory_learner(learner: MemoryLearner, path: Path) -> None:
    path.mkdir(parents=True, exist_ok=True)
    state = {"config": asdict(learner.config), "seeds": learner.seeds, "rates": learner.rates.cpu(), "memory_rates": learner.memory_rates.cpu(), "params": {k: v.detach().cpu() for k, v in learner.params.items()},
             "fixed": {k: v.cpu() for k, v in learner.fixed.items()}, "first": {k: v.cpu() for k, v in learner.first.items()},
             "second": {k: v.cpu() for k, v in learner.second.items()}, "steps": {k: v.tolist() for k, v in learner.steps.items()}, "total": learner.total,
             "squares": learner.squares, "seen": learner.seen, "next_second": learner.next_second, **kept_states(learner)}
    torch.save(state, path / "state.tmp")
    np.save(path / "forecasts.tmp.npy", learner.forecasts)
    (path / "forecasts.tmp.npy").replace(path / "forecasts.npy")
    np.save(path / "fresh.tmp.npy", learner.fresh)
    (path / "fresh.tmp.npy").replace(path / "fresh.npy")
    (path / "state.tmp").replace(path / "state.pt")


def kept_states(learner: MemoryLearner) -> dict[str, torch.Tensor]:
    if not learner.config.warmup:
        return {"states": learner.states[:, : learner.next_second + 1].cpu()}
    start = learner.config.history_from + 1
    return {"states_now": learner.states[:, learner.next_second].cpu(), "history": learner.states[:, start: max(start, learner.next_second + 1)].half().cpu()}


def restored_states(state: dict[str, torch.Tensor], config: MemoryConfig, shape: tuple[int, int, int, int], dtype: torch.dtype, device: torch.device,
                    next_second: int) -> torch.Tensor:
    states = torch.zeros(shape, dtype=dtype, device=device)
    if "states" in state:
        saved = state["states"].to(dtype=dtype, device=device)
        states[:, : saved.shape[1]] = saved
        return states
    history = state["history"].to(dtype=dtype, device=device)
    states[:, config.history_from + 1: config.history_from + 1 + history.shape[1]] = history
    states[:, next_second] = state["states_now"].to(dtype=dtype, device=device)
    return states


def load_memory_learner(path: Path, data: StreamSet) -> MemoryLearner:
    state = torch.load(path / "state.pt", weights_only=False)
    dtype, device = data.frames.dtype, data.frames.device
    config = MemoryConfig(**{**state["config"], "measures": tuple(state["config"]["measures"])})

    def moved(found: dict[str, torch.Tensor]) -> dict[str, torch.Tensor]:
        return {k: v.to(dtype=dtype, device=device) for k, v in found.items()}

    starts, seconds, machines, _ = data.host.shape
    states = restored_states(state, config, (starts, seconds + 1, machines, config.memory), dtype, device, int(state["next_second"]))
    return MemoryLearner(config=config, seeds=list(state["seeds"]), rates=state["rates"].to(dtype=dtype, device=device),
                         memory_rates=state["memory_rates"].to(dtype=dtype, device=device),
                         params={k: v.requires_grad_(True) for k, v in moved(state["params"]).items()}, fixed=moved(state["fixed"]), first=moved(state["first"]),
                         second=moved(state["second"]), steps={k: np.array(v, dtype=np.int64) for k, v in state["steps"].items()},
                         total=np.asarray(state["total"]), squares=np.asarray(state["squares"]), seen=int(state["seen"]), states=states,
                         forecasts=np.load(path / "forecasts.npy"), fresh=np.load(path / "fresh.npy"), next_second=int(state["next_second"]))
