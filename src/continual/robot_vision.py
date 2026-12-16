"""Small RGB-D detector for the level, calibrated front camera in the MiniMac lab."""
from __future__ import annotations

import math
from statistics import median
from time import perf_counter_ns

WIDTH, HEIGHT = 160, 96
PIXELS = WIDTH * HEIGHT
FRAME_BYTES = PIXELS * 8
FOCAL = HEIGHT / (2 * math.tan(math.radians(30)))
CAMERA_Y = .32
# Distance in millimetres above which this row would intersect the floor.
ROW_LIMIT = tuple(min(11000, int((CAMERA_Y-.065)*FOCAL/max(.01, y+.5-HEIGHT/2))) for y in range(HEIGHT))


def detect(raw: bytes) -> dict:
    """Consume bottom-up RGBA plus RGBA with linear depth in the first two bytes, high byte first."""
    if len(raw) != FRAME_BYTES:
        raise ValueError("Expected one 160 by 96 RGB-D pair")
    start = perf_counter_ns()
    depth = memoryview(raw)[4*PIXELS:]
    nearest = [12000] * WIDTH
    tops = [HEIGHT] * WIDTH
    bottoms = [-1] * WIDTH
    center = []
    badge: list[tuple[int, int]] = []
    for y in range(HEIGHT):
        offset = (HEIGHT-1-y) * WIDTH * 4
        limit = ROW_LIMIT[y]
        for x in range(WIDTH):
            i = offset + x * 4
            # The magenta dock marker is visible in RGB, and is not physical collision geometry.
            if raw[i] > 200 and raw[i+1] < 94 and raw[i+2] > 135:
                badge.append((x, y))
            z = depth[i] * 256 + depth[i+1]
            if not 50 <= z <= limit:
                continue
            if 78 <= x <= 81 and 46 <= y <= 49:
                center.append(z)
            if z < nearest[x] - 125:
                tops[x] = y
            if z <= nearest[x] + 125:
                nearest[x] = min(z, nearest[x])
                tops[x] = min(tops[x], y)
                bottoms[x] = y

    # Cluster adjacent depth columns, ignoring isolated returns.
    objects: list[dict] = []
    left = 0
    while left < WIDTH:
        if nearest[left] == 12000:
            left += 1
            continue
        right = left
        while (right+1 < WIDTH and nearest[right+1] != 12000
               and abs(nearest[right+1]-nearest[right]) < max(125, nearest[right]*.09)):
            right += 1
        top, bottom = min(tops[left:right+1]), max(bottoms[left:right+1])
        if right-left >= 3 and bottom-top >= 2:
            objects.append(dict(kind="obstacle", box=[left, top, right+1, bottom+1],
                                range=min(nearest[left:right+1])/1000))
        left = right+1
    objects.sort(key=lambda item: item["range"])
    dock = None
    if len(badge) >= 5:
        xs, ys = zip(*badge)
        width = max(xs)-min(xs)+1
        height = max(ys)-min(ys)+1
        if width > 1 and height > 1 and len(badge) >= width*height*.35:
            dock = [min(xs), min(ys), max(xs)+1, max(ys)+1]
    distance = median(center)/1000 if len(center) >= 5 else None
    return dict(obstacles=objects[:6], dock=dock, front=distance,
                compute_us=(perf_counter_ns()-start)/1000)
