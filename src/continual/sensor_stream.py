"""Causal sensor prediction and supervised motion recognition for CPU-only edge nodes."""
from __future__ import annotations

from collections import deque
from dataclasses import dataclass
from math import exp, sqrt

ACTIONS = ("Move-Forward", "Slight-Left-Turn", "Slight-Right-Turn", "Sharp-Right-Turn")
FEATURES = 73
SONAR = "sonar"
WRENCH = "wrench"
LIMITS = {SONAR: (24, 0., 6.), WRENCH: (6, -10000., 10000.)}


@dataclass(frozen=True)
class Frame:
    seq: int
    values: tuple[float, ...]
    action: str | None = None
    boundary: bool = False

    def validate(self, source: str) -> None:
        channels, lower, upper = LIMITS[source]
        if type(self.seq) is not int or not 0 <= self.seq < 2**53 or type(self.boundary) is not bool:
            raise ValueError("Invalid frame metadata")
        if len(self.values) != channels or any(
            type(v) not in (int, float) or not lower <= v <= upper for v in self.values
        ):
            raise ValueError("Invalid sensor vector")
        if self.action is not None and (source != SONAR or self.action not in ACTIONS):
            raise ValueError("Invalid movement label")


def dot(a: list[float], b: list[float]) -> float:
    return sum(x * y for x, y in zip(a, b, strict=True))


def motion_features(values: tuple[float, ...]) -> list[float]:
    """Nonlinear range features. No label, future frame or row counter is an input."""
    result = [1.]
    for i in (0, 6, 12, 18):
        distance = min(values[(i + j) % 24] for j in range(-2, 3))
        for center in (.34, .39, .44, .49, .54, .59, .64, .7, .8, 1., 1.5, 2.5):
            result.append(max(-1., min(1., 16 * (distance - center))))
    result.extend(1. / (v + .2) for v in values)
    return result


class SensorModel:
    """Predict the next vector with a residual over the most recent observation."""

    def __init__(self, source: str):
        if source not in LIMITS:
            raise ValueError("Unknown sensor type")
        self.source = source
        self.response = [[0.] * 2 for _ in range(5 if source == SONAR else 6)]
        self.policy = [[0.] * FEATURES for _ in ACTIONS] if source == SONAR else []
        self.context = [0.] * len(self.policy)
        self.base_sha256 = ""
        self.revision = 0

    def weights(self) -> list[float]:
        return [x for row in self.response + self.policy for x in row]

    def state(self) -> dict:
        return {"source": self.source, "revision": self.revision,
                "context": self.context.copy(), "base_sha256": self.base_sha256,
                "response": [row.copy() for row in self.response], "policy": [row.copy() for row in self.policy]}

    @classmethod
    def restore(cls, state: dict) -> SensorModel:
        if state["source"] not in LIMITS or type(state["revision"]) is not int or state["revision"] < 0:
            raise ValueError("Invalid model metadata")
        model = cls(state["source"])
        context = state["context"]
        digest = state["base_sha256"]
        if (not isinstance(context, list) or len(context) != len(model.policy)
                or any(type(v) not in (int, float) or not -100 <= v <= 100 for v in context)
                or not isinstance(digest, str) or (digest and (model.source != SONAR or len(digest) != 64
                    or any(ch not in "0123456789abcdef" for ch in digest)))):
            raise ValueError("Invalid language output context")
        model.context = context.copy()
        model.base_sha256 = digest
        for target, rows in ((model.response, state["response"]), (model.policy, state["policy"])):
            for row, data in zip(target, rows, strict=True):
                bound = 2. if len(row) == 2 else 16.
                if len(row) != len(data) or any(type(v) not in (int, float) or not -bound <= v <= bound for v in data):
                    raise ValueError("Invalid model weights")
                row[:] = data
        model.revision = state["revision"]
        return model

    def action(self, features: list[float]) -> list[float]:
        logits = [bias + dot(w, features) for bias, w in zip(self.context, self.policy, strict=True)]
        peak = max(logits)
        mass = [exp(x - peak) for x in logits]
        total = sum(mass)
        return [v / total for v in mass]

    def forecast(self, history: deque[Frame]) -> tuple[list[float], list[tuple[int, list[float]]]]:
        current = history[-1]
        last = current.values
        prior = history[-2].values if len(history) > 1 else last
        earlier = history[-3].values if len(history) > 2 else prior
        _, low, high = LIMITS[self.source]
        predicted = []
        basis = []
        for j, value in enumerate(last):
            # A range discontinuity or force impact should not be extrapolated as a velocity.
            cutoff = .09 if self.source == SONAR else 10.
            differences = [v if abs(v) < cutoff else 0.
                           for v in (value - prior[j], prior[j] - earlier[j])]
            if self.source == SONAR:
                k = ACTIONS.index(current.action) if current.action is not None else len(ACTIONS)
            else:
                k = j
            estimate = value + dot(self.response[k], differences)
            predicted.append(min(high, max(low, estimate)))
            basis.append((k, differences))
        return predicted, basis

    def learn(self, frame: Frame, old: list[float], basis: list[tuple[int, list[float]]],
              features: list[float], probs: list[float]) -> tuple[float, float]:
        """Bound the gradient for each delayed target and apply one atomic parameter change."""
        updates = [[0.] * 2 for _ in self.response]
        floor, clip, step = (.0004, .01, .01) if self.source == SONAR else (5., 5., .2)
        for target, estimate, (k, x) in zip(frame.values if old else (), old, basis, strict=True):
            power = dot(x, x)
            error = min(clip, max(-clip, target - estimate))
            rate = step * error / (power + floor)
            for j, v in enumerate(x):
                updates[k][j] += rate * v
        policy_updates = [[0.] * len(row) for row in self.policy]
        if frame.action is not None:
            rate = 1.2 / (1 + dot(features, features))
            for k, (label, prob) in enumerate(zip(ACTIONS, probs, strict=True)):
                policy_updates[k] = [rate * (int(label == frame.action) - prob) * x for x in features]
        delta = policy_delta = 0.
        for row, change in zip(self.response + self.policy, updates + policy_updates, strict=True):
            bound = 2. if len(row) == 2 else 16.
            for i, v in enumerate(change):
                next_value = min(bound, max(-bound, row[i] + v))
                change_sq = (next_value - row[i]) ** 2
                delta += change_sq
                if len(row) == FEATURES:
                    policy_delta += change_sq
                row[i] = next_value
        if delta:
            self.revision += 1
        return sqrt(delta), sqrt(policy_delta)


class Stream:
    """Score the pending prediction before using a reading. Keep the frozen comparator independent."""

    def __init__(self, baseline: SensorModel):
        self.frozen = SensorModel.restore(baseline.state())
        self.active = SensorModel.restore(baseline.state())
        self.history: deque[Frame] = deque(maxlen=3)
        self.expected: list[float] = []
        self.control: list[float] = []
        self.basis: list[tuple[int, list[float]]] = []
        self.last_seq = -1

    def ingest(self, frame: Frame, *, train: bool = True) -> dict:
        source = self.active.source
        frame.validate(source)
        if frame.seq <= self.last_seq:
            raise ValueError("Duplicate or stale frame")
        gap = self.last_seq >= 0 and frame.seq != self.last_seq + 1
        if frame.boundary or gap:
            self.history.clear()
            self.expected, self.control, self.basis = [], [], []
        previous = self.history[-1].values if self.history else ()
        features = motion_features(frame.values) if source == SONAR else []
        probs = self.active.action(features) if features else []
        frozen_probs = self.frozen.action(features) if features else []
        prior_revision = self.active.revision
        result: dict = {"seq": frame.seq, "boundary": frame.boundary, "gap": gap,
                        "sensors": list(frame.values), "action": frame.action, "learning": train,
                        "prior_revision": prior_revision, "expected": self.expected, "baseline": self.control,
                        "probabilities": probs, "frozen_probabilities": frozen_probs}
        if self.expected:
            for name, estimate in (("error", self.expected), ("frozen_error", self.control), ("hold_error", previous)):
                result[name] = sum(abs(x - y) for x, y in zip(frame.values, estimate, strict=True)) / len(frame.values)
        if probs:
            result["predicted_action"] = ACTIONS[probs.index(max(probs))]
            result["frozen_action"] = ACTIONS[frozen_probs.index(max(frozen_probs))]
        delta, policy_delta = (self.active.learn(frame, self.expected, self.basis, features, probs)
                               if train else (0., 0.))
        self.history.append(frame)
        self.last_seq = frame.seq
        self.expected, self.basis = self.active.forecast(self.history)
        self.control, _ = self.frozen.forecast(self.history)
        result.update(revision=self.active.revision, delta=delta, policy_delta=policy_delta, forecast=self.expected)
        return result
