from __future__ import annotations

from collections.abc import Callable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import asdict, dataclass, field
import hashlib
import math
from pathlib import Path
import platform
import re
from statistics import NormalDist
import subprocess

import torch
import torch.nn.functional as F
from torch import nn

from .feedforward import SwiGLU
from .llm import ContinualLLM
from .sparse import SPLITS, RoutedSwiGLU, Split, capacity, expand, layout, ranking, stalled

GROWTH_RTOL = 1e-4
GROWTH_ATOL = 3e-4
RELOAD_TOLERANCE = 1e-5
RESERVE = 2**30
BACKOFF_DOUBLINGS = 3
Z_FLOOR = 1.
SHARE_FLOOR = .1
DIVERGENCE_FLOOR = 1e-7
REPLICA_FLOOR = 1
CALIBRATION_FLOOR = 2
SNAPSHOT_FILES = 3

Moments = dict[str, dict[str, torch.Tensor]]
Record = dict[str, object]


@dataclass(frozen=True)
class Thresholds:
    z: float = 2.
    price: float = 1e-4
    share: float = .5
    divergence: float = 1e-6

    def __post_init__(self) -> None:
        if not all(math.isfinite(v) for v in (self.z, self.price, self.share, self.divergence)):
            raise ValueError("Verdict thresholds must be finite")
        if (self.z < Z_FLOOR or self.price <= 0 or not SHARE_FLOOR <= self.share <= 1
                or self.divergence < DIVERGENCE_FLOOR):
            raise ValueError(f"Use z of at least {Z_FLOOR:g}, a positive price, a share from {SHARE_FLOOR:g} to 1 "
                             f"and a divergence of at least {DIVERGENCE_FLOOR:g}")


@dataclass(frozen=True)
class Added:
    layer: int
    tokens: int
    layer_tokens: int
    experts: int
    divergence: float


@dataclass(frozen=True)
class Drift:
    sum_squares: float = 0.
    df: int = 0

    def __post_init__(self) -> None:
        if not math.isfinite(self.sum_squares) or self.sum_squares < 0 or type(self.df) is not int or self.df < 0:
            raise ValueError("A pooled drift needs a finite nonnegative sum of squares and degrees of freedom")


Judge = Callable[[Sequence[Sequence[float]], Sequence[float], Sequence[float], Sequence[int] | None, int,
                  Sequence[Added], Thresholds, Drift, int, int], Record]


def spread(values: Sequence[float]) -> float:
    centre = math.fsum(values) / len(values)
    return math.fsum((v - centre) ** 2 for v in values)


@dataclass
class NoiseFloor:
    sum_squares: list[float] = field(default_factory=list)
    df: list[int] = field(default_factory=list)
    trials: int = 0

    def __post_init__(self) -> None:
        if len(self.sum_squares) != len(self.df) or type(self.trials) is not int or self.trials < 0:
            raise ValueError("A noise floor needs one sum of squares per look and a trial count")
        for ss, df in zip(self.sum_squares, self.df, strict=True):
            Drift(ss, df)

    def prior(self, look: int) -> Drift:
        return Drift(self.sum_squares[look - 1], self.df[look - 1]) if look <= len(self.df) else Drift()

    def add(self, means: Sequence[Sequence[float]]) -> None:
        for look, values in enumerate(means):
            if look == len(self.df):
                self.sum_squares.append(0.)
                self.df.append(0)
            if len(values) >= 2:
                self.sum_squares[look] += spread(values)
                self.df[look] += len(values) - 1
        self.trials += 1

    def state(self) -> Record:
        return dict(trials=self.trials, looks=[dict(look=i + 1, sum_squares=ss, df=df,
                                                     sd=math.sqrt(ss / df) if df else None)
                                                for i, (ss, df) in enumerate(zip(self.sum_squares, self.df))])

    @classmethod
    def load(cls, record: object) -> NoiseFloor:
        if not isinstance(record, dict) or type(record.get("trials")) is not int or not isinstance(
                record.get("looks"), list):
            raise ValueError("The noise floor record needs a trial count and per-look sums")
        looks = [look for look in record["looks"] if isinstance(look, dict)]
        sums = [look.get("sum_squares") for look in looks]
        dfs = [look.get("df") for look in looks]
        if len(looks) != len(record["looks"]) or not all(type(x) in (int, float) for x in sums) or not all(
                type(x) is int for x in dfs):
            raise ValueError("The noise floor record has malformed looks")
        return cls([float(x) for x in sums if isinstance(x, (int, float))],
                   [x for x in dfs if isinstance(x, int)], record["trials"])


def _beta_fraction(x: float, a: float, b: float) -> float:
    tiny = 1e-300
    c, d = 1., 1. - (a + b) * x / (a + 1)
    d = 1 / (d if abs(d) > tiny else tiny)
    h = d
    for m in range(1, 10_000):
        for numerator in (m * (b - m) * x / ((a + 2 * m - 1) * (a + 2 * m)),
                          -(a + m) * (a + b + m) * x / ((a + 2 * m) * (a + 2 * m + 1))):
            d = 1 + numerator * d
            d = 1 / (d if abs(d) > tiny else tiny)
            c = 1 + numerator / c
            c = c if abs(c) > tiny else tiny
            h *= d * c
        if abs(d * c - 1) < 1e-15:
            return h
    raise ArithmeticError("The incomplete beta fraction did not converge")


def regularized_beta(x: float, a: float, b: float) -> float:
    if x <= 0:
        return 0.
    if x >= 1:
        return 1.
    if x > (a + 1) / (a + b + 2):
        return 1 - regularized_beta(1 - x, b, a)
    front = math.exp(math.lgamma(a + b) - math.lgamma(a) - math.lgamma(b) + a * math.log(x) + b * math.log1p(-x))
    return front * _beta_fraction(x, a, b) / a


def t_tail(t: float, df: float) -> float:
    upper = .5 * regularized_beta(df / (df + t * t), df / 2, .5)
    return upper if t >= 0 else 1 - upper


def t_quantile(p: float, df: float) -> float:
    if not (0 < p < 1 and math.isfinite(df) and df > 0):
        raise ValueError("A t quantile needs a probability in (0, 1) and positive degrees of freedom")
    if df > 1e7:
        return NormalDist().inv_cdf(p)
    if p < .5:
        return -t_quantile(1 - p, df)
    low, high = 0., 1.
    while t_tail(high, df) > 1 - p:
        low, high = high, 2 * high
    for _ in range(200):
        middle = (low + high) / 2
        if t_tail(middle, df) > 1 - p:
            low = middle
        else:
            high = middle
        if high - low <= 1e-12 * max(1., high):
            break
    return (low + high) / 2


def look_alpha(z: float, look: int, looks: int) -> float:
    return (1 - NormalDist().cdf(z)) * look / (looks * (looks + 1) / 2)


@dataclass
class Backoff:
    base: int = 2
    rejections: int = 0
    plateau: list[float] = field(default_factory=list)

    def __post_init__(self) -> None:
        if type(self.base) is not int or type(self.rejections) is not int or self.base < 1 or self.rejections < 0:
            raise ValueError("Back-off needs a positive base patience and a nonnegative rejection count")
        if any(type(x) is not float or not math.isfinite(x) or x < 0 for x in self.plateau):
            raise ValueError("Plateau losses must be finite nonnegative floats")

    @property
    def patience(self) -> int:
        return self.base << min(self.rejections, BACKOFF_DOUBLINGS)

    @property
    def waited(self) -> int:
        return max(0, len(self.plateau) - 1)

    def observe(self, loss: float) -> None:
        self.plateau.append(float(loss))

    def due(self, min_gain: float) -> bool:
        return stalled(self.plateau, self.patience, min_gain)

    def restart(self, loss: float) -> None:
        self.plateau = [float(loss)]

    def update(self, accepted: bool) -> None:
        self.rejections = 0 if accepted else self.rejections + 1

    def state(self) -> Record:
        return dict(base=self.base, rejections=self.rejections, patience=self.patience,
                    cap=self.base << BACKOFF_DOUBLINGS, waited=self.waited, plateau=list(self.plateau))


@dataclass(frozen=True)
class AdamW:
    lr: float
    betas: tuple[float, float] = (.9, .95)
    weight_decay: float = .1
    eps: float = 1e-8
    clip: float = 1.

    def __post_init__(self) -> None:
        values = (self.lr, *self.betas, self.weight_decay, self.eps, self.clip)
        if not all(math.isfinite(v) for v in values) or self.lr <= 0 or not all(0 <= b < 1 for b in self.betas):
            raise ValueError("Invalid AdamW settings")


class Trainer:
    def __init__(self, model: ContinualLLM, settings: AdamW):
        self.model = model
        self.settings = settings
        self.optimizer = self._fresh()

    def _fresh(self) -> torch.optim.AdamW:
        s = self.settings
        return torch.optim.AdamW(list(self.model.parameters()), lr=s.lr, betas=s.betas, eps=s.eps,
                                 weight_decay=s.weight_decay, foreach=False)

    def step(self, batch: torch.Tensor) -> float:
        model = self.model
        model.train()
        self.optimizer.zero_grad(set_to_none=True)
        logits = model(batch[:, :-1])[0].flatten(0, 1)
        loss = F.cross_entropy(logits, batch[:, 1:].flatten())
        if not torch.isfinite(loss):
            raise ValueError("Nonfinite loss")
        auxiliary = [m.balance for m in model.modules() if isinstance(m, RoutedSwiGLU) and m.balance is not None]
        objective = loss + .01 * torch.stack(auxiliary).mean() if auxiliary else loss
        objective.backward()
        norm = float(torch.nn.utils.clip_grad_norm_(list(model.parameters()), self.settings.clip))
        if not math.isfinite(norm):
            raise ValueError("Nonfinite gradient")
        self.optimizer.step()
        self.optimizer.zero_grad(set_to_none=True)
        return float(loss.detach())

    def moments(self) -> Moments:
        return {name: dict(self.optimizer.state[p]) for name, p in self.model.named_parameters()
                if p in self.optimizer.state}

    def moment_bytes(self) -> int:
        return sum(t.nbytes for state in self.optimizer.state.values() for t in state.values())

    def adopt(self, moments: Mapping[str, Mapping[str, torch.Tensor]]) -> None:
        self.optimizer = self._fresh()
        for name, p in self.model.named_parameters():
            if name in moments:
                self.optimizer.state[p] = {k: v.clone() for k, v in moments[name].items()}

    def resume_after_split(self, before: Mapping[torch.Tensor, Mapping[str, torch.Tensor]],
                           routers: Mapping[int, torch.Tensor], splits: Sequence[Split]) -> None:
        self.optimizer = self._fresh()
        for p in self.model.parameters():
            if p in before:
                self.optimizer.state[p] = dict(before[p])
        for layer in sorted({s.layer for s in splits}):
            module = self.model.layers[layer].feed_forward
            if not isinstance(module, RoutedSwiGLU):
                raise RuntimeError("A split layer must be routed")
            mine = [s for s in splits if s.layer == layer]
            for split in mine:
                pairs = zip(module.experts[split.expert].parameters(), module.experts[split.donor].parameters(),
                            strict=True)
                for new, donor in pairs:
                    if donor in before:
                        self.optimizer.state[new] = {k: v.clone() for k, v in before[donor].items()}
            old = routers.get(layer)
            if old is None or old not in before or not before[old]:
                continue
            source, weight = before[old], module.router.weight
            target = {"step": source["step"].clone()}
            for key in ("exp_avg", "exp_avg_sq"):
                rows = torch.zeros_like(weight)
                rows[:len(source[key])] = source[key]
                for split in mine:
                    rows[split.expert] = source[key][split.donor]
                target[key] = rows
            self.optimizer.state[weight] = target


def _finite(name: str, values: Sequence[float]) -> list[float]:
    result = [float(v) for v in values]
    if not all(math.isfinite(v) for v in result):
        raise ValueError(f"{name} losses must be finite")
    return result


def paired(first: Sequence[float], second: Sequence[float], groups: Sequence[int]) -> dict[str, float]:
    differences = [a - b for a, b in zip(first, second, strict=True)]
    n = len(differences)
    mean = math.fsum(differences) / n
    residuals = [d - mean for d in differences]
    token_se = math.sqrt(math.fsum(r * r for r in residuals) / (n - 1) / n)
    clusters: dict[int, list[float]] = {}
    for group, residual in zip(groups, residuals, strict=True):
        clusters.setdefault(group, []).append(residual)
    count = len(clusters)
    row_se = math.sqrt(count / (count - 1) * math.fsum(math.fsum(v) ** 2 for v in clusters.values())) / n
    return dict(mean=mean, token_se=token_se, row_se=row_se, se=max(token_se, row_se))


def verdict(controls: Sequence[Sequence[float]], candidate: Sequence[float], ablated: Sequence[float],
            groups: Sequence[int] | None, added_parameters: int, added: Sequence[Added],
            limits: Thresholds = Thresholds(), drift: Drift = Drift(), look: int = 1, looks: int = 1) -> Record:
    runs = [_finite(f"Control {i}", values) for i, values in enumerate(controls)]
    candidate, ablated = _finite("Candidate", candidate), _finite("Ablated", ablated)
    n = len(candidate)
    if len(runs) < 2:
        raise ValueError("The verdict needs at least two control runs to measure training drift")
    if n < 2 or len(ablated) != n or any(len(run) != n for run in runs):
        raise ValueError("Control, candidate and ablated losses must cover the same two or more tokens")
    if type(look) is not int or type(looks) is not int or not 1 <= look <= looks:
        raise ValueError("The look must be a whole number from 1 to the planned looks")
    rows = list(range(n)) if groups is None else list(groups)
    if len(rows) != n or any(type(g) is not int for g in rows) or len(set(rows)) < 2:
        raise ValueError("Provide one integer row label per token, spanning at least two rows")
    if type(added_parameters) is not int or added_parameters < 1:
        raise ValueError("A candidate must add a positive number of parameters")
    if not added or any(a.experts < 2 or not 0 <= a.tokens <= a.layer_tokens or a.layer_tokens < 1
                        or not math.isfinite(a.divergence) or a.divergence < 0 for a in added):
        raise ValueError("Describe every added expert with valid traffic and divergence")
    count = len(runs)
    mean_control = [math.fsum(values) / count for values in zip(*runs)]
    losses = [math.fsum(run) / n for run in runs]
    candidate_loss = math.fsum(candidate) / n
    sampling = paired(mean_control, candidate, rows)
    sum_squares, df = drift.sum_squares + spread(losses), drift.df + count - 1
    variance = sum_squares / df
    drift_se = math.sqrt(variance * (1 + 1 / count))
    clusters = len(set(rows)) - 1
    a, b = sampling["se"] ** 2, drift_se ** 2
    dof = (a + b) ** 2 / (a * a / clusters + b * b / df) if a + b > 0 else float(df)
    se = math.sqrt(a + b)
    alpha = look_alpha(limits.z, look, looks)
    multiplier = t_quantile(1 - alpha, dof)
    futile = look < looks and sampling["mean"] < -limits.z * se
    counterfactual = paired(ablated, candidate, rows)
    millions = added_parameters / 1e6
    rate = sampling["mean"] / millions
    required_rate = limits.price * look
    experts = [dict(asdict(a), share=a.tokens / a.layer_tokens, required_share=limits.share / a.experts,
                    required_divergence=limits.divergence,
                    passed=a.tokens / a.layer_tokens >= limits.share / a.experts and a.divergence > limits.divergence)
               for a in added]
    checks: dict[str, Record] = dict(
        benefit=dict(mean=sampling["mean"], sampling=sampling, controls=count,
                     drift=dict(sum_squares=sum_squares, df=df, sd=math.sqrt(variance), this_trial=spread(losses),
                                prior_sum_squares=drift.sum_squares, prior_df=drift.df),
                     drift_se=drift_se, se=se, dof=dof, alpha=alpha, multiplier=multiplier,
                     required=multiplier * se, futility=-limits.z * se,
                     passed=sampling["mean"] > multiplier * se),
        best_control=dict(candidate_loss=candidate_loss, best_control_loss=min(losses),
                          passed=candidate_loss < min(losses)),
        price=dict(added_parameters=added_parameters, nats_per_token_per_million=rate, windows=look,
                   price_per_window=limits.price, required=required_rate,
                   required_improvement=required_rate * millions,
                   passed=sampling["mean"] > 0 and rate >= required_rate),
        traffic=dict(experts=experts, passed=all(e["passed"] for e in experts)),
        counterfactual=dict(counterfactual, required=limits.z * counterfactual["se"],
                            passed=counterfactual["mean"] > limits.z * counterfactual["se"]),
    )
    failed = [name for name, check in checks.items() if not check["passed"]]
    decision = "accept" if not failed else "reject" if look == looks or futile else "continue"
    return dict(accepted=decision == "accept", decision=decision, failed=failed, futile=futile, look=look,
                looks=looks, tokens=n, rows=len(set(rows)), control_losses=losses,
                control_loss=math.fsum(losses) / count, candidate_loss=candidate_loss,
                ablated_loss=math.fsum(ablated) / n, limits=asdict(limits), **checks)


def expert_parameters(model: ContinualLLM) -> int:
    return 3 * model.config.d_model * model.config.d_ff + model.config.d_model


def price_rule(min_gain: float, model: ContinualLLM, window: int, trial_steps: int,
               explicit: float | None = None) -> Record:
    block = expert_parameters(model)
    if explicit is not None:
        return dict(rule="explicit --price", price=explicit, expert_parameters=block)
    if not math.isfinite(min_gain) or min_gain <= 0 or window < 1 or trial_steps < 1:
        raise ValueError("The price rule needs a positive min_gain, window and trial length")
    price = min_gain * 1e6 / block * trial_steps / window
    return dict(rule="min_gain per expert-sized block per plateau window, scaled by trial length and charged "
                     "again for every trial window used", price=price,
                min_gain=min_gain, expert_parameters=block, window_steps=window, trial_steps=trial_steps)


def routes(model: ContinualLLM) -> list[list[int]]:
    return [list(layer.feed_forward.last_counts) if isinstance(layer.feed_forward, RoutedSwiGLU) else []
            for layer in model.layers]


@torch.no_grad()
def token_losses(model: ContinualLLM, rows: torch.Tensor, batch_rows: int = 2) -> tuple[list[float], list[list[int]]]:
    model.eval()
    losses: list[float] = []
    totals: list[list[int]] = [[] for _ in model.layers]
    for batch in rows.split(batch_rows):
        logits = model(batch[:, :-1])[0].double().flatten(0, 1)
        losses.extend(F.cross_entropy(logits, batch[:, 1:].flatten(), reduction="none").tolist())
        for i, counts in enumerate(routes(model)):
            totals[i] = [a + b for a, b in zip(totals[i], counts, strict=True)] if totals[i] else counts
    return losses, totals


def row_labels(rows: torch.Tensor) -> list[int]:
    return [r for r in range(rows.shape[0]) for _ in range(rows.shape[1] - 1)]


def rows_digest(rows: torch.Tensor) -> str:
    flat = rows.detach().to(torch.int64).contiguous()
    digest = hashlib.sha256(f"{tuple(flat.shape)}".encode())
    digest.update(flat.reshape(-1).view(torch.uint8).numpy())
    return digest.hexdigest()


@torch.no_grad()
def divergence(module: RoutedSwiGLU, expert: int, donor: int) -> float:
    pairs = list(zip(module.experts[expert].parameters(), module.experts[donor].parameters(), strict=True))
    distance = math.fsum(float((a - b).double().square().sum()) for a, b in pairs)
    scale = math.fsum(float(b.double().square().sum()) for _, b in pairs)
    return math.sqrt(distance / scale)


@contextmanager
def redirected(model: ContinualLLM, splits: Sequence[Split]) -> Iterator[None]:
    modules: list[RoutedSwiGLU] = []
    try:
        for split in splits:
            module = model.layers[split.layer].feed_forward
            if not isinstance(module, RoutedSwiGLU):
                raise ValueError("Only a routed expert can be redirected")
            if split.expert == split.donor or not (0 <= split.expert < len(module.experts)
                                                   and 0 <= split.donor < len(module.experts)):
                raise ValueError("Redirect an existing expert to a different existing donor")
            module.redirect[split.expert] = split.donor
            modules.append(module)
        for module in modules:
            for source in list(module.redirect):
                target, seen = module.redirect[source], {source}
                while target in module.redirect:
                    if target in seen:
                        raise ValueError("Redirects form a cycle")
                    seen.add(target)
                    target = module.redirect[target]
                module.redirect[source] = target
        yield
    finally:
        for module in modules:
            module.redirect.clear()


@torch.no_grad()
def layer_inputs(model: ContinualLLM, probe: torch.Tensor) -> tuple[torch.Tensor, dict[int, torch.Tensor]]:
    seen: dict[int, torch.Tensor] = {}
    handles = []
    for i, layer in enumerate(model.layers):
        def capture(module: nn.Module, args: tuple[torch.Tensor, ...], index: int = i) -> None:
            seen[index] = args[0].detach().reshape(-1, args[0].shape[-1]).clone()
        handles.append(layer.feed_forward.register_forward_pre_hook(capture))
    try:
        logits = model(probe)[0]
    finally:
        for handle in handles:
            handle.remove()
    return logits, seen


@torch.no_grad()
def grow_checked(model: ContinualLLM, probe: torch.Tensor, offset: int = 0,
                 kind: str = "copy") -> tuple[Record, list[Split]]:
    model.eval()
    before = capacity(model)
    order = ranking(layout(model))
    old, inputs = layer_inputs(model, probe)
    splits = expand(model, 1, offset, kind, inputs)
    new = model(probe)[0]
    torch.testing.assert_close(new, old, rtol=GROWTH_RTOL, atol=GROWTH_ATOL)
    counts = routes(model)
    shares = [counts[s.layer][s.expert] / max(1, counts[s.layer][s.expert] + counts[s.layer][s.donor])
              for s in splits]
    return dict(before=before, after=capacity(model), layout=list(model.config.expert_counts),
                splits=[dict(asdict(s), probe_share=share) for s, share in zip(splits, shares, strict=True)],
                kind=kind, offset=offset, eligible_layers=order,
                probe_positions=probe.numel(), max_logit_error=float((new-old).abs().max()),
                matching_top_tokens=int((old.argmax(-1) == new.argmax(-1)).sum())), splits


def grow(trainer: Trainer, probe: torch.Tensor, offset: int = 0, kind: str = "copy") -> tuple[Record, list[Split]]:
    before = {p: dict(state) for p, state in trainer.optimizer.state.items()}
    routers = {i: layer.feed_forward.router.weight for i, layer in enumerate(trainer.model.layers)
               if isinstance(layer.feed_forward, RoutedSwiGLU)}
    growth, splits = grow_checked(trainer.model, probe, offset, kind)
    trainer.resume_after_split(before, routers, splits)
    return growth, splits


def state_bytes(model: nn.Module) -> int:
    storages = {t.untyped_storage().data_ptr(): t.untyped_storage().nbytes() for t in model.state_dict().values()}
    return sum(storages.values())


def parameter_bytes(model: nn.Module) -> int:
    return sum(p.nbytes for p in model.parameters())


def snapshot_bytes(model: nn.Module) -> int:
    return state_bytes(model) + 2 * parameter_bytes(model)


def expert_bytes(model: ContinualLLM) -> int:
    size = int(next(model.parameters()).element_size())
    return (expert_parameters(model) + model.config.d_model) * size


def available_memory(meminfo: Path = Path("/proc/meminfo")) -> int | str:
    if meminfo.exists():
        found = re.search(r"^MemAvailable:\s+(\d+) kB", meminfo.read_text(), re.M)
        return int(found.group(1)) * 1024 if found else "/proc/meminfo has no MemAvailable line"
    system = platform.system()
    if system != "Darwin":
        return f"no memory probe for {system or 'this system'}"
    try:
        text = subprocess.run(["vm_stat"], capture_output=True, text=True, check=True, timeout=30).stdout
    except (OSError, subprocess.SubprocessError) as error:
        return f"vm_stat failed: {error}"
    page = re.search(r"page size of (\d+) bytes", text or "")
    counts = [re.search(rf"^{name}:\s+(\d+)\.", text or "", re.M) for name in ("Pages free", "Pages inactive",
                                                                               "Pages speculative")]
    if page is None or any(c is None for c in counts):
        return "vm_stat returned no page size or page counts"
    return int(page.group(1)) * sum(int(c.group(1)) for c in counts if c is not None)


def refusal(free_disk: int, memory: int | str, snapshot: int, addition: int) -> str | None:
    disk = SNAPSHOT_FILES * snapshot + SNAPSHOT_FILES * addition + RESERVE
    if free_disk < disk:
        return (f"Trial refused: {SNAPSHOT_FILES} snapshots of the weights and their AdamW moments (start, candidate "
                f"and control; replicas keep only their scores) need {disk / 2**30:.2f} GiB free disk, "
                f"{free_disk / 2**30:.2f} GiB available")
    if isinstance(memory, str):
        return f"Trial refused: available memory could not be measured ({memory})"
    needed = 4 * addition + RESERVE
    if memory < needed:
        return (f"Trial refused: the added expert, its gradients and its two AdamW moments need "
                f"{needed / 2**30:.2f} GiB of memory, {memory / 2**30:.2f} GiB available")
    return None


def training_refusal(memory: int | str, parameters: int) -> str | None:
    if isinstance(memory, str):
        return f"Training refused: available memory could not be measured ({memory})"
    needed = 3 * parameters + RESERVE
    if memory < needed:
        return (f"Training refused: gradients and two AdamW moments for {parameters / 2**30:.2f} GiB of weights "
                f"need {needed / 2**30:.2f} GiB of memory, {memory / 2**30:.2f} GiB available")
    return None


def save_state(trainer: Trainer, path: Path) -> None:
    try:
        torch.save(dict(config=dict(vars(trainer.model.config)), model_state_dict=trainer.model.state_dict(),
                        optimizer=trainer.moments()), path)
    except BaseException:
        path.unlink(missing_ok=True)
        raise


@torch.no_grad()
def conform(model: ContinualLLM, counts: Sequence[int]) -> None:
    config = model.config
    for block, count in zip(model.layers, counts, strict=True):
        old = block.feed_forward
        experts: list[nn.Module]
        if isinstance(old, RoutedSwiGLU):
            experts = list(old.experts)
        elif isinstance(old, SwiGLU):
            experts = [old]
        else:
            raise ValueError("Only SwiGLU feed-forward layers can change their expert count")
        if len(experts) == count:
            continue
        ref = next(old.parameters())
        if count == 1:
            block.feed_forward = experts[0]
            continue
        with torch.device("meta"):
            new = RoutedSwiGLU(config.d_model, config.d_ff, count)
        new.router = nn.Linear(config.d_model, count, bias=False, device=ref.device, dtype=ref.dtype)
        for i in range(count):
            if i < len(experts):
                new.experts[i] = experts[i]
                continue
            with torch.device("meta"):
                fresh = SwiGLU(config.d_model, config.d_ff)
            new.experts[i] = fresh.to_empty(device=ref.device).to(ref.dtype)
        block.feed_forward = new.train(model.training)


def load_state(trainer: Trainer, path: Path) -> None:
    model = trainer.model
    saved = torch.load(path, map_location="cpu", weights_only=True, mmap=True)
    counts = tuple(saved["config"].get("expert_counts", ()))
    conform(model, counts or [1] * len(model.layers))
    model.config.expert_counts = counts
    model.load_state_dict(saved["model_state_dict"], strict=True)
    trainer.adopt(saved["optimizer"])


def state_digest(model: nn.Module, moments: Moments | None = None) -> str:
    digest = hashlib.sha256()
    tensors = list(model.state_dict().items())
    tensors += [(f"optimizer:{name}:{key}", value) for name, state in sorted((moments or {}).items())
                for key, value in sorted(state.items())]
    for key, value in tensors:
        digest.update(f"{key}:{value.dtype}:{tuple(value.shape)}".encode())
        digest.update(value.detach().contiguous().reshape(-1).view(torch.uint8).numpy())
    return digest.hexdigest()


def mismatches(live: Mapping[str, torch.Tensor], saved: Mapping[str, torch.Tensor]) -> list[str]:
    problems = sorted(set(live) ^ set(saved))
    for key in live.keys() & saved.keys():
        a, b = live[key].detach(), saved[key].detach()
        if a.dtype != b.dtype or a.shape != b.shape or not torch.equal(a.contiguous().reshape(-1).view(torch.uint8),
                                                                        b.contiguous().reshape(-1).view(torch.uint8)):
            problems.append(key)
    return sorted(problems)


@torch.no_grad()
def reload_report(model: ContinualLLM, restored: ContinualLLM, config: Mapping[str, object],
                  state: Mapping[str, torch.Tensor], probe: torch.Tensor) -> Record:
    live = model.state_dict()
    saved_different = mismatches(live, state)
    restored_different = mismatches(live, restored.state_dict())
    same_config = dict(config) == vars(model.config)
    restored_config = vars(restored.config) == vars(model.config)
    tied = not model.config.tie_embeddings or restored.lm_head.weight is restored.token_embedding.weight
    model.eval()
    restored.eval()
    reference = model(probe)[0]
    loaded = restored(probe)[0]
    error = float((reference - loaded).abs().max())
    bound = RELOAD_TOLERANCE * max(1., float(reference.abs().max()))
    return dict(reload_tensors=len(state), reload_mismatched=saved_different,
                reload_restored_mismatched=restored_different, reload_config_match=same_config,
                reload_restored_config_match=restored_config, reload_tied=tied, reload_max_logit_error=error,
                reload_logit_bound=bound,
                reload_match=(not saved_different and not restored_different and same_config and restored_config
                              and tied and error <= bound))


def _check_rows(name: str, rows: torch.Tensor, vocab: int, minimum: int) -> None:
    if rows.ndim != 2 or rows.shape[0] < minimum or rows.shape[1] < 2 or rows.is_floating_point():
        raise ValueError(f"{name} must be at least {minimum} integer rows of two or more tokens")
    if int(rows.min()) < 0 or int(rows.max()) >= vocab:
        raise ValueError(f"{name} contain token ids outside the vocabulary")


@dataclass(frozen=True)
class Plan:
    window: int
    looks: int = 4
    replicas: int = 1
    split: str = "principal"
    score_rows: int = 2

    def __post_init__(self) -> None:
        values = (self.window, self.looks, self.replicas, self.score_rows)
        if any(type(v) is not int for v in values) or min(self.window, self.looks, self.score_rows) < 1:
            raise ValueError("A trial plan needs a positive window, look count and scoring batch")
        if self.replicas < REPLICA_FLOOR:
            raise ValueError(f"A trial needs at least {REPLICA_FLOOR} control replica to measure training drift")
        if self.split not in SPLITS:
            raise ValueError(f"The split kind must be one of {', '.join(SPLITS)}")

    @property
    def steps(self) -> int:
        return self.window * self.looks


@dataclass(frozen=True)
class Status:
    phase: str
    branch: str = ""
    step: int = 0
    steps: int = 0
    look: int = 0
    looks: int = 0


Progress = Callable[[Status], None]


def _quiet(status: Status) -> None:
    return None


@dataclass(frozen=True)
class Step:
    loss: float
    routes: list[list[int]]


@dataclass(frozen=True)
class Branch:
    training: list[Step]
    scores: dict[int, list[float]]
    traffic: list[list[int]]
    sha256: str

    def heldout_loss(self, step: int) -> float:
        return math.fsum(self.scores[step]) / len(self.scores[step])


def mean(values: Sequence[float]) -> float:
    return math.fsum(values) / len(values)


@dataclass(frozen=True)
class Trial:
    accepted: bool
    verdict: Record
    looks: list[Record]
    growth: Record
    control: Branch
    candidate: Branch
    replicas: list[dict[int, list[float]]]
    ablated: dict[int, list[float]]
    start: list[float]
    groups: list[int]
    added_parameters: int
    heldout: Record
    plan: Plan

    @property
    def steps(self) -> int:
        return len(self.control.training)

    @property
    def kept(self) -> Branch:
        return self.candidate if self.accepted else self.control

    def control_means(self) -> list[list[float]]:
        marks = [look * self.plan.window for look in range(1, self.plan.looks + 1)]
        return [([self.control.heldout_loss(m)] if m in self.control.scores else [])
                + [mean(replica[m]) for replica in self.replicas] for m in marks]

    def curve(self) -> list[Record]:
        start = mean(self.start)
        points: list[Record] = [dict(step=0, look=0, control_loss=start, controls_loss=start, candidate_loss=start)]
        for look, step in enumerate(sorted(self.candidate.scores), 1):
            controls = [self.control.scores[step], *[replica[step] for replica in self.replicas]]
            centre = [math.fsum(v) / len(controls) for v in zip(*controls)]
            points.append(dict(step=step, look=look, control_loss=self.control.heldout_loss(step),
                               controls_loss=mean(centre), replica_losses=[mean(r[step]) for r in self.replicas],
                               candidate_loss=self.candidate.heldout_loss(step),
                               **paired(centre, self.candidate.scores[step], self.groups)))
        return points

    def record(self) -> Record:
        final = self.steps
        return dict(accepted=self.accepted, verdict=self.verdict, looks=self.looks, looks_used=len(self.looks),
                    plan=asdict(self.plan), growth=self.growth, steps=self.steps, heldout=self.heldout,
                    curve=self.curve(), parameters_added=self.added_parameters if self.accepted else 0,
                    parameters_discarded=0 if self.accepted else self.added_parameters,
                    replica_steps=len(self.replicas) * self.plan.steps,
                    control=dict(training=[asdict(s) for s in self.control.training],
                                 heldout_loss=self.control.heldout_loss(final), sha256=self.control.sha256),
                    candidate=dict(training=[asdict(s) for s in self.candidate.training],
                                   heldout_loss=self.candidate.heldout_loss(final),
                                   ablated_loss=mean(self.ablated[final]), sha256=self.candidate.sha256),
                    kept=self.kept.sha256)


def shuffled(window: Sequence[torch.Tensor], replica: int, look: int) -> list[torch.Tensor]:
    rows = torch.cat(list(window))
    order = torch.randperm(len(rows), generator=torch.Generator().manual_seed(1_000_003 * replica + look))
    return list(rows[order].split([len(b) for b in window]))


def _train(trainer: Trainer, name: str, batches: Sequence[torch.Tensor], done: int, total: int, look: int,
           looks: int, progress: Progress) -> list[Step]:
    steps = []
    for index, batch in enumerate(batches, done + 1):
        progress(Status("training", name, index, total, look, looks))
        loss = trainer.step(batch)
        steps.append(Step(loss, routes(trainer.model)))
    return steps


def run_trial(trainer: Trainer, batches: Sequence[torch.Tensor], heldout: torch.Tensor, probe: torch.Tensor,
              workdir: Path, limits: Thresholds, plan: Plan, noise: NoiseFloor | None = None, judge: Judge = verdict,
              offset: int = 0, progress: Progress = _quiet) -> Trial:
    model = trainer.model
    vocab = model.config.vocab_size
    if len(batches) != plan.steps:
        raise ValueError(f"A trial of {plan.looks} looks of {plan.window} steps needs {plan.steps} training batches")
    for batch in batches:
        _check_rows("Training batches", batch, vocab, 1)
    _check_rows("Held-out rows", heldout, vocab, 2)
    _check_rows("Probe rows", probe, vocab, 1)
    floor = noise or NoiseFloor()
    windows = [list(batches[i * plan.window:(i + 1) * plan.window]) for i in range(plan.looks)]
    groups = row_labels(heldout)
    progress(Status("scoring held-out rows", "start"))
    start_scores = _finite("Held-out start", token_losses(model, heldout, plan.score_rows)[0])
    start, proposal, control_path = (workdir / f"trial-{name}.pt" for name in ("start", "candidate", "control"))
    progress(Status("saving the start snapshot"))
    save_state(trainer, start)
    try:
        try:
            replicas: list[dict[int, list[float]]] = []
            for replica in range(1, plan.replicas + 1):
                name = f"replica {replica}"
                if replica > 1:
                    progress(Status("restoring the start", name))
                    load_state(trainer, start)
                scores: dict[int, list[float]] = {}
                for look, window in enumerate(windows, 1):
                    _train(trainer, name, shuffled(window, replica, look), (look - 1) * plan.window, plan.steps,
                           look, plan.looks, progress)
                    progress(Status("scoring held-out rows", name, look * plan.window, plan.steps, look, plan.looks))
                    scores[look * plan.window] = token_losses(model, heldout, plan.score_rows)[0]
                replicas.append(scores)
            if replicas:
                load_state(trainer, start)
            progress(Status("splitting an expert", "candidate"))
            growth, splits = grow(trainer, probe, offset, plan.split)
            before, after = growth["before"], growth["after"]
            if not isinstance(before, dict) or not isinstance(after, dict):
                raise RuntimeError("Missing capacity record")
            added_parameters = int(after["total"]) - int(before["total"])
            candidate_steps: list[Step] = []
            control_steps: list[Step] = []
            candidate_scores: dict[int, list[float]] = {}
            control_scores: dict[int, list[float]] = {}
            ablated: dict[int, list[float]] = {}
            looks: list[Record] = []
            traffic: list[list[int]] = []
            control_traffic: list[list[int]] = []
            candidate_sha = control_sha = ""
            decision: Record = {}
            for look, window in enumerate(windows, 1):
                mark, done = look * plan.window, (look - 1) * plan.window
                if look > 1:
                    progress(Status("restoring the candidate", "candidate", done, plan.steps, look, plan.looks))
                    load_state(trainer, proposal)
                candidate_steps += _train(trainer, "candidate", window, done, plan.steps, look, plan.looks, progress)
                progress(Status("scoring held-out rows", "candidate", mark, plan.steps, look, plan.looks))
                candidate_scores[mark], traffic = token_losses(model, heldout, plan.score_rows)
                progress(Status("ablating the new expert", "candidate", mark, plan.steps, look, plan.looks))
                with redirected(model, splits):
                    ablated[mark] = token_losses(model, heldout, plan.score_rows)[0]
                added = []
                for split in splits:
                    module = model.layers[split.layer].feed_forward
                    if not isinstance(module, RoutedSwiGLU):
                        raise RuntimeError("Expansion did not produce a routed layer")
                    counts = traffic[split.layer]
                    added.append(Added(split.layer, counts[split.expert], sum(counts), len(counts),
                                       divergence(module, split.expert, split.donor)))
                candidate_sha = state_digest(model, trainer.moments())
                progress(Status("saving the candidate snapshot", "candidate", mark, plan.steps, look, plan.looks))
                proposal.unlink(missing_ok=True)
                save_state(trainer, proposal)
                progress(Status("restoring the control", "control", done, plan.steps, look, plan.looks))
                load_state(trainer, start if look == 1 else control_path)
                control_steps += _train(trainer, "control", window, done, plan.steps, look, plan.looks, progress)
                progress(Status("scoring held-out rows", "control", mark, plan.steps, look, plan.looks))
                control_scores[mark], control_traffic = token_losses(model, heldout, plan.score_rows)
                control_sha = state_digest(model, trainer.moments())
                progress(Status("judging", "", mark, plan.steps, look, plan.looks))
                decision = judge([control_scores[mark], *[r[mark] for r in replicas]], candidate_scores[mark],
                                 ablated[mark], groups, added_parameters, added, limits, floor.prior(look), look,
                                 plan.looks)
                looks.append(decision)
                if decision.get("decision") != "continue":
                    break
                progress(Status("saving the control snapshot", "control", mark, plan.steps, look, plan.looks))
                control_path.unlink(missing_ok=True)
                save_state(trainer, control_path)
            accepted = decision.get("accepted") is True
            if accepted:
                progress(Status("loading the candidate", "candidate"))
                load_state(trainer, proposal)
        except BaseException:
            load_state(trainer, start)
            raise
    finally:
        for path in (start, proposal, control_path):
            path.unlink(missing_ok=True)
    control = Branch(control_steps, control_scores, control_traffic, control_sha)
    candidate = Branch(candidate_steps, candidate_scores, traffic, candidate_sha)
    return Trial(accepted, decision, looks, growth, control, candidate, replicas, ablated, start_scores, groups,
                 added_parameters, dict(rows=int(heldout.shape[0]), tokens=len(groups), sha256=rows_digest(heldout)),
                 plan)
