from __future__ import annotations

THREADS = 4
FLAGS = ("-t", "--threads")
SCRIPT_FLAGS = ("--python", "--python-expr", "--")


def thread_cap(argv: list[str]) -> int | None:
    for flag, value in zip(argv, argv[1:]):
        if flag in SCRIPT_FLAGS:
            return None
        if flag in FLAGS:
            return int(value) if value.isdigit() else None
    return None


def capped(argv: list[str]) -> bool:
    cap = thread_cap(argv)
    return cap is not None and 1 <= cap <= THREADS
