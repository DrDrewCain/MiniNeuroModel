"""Compare a tiny arithmetic subset structurally. Never execute generated Python."""
from __future__ import annotations

import ast
import re
from collections.abc import Iterable


def arithmetic(source: str, points: Iterable[tuple[int, int]]) -> tuple[int, ...]:
    pairs = tuple(points)
    if (not 1 <= len(pairs) <= 256
            or any(type(v) is not int or abs(v) > 1000 for pair in pairs for v in pair)):
        raise ValueError("Expected bounded integer measurements")
    if not 1 <= len(source) <= 240 or not re.fullmatch(r"[a-zA-Z0-9_ \n\t(),:+*-]+", source):
        raise ValueError("Unsupported characters or program length")
    try:
        tree = ast.parse(source, mode="exec")
    except (ValueError, SyntaxError, RecursionError) as exc:
        raise ValueError("Invalid function syntax") from exc
    if len(tree.body) != 1 or not isinstance(tree.body[0], ast.FunctionDef):
        raise ValueError("Expected one function")
    f = tree.body[0]
    args = f.args
    if (f.decorator_list or f.returns or len(f.body) != 1 or not isinstance(f.body[0], ast.Return)
            or not f.body[0].value or args.vararg or args.kwarg or args.kwonlyargs or args.posonlyargs
            or args.defaults or len(args.args) != 2 or any(a.annotation for a in args.args)
            or len(list(ast.walk(f))) > 40):
        raise ValueError("Expected two plain parameters and one return expression")
    names = (f.name, *(a.arg for a in args.args))
    if len(set(names)) != 3 or any(name in {"min", "max", "abs"} or name.startswith("__") for name in names):
        raise ValueError("Duplicate, reserved or shadowed name")

    def values(node: ast.expr, depth: int) -> tuple[int, ...]:
        if depth > 6:
            raise ValueError("Expression too deep")
        if isinstance(node, ast.Name) and node.id in names[1:]:
            return tuple(pair[names[1:].index(node.id)] for pair in pairs)
        if isinstance(node, ast.Constant) and type(node.value) is int and 0 <= node.value <= 9:
            return (node.value,) * len(pairs)
        if isinstance(node, ast.BinOp):
            left = values(node.left, depth + 1)
            right = values(node.right, depth + 1)
            both = zip(left, right, strict=True)
            result: tuple[int, ...]
            if isinstance(node.op, ast.Add):
                result = tuple(a + b for a, b in both)
            elif isinstance(node.op, ast.Sub):
                result = tuple(a - b for a, b in both)
            elif isinstance(node.op, ast.Mult):
                result = tuple(a * b for a, b in both)
            else:
                raise ValueError("Unsupported operator")
            if any(abs(v) > 100_000_000 for v in result):
                raise ValueError("Outside numeric limits")
            return result
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and not node.keywords:
            op = node.func.id
            if op == "abs" and len(node.args) == 1:
                return tuple(abs(x) for x in values(node.args[0], depth + 1))
            if op in {"min", "max"} and len(node.args) == 2:
                x = values(node.args[0], depth + 1)
                y = values(node.args[1], depth + 1)
                return tuple(min(a, b) if op == "min" else max(a, b) for a, b in zip(x, y, strict=True))
        raise ValueError("Only bounded arithmetic, abs, min and max are supported")

    return values(f.body[0].value, 0)


def select(candidates: list[str], measurements: list[tuple[int, int, int]]) -> tuple[str, int | None]:
    """Require all supplied observations to agree. No data enters a checkpoint."""
    if not 1 <= len(candidates) <= 16 or len(measurements) > 12:
        raise ValueError("Invalid candidate or observation count")
    seen: dict[tuple[int, int], int] = {}
    for x, y, answer in measurements:
        if (any(type(v) is not int for v in (x, y, answer)) or max(abs(x), abs(y)) > 1000
                or abs(answer) > 100_000_000):
            raise ValueError("Use bounded integer observations")
        if (x, y) in seen and seen[x, y] != answer:
            return "conflict", None
        seen[x, y] = answer
    for i, text in enumerate(candidates):
        try:
            results = arithmetic(text, list(seen) or [(0, 0)])
        except ValueError:
            continue
        if not seen:
            return "unverified", i
        if results == tuple(seen.values()):
            return "matches_examples", i
    return "no_match", None
