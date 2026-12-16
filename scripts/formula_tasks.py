"""Deterministic two-input tasks. Only offline training and evaluation import this module."""
from __future__ import annotations

import hashlib
import operator
import random
from dataclasses import dataclass

# The finite grid includes ties, negative readings, zeros and asymmetric inputs.
READINGS = (-11, -3, -1, 0, 1, 2, 7)
GRID = tuple((x, y) for x in READINGS for y in READINGS)
EXPRESSIONS = ("x + y", "x - y", "y - x", "x * y", "min(x, y)", "max(x, y)", "abs(x - y)", "x * x + y * y")
NAMES = (
    ("the sum of x and y", "the sum of two numbers", "x plus y", "the sum of two readings"),
    ("x minus y", "the first value minus the second", "x less y", "x minus the second reading y"),
    ("y minus x", "the second value minus the first", "y less x", "y minus the first reading x"),
    ("the product of x and y", "the product of two numbers", "x times y", "the product of two readings"),
    ("the minimum of x and y", "the smaller of two numbers", "the lower reading", "the minimum of both inputs"),
    ("the maximum of x and y", "the larger of two numbers", "the higher reading", "the maximum of both inputs"),
    ("the absolute difference between x and y", "the absolute difference between two readings",
     "the distance between x and y", "the absolute gap between both numbers"),
    ("the sum of the squares of x and y", "x squared plus y squared",
     "the sum of both squared readings", "the sum of two squares"),
)
TRAIN = ("Return {}", "Write a function to calculate {}", "Calculate {}", "Find {}",
         "Write a Python function to compute {}", "I need a function that returns {}",
         "For two readings x and y, compute {}", "Compute {}", "Start with {}", "First find {}",
         "Given x and y, return {}", "For the two sensors, take {}")
VALID = ("First calculate {}", "Please compute {}")
TEST = ("For a pair of sensor readings, find {}", "Implement a Python function for {}",
        "Using the two inputs, compute {}", "My function should return {}")
OPS = (("add {}", "increase it by {}", "add {} to the result"),
       ("subtract {}", "decrease it by {}", "subtract {} from the result"),
       ("multiply by {}", "scale it by {}", "multiply the result by {}"))
SYMBOLS = ("+", "-", "*")


@dataclass(frozen=True)
class Task:
    prompt: str
    base: int
    action: int = -1
    constant: int = 0

    @property
    def source(self) -> str:
        expression = EXPRESSIONS[self.base]
        if self.action != -1:
            expression = f"({expression}) {SYMBOLS[self.action]} {self.constant}"
        return "def compute(x, y):\n    return " + expression

    def answers(self, points: tuple[tuple[int, int], ...] = GRID) -> tuple[int, ...]:
        # Derive the oracle from the requested behavior, independently of Python rendering.
        values = []
        for a, b in points:
            value = (a+b, a-b, b-a, a*b, min(a,b), max(a,b), abs(a-b), a*a+b*b)[self.base]
            if self.action >= 0:
                value = (operator.add, operator.sub, operator.mul)[self.action](value, self.constant)
            values.append(value)
        return tuple(values)


def extra_training(group: list[Task]) -> list[Task]:
    """Reuse only training programs. Vary context and alternate verbs independently of the operation."""
    rng = random.Random(918)
    nouns = ("sensor values", "measurements", "readings", "integers", "values", "numbers",
             "coordinates", "motor readings", "signals", "inputs", "wheel counts", "samples")
    frames = ("For two {}, ", "Working with the {}, ", "I have two {}. ", "Using these {}, ",
              "If x and y are the {}, ", "Given a pair of {}, ", "The two {} are x and y. ",
              "For the robot's {}, ", "Read two {} and ", "", "", "")
    endings = (".", ".", " for the two {}.", " for these {}.", " using Python.", ".")
    expressions = (
        ("add x and y", "add both {} together", "calculate the total of both {}",
         "compute the sum of the {}", "return x plus y", "what is the combined total of these {}?"),
        ("subtract the second input from the first", "subtract y from the value x", "take x minus y",
         "calculate the difference x minus y", "return the first minus the second", "find x minus y"),
        ("subtract the first input from the second", "subtract x from the value y", "take y minus x",
         "calculate the difference y minus x", "return the second minus the first", "find y minus x"),
        ("multiply both {}", "multiply the first by the second", "compute x times y",
         "multiply the two {} together", "find the product of these {}", "multiply x by the value y"),
        ("pick the lower of the {}", "choose the smaller value", "select the lesser input",
         "which is lower, x or y?", "return the minimum reading", "find the smaller of x and y"),
        ("pick the higher of the {}", "choose the larger value", "select the greater input",
         "which is higher, x or y?", "return the maximum reading", "find the larger of x and y"),
        ("find the absolute distance between the {}", "calculate the absolute difference",
         "measure how far apart the {} are", "return the gap without its sign",
         "find the magnitude of x minus y", "compute the distance from x to y"),
        ("sum the squared {}", "square both {} and add them", "add the squares of x and y",
         "compute the squared length of the vector", "return x squared plus y squared",
         "sum the squares of both {}"),
    )
    result = []
    used = {t.prompt.casefold() for t in group}
    for base, action, n in sorted({(t.base, t.action, t.constant) for t in group}):
        for j in range(90 if action < 0 else 12):
            noun = rng.choice(nouns)
            frame = rng.choice(frames).format(noun)
            subject = rng.choice(expressions[base]).format(noun)
            if j % 3 == 0:
                subject = rng.choice(("compute ", "find ", "return ")) + rng.choice(NAMES[base])
            if not frame:
                subject = subject[0].upper() + subject[1:]
            text = frame + subject
            if action >= 0:
                sep = rng.choice((", then ", ". Next, ", " and then ", " and "))
                text = text.rstrip("?") + sep + rng.choice(OPS[action]).format(n)
            if not text.endswith("?"):
                text += rng.choice(endings).format(noun)
            if text.casefold() in used:
                continue
            used.add(text.casefold())
            result.append(Task(text, base, action, n))
    return result


def tasks(expanded: bool = False) -> dict[str, list[Task]]:
    rng = random.Random(1709)
    result: dict[str, list[Task]] = {"train": [], "validation": [], "test": []}
    for base, variants in enumerate(NAMES):
        for name in variants:
            for frame in TRAIN:
                result["train"].append(Task(frame.format(name) + ".", base))
        for action, op in enumerate(OPS):
            for n in range(2, 10):
                bucket = (base + 3*n + 2*action) % 8
                frames: tuple[str, ...]
                if bucket < 2:
                    split, frames = "test", TEST
                elif bucket == 2:
                    split, frames = "validation", VALID
                else:
                    split, frames = "train", TRAIN
                for i, frame in enumerate(frames):
                    subject = variants[i] if split == "test" else rng.choice(variants)
                    tail = op[(i + n) % 3] if split == "test" else rng.choice(op)
                    text = frame.format(subject) + ", then " + tail.format(n) + "."
                    result[split].append(Task(text, base, action, n))
    if expanded:
        result["train"].extend(extra_training(result["train"]))
    seen: set[tuple[int, ...]] = set()
    for group in result.values():
        signatures = {t.answers() for t in group}
        if seen.intersection(signatures):
            raise ValueError("Equivalent formulas across splits")
        seen.update(signatures)
    return result


def fingerprint(group: list[Task]) -> str:
    return hashlib.sha256("\0".join(t.prompt + "\0" + t.source for t in group).encode()).hexdigest()


# Handwritten diagnostic prompts are kept separate from the composition score.
PROBES = [
    Task("Write a Python function that returns the sum of two numbers.", 0),
    Task("Add the two wheel readings together.", 0),
    Task("What is the total of x and y?", 0),
    Task("Subtract y from x.", 1),
    Task("Return the first sensor value minus the second one.", 1),
    Task("How much larger is x than y?", 1),
    Task("Subtract x from y.", 2),
    Task("Compute y minus x for this pair of measurements.", 2),
    Task("How much larger is y than x?", 2),
    Task("Multiply x by y.", 3),
    Task("Return the product of both readings.", 3),
    Task("Calculate the area of a rectangle with sides x and y.", 3),
    Task("Pick whichever reading is lower.", 4),
    Task("Find the minimum of the two sensor values.", 4),
    Task("Give me the smaller input.", 4),
    Task("Pick whichever reading is higher.", 5),
    Task("Find the maximum of the two sensor values.", 5),
    Task("Give me the larger input.", 5),
    Task("Return the absolute difference of the readings.", 6),
    Task("How far apart are x and y on the number line?", 6),
    Task("Give me the magnitude of the difference between x and y.", 6),
    Task("Square each input and add the results.", 7),
    Task("Please give me x squared plus y squared.", 7),
    Task("Find the squared distance of the point (x, y) from the origin.", 7),
]

# Written after the expanded training set was fixed. These cover new wording,
# including 16 combinations from the original split that was excluded from training.
SENSORS = [
    Task("I have two counters x and y. How many counts are there in total?", 0),
    Task("Add the left sensor reading to the right one.", 0),
    Task("For the current and previous counts x and y, I need x minus y.", 1),
    Task("Remove the offset y from the raw value x.", 1),
    Task("The start is x and the end is y. Return the end minus the start.", 2),
    Task("What is the change from x to y?", 2),
    Task("Calculate the product of two encoder values.", 3),
    Task("My calibration factor is y. Multiply the signal x by that factor.", 3),
    Task("Report the lower of two battery readings.", 4),
    Task("I want the minimum distance recorded by either sensor.", 4),
    Task("Which of the two temperature readings is greater?", 5),
    Task("Give me the peak value of the two samples.", 5),
    Task("Get the absolute gap between the two range sensors.", 6),
    Task("The sensors disagree. How far apart are their readings?", 6),
    Task("For acceleration components x and y, compute the sum of their squares.", 7),
    Task("What is the squared length of the displacement vector (x, y)?", 7),
    Task("Combine the two pulse counts by addition, then add 3.", 0, 0, 3),
    Task("Multiply the sum of the two wheel speeds by 4.", 0, 2, 4),
    Task("Compute the error x minus y and subtract 7.", 1, 1, 7),
    Task("I need x minus y for the encoders, then multiply the result by 9.", 1, 2, 9),
    Task("Take the second reading minus the first reading and add 2.", 2, 0, 2),
    Task("Starting with y minus x, decrease it by 4.", 2, 1, 4),
    Task("Take the product of the readings and increase it by 7.", 3, 0, 7),
    Task("Triple the product of the two inputs.", 3, 2, 3),
    Task("Find the smaller of two voltage levels and add 4.", 4, 0, 4),
    Task("Use the minimum of x and y, then reduce that by 6.", 4, 1, 6),
    Task("Select the higher temperature and subtract 3.", 5, 1, 3),
    Task("Scale the larger signal by 5.", 5, 2, 5),
    Task("Return the absolute difference between two ticks plus 6.", 6, 0, 6),
    Task("Double the distance between x and y on a line.", 6, 2, 2),
    Task("Compute the sum of squared speeds and subtract 8.", 7, 1, 8),
    Task("Return 7 times the sum of the squares of x and y.", 7, 2, 7),
]
