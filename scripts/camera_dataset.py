"""Local renderer harness. Capture the same Three.js camera used in the lab, with separate masks."""
from __future__ import annotations

import argparse
import json
import math
import threading
from hashlib import sha256
from http.server import ThreadingHTTPServer
from pathlib import Path
from random import Random

from scripts.live_sensors import LocalHandler
from scripts.robot_data import ROOT
from scripts.robot_lab import PAGE, THREE_HASH
from src.continual.robot_scenarios import generate
from src.continual.robot_world import overlaps, Box
from src.continual.robot_vision import PIXELS

CAPTURE = Path(__file__).with_name("camera_capture.js")


def position(rng: Random, boxes: list[Box]) -> tuple[float, float]:
    for _ in range(1000):
        x, z = rng.uniform(-4.6,4.6), rng.uniform(-3.6,3.6)
        if not overlaps(x,z,.35,boxes):
            return x,z
    raise ValueError("No camera site")


def manifest() -> list[dict]:
    rows: list[dict] = []
    for split, start, count in (("train",1000,60),("validation",2000,8),("maze",3000,12),("yard",4000,12)):
        for k in range(count):
            seed = start+k
            rng = Random(seed)
            stress = split == "yard"
            family = split if split in ("maze","yard") else ("cargo","gates","aisles")[k%3]
            if stress:
                boxes: list[Box] = []
                for _ in range(22):
                    x,z = position(rng,boxes)
                    boxes.append((x,z,rng.uniform(.42,1.52),rng.uniform(.4,1.3),rng.uniform(.38,1.72)))
            else:
                _,_,boxes = generate(family,seed)
            for j in range(12):
                x,z = position(rng,boxes)
                goal = position(rng,boxes)
                if j%3 == 0:
                    # Sample positive views, including close approaches and partial occlusions.
                    for _ in range(24):
                        a = rng.uniform(-math.pi,math.pi)
                        d = rng.uniform(.45,2.8)
                        dest = (x+d*math.cos(a),z+d*math.sin(a))
                        if not overlaps(*dest,.2,boxes):
                            goal=dest
                            break
                    yaw = math.atan2(goal[1]-z,goal[0]-x)+rng.uniform(-.51,.51)
                else:
                    yaw = rng.uniform(-math.pi,math.pi)
                rows.append(dict(id=len(rows), split=split, family=family, seed=seed, camera=[x,z,yaw],
                                 boxes=boxes, goal=goal, lights=rng.uniform(.24,.63) if stress else rng.uniform(.75,1.2),
                                 tint=rng.random(), missing=stress and j%4==0))
    return rows


def handler(root: Path) -> type[LocalHandler]:
    rows = manifest()
    root.mkdir(parents=True, exist_ok=True)
    plan = json.dumps(rows,separators=(",",":")).encode()
    path = root/"manifest.json"
    if path.exists() and path.read_bytes()!=plan:
        raise ValueError("Use a new location for a different split")
    path.write_bytes(plan)
    three = (ROOT/"three.module.min.js").read_bytes()
    if sha256(three).hexdigest() != THREE_HASH:
        raise ValueError("Unexpected renderer")
    lock = threading.Lock()

    class CaptureHandler(LocalHandler):
        def do_GET(self) -> None:
            if not self.allowed():
                self.send_error(403)
            elif self.path == "/":
                page = PAGE.read_text().replace("ready=true;refresh();", CAPTURE.read_text())
                self.send(page.encode(),"text/html; charset=utf-8")
            elif self.path == "/three.js":
                self.send(three,"text/javascript")
            elif self.path == "/manifest":
                self.send(plan,"application/json")
            elif self.path == "/status":
                status = root/"training.json"
                self.send(status.read_bytes() if status.exists() else b"{}","application/json")
            else:
                self.send_error(404)

        def do_POST(self) -> None:
            size = PIXELS*9
            if (not self.allowed() or self.path!="/capture" or self.headers.get("X-MiniMac")!="1"
                    or self.headers.get("Content-Length")!=str(size) or "Transfer-Encoding" in self.headers):
                self.send_error(400)
                return
            try:
                idx = int(self.headers.get("X-Frame","-1"))
                if not 0<=idx<len(rows):
                    raise ValueError()
                frame = self.rfile.read(size)
                if len(frame)!=size or max(frame[8*PIXELS:])>4:
                    raise ValueError()
            except ValueError:
                self.send_error(400)
                return
            with lock:
                file = root/f"{idx:04}.bin"
                if not file.exists():
                    with file.open("xb") as out:
                        out.write(frame)
            self.send(b"{}","application/json")

    return CaptureHandler


if __name__ == "__main__":
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--root",type=Path,default=ROOT/"frames")
    cli.add_argument("--port",type=int,default=7452)
    options=cli.parse_args()
    with ThreadingHTTPServer(("127.0.0.1",options.port),handler(options.root)) as http:
        print(f"Capture at http://127.0.0.1:{http.server_port}/",flush=True)
        http.serve_forever()
