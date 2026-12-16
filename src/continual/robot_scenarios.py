"""Repeatable indoor challenges. An independent grid search finds a connected start and dock."""
from __future__ import annotations

from collections import deque
from math import hypot, pi
from random import Random

Cell = tuple[int, int]
CELLS = tuple((x, z) for x in range(-4, 5) for z in range(-3, 4))
SPACING = 1.1
SCENARIOS = ("maze", "gates", "cargo", "aisles")


def neighbors(c: Cell, stride: int = 1) -> list[Cell]:
    x, z = c
    return [(x+stride,z), (x-stride,z), (x,z+stride), (x,z-stride)]


def reachable(start: Cell, floor: set[Cell]) -> dict[Cell, int]:
    pending = deque([start])
    steps = {start: 0}
    while pending:
        c = pending.popleft()
        for nxt in neighbors(c):
            if nxt in floor and nxt not in steps:
                steps[nxt] = steps[c]+1
                pending.append(nxt)
    return steps


def layout(name: str, rng: Random) -> set[Cell]:
    if name == "maze":
        todo = [(-4, -3)]
        floor = set(todo)
        while todo:
            here = todo[-1]
            unvisited = [c for c in neighbors(here, 2) if c in CELLS and c not in floor]
            if not unvisited:
                todo.pop()
                continue
            x, z = rng.choice(unvisited)
            floor.update([((here[0]+x)//2, (here[1]+z)//2), (x,z)])
            todo.append((x, z))
        return floor
    if name == "gates":
        # Alternating narrow openings with small offsets between layouts.
        openings = {x: (1 if i % 2 else -1)*rng.choice([2,3]) for i,x in enumerate((-3,-1,1,3))}
        return {(x,z) for x,z in CELLS if x not in openings or z == openings[x]}
    if name == "aisles":
        gaps = {z:rng.randrange(-3,4) for z in (-2,0,2)}
        return {(x,z) for x,z in CELLS if z not in gaps or abs(x) == 4 or x == gaps[z]}
    return set(rng.sample(CELLS, 39))


def generate(name: str, seed: int) -> tuple[tuple[float, float, float], tuple[float, float],
                                             list[tuple[float,float,float,float,float]]]:
    if name not in SCENARIOS or type(seed) is not int or not 0 <= seed < 2**31:
        raise ValueError("Invalid environment or seed")
    rng = Random(seed)
    for _ in range(64):
        floor = layout(name, rng)
        start = rng.choice(sorted(floor))
        steps = reachable(start, floor)
        if max(steps.values()) < (18 if name in ("maze","gates") else 10):
            continue
        goal = max(steps, key=steps.__getitem__)
        blocks = [(x*SPACING,z*SPACING,1.06,1.06,rng.choice((.68,.94,1.18,1.46)))
                  for x,z in CELLS if (x,z) not in floor]
        pose = (start[0]*SPACING, start[1]*SPACING, rng.randrange(4)*pi/2)
        return pose, (goal[0]*SPACING, goal[1]*SPACING), blocks
    raise ValueError("Could not generate a connected scenario. Try another seed.")


def guidance(blocks: list[tuple[float,float,float,float,float]], goal: tuple[float,float]):
    """Estimate travel around barriers. Actual transitions still use continuous collision checks."""
    floor = set(CELLS)
    for x,z,w,d,_ in blocks:
        floor.discard((round(x/SPACING),round(z/SPACING)))
    target = min(floor, key=lambda c: hypot(c[0]*SPACING-goal[0], c[1]*SPACING-goal[1]))
    steps = reachable(target, floor)

    def distance(x: float,z: float) -> float:
        c = (round(x/SPACING),round(z/SPACING))
        if steps.get(c, 0) == 0:
            return hypot(x-goal[0],z-goal[1])
        return min((steps[n]*SPACING + hypot(x-n[0]*SPACING,z-n[1]*SPACING))
                   for n in neighbors(c) if n in steps and steps[n] < steps[c])
    return distance
