"""Turn the recorded training-monitor frames into an H.264 video."""
from __future__ import annotations

import argparse
import re
import subprocess
import sys
import tempfile
from pathlib import Path

FFMPEG = "/opt/homebrew/bin/ffmpeg"
ROOT = Path.home() / "ProjectScone/bench-runs/edge-live-20261213"
FRAMES = ROOT / "training-08-frames"
OUTPUT = ROOT / "MiniMac-training-08.mp4"
FRAME_NAME = re.compile(r"^frame-\d+\.jpg$")
BACKGROUND = "0x0a1015"
VERTICAL_WIDTH = 1080
VERTICAL_HEIGHT = 1920
TILE_BAND_HEIGHT = 118
CHART_BAND_HEIGHT = 560
TILE_CROPS = ((934, 102, 26, 88), (934, 102, 960, 88))
CHART_CROPS = ((614, 409, 653, 202), (614, 409, 1280, 202), (614, 409, 26, 624))


def frame_files(directory: Path) -> list[Path]:
    return sorted(path for path in directory.iterdir() if FRAME_NAME.match(path.name))


def concat_listing(frames: list[Path], fps: int) -> str:
    duration = f"duration {1 / fps:.6f}"
    lines = [f"file '{path}'\n{duration}" for path in frames]
    return "\n".join([*lines, f"file '{frames[-1]}'"]) + "\n"


def vertical_graph() -> str:
    bands = len(TILE_CROPS) + len(CHART_CROPS)
    parts = [f"[0:v]split={bands}" + "".join(f"[s{i}]" for i in range(bands))]
    labels: list[str] = []
    for i, (width, height, x, y) in enumerate(TILE_CROPS):
        parts.append(f"[s{i}]crop={width}:{height}:{x}:{y},scale={VERTICAL_WIDTH}:{TILE_BAND_HEIGHT},setsar=1[b{i}]")
        labels.append(f"[b{i}]")
    for j, (width, height, x, y) in enumerate(CHART_CROPS, len(TILE_CROPS)):
        parts.append(f"[s{j}]crop={width}:{height}:{x}:{y},scale=-2:{CHART_BAND_HEIGHT},setsar=1,"
                     f"pad={VERTICAL_WIDTH}:{CHART_BAND_HEIGHT}:(ow-iw)/2:0:color={BACKGROUND}[b{j}]")
        labels.append(f"[b{j}]")
    parts.append("".join(labels) + f"vstack=inputs={bands},"
                 f"pad={VERTICAL_WIDTH}:{VERTICAL_HEIGHT}:0:0:color={BACKGROUND}[out]")
    return ";".join(parts)


def video_filter(vertical: bool, hold: float) -> list[str]:
    tail = f"tpad=stop_mode=clone:stop_duration={hold}," if hold > 0 else ""
    if vertical:
        return ["-filter_complex", vertical_graph() + f";[out]{tail}scale=in_range=pc:out_range=tv,format=yuv420p[final]", "-map", "[final]"]
    return ["-vf", f"{tail}scale=in_range=pc:out_range=tv,format=yuv420p"]


def build_command(listing: Path, output: Path, fps: int, vertical: bool, hold: float, overwrite: bool) -> list[str]:
    return [FFMPEG, "-hide_banner", "-loglevel", "error", "-stats", "-y" if overwrite else "-n",
            "-f", "concat", "-safe", "0", "-i", str(listing), *video_filter(vertical, hold),
            "-r", str(fps), "-c:v", "libx264", "-preset", "medium", "-crf", "20", "-pix_fmt", "yuv420p",
            "-movflags", "+faststart", str(output)]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--frames", type=Path, default=FRAMES)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--fps", type=int, default=30)
    parser.add_argument("--hold", type=float, default=3.0, help="Seconds to hold the final frame")
    parser.add_argument("--vertical", action="store_true", help="Write a 1080x1920 stack for phones")
    parser.add_argument("--preview", action="store_true", help="Write preview.mp4 next to the frames")
    parser.add_argument("--last", type=int, default=0, help="Use only the newest N frames")
    parser.add_argument("--force", action="store_true", help="Replace an existing final video")
    args = parser.parse_args(argv)
    if not args.frames.is_dir() or args.fps < 1 or args.hold < 0 or args.last < 0:
        parser.error("Use an existing frames folder, a positive frame rate and non-negative hold and count")
    frames = frame_files(args.frames)
    if not frames:
        parser.error(f"No frame-*.jpg files in {args.frames}")
    frames = frames[-args.last:] if args.last else frames
    suffix = "-vertical" if args.vertical else ""
    output = args.output or (args.frames / f"preview{suffix}.mp4" if args.preview
                             else OUTPUT.with_name(OUTPUT.stem + suffix + OUTPUT.suffix))
    if output.exists() and not (args.preview or args.force):
        parser.error(f"{output} exists; pass --force to replace it")
    with tempfile.TemporaryDirectory() as scratch:
        listing = Path(scratch) / "frames.ffconcat"
        listing.write_text(concat_listing(frames, args.fps))
        result = subprocess.run(build_command(listing, output, args.fps, args.vertical, args.hold,
                                              args.preview or args.force), check=False)
    if result.returncode:
        return result.returncode
    print(f"Wrote {output} from {len(frames)} frames at {args.fps} fps")
    return 0


if __name__ == "__main__":
    sys.exit(main())
