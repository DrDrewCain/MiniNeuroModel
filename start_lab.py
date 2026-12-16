"""Start both local MiniMac tools. Ctrl+C stops both. No cloud service or hardware connection."""
from pathlib import Path
import subprocess
import sys
import time


def main() -> None:
    root = Path(__file__).resolve().parent
    jobs: list[subprocess.Popen] = []
    try:
        for args in (["scripts.live_sensors", "--paused"], ["scripts.robot_lab"]):
            jobs.append(subprocess.Popen([sys.executable, "-m", *args], cwd=root))
        while all(job.poll() is None for job in jobs):
            time.sleep(.3)
        if any(job.returncode for job in jobs):
            raise SystemExit("Could not start both services. Check that ports 7449 and 7450 are free.")
    except KeyboardInterrupt:
        pass
    finally:
        for job in jobs:
            if job.poll() is None:
                job.terminate()
            job.wait()


if __name__ == "__main__":
    main()
